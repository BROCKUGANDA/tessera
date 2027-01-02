import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db, bypassScope } from '../../db/index.ts';
import * as s from '../../db/schema.ts';
import { firstFieldMessage } from '../zodFriendly.ts';
import { verifyResendWebhookRequest } from '../../domain/securityGuards.ts';
import { recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';

// Delivery-quality events founder must learn about; other email.* events are
// recorded to securityEvents only. Names match Resend's event catalog.
const RESEND_ALERT_EVENTS: Record<string, true> = {
  'email.bounced': true,
  'email.complained': true,
  'email.delivery_delayed': true,
  'email.failed': true,
};

function headerValue(req: Request, name: string): string | undefined {
  const raw = req.headers[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * Resend delivery/bounce webhook consumer. Requests are authenticated with the
 * Svix signature scheme (RESEND_WEBHOOK_SECRET, `whsec_...`): the endpoint
 * fails closed (503) when no signing secret is configured and rejects invalid
 * or stale signatures (401). Verified delivery/bounce/complaint events are
 * recorded to securityEvents and bounce/complaint/delay events are routed to
 * the founder inbox. No recipient addresses, subjects or bodies are logged or
 * forwarded.
 */
export function createResendWebhookHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const secret = (process.env['RESEND_WEBHOOK_SECRET'] || '').trim();
    if (!secret) {
      res.status(503).json({ error: 'Resend webhook secret is not configured.' });
      return;
    }
    const raw = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');
    const verification = verifyResendWebhookRequest(
      raw,
      {
        id: headerValue(req, 'svix-id'),
        timestamp: headerValue(req, 'svix-timestamp'),
        signature: headerValue(req, 'svix-signature'),
      },
      secret,
    );
    if (!verification.ok) {
      res.status(401).json({ error: 'Invalid webhook signature.' });
      return;
    }
    let payload: { type?: unknown; data?: Record<string, unknown> };
    try {
      payload = JSON.parse(raw.toString('utf8')) as { type?: unknown; data?: Record<string, unknown> };
    } catch {
      res.status(400).json({ error: 'Invalid JSON payload.' });
      return;
    }
    const resendPayloadSchema = z
      .object({
        type: z.string().min(1),
        data: z.record(z.string(), z.unknown()).optional(),
        created_at: z.string().optional(),
        environment: z.string().optional(),
        webhook_id: z.string().optional(),
      })
      .strict();
    const parsedPayload = resendPayloadSchema.safeParse(payload);
    if (!parsedPayload.success) {
      res.status(400).json({ error: firstFieldMessage(parsedPayload.error, 'Invalid webhook payload.') });
      return;
    }
    const type = typeof parsedPayload.data.type === 'string' ? parsedPayload.data.type : '';
    const emailId = typeof parsedPayload.data.data?.email_id === 'string' ? parsedPayload.data.data.email_id : '';
    if (!type.startsWith('email.')) {
      res.status(200).json({ received: true });
      return;
    }
    // C1: Svix retries the same delivery with the same svix-id; dedupe on it so a
    // retry neither re-records securityEvents nor re-sends founder emails.
    const svixId = headerValue(req, 'svix-id');
    if (svixId) {
      const deduped = await bypassScope(() =>
        db
          .insert(s.webhookEvents)
          .values({
            id: `wev_${crypto.randomBytes(6).toString('hex')}`,
            organizationId: null,
            providerKey: 'resend-webhook',
            eventType: type,
            signatureVerified: true,
            status: 'received',
            payloadSummary: `Resend webhook ${type} (svix-id ${svixId})`,
            provider: 'resend',
            providerEventId: svixId,
          })
          .onConflictDoNothing()
          .returning({ id: s.webhookEvents.id }),
      );
      if (!deduped.length) {
        res.status(200).json({ received: true, duplicate: true });
        return;
      }
    }
    const alertsFounder = RESEND_ALERT_EVENTS[type] === true;
    let recorded = true;
    try {
      await recordSecurityEvent({
        organizationId: null,
        severity: alertsFounder ? 'medium' : 'low',
        eventType: type,
        summary: `Resend webhook ${type} recorded${emailId ? ` (email id ${emailId})` : ''}.`,
      });
    } catch {
      recorded = false;
    }
    if (!recorded) {
      res.status(500).json({ received: false, error: 'Unable to record delivery event; delivery-quality signal not acknowledged.' });
      return;
    }
    if (alertsFounder) {
      fireAndForget('resend-webhook', () =>
        sendOpsNotificationEmail(
          supportOpsEmail(),
          `Email ${type}`,
          `rw_${Date.now().toString(36)}`,
          [['Event', type], ...(emailId ? ([['Email id', emailId]] as Array<[string, string | null | undefined]>) : [])],
          `Resend reported ${type} for a Tessera email; delivery quality issue for the founder/ops inbox.`,
        ),
      );
    }
    res.status(200).json({ received: true });
  };
}
