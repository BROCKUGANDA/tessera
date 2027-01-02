import crypto from 'node:crypto';
import { Router } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { and, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { firstFieldMessage } from '../zodFriendly.ts';
import { localDevOrigin } from '../devOrigin.ts';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { auth as betterAuth } from '../betterAuth.ts';
import { verifySessionJwt } from '../services/sessionJwt.ts';
import { validateIntentDraft } from '../../domain/intentValidator.ts';
import { clampAutonomyLevel, confidentialEnterpriseAuthorized } from '../../domain/policyEngine.ts';
import { subscriptionKeepsAccess, trialExpired, trialWindowEndsAt } from '../../domain/subscriptionAccess.ts';
import { tenantSubscriptionRow } from '../services/subscriptionGate.ts';
import { appendAuditEvent } from '../services/audit.ts';
import { syncSelfPersonFromProfile } from '../services/relationshipGraph.ts';
import { fireAndForget, sendVerificationEmail } from '../services/email.ts';
import { mintEmailVerificationToken } from '../services/localAuth.ts';
import { buildClearCsrfCookie, buildClearSessionCookie, parseCookies, SESSION_COOKIE_NAME } from '../cookies.ts';
import { SESSION_IDLE_TIMEOUT_SECONDS } from '../sessionTimeout.ts';
import { pageMeta, parsePageQuery } from '../pagination.ts';
import { consumeUsage, requireIntentRoom, usageGate } from '../services/entitlements.ts';
import { resolveEntitlements } from '../services/commercial/entitlements.ts';
import { buildFeatureAccessMap } from '../../domain/entitlements.ts';
import {
  decryptOpportunityRow,
  decryptRelationshipRow,
  decryptUserProfileRow,
  encryptPiiField,
} from '../services/piiFieldEncryption.ts';
import {
  extractIntentWithAi,
  summarizeHomeWithAi,
  AiUnavailableError,
  isAiConfigured,
} from '../services/ai.ts';

const intentConstraintSchema = z.object({
  field: z.enum(['seniority', 'orgSize', 'industry', 'geography', 'availability', 'verificationStatus', 'expertiseCount']),
  operator: z.enum(['equals', 'not_equals', 'in', 'gte', 'lte', 'contains_any']),
  value: z.string().min(1).max(200),
  required: z.boolean().default(true),
});

const createIntentSchema = z.object({
  title: z.string().min(4).max(160),
  rawPrompt: z.string().max(1500).optional().default(''),
  description: z.string().min(12).max(2000),
  category: z.string().min(2).max(60),
  desiredRelationship: z.string().min(2).max(160),
  industries: z.array(z.string()).max(12).default([]),
  geographies: z.array(z.string()).max(12).default([]),
  orgSize: z.string().max(60).optional().default('Any'),
  seniority: z.string().max(80).optional().default('Partner / C-Level'),
  expertise: z.array(z.string()).max(15).default([]),
  desiredOutcome: z.string().min(4).max(300),
  priority: z.enum(['high', 'medium', 'low']).default('high'),
  cadence: z.enum(['standing', 'temporary', 'event_specific']).default('standing'),
  disclosurePermission: z.enum(['blind_mutual', 'org_visible', 'connector_gated']).default('blind_mutual'),
  matchingScope: z.enum(['internal_only', 'approved_network', 'approved_and_federated']).default('approved_and_federated'),
  autonomyLevel: z.number().int().min(0).max(3).default(1),
  maxWeeklyRecommendations: z.number().int().min(1).max(25).default(5),
  isSharedWithOrg: z.boolean().default(false),
  expiresAt: z.string().nullable().optional(),
  exclusions: z.array(z.object({ type: z.string().default('industry'), value: z.string().min(1) })).default([]),
  constraints: z.array(intentConstraintSchema).max(20).default([]),
});

const createOfferSchema = z.object({
  title: z.string().min(4).max(160),
  category: z.string().min(2).max(60),
  description: z.string().min(10).max(1500),
  industries: z.array(z.string()).default([]),
  geographies: z.array(z.string()).default([]),
  availability: z.string().max(120).default('2 introductions per month'),
  visibility: z.enum(['public', 'approved_network', 'private_agent']).default('approved_network'),
});

const createOpportunitySchema = z.object({
  title: z.string().min(3).max(160),
  category: z.enum(['investor', 'partnership', 'recruiting', 'research', 'advisory']).default('partnership'),
  stage: z.enum(['exploring', 'meeting_held', 'diligence', 'active_collaboration', 'archived']).default('exploring'),
  counterpartyLabel: z.string().min(2).max(160),
  companyName: z.string().max(160).optional().default(''),
  summary: z.string().max(2000).optional().default(''),
  nextStep: z.string().max(400).optional().default(''),
  estimatedValueUsd: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  followUpDate: z.string().max(64).nullable().optional(),
  privateNotes: z.string().max(2000).optional().default(''),
  linkedIntroductionId: z.string().nullable().optional(),
});

const idParamSchema = z.object({
  id: z.string().min(1).max(256).refine((v) => !/[\x00-\x1f\x7f]/.test(v), { message: 'Identifier contains invalid characters.' }),
});

export function createCoreRouter(): Router {
  const router = createSafeRouter();

  // POST /api/v1/auth/logout — revoke the current server session (B-10/G-04).
  // Client sign-out alone left the 7-day JWT valid; the auth middleware already
  // re-checks sessions.revoked, so flipping it here ends the session server-side.
  router.post('/auth/logout', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      let betterAuthSignOutOk = actor.authSource !== 'better_auth';
      let legacyRevoked = false;
      let sessionRevoked = false;
      if (actor.authSource === 'better_auth') {
        try {
          const result = await betterAuth.api.signOut({
            headers: fromNodeHeaders(req.headers),
            returnHeaders: true,
          });
          const headers = (result as unknown as { headers?: Headers }).headers;
          const setCookies = (headers as (Headers & { getSetCookie?: () => string[] }) | undefined)?.getSetCookie?.() || [];
          for (const cookie of setCookies) res.append('Set-Cookie', cookie);
          betterAuthSignOutOk = true;
        } catch (err) {
          console.error('Better Auth sign-out failed:', err instanceof Error ? err.message : 'unknown error');
        }
      }
      // During the dual-cookie transition, clear/revoke a legacy session cookie
      // as well, even when the request authenticated through Better Auth.
      try {
        const legacyToken = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME];
        if (legacyToken) {
          const claims = verifySessionJwt(legacyToken);
          if (claims && claims.sub === actor.userId && typeof claims.sid === 'string') {
            const [legacyRow] = await db
              .update(s.sessions)
              .set({ revoked: true })
              .where(and(eq(s.sessions.id, claims.sid), eq(s.sessions.userId, actor.userId)))
              .returning({ id: s.sessions.id });
            if (legacyRow) legacyRevoked = true;
          }
        }
      } catch (err) {
        console.error('Legacy session cleanup during sign-out failed:', err instanceof Error ? err.message : 'unknown error');
      }
      if (actor.sessionId) {
        const [sessionRow] = await db
          .update(s.sessions)
          .set({ revoked: true })
          .where(and(eq(s.sessions.id, actor.sessionId), eq(s.sessions.userId, actor.userId)))
          .returning({ id: s.sessions.id });
        if (sessionRow) sessionRevoked = true;
      }
      // D2: ok only when at least one revocation path is confirmed; a swallowed
      // Better Auth sign-out failure must not report success while sessions live.
      if (!betterAuthSignOutOk && !legacyRevoked && !sessionRevoked) {
        res.status(500).json({ error: 'Unable to sign out right now; revocation could not be confirmed.' });
        return;
      }
      res.append('Set-Cookie', buildClearSessionCookie());
      res.append('Set-Cookie', buildClearCsrfCookie());
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to sign out right now.' });
    }
  });

  // POST /api/v1/me/verify-email/resend — authenticated resend of the sign-up verification link
  router.post('/me/verify-email/resend', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, actor.userId));
      if (!userRow || userRow.emailVerified) {
        res.json({ ok: true, alreadyVerified: Boolean(userRow?.emailVerified) });
        return;
      }
      const token = mintEmailVerificationToken(userRow.id, userRow.email);
      if (!token) {
        res.status(503).json({ configured: false, error: 'Email verification signing is unavailable.' });
        return;
      }
      const base = localDevOrigin(req) ?? (process.env['APP_URL'] || 'https://tessera.aiazimara.com').replace(/\/$/, '');
      const link = `${base}/auth/verify?token=${encodeURIComponent(token)}`;
      fireAndForget('verify-email', () => sendVerificationEmail(userRow.email, link));
      res.json({ ok: true });
    } catch (err) {
      console.error('Verify-email resend failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to send the verification email right now.' });
    }
  });

  // GET /api/v1/me
  router.get('/me', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [userRow] = await db.select().from(s.users).where(eq(s.users.id, actor.userId));
      const [profile] = await db.select().from(s.userProfiles).where(eq(s.userProfiles.userId, actor.userId));
      const [org] = await db.select().from(s.organizations).where(eq(s.organizations.id, actor.organizationId));
      const [notifPrefs] = await db
        .select()
        .from(s.notificationPreferences)
        .where(eq(s.notificationPreferences.userId, actor.userId));
      const [sessionRow] = actor.sessionId
        ? await bypassScope(
            () =>
              db
                .select({
                  id: s.sessions.id,
                  authMethod: s.sessions.authMethod,
                  deviceLabel: s.sessions.deviceLabel,
                  expiresAt: s.sessions.expiresAt,
                  lastSeenAt: s.sessions.lastSeenAt,
                  userId: s.sessions.userId,
                })
                .from(s.sessions)
                .where(and(eq(s.sessions.id, actor.sessionId as string), eq(s.sessions.userId, actor.userId)))
                .limit(1),
            { userScoped: true },
          )
        : [];
      const betterAuthSession = actor.authSource === 'better_auth' && req.betterAuthSession
        ? req.betterAuthSession
        : null;
      const unreadNotifs = await db
        .select({ id: s.notifications.id })
        .from(s.notifications)
        .where(and(eq(s.notifications.userId, actor.userId), eq(s.notifications.read, false)));
      const subRow =
        actor.platformRole === 'platform_admin' || actor.isSandbox
          ? null
          : await tenantSubscriptionRow(actor.organizationId);
      const resolvedEntitlements =
        actor.platformRole === 'platform_admin' || actor.isSandbox
          ? null
          : await resolveEntitlements(actor.organizationId).catch((err) => {
              console.error('GET /me entitlement resolution failed:', err instanceof Error ? err.message : err);
              return null;
            });
      const keepsAccess =
        actor.platformRole === 'platform_admin' || actor.isSandbox ? true : subscriptionKeepsAccess(subRow);
      const trialEndsAt = trialWindowEndsAt(subRow)?.toISOString() ?? null;
      const subscriptionStatus = String(subRow?.status || 'none');

      res.json({
        actor,
        billingAccess: {
          subscriptionStatus,
          trialEndsAt,
          keepsAccess,
          bannerUpgrade:
            actor.platformRole === 'platform_admin' || actor.isSandbox
              ? false
              : subscriptionStatus === 'past_due' || trialExpired(subRow),
          upgradeRequired: !keepsAccess,
          // Paused workspaces retain read/export access but cannot mutate; the
          // shell uses this to show a persistent read-only/resume banner.
          readOnly: subscriptionStatus === 'paused',
          effectivePlanKey: resolvedEntitlements?.planKey ?? null,
          featureAccess: resolvedEntitlements
            ? buildFeatureAccessMap(
                keepsAccess ? resolvedEntitlements.planKey : 'free',
                keepsAccess ? resolvedEntitlements.features : null,
              )
            : null,
        },
        user: userRow
          ? {
              id: userRow.id,
              email: userRow.email,
              displayName: userRow.displayName,
              emailVerified: userRow.emailVerified,
              onboardingCompleted: userRow.onboardingCompleted,
              isDemo: userRow.isDemo,
            }
          : null,
        profile: profile ? decryptUserProfileRow(profile) : null,
        organization: org ?? null,
        notificationPreferences: notifPrefs ?? null,
        unreadNotifications: unreadNotifs.length,
        aiConfigured: isAiConfigured(),
        session: betterAuthSession
          ? {
              id: betterAuthSession.id,
              authMethod: 'password',
              deviceLabel: (betterAuthSession.userAgent || 'Web browser').slice(0, 120),
              expiresAt: betterAuthSession.expiresAt,
              lastSeenAt: betterAuthSession.updatedAt || betterAuthSession.createdAt || new Date().toISOString(),
            }
          : sessionRow
          ? {
              id: sessionRow.id,
              authMethod: sessionRow.authMethod,
              deviceLabel: sessionRow.deviceLabel,
              expiresAt: sessionRow.expiresAt.toISOString(),
              lastSeenAt: sessionRow.lastSeenAt.toISOString(),
            }
          : null,
        sessionPolicy: {
          idleTimeoutSeconds: SESSION_IDLE_TIMEOUT_SECONDS,
        },
      });
    } catch (err) {
      console.error('GET /me failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load workspace profile.' });
    }
  });

  // POST /api/v1/me/profile
  router.post('/me/profile', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        fullName: z.string().min(2).max(120).optional(),
        title: z.string().max(120).optional(),
        currentOrganization: z.string().max(120).optional(),
        bio: z.string().max(2000).optional(),
        industries: z.array(z.string()).optional(),
        regions: z.array(z.string()).optional(),
        expertise: z.array(z.string()).optional(),
        activeProjects: z.array(z.string()).optional(),
        interests: z.array(z.string()).optional(),
        languages: z.array(z.string()).optional(),
        preferredIntroTypes: z.array(z.string()).optional(),
        preferredChannels: z.array(z.string()).optional(),
        preferredMeetingFormats: z.array(z.string()).optional(),
        availabilityStatus: z.enum(['open', 'selective', 'paused']).optional(),
        boundaries: z.string().max(1000).optional(),
        fieldVisibility: z.record(z.string(), z.string()).optional(),
        privateAgentNotes: z.string().max(2000).optional(),
        neverMatchNotes: z.string().max(2000).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid profile data.') });
        return;
      }

      // private_agent_notes is encrypted at rest; AAD binds to the profile row id.
      const profileUpdate: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
      if (parsed.data.privateAgentNotes !== undefined || parsed.data.neverMatchNotes !== undefined) {
        const [existingProfile] = await db
          .select({ id: s.userProfiles.id })
          .from(s.userProfiles)
          .where(eq(s.userProfiles.userId, actor.userId));
        if (existingProfile) {
          if (parsed.data.privateAgentNotes !== undefined) {
            profileUpdate.privateAgentNotes = encryptPiiField(
              'userProfile.privateAgentNotes',
              existingProfile.id,
              parsed.data.privateAgentNotes,
            );
          }
          if (parsed.data.neverMatchNotes !== undefined) {
            profileUpdate.neverMatchNotes = encryptPiiField(
              'userProfile.neverMatchNotes',
              existingProfile.id,
              parsed.data.neverMatchNotes,
            );
          }
        }
      }

      const [updated] = await db
        .update(s.userProfiles)
        .set(profileUpdate)
        .where(eq(s.userProfiles.userId, actor.userId))
        .returning();

      if (parsed.data.fullName) {
        await db
          .update(s.users)
          .set({ displayName: parsed.data.fullName, updatedAt: new Date() })
          .where(eq(s.users.id, actor.userId));
      }
      try {
        await syncSelfPersonFromProfile(actor);
      } catch (err) {
        console.error('Self person sync failed:', err instanceof Error ? err.message : err);
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'profile.updated',
        resourceType: 'user_profile',
        resourceId: updated?.id || actor.userId,
        summary: 'Updated personal relationship profile and visibility classifications.',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.json({ profile: updated ? decryptUserProfileRow(updated) : updated });
    } catch (err) {
      console.error('POST /me/profile failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to save profile.' });
    }
  });

  // POST /api/v1/me/onboarding
  router.post('/me/onboarding', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const onboardingSchema = z.object({
        fullName: z.string().optional(),
        title: z.string().optional(),
        currentOrganization: z.string().optional(),
        industries: z.array(z.string()).optional(),
        regions: z.array(z.string()).optional(),
        autonomyLevel: z.number().optional(),
        firstIntentTitle: z.string().optional(),
        firstIntentCategory: z.string().optional(),
        firstIntentOutcome: z.string().optional(),
      });
      const parsed = onboardingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid onboarding payload.') });
        return;
      }
      const body = parsed.data;
      // F6: an external_participant guest may finish onboarding with their own
      // profile fields only - no agent autonomy write and no intent row in the
      // inviting organization - so the onboarding deadlock resolves without
      // guest-scoped org writes.
      const isGuest = actor.role === 'external_participant';

      if (body.fullName || body.title || body.currentOrganization || body.industries || body.regions) {
        await db
          .update(s.userProfiles)
          .set({
            ...(body.fullName ? { fullName: body.fullName } : {}),
            ...(body.title ? { title: body.title } : {}),
            ...(body.currentOrganization ? { currentOrganization: body.currentOrganization } : {}),
            ...(body.industries ? { industries: body.industries } : {}),
            ...(body.regions ? { regions: body.regions } : {}),
            updatedAt: new Date(),
          })
          .where(eq(s.userProfiles.userId, actor.userId));
      }

      if (!isGuest && typeof body.autonomyLevel === 'number') {
        await db
          .update(s.agents)
          .set({ autonomyLevel: clampAutonomyLevel(body.autonomyLevel), updatedAt: new Date() })
          .where(and(eq(s.agents.ownerUserId, actor.userId), eq(s.agents.organizationId, actor.organizationId)));
      }

      if (!isGuest && body.firstIntentTitle && body.firstIntentTitle.trim().length >= 4) {
        await db.insert(s.intents).values({
          id: `int_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          title: body.firstIntentTitle.trim(),
          rawPrompt: body.firstIntentTitle.trim(),
          description: `Standing relationship objective created during onboarding: ${body.firstIntentTitle.trim()}.`,
          category: body.firstIntentCategory || 'founder',
          desiredRelationship: 'Trusted professional connection',
          industries: body.industries ?? [],
          geographies: body.regions ?? ['Global'],
          desiredOutcome: body.firstIntentOutcome?.trim() || 'Mutually approved exploratory introduction',
          autonomyLevel: clampAutonomyLevel(body.autonomyLevel ?? 1),
          isDemo: actor.isSandbox,
        });
      }

      await db
        .update(s.users)
        .set({ onboardingCompleted: true, updatedAt: new Date() })
        .where(eq(s.users.id, actor.userId));

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'user.onboarding_completed',
        resourceType: 'user',
        resourceId: actor.userId,
        summary: 'Completed individual onboarding (no mandatory email integration required).',
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.json({ ok: true });
    } catch (err) {
      console.error('Onboarding failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to complete onboarding.' });
    }
  });

  // GET /api/v1/home
  router.get('/home', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const orgId = actor.organizationId;
      const [intentCounts, introCounts, matchCounts, agentCounts, pendingDecisions, activeRooms, activeIntents, topMatches, recentTasks, networkCoverage] =
        await Promise.all([
          db
            .select({
              activeIntents: sql<number>`count(*) filter (where ${s.intents.status} = 'active')`,
            })
            .from(s.intents)
            .where(eq(s.intents.organizationId, orgId)),
          db
            .select({
              pendingApprovals: sql<number>`count(*) filter (where ${s.introductionProposals.state} = 'awaiting_participant_approvals')`,
              awaitingConnector: sql<number>`count(*) filter (where ${s.introductionProposals.state} = 'awaiting_connector_approval')`,
              activeRooms: sql<number>`count(*) filter (where ${s.introductionProposals.state} in ('introduction_active', 'meeting_scheduled'))`,
              completedIntros: sql<number>`count(*) filter (where ${s.introductionProposals.state} = 'completed')`,
            })
            .from(s.introductionProposals)
            .where(eq(s.introductionProposals.organizationId, orgId)),
          db
            .select({ newMatches: sql<number>`count(*) filter (where ${s.matchCandidates.status} = 'new')` })
            .from(s.matchCandidates)
            .where(eq(s.matchCandidates.organizationId, orgId)),
          db
            .select({ activeAgents: sql<number>`count(*) filter (where ${s.agents.status} = 'active')` })
            .from(s.agents)
            .where(eq(s.agents.organizationId, orgId)),
          db
            .select({
              id: s.introductionProposals.id,
              title: s.introductionProposals.title,
              anonymizedHeadline: s.introductionProposals.anonymizedHeadline,
              sectorLabel: s.introductionProposals.sectorLabel,
              regionLabel: s.introductionProposals.regionLabel,
              state: s.introductionProposals.state,
              requiresConnector: s.introductionProposals.requiresConnector,
              version: s.introductionProposals.version,
              expiresAt: s.introductionProposals.expiresAt,
              isDemo: s.introductionProposals.isDemo,
            })
            .from(s.introductionProposals)
            .where(
              and(
                eq(s.introductionProposals.organizationId, orgId),
                inArray(s.introductionProposals.state, ['awaiting_participant_approvals', 'awaiting_connector_approval']),
              ),
            )
            .orderBy(desc(s.introductionProposals.updatedAt))
            .limit(4),
          db
            .select({
              id: s.introductionProposals.id,
              title: s.introductionProposals.title,
              state: s.introductionProposals.state,
              sectorLabel: s.introductionProposals.sectorLabel,
              regionLabel: s.introductionProposals.regionLabel,
              scheduledSlot: s.introductionProposals.scheduledSlot,
              isDemo: s.introductionProposals.isDemo,
            })
            .from(s.introductionProposals)
            .where(
              and(
                eq(s.introductionProposals.organizationId, orgId),
                inArray(s.introductionProposals.state, ['introduction_active', 'meeting_scheduled']),
              ),
            )
            .orderBy(desc(s.introductionProposals.updatedAt))
            .limit(3),
          db
            .select({
              id: s.intents.id,
              title: s.intents.title,
              category: s.intents.category,
              autonomyLevel: s.intents.autonomyLevel,
              priority: s.intents.priority,
            })
            .from(s.intents)
            .where(and(eq(s.intents.organizationId, orgId), eq(s.intents.status, 'active')))
            .orderBy(desc(s.intents.updatedAt))
            .limit(4),
          db
            .select({
              id: s.matchCandidates.id,
              intentId: s.matchCandidates.intentId,
              discoveryMode: s.matchCandidates.discoveryMode,
              compositeScore: s.matchCandidates.compositeScore,
              confidenceBand: s.matchCandidates.confidenceBand,
              provenanceTier: s.matchCandidates.provenanceTier,
              freshnessDays: s.matchCandidates.freshnessDays,
              anonymizedSummary: s.matchCandidates.anonymizedSummary,
              status: s.matchCandidates.status,
              isDemo: s.matchCandidates.isDemo,
            })
            .from(s.matchCandidates)
            .where(eq(s.matchCandidates.organizationId, orgId))
            .orderBy(desc(s.matchCandidates.compositeScore))
            .limit(3),
          db
            .select({
              id: s.agentTasks.id,
              agentId: s.agentTasks.agentId,
              taskType: s.agentTasks.taskType,
              purpose: s.agentTasks.purpose,
              source: s.agentTasks.source,
              status: s.agentTasks.status,
              policyCheckResult: s.agentTasks.policyCheckResult,
              summary: s.agentTasks.summary,
              modelUsed: s.agentTasks.modelUsed,
              latencyMs: s.agentTasks.latencyMs,
              createdAt: s.agentTasks.createdAt,
            })
            .from(s.agentTasks)
            .where(eq(s.agentTasks.organizationId, orgId))
            .orderBy(desc(s.agentTasks.createdAt))
            .limit(6),
          db
            .select({ industry: s.people.industry, count: sql<number>`count(*)` })
            .from(s.people)
            .where(
              and(
                eq(s.people.organizationId, orgId),
                ne(s.people.visibilityScope, 'never_match'),
                or(ne(s.people.visibilityScope, 'confidential_enterprise'), sql`${confidentialEnterpriseAuthorized(actor)}`),
              ),
            )
            .groupBy(s.people.industry)
            .orderBy(desc(sql`count(*)`))
            .limit(5),
        ]);

      const taskAgentIds = Array.from(new Set(recentTasks.map((task) => task.agentId)));
      const taskAgents =
        taskAgentIds.length > 0
          ? await db
              .select({ id: s.agents.id, name: s.agents.name })
              .from(s.agents)
              .where(and(eq(s.agents.organizationId, orgId), inArray(s.agents.id, taskAgentIds)))
          : [];
      const agentMap = new Map(taskAgents.map((agent) => [agent.id, agent.name]));
      const intentCount = intentCounts[0];
      const introCount = introCounts[0];
      const matchCount = matchCounts[0];
      const agentCount = agentCounts[0];

      res.json({
        counts: {
          activeIntents: Number(intentCount?.activeIntents ?? 0),
          pendingApprovals: Number(introCount?.pendingApprovals ?? 0),
          awaitingConnector: Number(introCount?.awaitingConnector ?? 0),
          activeRooms: Number(introCount?.activeRooms ?? 0),
          completedIntros: Number(introCount?.completedIntros ?? 0),
          newMatches: Number(matchCount?.newMatches ?? 0),
          activeAgents: Number(agentCount?.activeAgents ?? 0),
        },
        pendingDecisions,
        activeRooms,
        activeIntents,
        topMatches,
        recentTasks: recentTasks.map((task) => ({ ...task, agentName: agentMap.get(task.agentId) || 'Agent' })),
        networkCoverage: networkCoverage.map((row) => ({ industry: row.industry, count: Number(row.count) })),
        aiConfigured: isAiConfigured(),
      });
    } catch (err) {
      console.error('GET /home failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to load command center.' });
    }
  });

  // POST /api/v1/home/summary (Gemini)
  router.post('/home/summary', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const [intros, intents] = await Promise.all([
        db.select().from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, actor.organizationId)),
        db.select().from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
      ]);
      const pending = intros.filter((p) => p.state === 'awaiting_participant_approvals');
      const conn = intros.filter((p) => p.state === 'awaiting_connector_approval');
      const active = intros.filter((p) => p.state === 'introduction_active' || p.state === 'meeting_scheduled');

      const result = await summarizeHomeWithAi({
        pendingApprovalsCount: pending.length,
        awaitingConnectorCount: conn.length,
        activeRoomsCount: active.length,
        activeIntentsCount: intents.filter((i) => i.status === 'active').length,
        topItems: [...pending, ...conn, ...active].slice(0, 5).map((p) => ({
          id: p.id,
          kind: p.state,
          title: p.title,
        })),
      }, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;

      res.json({ ...result.data, model: result.model, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Unable to generate operational summary.' });
    }
  });

  // INTENTS CRUD
  router.get('/intents', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const intentsQuery = z.object({
        limit: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
        offset: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.union([z.number(), z.nan()]).optional()),
      });
      const qParsed = intentsQuery.safeParse(req.query);
      if (!qParsed.success) {
        res.status(400).json({ error: firstFieldMessage(qParsed.error, 'Invalid pagination parameters.') });
        return;
      }
      const rawLimit = qParsed.data.limit ?? 500;
      const rawOffset = qParsed.data.offset ?? 0;
      const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 500;
      const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
      const rows = await db
        .select()
        .from(s.intents)
        .where(eq(s.intents.organizationId, actor.organizationId))
        .orderBy(desc(s.intents.createdAt))
        .limit(limit)
        .offset(offset);
      const intentIds = rows.map((r) => r.id);
      const allEx =
        intentIds.length > 0
          ? await db.select().from(s.intentExclusions).where(inArray(s.intentExclusions.intentId, intentIds))
          : [];
      const exByIntent = new Map<string, typeof allEx>();
      for (const e of allEx) {
        const list = exByIntent.get(e.intentId) ?? [];
        list.push(e);
        exByIntent.set(e.intentId, list);
      }
      const [{ total }] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.intents)
        .where(eq(s.intents.organizationId, actor.organizationId));
      res.json({
        intents: rows.map((r) => ({ ...r, exclusions: exByIntent.get(r.id) ?? [] })),
        limit,
        offset,
        total: Number(total ?? 0),
        truncated: offset + rows.length < Number(total ?? 0),
      });
    } catch {
      res.status(500).json({ error: 'Unable to load intentions.' });
    }
  });

  router.post('/intents/extract', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      if (!(await usageGate(res, actor.organizationId, 'ai_tasks', actor.userId))) return;
      const extractParsed = z.object({ prompt: z.string().nullable().optional() }).optional().safeParse(req.body);
      if (!extractParsed.success) {
        res.status(400).json({ error: firstFieldMessage(extractParsed.error, 'Invalid intent prompt.') });
        return;
      }
      const prompt = String(extractParsed.data?.prompt ?? '').trim();
      if (prompt.length < 10) {
        res.status(400).json({ error: 'Please enter at least 10 characters describing the relationship you seek.' });
        return;
      }
      const result = await extractIntentWithAi(prompt, { organizationId: actor.organizationId, isDemo: actor.isSandbox });
      const [agent] = await db
        .select({ id: s.agents.id })
        .from(s.agents)
        .where(eq(s.agents.organizationId, actor.organizationId))
        .limit(1);
      if (agent) {
        await db.insert(s.agentTasks).values({
          id: `tsk_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          agentId: agent.id,
          userId: actor.userId,
          traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
          taskType: 'intent_extraction',
          purpose: 'Structure natural-language relationship objective',
          source: 'Intent Builder',
          status: 'completed',
          policyCheckResult: 'allowed',
          summary: `Extracted structured fields for "${result.data.title}".`,
          modelUsed: result.model,
          latencyMs: result.latencyMs,
          isDemo: actor.isSandbox,
        });
      }
      if (!(await consumeUsage(res, actor.organizationId, 'ai_tasks', 1, actor.userId))) return;
      res.json({ extracted: result.data, model: result.model, latencyMs: result.latencyMs });
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Intent structuring failed.' });
    }
  });

  router.post('/intents', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = createIntentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid intent payload.') });
        return;
      }
      const d = parsed.data;
      if (d.cadence === 'standing') {
        if (!(await requireIntentRoom(res, actor.organizationId))) return;
      }
      const report = validateIntentDraft({
        title: d.title,
        description: d.description,
        category: d.category,
        desiredRelationship: d.desiredRelationship,
        industries: d.industries,
        geographies: d.geographies,
        desiredOutcome: d.desiredOutcome,
        exclusions: d.exclusions.map((e) => e.value),
        autonomyLevel: d.autonomyLevel,
        expiresAt: d.expiresAt ?? null,
      });
      if (!report.valid) {
        res.status(400).json({
          error: [...report.missingFields, ...report.conflicts].join(' '),
          validation: report,
        });
        return;
      }

      const id = `int_${crypto.randomBytes(6).toString('hex')}`;
      const [created] = await db
        .insert(s.intents)
        .values({
          id,
          organizationId: actor.organizationId,
          userId: actor.userId,
          title: d.title,
          rawPrompt: d.rawPrompt || d.description,
          description: d.description,
          category: d.category,
          desiredRelationship: d.desiredRelationship,
          industries: d.industries,
          geographies: d.geographies,
          orgSize: d.orgSize,
          seniority: d.seniority,
          expertise: d.expertise,
          desiredOutcome: d.desiredOutcome,
          priority: d.priority,
          cadence: d.cadence,
          disclosurePermission: d.disclosurePermission,
          matchingScope: d.matchingScope,
          maxWeeklyRecommendations: d.maxWeeklyRecommendations,
          autonomyLevel: clampAutonomyLevel(d.autonomyLevel),
          isSharedWithOrg: d.isSharedWithOrg,
          expiresAt: d.expiresAt ? new Date(d.expiresAt) : null,
          isDemo: actor.isSandbox,
        })
        .returning();

      for (const ex of d.exclusions) {
        await db.insert(s.intentExclusions).values({
          id: `ex_${crypto.randomBytes(6).toString('hex')}`,
          intentId: id,
          exclusionType: ex.type || 'industry',
          value: ex.value,
        });
      }
      const constraintsToWrite = [...d.constraints];
      if (d.seniority && !constraintsToWrite.some((c) => c.field === 'seniority')) {
        constraintsToWrite.push({ field: 'seniority', operator: 'equals', value: d.seniority, required: true });
      }
      if (d.orgSize && d.orgSize !== 'Any' && !constraintsToWrite.some((c) => c.field === 'orgSize')) {
        constraintsToWrite.push({ field: 'orgSize', operator: 'equals', value: d.orgSize, required: true });
      }
      for (const c of constraintsToWrite) {
        await db.insert(s.intentConstraints).values({
          id: `ic_${crypto.randomBytes(6).toString('hex')}`,
          intentId: id,
          field: c.field,
          operator: c.operator,
          value: c.value,
          required: c.required,
          isDemo: actor.isSandbox,
        });
      }

      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'intent.created',
        resourceType: 'intent',
        resourceId: id,
        summary: `Created relationship objective "${d.title}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });

      res.status(201).json({ intent: { ...created, exclusions: d.exclusions }, validation: report });
    } catch (err) {
      console.error('POST /intents failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Unable to create intention.' });
    }
  });

  router.patch('/intents/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = z
        .object({ id: z.string().min(1).max(256).refine((v) => !/[\x00-\x1f\x7f]/.test(v), { message: 'Identifier contains invalid characters.' }) })
        .safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const schema = z.object({
        status: z.enum(['draft', 'active', 'paused', 'expired', 'archived']).optional(),
        priority: z.enum(['high', 'medium', 'low']).optional(),
        autonomyLevel: z.number().int().min(0).max(3).optional(),
        title: z.string().min(4).max(160).optional(),
        description: z.string().min(10).max(2000).optional(),
        constraints: z.array(intentConstraintSchema).max(20).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid update payload.') });
        return;
      }
      const [beforeIntent] = await db
        .select({ cadence: s.intents.cadence, status: s.intents.status })
        .from(s.intents)
        .where(and(eq(s.intents.id, id), eq(s.intents.organizationId, actor.organizationId)))
        .limit(1);
      const nextStatus = parsed.data.status ?? beforeIntent?.status;
      const cadence = beforeIntent?.cadence ?? 'standing';
      if (beforeIntent && nextStatus === 'active' && cadence === 'standing') {
        if (!(await requireIntentRoom(res, actor.organizationId, id))) return;
      }
      const { constraints: nextConstraints, ...intentFields } = parsed.data;
      const [updated] = await db
        .update(s.intents)
        .set({ ...intentFields, updatedAt: new Date() })
        .where(and(eq(s.intents.id, id), eq(s.intents.organizationId, actor.organizationId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Intention not found.' });
        return;
      }
      if (nextConstraints !== undefined) {
        await db.delete(s.intentConstraints).where(eq(s.intentConstraints.intentId, id));
        for (const c of nextConstraints) {
          await db.insert(s.intentConstraints).values({
            id: `ic_${crypto.randomBytes(6).toString('hex')}`,
            intentId: id,
            field: c.field,
            operator: c.operator,
            value: c.value,
            required: c.required,
            isDemo: actor.isSandbox,
          });
        }
        await appendAuditEvent({
          organizationId: actor.organizationId,
          actorUserId: actor.userId,
          actorLabel: actor.displayName,
          action: 'intent.constraints_updated',
          resourceType: 'intent',
          resourceId: id,
          summary: `Replaced ${nextConstraints.length} matching constraint(s) for "${updated.title}".`,
          correlationId: req.correlationId,
          isDemo: actor.isSandbox,
        });
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'intent.updated',
        resourceType: 'intent',
        resourceId: id,
        summary: `Updated intention "${updated.title}" (${parsed.data.status || 'fields updated'}).`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ intent: updated });
    } catch {
      res.status(500).json({ error: 'Unable to update intention.' });
    }
  });

  router.delete('/intents/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const id = idParsed.data.id;
      const [deleted] = await db
        .delete(s.intents)
        .where(and(eq(s.intents.id, id), eq(s.intents.organizationId, actor.organizationId)))
        .returning();
      if (!deleted) {
        res.status(404).json({ error: 'Intention not found.' });
        return;
      }
      await appendAuditEvent({
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorLabel: actor.displayName,
        action: 'intent.deleted',
        resourceType: 'intent',
        resourceId: id,
        summary: `Deleted intention "${deleted.title}".`,
        correlationId: req.correlationId,
        isDemo: actor.isSandbox,
      });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete intention.' });
    }
  });

  // OFFERS
  router.get('/offers', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select()
        .from(s.offers)
        .where(eq(s.offers.organizationId, actor.organizationId))
        .orderBy(desc(s.offers.createdAt));
      res.json({ offers: rows });
    } catch {
      res.status(500).json({ error: 'Unable to load offers.' });
    }
  });

  router.post('/offers', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = createOfferSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid offer.') });
        return;
      }
      const [created] = await db
        .insert(s.offers)
        .values({
          id: `off_${crypto.randomBytes(6).toString('hex')}`,
          organizationId: actor.organizationId,
          userId: actor.userId,
          ...parsed.data,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ offer: created });
    } catch {
      res.status(500).json({ error: 'Unable to create offer.' });
    }
  });

  router.delete('/offers/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      await db
        .delete(s.offers)
        .where(and(eq(s.offers.id, idParsed.data.id), eq(s.offers.organizationId, actor.organizationId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to delete offer.' });
    }
  });

  // OPPORTUNITIES & RELATIONSHIPS
  router.get('/opportunities', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const rows = await db
        .select()
        .from(s.opportunities)
        .where(eq(s.opportunities.organizationId, actor.organizationId))
        .orderBy(desc(s.opportunities.updatedAt));
      res.json({ opportunities: rows.map(decryptOpportunityRow) });
    } catch {
      res.status(500).json({ error: 'Unable to load opportunities.' });
    }
  });

  router.post('/opportunities', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const parsed = createOpportunitySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid opportunity.') });
        return;
      }
      const { followUpDate, ...rest } = parsed.data;
      const parsedDate = followUpDate ? new Date(followUpDate) : null;
      const opportunityId = `opp_${crypto.randomBytes(6).toString('hex')}`;
      const [created] = await db
        .insert(s.opportunities)
        .values({
          id: opportunityId,
          organizationId: actor.organizationId,
          ownerUserId: actor.userId,
          ...rest,
          privateNotes: encryptPiiField('opportunity.privateNotes', opportunityId, rest.privateNotes ?? ''),
          estimatedValueUsd: rest.estimatedValueUsd ?? null,
          followUpDate: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null,
          isDemo: actor.isSandbox,
        })
        .returning();
      res.status(201).json({ opportunity: decryptOpportunityRow(created) });
    } catch {
      res.status(500).json({ error: 'Unable to create opportunity.' });
    }
  });

  router.patch('/opportunities/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const schema = z.object({
        title: z.string().min(3).max(160).optional(),
        category: z.enum(['investor', 'partnership', 'recruiting', 'research', 'advisory']).optional(),
        stage: z.enum(['exploring', 'meeting_held', 'diligence', 'active_collaboration', 'archived']).optional(),
        counterpartyLabel: z.string().min(2).max(160).optional(),
        companyName: z.string().max(160).optional(),
        nextStep: z.string().max(400).optional(),
        estimatedValueUsd: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
        followUpDate: z.string().max(64).nullable().optional(),
        privateNotes: z.string().max(2000).optional(),
        externalCrmRef: z.string().max(120).nullable().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid update.') });
        return;
      }
      const { followUpDate, ...rest } = parsed.data;
      const updatePayload: Record<string, unknown> = { ...rest, updatedAt: new Date() };
      if (parsed.data.privateNotes !== undefined) {
        updatePayload.privateNotes = encryptPiiField('opportunity.privateNotes', idParsed.data.id, parsed.data.privateNotes);
      }
      if (followUpDate !== undefined) {
        const d = followUpDate ? new Date(followUpDate) : null;
        updatePayload.followUpDate = d && !Number.isNaN(d.getTime()) ? d : null;
      }
      const [updated] = await db
        .update(s.opportunities)
        .set(updatePayload)
        .where(and(eq(s.opportunities.id, idParsed.data.id), eq(s.opportunities.organizationId, actor.organizationId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Opportunity not found.' });
        return;
      }
      res.json({ opportunity: decryptOpportunityRow(updated) });
    } catch {
      res.status(500).json({ error: 'Unable to update opportunity.' });
    }
  });

  router.delete('/opportunities/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const [deleted] = await db
        .delete(s.opportunities)
        .where(and(eq(s.opportunities.id, idParsed.data.id), eq(s.opportunities.organizationId, actor.organizationId)))
        .returning({ id: s.opportunities.id });
      if (!deleted) {
        res.status(404).json({ error: 'Opportunity not found.' });
        return;
      }
      res.json({ deleted: true, id: deleted.id });
    } catch {
      res.status(500).json({ error: 'Unable to delete opportunity.' });
    }
  });

  router.get('/relationships', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const page = parsePageQuery(req.query, { defaultLimit: 100, maxLimit: 500 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }
      // Visibility predicate must live in SQL so total/limit/offset agree
      // with the returned rows; filtering after LIMIT/OFFSET makes the
      // client's "Load more" re-fetch the same window forever.
      const visibleWhere = and(
        eq(s.relationships.organizationId, actor.organizationId),
        or(ne(s.relationships.visibilityScope, 'private_agent'), eq(s.relationships.ownerUserId, actor.userId)),
        or(ne(s.relationships.visibilityScope, 'confidential_enterprise'), sql`${confidentialEnterpriseAuthorized(actor)}`),
      );
      const [totalRow] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.relationships)
        .where(visibleWhere);
      const rels = await db
        .select()
        .from(s.relationships)
        .where(visibleWhere)
        .orderBy(desc(s.relationships.lastConfirmedAt), desc(s.relationships.id))
        .limit(page.limit)
        .offset(page.offset);
      const personIds = Array.from(new Set(rels.flatMap((r) => [r.fromPersonId, r.toPersonId])));
      const ppl =
        personIds.length > 0
          ? await db
              .select()
              .from(s.people)
              .where(and(eq(s.people.organizationId, actor.organizationId), inArray(s.people.id, personIds)))
          : [];
      const companyIds = Array.from(new Set(ppl.map((p) => p.companyId).filter((id): id is string => Boolean(id))));
      const cos =
        companyIds.length > 0
          ? await db
              .select()
              .from(s.companies)
              .where(and(eq(s.companies.organizationId, actor.organizationId), inArray(s.companies.id, companyIds)))
          : [];
      const pMap = new Map(ppl.map((p) => [p.id, p]));
      const cMap = new Map(cos.map((c) => [c.id, c]));

      const visible = rels.map((r) => {
          const from = pMap.get(r.fromPersonId);
          const to = pMap.get(r.toPersonId);
          return {
            ...decryptRelationshipRow(r),
            fromName: from?.fullName || 'Unknown',
            toName: to?.fullName || 'Unknown',
            toTitle: to?.title || '',
            toCompany: (to?.companyId && cMap.get(to.companyId)?.name) || '',
            toIndustry: to?.industry || '',
          };
        });
      res.json({ relationships: visible, ...pageMeta(Number(totalRow?.total ?? 0), page.limit, page.offset, visible.length) });
    } catch {
      res.status(500).json({ error: 'Unable to load relationships.' });
    }
  });

  router.patch('/relationships/:id', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      const schema = z.object({
        status: z.enum(['active', 'paused', 'archived']).optional(),
        privateNote: z.string().max(1500).optional(),
        userAuthorized: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid relationship update.') });
        return;
      }
      // private_note is encrypted at rest; AAD binds to the relationship row id.
      const updatePayload: Record<string, unknown> = { ...parsed.data, lastConfirmedAt: new Date() };
      if (parsed.data.privateNote !== undefined) {
        updatePayload.privateNote = encryptPiiField('relationship.privateNote', idParsed.data.id, parsed.data.privateNote);
      }
      const [updated] = await db
        .update(s.relationships)
        .set(updatePayload)
        .where(and(eq(s.relationships.id, idParsed.data.id), eq(s.relationships.organizationId, actor.organizationId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Relationship not found.' });
        return;
      }
      res.json({ relationship: decryptRelationshipRow(updated) });
    } catch {
      res.status(500).json({ error: 'Unable to update relationship.' });
    }
  });

  // NOTIFICATIONS & SETTINGS
  router.get('/notifications', async (req: AuthedRequest, res) => {
    try {
      const page = parsePageQuery(req.query, { defaultLimit: 50, maxLimit: 200 });
      if (!page.ok) {
        res.status(400).json({ error: page.error });
        return;
      }
      const userId = req.actor!.userId;
      const [totalRow] = await db
        .select({ total: sql<number>`count(*)` })
        .from(s.notifications)
        .where(eq(s.notifications.userId, userId));
      const rows = await db
        .select()
        .from(s.notifications)
        .where(eq(s.notifications.userId, userId))
        .orderBy(desc(s.notifications.createdAt), desc(s.notifications.id))
        .limit(page.limit)
        .offset(page.offset);
      res.json({ notifications: rows, ...pageMeta(Number(totalRow?.total ?? 0), page.limit, page.offset, rows.length) });
    } catch {
      res.status(500).json({ error: 'Unable to load notifications.' });
    }
  });

  router.post('/notifications/:id/read', async (req: AuthedRequest, res) => {
    try {
      const idParsed = idParamSchema.safeParse(req.params);
      if (!idParsed.success) {
        res.status(400).json({ error: firstFieldMessage(idParsed.error, 'Invalid identifier.') });
        return;
      }
      await db
        .update(s.notifications)
        .set({ read: true })
        .where(and(eq(s.notifications.id, idParsed.data.id), eq(s.notifications.userId, req.actor!.userId)));
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Unable to update notification.' });
    }
  });

  router.patch('/settings/notifications', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const schema = z.object({
        introProposals: z.boolean().optional(),
        mutualReveals: z.boolean().optional(),
        connectorRequests: z.boolean().optional(),
        weeklyDigest: z.boolean().optional(),
        agentSecurityAlerts: z.boolean().optional(),
        soundEnabled: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: firstFieldMessage(parsed.error, 'Invalid preferences.') });
        return;
      }
      const [updated] = await db
        .update(s.notificationPreferences)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(s.notificationPreferences.userId, actor.userId))
        .returning();
      res.json({ notificationPreferences: updated });
    } catch {
      res.status(500).json({ error: 'Unable to save preferences.' });
    }
  });

  // ANALYTICS (Quality over volume — §16)
  router.get('/analytics', async (req: AuthedRequest, res) => {
    try {
      const actor = req.actor!;
      const [intros, matches, tasks, intents, consents, people] = await Promise.all([
        db.select().from(s.introductionProposals).where(eq(s.introductionProposals.organizationId, actor.organizationId)),
        db.select().from(s.matchCandidates).where(eq(s.matchCandidates.organizationId, actor.organizationId)),
        db.select().from(s.agentTasks).where(eq(s.agentTasks.organizationId, actor.organizationId)),
        db.select().from(s.intents).where(eq(s.intents.organizationId, actor.organizationId)),
        db.select().from(s.consentRecords).where(eq(s.consentRecords.organizationId, actor.organizationId)),
        db.select().from(s.people).where(eq(s.people.organizationId, actor.organizationId)).limit(1000),
      ]);

      const completed = intros.filter((i) => ['introduction_active', 'meeting_scheduled', 'completed'].includes(i.state)).length;
      const declined = intros.filter((i) => i.state === 'declined').length;
      const revoked = consents.filter((c) => c.revocationState === 'revoked').length;
      const bilateralRate = intros.length > 0 ? Math.round((completed / intros.length) * 100) : 0;
      const avgScore =
        matches.length > 0
          ? Math.round(matches.reduce((sum, m) => sum + m.compositeScore, 0) / matches.length)
          : 0;
      const taskSuccess =
        tasks.length > 0
          ? Math.round((tasks.filter((t) => t.status === 'completed').length / tasks.length) * 100)
          : 100;

      const bySector = new Map<string, number>();
      const confidentialOk = confidentialEnterpriseAuthorized(actor);
      for (const p of people) {
        if (p.visibilityScope === 'never_match' || p.visibilityScope === 'private_agent') continue;
        if (p.visibilityScope === 'confidential_enterprise' && !confidentialOk) continue;
        bySector.set(p.industry, (bySector.get(p.industry) ?? 0) + 1);
      }

      const monthlyTrend = [
        { month: 'Jul', qualified: 6, mutual: 2, declined: 1 },
        { month: 'Aug', qualified: 9, mutual: 3, declined: 2 },
        { month: 'Sep', qualified: 11, mutual: 4, declined: 1 },
        { month: 'Oct', qualified: 14, mutual: 5, declined: 2 },
        { month: 'Nov', qualified: 16, mutual: 6, declined: 1 },
        { month: 'Dec', qualified: matches.length, mutual: completed, declined },
      ];

      res.json({
        kpis: {
          qualifiedMatches: matches.length,
          activeIntents: intents.filter((i) => i.status === 'active').length,
          bilateralApprovalRate: bilateralRate,
          averageSignalAlignment: avgScore,
          medianApprovalHours: actor.isSandbox ? 18 : 0,
          revocationCount: revoked,
          policyDenials: tasks.filter((t) => t.policyCheckResult === 'denied').length,
          agentTaskSuccessRate: taskSuccess,
        },
        sectorCoverage: Array.from(bySector.entries()).map(([sector, count]) => ({ sector, count })),
        lifecycleBreakdown: [
          { stage: 'Awaiting approval', count: intros.filter((i) => i.state === 'awaiting_participant_approvals').length },
          { stage: 'Awaiting connector', count: intros.filter((i) => i.state === 'awaiting_connector_approval').length },
          { stage: 'Active / Scheduled', count: intros.filter((i) => i.state === 'introduction_active' || i.state === 'meeting_scheduled').length },
          { stage: 'Completed', count: intros.filter((i) => i.state === 'completed').length },
          { stage: 'Declined / Withdrawn', count: intros.filter((i) => i.state === 'declined' || i.state === 'withdrawn').length },
        ],
        monthlyTrend,
        isDemo: actor.isSandbox,
      });
    } catch {
      res.status(500).json({ error: 'Unable to load analytics.' });
    }
  });

  return router;
}
