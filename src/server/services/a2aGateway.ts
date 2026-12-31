import { friendlyReason } from '../routes/introductions.ts';
import { firstFieldMessage } from '../zodFriendly.ts';
import crypto from 'node:crypto';
import { Router } from 'express';
import { createSafeRouter } from '../middleware/safeRouter.ts';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  validateExternalUrl,
  assertSafeOutboundUrl,
  safeOutboundFetch,
  signPayload,
  verifySignedPayload,
} from '../../domain/securityGuards.ts';
import { sanitizeUntrustedText } from '../../domain/matchEngine.ts';
import { appendAuditEvent, recordSecurityEvent } from './audit.ts';
import {
  resolveOauthBearer,
  oauthCacheInvalidate,
  type OauthClientConfig,
} from './a2aOauth.ts';

// Shared ephemeral signing secret for the independently mounted local A2A test agent.
const A2A_INTERNAL_SECRET =
  process.env['A2A_TEST_AGENT_SECRET'] || crypto.randomBytes(32).toString('hex');

const a2aTaskSchema = z
  .object({
    taskId: z.string().min(4).max(80),
    purpose: z.string().min(3).max(200),
    sector: z.string().min(2).max(120),
    region: z.string().min(2).max(120),
    requestedScope: z.array(z.string()).max(6),
  })
  .strict();

/**
 * Independently operated local A2A test remote agent ("Helios Research Discovery Agent").
 * Demonstrates signed requests, replay-nonce rejection, schema validation, and
 * zero-memory-leak anonymized responses.
 */
export function createRemoteTestAgentRouter(): Router {
  const router = createSafeRouter();

  router.get('/.well-known/agent.json', (_req, res) => {
    res.json({
      protocol: 'a2a/1.0',
      id: 'helios-research-discovery-agent',
      name: 'Helios Research Discovery Agent',
      operator: 'Helios Research Institute (Independent Local Test Agent)',
      version: '1.0.0',
      authentication: { schemes: ['hmac-sha256-nonce'] },
      capabilities: ['blind_intent_overlap', 'anonymized_descriptor_reply', 'signed_nonce_verification'],
      disallowedScopes: ['private_memory', 'contact_database', 'credentials', 'email_bodies'],
      endpoints: { tasks: '/api/a2a/remote-test-agent/tasks' },
      isDemo: true,
    });
  });

  router.post('/tasks', async (req, res) => {
    const timestamp = String(req.headers['x-a2a-timestamp'] ?? '');
    const nonce = String(req.headers['x-a2a-nonce'] ?? '');
    const signature = String(req.headers['x-a2a-signature'] ?? '');
    // Verify over the exact raw body bytes (the router is mounted with express.raw),
    // never a re-serialization of the parsed JSON.
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body ?? {});

    const verified = verifySignedPayload(A2A_INTERNAL_SECRET, timestamp, nonce, rawBody, signature);
    if (!verified.ok) {
      res.status(401).json({ status: 'rejected', error: friendlyReason(verified.reason) });
      return;
    }

    let inbound: unknown;
    try {
      inbound = JSON.parse(rawBody);
    } catch {
      res.status(400).json({ status: 'rejected', error: 'Invalid A2A task JSON.' });
      return;
    }
    const parsed = a2aTaskSchema.safeParse(inbound);
    if (!parsed.success) {
      res.status(400).json({ status: 'rejected', error: firstFieldMessage(parsed.error, 'Invalid A2A task schema.') });
      return;
    }

    // Check single-use replay nonce (after payload parsing so a transient 400/500
    // never burns the nonce of a legitimate retry)
    try {
      const seen = await db.select().from(s.a2aNonces).where(eq(s.a2aNonces.nonce, nonce));
      if (seen.length > 0) {
        res.status(409).json({
          status: 'rejected',
          code: 'REPLAY_DETECTED',
          error: 'This request repeats an earlier one and was rejected.',
        });
        return;
      }
      await db.insert(s.a2aNonces).values({ nonce, remoteAgentId: 'helios-research-discovery-agent' });
      // Prune nonces older than the 5-minute replay window so the table cannot grow unbounded.
      await db
        .delete(s.a2aNonces)
        .where(sql`${s.a2aNonces.seenAt} < now() - interval '5 minutes'`)
        .catch((e) => console.error('A2A nonce prune failed:', e instanceof Error ? e.message : e));
    } catch (err) {
      // A concurrent duplicate nonce races the SELECT and loses the insert's unique
      // PK: that is a replay detection, not a server error.
      const pgCode = (err as { code?: unknown }).code;
      if (pgCode === '23505') {
        res.status(409).json({
          status: 'rejected',
          code: 'REPLAY_DETECTED',
          error: 'This request repeats an earlier one and was rejected.',
        });
        return;
      }
      console.error('A2A nonce check failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Request verification failed.' });
      return;
    }

    // Reject disallowed overbroad scopes
    const forbidden = parsed.data.requestedScope.filter((sc) =>
      ['private_memory', 'contact_database', 'credentials', 'email_bodies'].includes(sc),
    );
    if (forbidden.length > 0) {
      res.status(403).json({
        status: 'denied',
        error: 'Remote policy forbids the requested scopes.',
      });
      return;
    }

    const sectorLower = parsed.data.sector.toLowerCase();
    const candidates = [
      {
        anonymizedToken: 'helios_cand_tee_01',
        descriptor: 'Senior cryptography fellow researching hardware-attested confidential AI inference',
        sector: 'AI Infrastructure',
        region: 'Western Europe',
        availabilityBand: 'selective',
        provenance: 'a2a_attestation',
        isDemo: true,
      },
      {
        anonymizedToken: 'helios_cand_grid_02',
        descriptor: 'Principal investigator modeling distributed grid-storage dispatch algorithms',
        sector: 'Climate Tech',
        region: 'Nordics',
        availabilityBand: 'open',
        provenance: 'a2a_attestation',
        isDemo: true,
      },
    ].filter(
      (c) =>
        sectorLower === 'all' ||
        c.sector.toLowerCase().includes(sectorLower) ||
        sectorLower.includes(c.sector.toLowerCase().split(' ')[0]),
    );

    res.json({
      protocol: 'a2a/1.0',
      taskId: parsed.data.taskId,
      status: 'completed',
      responder: 'helios-research-discovery-agent',
      disclosureNotice: 'No names, emails, private memories, or contact graphs were transmitted.',
      nonceAccepted: nonce,
      evaluatedAt: new Date().toISOString(),
      overlapsFound: candidates.length,
      candidates,
      isDemo: true,
    });
  });

  return router;
}

