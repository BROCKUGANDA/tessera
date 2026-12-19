import crypto from 'node:crypto';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import {
  validateExternalUrl,
  signPayload,
  verifySignedPayload,
} from '../../domain/securityGuards.ts';
import { sanitizeUntrustedText } from '../../domain/matchEngine.ts';
import { appendAuditEvent, recordSecurityEvent } from './audit.ts';

// Shared ephemeral signing secret for the independently mounted local A2A test agent.
const A2A_INTERNAL_SECRET =
  process.env['A2A_TEST_AGENT_SECRET'] || crypto.randomBytes(32).toString('hex');

const a2aTaskSchema = z.object({
  taskId: z.string().min(4).max(80),
  purpose: z.string().min(3).max(200),
  sector: z.string().min(2).max(120),
  region: z.string().min(2).max(120),
  requestedScope: z.array(z.string()).max(6),
});

/**
 * Independently operated local A2A test remote agent ("Helios Research Discovery Agent").
 * Demonstrates signed requests, replay-nonce rejection, schema validation, and
 * zero-memory-leak anonymized responses.
 */
export function createRemoteTestAgentRouter(): Router {
  const router = Router();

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
    const rawBody = JSON.stringify(req.body ?? {});

    const verified = verifySignedPayload(A2A_INTERNAL_SECRET, timestamp, nonce, rawBody, signature);
    if (!verified.ok) {
      res.status(401).json({ status: 'rejected', error: verified.reason });
      return;
    }

    // Check single-use replay nonce
    try {
      const seen = await db.select().from(s.a2aNonces).where(eq(s.a2aNonces.nonce, nonce));
      if (seen.length > 0) {
        res.status(409).json({
          status: 'rejected',
          code: 'REPLAY_DETECTED',
          error: 'Nonce has already been used. Replayed A2A request rejected.',
        });
        return;
      }
      await db.insert(s.a2aNonces).values({ nonce, remoteAgentId: 'helios-research-discovery-agent' });
    } catch (err) {
      console.error('A2A nonce check failed:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'Nonce verification failed.' });
      return;
    }

    const parsed = a2aTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ status: 'rejected', error: 'Invalid A2A task schema.' });
      return;
    }

    // Reject disallowed overbroad scopes
    const forbidden = parsed.data.requestedScope.filter((sc) =>
      ['private_memory', 'contact_database', 'credentials', 'email_bodies'].includes(sc),
    );
    if (forbidden.length > 0) {
      res.status(403).json({
        status: 'denied',
        error: `Remote policy forbids requested scopes: ${forbidden.join(', ')}`,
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
  reuseNonce?: string;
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
      summary: `Blocked outbound A2A task to untrusted remote agent "${remote.name}" (status: ${remote.trustStatus}).`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });
    return { ok: false, status: 403, error: `Remote agent "${remote.name}" is not in trusted status (${remote.trustStatus}).` };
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

  if (!remote.isInternalTestAgent) {
    return {
      ok: false,
      status: 501,
      error: `External peer "${remote.name}" requires customer-configured OAuth/mTLS credentials before live dispatch.`,
    };
  }

  const taskId = `a2a_${crypto.randomBytes(6).toString('hex')}`;
  const timestamp = String(Date.now());
  const nonce = params.reuseNonce || `n_${crypto.randomBytes(10).toString('hex')}`;
  const payload = {
    taskId,
    purpose: sanitizeUntrustedText(params.purpose, 180),
    sector: sanitizeUntrustedText(params.sector, 100),
    region: sanitizeUntrustedText(params.region, 100),
    requestedScope: params.requestedScope ?? ['sector_only', 'region_only', 'availability_band'],
  };
  const body = JSON.stringify(payload);
  const signature = signPayload(A2A_INTERNAL_SECRET, timestamp, nonce, body);

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(remote.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-A2A-Timestamp': timestamp,
        'X-A2A-Nonce': nonce,
        'X-A2A-Signature': signature,
      },
      body,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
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
        : `A2A request to ${remote.name} rejected (${res.status}): ${(data as { error?: string }).error ?? 'error'}.`,
      correlationId: params.correlationId,
      isDemo: params.isDemo,
    });

    return { ok: res.ok, status: res.status, nonce, latencyMs, response: data };
  } catch (err) {
    return {
      ok: false,
      status: 504,
      error: err instanceof Error && err.name === 'AbortError' ? 'A2A remote agent timed out.' : 'A2A request failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}
