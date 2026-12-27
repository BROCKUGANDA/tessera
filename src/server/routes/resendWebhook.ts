import type { Request, Response } from 'express';
import { recordSecurityEvent } from '../services/audit.ts';
import { fireAndForget, sendOpsNotificationEmail, supportOpsEmail } from '../services/email.ts';

// Delivery-quality events founder must learn about; other email.* events are
// recorded to securityEvents only.
const RESEND_ALERT_EVENTS = new Set(['email.bounced', 'email.complaint', 'email.delivery_delayed']);

/**
 * Minimal Resend webhook consumer: delivery/bounce/complaint events are recorded
 * to securityEvents and bounce/complaint/delay events are routed to the founder
 * inbox. No recipient addresses, subjects or bodies are logged or forwarded.
 */
export function createResendWebhookHandler() {
  return async (req: Request, res: Response): Promise<void> => {
    const payload = (req.body ?? {}) as { type?: unknown; data?: Record<string, unknown> };
    const type = typeof payload.type === 'string' ? payload.type : '';
    const emailId = typeof payload.data?.email_id === 'string' ? payload.data.email_id : '';
    if (!type.startsWith('email.')) {
      res.status(200).json({ received: true });
      return;
    }
    const alertsFounder = RESEND_ALERT_EVENTS.has(type);
    try {
      await recordSecurityEvent({
        organizationId: null,
        severity: alertsFounder ? 'medium' : 'low',
        eventType: type,
        summary: `Resend webhook ${type} recorded${emailId ? ` (email id ${emailId})` : ''}.`,
      });
    } catch {
      // Recording must never break the webhook acknowledgement.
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