export async function dispatchA2ADiscovery(params: {
  organizationId: string;
  userId: string;
  actorLabel: string;
  remoteAgentId: string;
  sector: string;
  region: string;
  purpose: string;
  requestedScope?: string[];
  correlationId?: string;
  isDemo?: boolean;
}) {
  const rows = await db
    .select()
    .from(s.remoteAgents)
    .where(eq(s.remoteAgents.id, params.remoteAgentId));
  const remote = rows[0];
  if (!remote || remote.organizationId !== params.organizationId) {
    return { ok: false, status: 404, error: 'Remote agent not found in your organization registry.' };
  }
  if (remote.trustStatus !== 'trusted') {
    await appendAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.userId,
      actorLabel: params.actorLabel,
      action: 'a2a.request_rejected',
      resourceType: 'remote_agent',
      resourceId: remote.id,
      outcome: 'denied',
      summary: `Blocked outbound A2A task to untrusted remote agent "${remote.name}" (status: ${String(remote.trustStatus).replace(/_/g, ' ')}).`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });
    return { ok: false, status: 403, error: `Remote agent "${remote.name}" is not trusted for live dispatch.` };
  }

  const urlCheck = validateExternalUrl(remote.endpointUrl, {
    allowInternalTestPath: remote.isInternalTestAgent,
  });
  if (!urlCheck.ok) {
    await recordSecurityEvent({
      organizationId: params.organizationId,
      severity: 'high',
      eventType: 'a2a_ssrf_blocked',
      summary: `Blocked A2A endpoint ${remote.endpointUrl}: ${urlCheck.reason}`,
      isDemo: params.isDemo,
    });
    return { ok: false, status: 400, error: urlCheck.reason };
  }
  const safeCheck = await assertSafeOutboundUrl(remote.endpointUrl, {
    allowInternalTestPath: remote.isInternalTestAgent,
  });
  if (!safeCheck.ok) {
    await recordSecurityEvent({
      organizationId: params.organizationId,
      severity: 'high',
      eventType: 'a2a_ssrf_blocked',
      summary: `Blocked A2A endpoint ${remote.endpointUrl}: ${safeCheck.reason}`,
      isDemo: params.isDemo,
    });
    return { ok: false, status: 400, error: safeCheck.reason };
  }

  const useOauth = Boolean(remote.isOAuth);
  if (!remote.isInternalTestAgent && !useOauth) {
    return {
      ok: false,
      status: 501,
      error: `External peer "${remote.name}" requires customer-configured sign-in credentials before live dispatch.`,
    };
  }
  const oauthConfig: OauthClientConfig = {
    clientId: remote.oauthClientId,
    clientSecretStored: remote.oauthClientSecret,
    tokenEndpoint: remote.oauthTokenEndpoint,
    scopes: remote.oauthScopes ?? [],
  };
  // Resource indicator for the client-credentials exchange: the remote agent's
  // registered endpoint origin (null when the URL cannot be parsed).
  let remoteResource: string | null = null;
  try {
    remoteResource = new URL(remote.endpointUrl).origin;
  } catch {
    remoteResource = null;
  }

  let taskId = `a2a_${crypto.randomBytes(6).toString('hex')}`;
  let timestamp = String(Date.now());
  // Single-use nonce always generated server-side; callers cannot pin or replay one.
  let nonce = `n_${crypto.randomBytes(10).toString('hex')}`;
  const payload = {
    taskId,
    purpose: sanitizeUntrustedText(params.purpose, 180),
    sector: sanitizeUntrustedText(params.sector, 100),
    region: sanitizeUntrustedText(params.region, 100),
    requestedScope: params.requestedScope ?? ['sector_only', 'region_only', 'availability_band'],
  };
  let body = JSON.stringify(payload);

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  // OAuth peers get one 401-driven token refresh + retry before failing; the HMAC
  // path keeps its single signed attempt exactly as before.
  const maxAttempts = useOauth ? 2 : 1;
  let attempt = 0;
  let bearerError: { status: number; error: string } | null = null;
  let outcome: { ok: boolean; status: number; data: any } | null = null;
  try {
    while (attempt < maxAttempts) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-A2A-Timestamp': timestamp,
        'X-A2A-Nonce': nonce,
      };
      if (useOauth) {
        const resolved = await resolveOauthBearer({
          organizationId: params.organizationId,
          userId: params.userId,
          actorLabel: params.actorLabel,
          remoteAgentId: remote.id,
          remoteName: remote.name,
          isInternalTestAgent: remote.isInternalTestAgent,
          config: oauthConfig,
          scope: (remote.oauthScopes ?? []).filter(Boolean).join(' ') || null,
          resource: remoteResource,
          agentCardUrl: remote.agentCardUrl,
          correlationId: params.correlationId,
          isDemo: params.isDemo,
          forceRefresh: attempt > 0,
        });
        if (!resolved.ok || !resolved.accessToken) {
          bearerError = { status: resolved.status ?? 502, error: resolved.error ?? 'OAuth bearer unavailable.' };
          break;
        }
        headers['X-A2A-OAuth'] = `Bearer ${resolved.accessToken}`;
      } else {
        headers['X-A2A-Signature'] = signPayload(A2A_INTERNAL_SECRET, timestamp, nonce, body);
      }
      const res = await safeOutboundFetch(remote.endpointUrl, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
        allowInternalTestPath: remote.isInternalTestAgent,
      });
      if (res.status >= 300 && res.status < 400) {
        throw new Error('A2A endpoint redirect is not permitted.');
      }
      const data = await res.json().catch(() => ({}));
      if (useOauth && res.status === 401 && attempt === 0) {
        // Stale or rejected bearer: drop the cached token, re-exchange once, retry.
        oauthCacheInvalidate(params.organizationId, remote.id);
        attempt += 1;
        // Fresh single-use nonce/timestamp AND a fresh taskId/payload for the retry
        // so the peer never sees a replay of the same taskId it may have accepted.
        timestamp = String(Date.now());
        nonce = `n_${crypto.randomBytes(10).toString('hex')}`;
        taskId = `a2a_${crypto.randomBytes(6).toString('hex')}`;
        payload.taskId = taskId;
        body = JSON.stringify(payload);
        continue;
      }
      outcome = { ok: res.ok, status: res.status, data };
      break;
    }
    if (bearerError) {
      await appendAuditEvent({
        organizationId: params.organizationId,
        actorUserId: params.userId,
        actorLabel: params.actorLabel,
        action: 'a2a.oauth_token_failed',
        resourceType: 'remote_agent',
        resourceId: params.remoteAgentId,
        outcome: 'error',
        summary: `OAuth token exchange failed for remote agent "${params.remoteAgentId}" after refresh retry: ${bearerError.error}`,
        correlationId: params.correlationId,
        isDemo: params.isDemo,
      });
      return {
        ok: false,
        status: bearerError.status,
        error: bearerError.error,
        nonce,
        latencyMs: Date.now() - started,
      };
    }
    if (!outcome) {
      return { ok: false, status: 504, error: `A2A request to remote agent "${remote.name}" failed.`, nonce, latencyMs: Date.now() - started };
    }
    const res = outcome;
    const data = res.data;
    const latencyMs = Date.now() - started;

    await appendAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.userId,
      actorLabel: params.actorLabel,
      action: res.ok ? 'a2a.discovery_completed' : 'a2a.request_rejected',
      resourceType: 'remote_agent',
      resourceId: remote.id,
      outcome: res.ok ? 'allowed' : 'denied',
      summary: res.ok
        ? `A2A scoped discovery to ${remote.name} returned ${(data as { overlapsFound?: number }).overlapsFound ?? 0} anonymized overlap(s) (nonce ${nonce}).`
        : `A2A request to ${remote.name} rejected: ${(data as { error?: string }).error ?? 'error'}.`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });

    return { ok: res.ok, status: res.status, nonce, latencyMs, response: data };
  } catch (err) {
    const remoteUnavailable = err instanceof Error && err.name === 'AbortError';
    await appendAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.userId,
      actorLabel: params.actorLabel,
      action: 'a2a.remote_unavailable',
      resourceType: 'remote_agent',
      resourceId: params.remoteAgentId,
      outcome: 'error',
      summary: remoteUnavailable
        ? `Remote agent "${params.remoteAgentId}" timed out during A2A dispatch.`
        : `A2A dispatch to "${params.remoteAgentId}" failed: ${err instanceof Error ? err.message : String(err)}`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });
    return {
      ok: false,
      status: 504,
      error: remoteUnavailable ? `A2A remote agent "${remote.name}" timed out.` : `A2A request to "${remote.name}" failed.`,
    };
  } finally {
    clearTimeout(timer);
  }
}
