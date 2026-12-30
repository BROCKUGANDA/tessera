import 'dotenv/config';

export interface EmailPayload {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface EmailDelivery {
  ok: boolean;
  statusCode: number;
  retryable: boolean;
  error: string;
  providerMessageId: string | null;
}

/** Strip CR/LF so attacker-influenced values cannot inject headers. */
function cleanHeader(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export function emailApiKey(): string {
  return (process.env['RESEND_API_KEY'] || '').trim();
}

const VERIFIED_SEND_DOMAINS: string[] = (() => {
  const fromEnv = (process.env['RESEND_VERIFIED_DOMAINS'] || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  return fromEnv.length > 0 ? fromEnv : ['aiazimara.com'];
})();
const FALLBACK_SENDER = 'Tessera by AI Azimara <contact@aiazimara.com>';

function senderDomain(raw: string): string | null {
  const angle = /<([^<>]+)>/.exec(raw);
  const bare = angle ? null : /\S+@\S+/.exec(raw);
  const local = angle ? angle[1] : bare ? bare[0] : null;
  if (!local) return null;
  const at = local.lastIndexOf('@');
  if (at < 0) return null;
  return local
    .slice(at + 1)
    .replace(/[<>]/g, '')
    .trim()
    .toLowerCase();
}

export function emailFrom(): string {
  const raw = (process.env['RESEND_FROM'] || '').trim() || FALLBACK_SENDER;
  const domain = senderDomain(raw);
  if (domain && VERIFIED_SEND_DOMAINS.includes(domain)) return raw;
  console.warn(
    `RESEND_FROM domain ${domain ? `"${domain}"` : 'missing'} is not verified on Resend; falling back to ${FALLBACK_SENDER} so transactional mail can deliver.`,
  );
  return FALLBACK_SENDER;
}

export function emailReplyTo(): string {
  return (
    process.env['RESEND_REPLY_TO'] ||
    process.env['FOUNDER_EMAIL'] ||
    process.env['SUPPORT_OPS_EMAIL'] ||
    'founder@aiazimara.com'
  );
}

export function resendFailureIsTransient(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * One provider attempt. Retries, leases and dead-lettering belong to the
 * CR-015 email outbox worker, not to this transport.
 */
export async function deliverEmail(payload: EmailPayload): Promise<EmailDelivery> {
  const key = emailApiKey();
  if (!key) {
    return {
      ok: false,
      statusCode: 0,
      retryable: false,
      error: 'RESEND_API_KEY is not configured',
      providerMessageId: null,
    };
  }
  const recipient = cleanHeader(payload.to);
  if (!recipient) {
    return {
      ok: false,
      statusCode: 0,
      retryable: false,
      error: 'Email recipient is empty',
      providerMessageId: null,
    };
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: emailFrom(),
        to: [recipient],
        reply_to: emailReplyTo(),
        subject: cleanHeader(payload.subject),
        html: payload.html,
        ...(payload.text ? { text: payload.text } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    let providerReason = '';
    let providerMessageId: string | null = null;
    try {
      const body = (await res.json()) as { id?: unknown; message?: unknown; error?: unknown } | null;
      if (body && typeof body === 'object') {
        const rawId = (body as { id?: unknown }).id;
        providerMessageId = typeof rawId === 'string' ? rawId : null;
        const raw = String((body as { message?: unknown }).message ?? (body as { error?: unknown }).error ?? '').trim();
        providerReason = raw.slice(0, 300);
      }
    } catch {
      /* non-JSON provider body */
    }
    if (res.ok) {
      return { ok: true, statusCode: res.status, retryable: false, error: '', providerMessageId };
    }
    return {
      ok: false,
      statusCode: res.status,
      retryable: resendFailureIsTransient(res.status),
      error: providerReason || `Resend HTTP ${res.status}`,
      providerMessageId: null,
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 0,
      retryable: true,
      error: err instanceof Error ? err.message : String(err),
      providerMessageId: null,
    };
  }
}
