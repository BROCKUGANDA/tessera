import 'dotenv/config';
import { AsyncLocalStorage } from 'node:async_hooks';

/** Default founder / operations inbox for every inquiry, alert and account event. */
export const FOUNDER_EMAIL = 'founder@aiazimara.com';

// HTML-escape untrusted strings before they are interpolated into email markup.
export function escHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Strip CR/LF so attacker-influenced subjects cannot inject email headers.
export function cleanHeader(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function resendApiKey(): string {
  return (process.env['RESEND_API_KEY'] || '').trim();
}
// Resend domains verified on this account: sends from any other domain are
// rejected 403 before delivery, so an unverified RESEND_FROM falls back to the
// verified branded sender instead of silently failing every transactional email.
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
  return local.slice(at + 1).replace(/[<>]/g, '').trim().toLowerCase();
}

function resendFrom(): string {
  const raw = (process.env['RESEND_FROM'] || '').trim() || FALLBACK_SENDER;
  const domain = senderDomain(raw);
  if (domain && VERIFIED_SEND_DOMAINS.includes(domain)) return raw;
  console.warn(
    `RESEND_FROM domain ${domain ? `"${domain}"` : 'missing'} is not verified on Resend; falling back to ${FALLBACK_SENDER} so transactional mail can deliver.`,
  );
  return FALLBACK_SENDER;
}
function resendReplyTo(): string {
  return process.env['RESEND_REPLY_TO'] || supportOpsEmail();
}
export function appUrl(): string {
  return (process.env['APP_URL'] || 'https://tessera.aiazimara.com').trim().replace(/\/$/, '');
}

/** Routed owner for support, compliance, inquiry and alert notifications. */
export function supportOpsEmail(): string {
  return (process.env['FOUNDER_EMAIL'] || process.env['SUPPORT_OPS_EMAIL'] || FOUNDER_EMAIL).trim() || FOUNDER_EMAIL;
}

export function isEmailConfigured(): boolean {
  return resendApiKey().length > 0;
}

/**
 * Fire-and-forget email dispatch: callers never await delivery and a provider
 * failure can never fail the underlying API request. Only a label + message is
 * logged (never recipient addresses, subjects or message bodies); a failed flow
 * is dead-lettered to the founder/ops inbox without any recipient or content.
 */
// Per-task email label context: fireAndForget pins its label for exactly its own
// async task (AsyncLocalStorage propagates through every await inside it), so
// concurrent flows can never read another flow's label. Direct send* callers
// outside any fireAndForget task fall back to 'email'.
const emailLabelAls = new AsyncLocalStorage<string>();

export function fireAndForget(label: string, task: () => Promise<unknown>): void {
  void emailLabelAls.run(label, () =>
    Promise.resolve()
      .then(task)
      .catch((err) => {
        console.error(`Email flow failed [${label}]:`, err instanceof Error ? err.message : err);
        void reportDeadLetter(label, err instanceof Error ? err.message : String(err));
      }),
  );
}

export interface EmailShellOptions {
  eyebrow: string;
  title: string;
  preheader?: string;
  bodyHtml: string;
  ctaLabel?: string;
  ctaUrl?: string;
  footnote?: string;
}

function markSvg(): string {
  return `<svg width="26" height="26" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M12.6 3.2C6.8 3.9 2.4 8.8 2.4 14.8C2.4 20.1 5.9 24.5 10.8 25.9L12.6 19.6C10.9 18.9 9.7 17.1 9.7 15C9.7 12.6 11.2 10.5 13.4 9.8L12.6 3.2Z" fill="#F5EDE5"/><path d="M15.4 24.8C21.2 24.1 25.6 19.2 25.6 13.2C25.6 7.9 22.1 3.5 17.2 2.1L15.4 8.4C17.1 9.1 18.3 10.9 18.3 13C18.3 15.4 16.8 17.5 14.6 18.2L15.4 24.8Z" fill="#DDC09A"/><circle cx="14" cy="14" r="1.45" fill="#DDC09A"/></svg>`;
}

/** Branded Tessera "Private Salon" email shell (table-based, responsive, dark-mode aware). */
export function renderEmailShell(opts: EmailShellOptions): string {
  const base = appUrl();
  const preheader = opts.preheader || opts.title;
  const cta =
    opts.ctaLabel && opts.ctaUrl
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 6px 0;"><tr><td style="border-radius:6px;background:#4B303B;"><a href="${escHtml(opts.ctaUrl)}" style="display:inline-block;padding:13px 24px;font-family:'Plus Jakarta Sans',Segoe UI,Arial,sans-serif;font-size:13px;font-weight:700;letter-spacing:0.02em;color:#FBF7F2;text-decoration:none;border-radius:6px;">${escHtml(opts.ctaLabel)} &rarr;</a></td></tr></table>`
      : '';
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <meta name="x-apple-disable-message-reformatting"/>
  <meta name="color-scheme" content="light dark"/>
  <meta name="supported-color-schemes" content="light dark"/>
  <title>${escHtml(opts.title)}</title>
  <style>
    @media (max-width:620px){
      .email-wrap{padding:16px 12px !important;}
      .email-card{padding:26px 22px !important;border-radius:8px !important;}
      .email-title{font-size:26px !important;line-height:1.2 !important;}
      .email-btn a{display:block !important;text-align:center !important;}
      .email-foot{padding:0 8px !important;}
    }
    @media (prefers-color-scheme: dark){
      .email-body-bg{background:#170E13 !important;}
      .email-card{background:#22141C !important;border-color:#432D3A !important;}
      .email-title,.email-text,.email-detail-value{color:#F5EDE5 !important;}
      .email-muted,.email-detail-label,.email-foot{color:#C2AFA9 !important;}
      .email-rule{border-color:#432D3A !important;}
      .email-detail{background:#2B1A24 !important;border-color:#432D3A !important;}
    }
  </style>
</head>
<body class="email-body-bg" style="margin:0;padding:0;background:#F3ECE4;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#211B1D;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-body-bg" style="background:#F3ECE4;">
    <tr>
      <td align="center" style="padding:30px 16px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
          <tr>
            <td style="padding:0 4px 14px 4px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
                      <td style="vertical-align:middle;padding-right:10px;">${markSvg()}</td>
                      <td style="vertical-align:middle;font-family:Georgia,'Times New Roman',serif;font-size:24px;font-weight:500;letter-spacing:-0.01em;color:#25161F;">Tessera</td>
                    </tr></table>
                  </td>
                  <td align="right" style="vertical-align:middle;font-family:'IBM Plex Mono',Consolas,monospace;font-size:10px;letter-spacing:0.12em;text-transform:uppercase;color:#8E623B;">By AI Azimara</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background:#25161F;border-radius:10px 10px 0 0;padding:16px 28px;border-bottom:3px solid #C69B73;">
              <p style="margin:0;font-family:'IBM Plex Mono',Consolas,monospace;font-size:10px;letter-spacing:0.16em;text-transform:uppercase;color:#DDC09A;">${escHtml(opts.eyebrow)}</p>
            </td>
          </tr>
          <tr>
            <td class="email-card" style="background:#FFFFFF;border:1px solid #DFD2C5;border-top:0;border-radius:0 0 10px 10px;padding:34px 32px;">
              <h1 class="email-title" style="margin:0 0 16px 0;font-family:Georgia,'Times New Roman',serif;font-size:30px;line-height:1.22;font-weight:500;letter-spacing:-0.015em;color:#211B1D;">${escHtml(opts.title)}</h1>
              <div class="email-text" style="font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.68;color:#433438;">${opts.bodyHtml}</div>
              <div class="email-btn">${cta}</div>
              ${opts.footnote ? `<p class="email-muted" style="margin:18px 0 0 0;font-size:12px;line-height:1.6;color:#614E53;">${opts.footnote}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td class="email-foot" align="center" style="padding:22px 18px 6px 18px;font-family:'Plus Jakarta Sans',Segoe UI,Arial,sans-serif;font-size:11px;line-height:1.7;color:#614E53;">
              <p style="margin:0 0 6px 0;color:#8E623B;font-weight:600;">Discover privately. Evaluate intelligently. Request permission. Connect mutually.</p>
              <p style="margin:0 0 4px 0;">Tessera by AI Azimara · Enterprise Agentic Relationship Intelligence</p>
              <p style="margin:0;">Questions? Write to the founder at <a href="mailto:${FOUNDER_EMAIL}" style="color:#4B303B;text-decoration:underline;">${FOUNDER_EMAIL}</a> · <a href="${escHtml(base)}" style="color:#4B303B;text-decoration:underline;">tessera.aiazimara.com</a></p>
              <p style="margin:10px 0 0 0;font-size:10px;color:#8A7A7D;">You received this transactional message because of activity on your Tessera account or an inquiry you submitted.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function shell(title: string, body: string, eyebrow = 'Tessera Notification', cta?: { label: string; url: string }, footnote?: string): string {
  return renderEmailShell({
    eyebrow,
    title,
    bodyHtml: body,
    ctaLabel: cta?.label,
    ctaUrl: cta?.url,
    footnote,
  });
}

function detailTable(rows: Array<[string, string | null | undefined]>): string {
  const filtered = rows.filter(([, value]) => value !== null && value !== undefined && String(value).trim().length > 0);
  if (filtered.length === 0) return '';
  const html = filtered
    .map(
      ([label, value]) =>
        `<tr><td class="email-detail-label" style="padding:7px 0;font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:#614E53;width:34%;vertical-align:top;">${escHtml(label)}</td><td class="email-detail-value" style="padding:7px 0;font-size:13px;font-weight:600;color:#211B1D;vertical-align:top;word-break:break-word;">${escHtml(value)}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-detail" style="margin:20px 0 4px 0;background:#F7F1EA;border:1px solid #E5D9CD;border-radius:8px;padding:8px 16px;"><tbody>${html}</tbody></table>`;
}

function paragraph(html: string): string {
  return `<p style="margin:0 0 14px 0;">${html}</p>`;
}

function greeting(name: string): string {
  return paragraph(`Hello ${escHtml(name)},`);
}

const SEND_MAX_ATTEMPTS = 3;
const SEND_BACKOFF_MS = [400, 1600];
const DEAD_LETTER_COOLDOWN_MS = 60_000;

/** Resend 5xx / rate-limit / network failures are retried; other statuses fail fast. */
function resendFailureIsTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

let deadLetterAt: Record<string, number> = {};
let deadLetterInFlight = false;

/**
 * Dead-letter a failed email flow to the founder/ops inbox. Label + event only:
 * never recipient addresses, subjects or bodies. Throttled per label so a stuck
 * flow cannot spam the ops inbox, and guarded so a failing ops notice cannot
 * re-enter the dead-letter path.
 */
async function reportDeadLetter(label: string, detail: string): Promise<void> {
  if (deadLetterInFlight) return;
  const now = Date.now();
  if (deadLetterAt[label] && now - deadLetterAt[label] < DEAD_LETTER_COOLDOWN_MS) return;
  deadLetterAt[label] = now;
  deadLetterInFlight = true;
  try {
    await emailLabelAls.run('email-dead-letter', () =>
      sendOpsNotificationEmail(
        supportOpsEmail(),
        `Email delivery failed: ${label}`,
        `dl_${now.toString(36)}`,
        [['Event', 'email.delivery_failed'], ['Label', label]],
        `A Tessera email flow failed and was dead-lettered (${detail || 'unknown error'}). No recipient, subject or body is included.`,
      ),
    );
  } catch {
    // The dead-letter notice itself must never loop or throw into the caller.
  } finally {
    deadLetterInFlight = false;
  }
}

async function send(to: string, subject: string, html: string, text?: string, label: string = emailLabelAls.getStore() ?? 'email'): Promise<boolean> {
  const key = resendApiKey();
  if (!key) return false;
  const recipient = cleanHeader(to);
  if (!recipient) return false;
  let lastStatus = 0;
  let lastError = '';
  for (let attempt = 0; attempt < SEND_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, SEND_BACKOFF_MS[attempt - 1] ?? SEND_BACKOFF_MS[SEND_BACKOFF_MS.length - 1]));
    }
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: resendFrom(),
          to: [recipient],
          reply_to: resendReplyTo(),
          subject: cleanHeader(subject),
          html,
          ...(text ? { text } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return true;
      lastStatus = res.status;
      // Log status + label only (never recipient/content) so delivery failures are visible.
      // The provider's refusal reason (for example a test-domain policy 422) is
      // included so a refused send is logged honestly instead of as a bare status.
      let providerReason = '';
      try {
        const body = (await res.json()) as { message?: unknown; error?: unknown } | null;
        if (body && typeof body === 'object') {
          const raw = String((body as { message?: unknown }).message ?? (body as { error?: unknown }).error ?? '').trim();
          providerReason = raw.slice(0, 160);
        }
      } catch {
        /* non-JSON refusal body */
      }
      console.error(`Email send failed (Resend HTTP ${res.status}) [${label}]${providerReason ? `: ${providerReason}` : ''}.`);
      if (!resendFailureIsTransient(res.status)) break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error(`Email send attempt ${attempt + 1} failed [${label}]:`, lastError);
    }
  }
  void reportDeadLetter(label, lastStatus ? `Resend HTTP ${lastStatus}` : lastError || 'network error');
  return false;
}

function plainText(title: string, lines: string[]): string {
  return [title, '', ...lines, '', 'Tessera by AI Azimara', `Questions? ${FOUNDER_EMAIL}`, appUrl()].join('\n');
}

// ── User & account events ────────────────────────────────────────────────────

export async function sendWelcomeEmail(to: string, name: string): Promise<boolean> {
  return send(
    to,
    'Welcome to Tessera — your private workspace is ready',
    shell(
      'Welcome to Tessera',
      `${greeting(name)}${paragraph('Your private workspace is ready. Declare what you are seeking, let supervised agents evaluate alignment privately, and connect only when every required participant says yes.')}${detailTable([
        ['Your workspace', 'Professional trial · 1 seat · 5 active standing intentions'],
        ['Getting started', 'Complete your profile, publish a standing intention and run your first private discovery.'],
      ])}`,
      'Welcome',
      { label: 'Enter your workspace', url: `${appUrl()}/app/home` },
    ),
    plainText('Welcome to Tessera', [`Hello ${name},`, 'Your private workspace is ready.', `Enter: ${appUrl()}/app/home`]),
  );
}

export async function sendVerificationEmail(to: string, link: string): Promise<boolean> {
  return send(
    to,
    'Verify your email — Tessera',
    shell(
      'Verify your email address',
      `${paragraph('Please confirm your email address to activate your Tessera account. This link is time-limited and single-use.')}${paragraph('<span style="color:#8E623B;">If you did not create this account, you can safely ignore this message.</span>')}`,
      'Account Security',
      { label: 'Verify email', url: link },
    ),
  );
}

export async function sendPasswordResetEmail(to: string, link: string): Promise<boolean> {
  return send(
    to,
    'Reset your password — Tessera',
    shell(
      'Reset your password',
      `${paragraph('We received a request to reset your Tessera password. This secure link expires in 1 hour.')}${paragraph('<span style="color:#8E623B;">If you did not request this, ignore this email — your password stays unchanged.</span>')}`,
      'Account Security',
      { label: 'Reset password', url: link },
    ),
  );
}

export async function sendPasswordChangedEmail(to: string, name: string): Promise<boolean> {
  return send(
    to,
    'Your password was changed — Tessera',
    shell(
      'Password changed',
      `${greeting(name)}${paragraph('Your Tessera password was just changed. If this was you, no action is needed. If you did not make this change, contact the founder immediately and reset your account security.')}`,
      'Account Security',
      { label: 'Sign in to Tessera', url: `${appUrl()}/auth` },
    ),
  );
}

export async function sendInvitationEmail(to: string, orgName: string, link: string, inviterName?: string, roleLabel?: string): Promise<boolean> {
  return send(
    to,
    `You're invited to ${escHtml(orgName)} on Tessera`,
    shell(
      `You're invited to ${orgName}`,
      `${paragraph(`${inviterName ? `<strong>${escHtml(inviterName)}</strong>` : 'A workspace administrator'} has invited you to join <strong>${escHtml(orgName)}</strong> on Tessera.`)}${detailTable([
        ['Workspace', orgName],
        ['Role', roleLabel],
        ['Next step', 'Sign in or create your account with this email address to accept.'],
      ])}`,
      'Workspace Invitation',
      { label: 'Accept invitation', url: link },
      'If you were not expecting this invitation, you can ignore this email.',
    ),
    plainText(`Invitation to ${orgName}`, [`You have been invited to join ${orgName} on Tessera.`, `Accept: ${link}`]),
  );
}

export async function sendInvitationAcceptedEmail(to: string, name: string, orgName: string, roleLabel: string): Promise<boolean> {
  return send(
    to,
    `Welcome to ${escHtml(orgName)} on Tessera`,
    shell(
      'Workspace invitation accepted',
      `${greeting(name)}${paragraph(`You have joined <strong>${escHtml(orgName)}</strong> as <strong>${escHtml(roleLabel)}</strong>. Your workspace is ready.`)}`,
      'Workspace',
      { label: 'Open workspace', url: `${appUrl()}/app/home` },
    ),
  );
}

export async function sendAccountDeletionScheduledEmail(to: string, name: string, scheduledFor: string): Promise<boolean> {
  return send(
    to,
    'Account deletion scheduled — Tessera',
    shell(
      'Account deletion scheduled',
      `${greeting(name)}${paragraph(`Your Tessera account deletion is scheduled for <strong>${escHtml(scheduledFor)}</strong>. You can export your data or cancel the deletion from Settings before then.`)}`,
      'Account Security',
      { label: 'Review account settings', url: `${appUrl()}/app/settings` },
    ),
  );
}

// ── Inquiry, compliance & support flows ──────────────────────────────────────

export interface ContactInquiryDetails {
  requestType: string;
  fullName: string;
  email: string;
  organizationName?: string;
  roleTitle?: string;
  audience?: string;
  message: string;
  referenceId: string;
}

export async function sendContactConfirmationEmail(to: string, name: string, requestType = 'inquiry', referenceId?: string): Promise<boolean> {
  const label = requestType === 'demo' ? 'briefing request' : requestType === 'enterprise' ? 'enterprise inquiry' : 'inquiry';
  return send(
    to,
    `We received your ${label} — Tessera`,
    shell(
      'Inquiry received',
      `${greeting(name)}${paragraph(`Thank you for reaching out to the AI Azimara team. We have received your ${escHtml(label)} and the founder has been notified. We will respond from <strong>${supportOpsEmail()}</strong>.`)}${detailTable([
        ['Reference', referenceId],
        ['Response inbox', supportOpsEmail()],
        ['Next step', 'A member of the team will reply personally, usually within two business days.'],
      ])}`,
      'Inquiry Received',
      { label: 'Explore Tessera', url: `${appUrl()}/product` },
    ),
    plainText(`We received your ${label}`, [`Hello ${name},`, `Reference: ${referenceId || 'n/a'}`, `Reply inbox: ${supportOpsEmail()}`]),
  );
}

export async function sendContactInquiryEmail(details: ContactInquiryDetails): Promise<boolean> {
  const typeLabel = ({ demo: 'Demo / briefing request', contact: 'General contact inquiry', enterprise: 'Enterprise inquiry' } as Record<string, string>)[details.requestType] || details.requestType;
  return send(
    supportOpsEmail(),
    `New ${typeLabel}: ${escHtml(details.fullName)}${details.organizationName ? ` (${escHtml(details.organizationName)})` : ''}`,
    shell(
      'New Tessera inquiry',
      `${paragraph('A new inquiry was submitted on tessera.aiazimara.com and persisted to the contact queue.')}${detailTable([
        ['Type', typeLabel],
        ['Name', details.fullName],
        ['Email', details.email],
        ['Organization', details.organizationName || '—'],
        ['Role / title', details.roleTitle || '—'],
        ['Primary focus', details.audience || '—'],
        ['Reference', details.referenceId],
      ])}<div style="margin:18px 0 0 0;padding:16px;border-left:3px solid #C69B73;background:#F7F1EA;border-radius:0 6px 6px 0;"><p style="margin:0 0 6px 0;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#8E623B;font-weight:700;">Message</p><p style="margin:0;white-space:pre-wrap;font-size:14px;line-height:1.65;color:#433438;">${escHtml(details.message)}</p></div>`,
      'Founder Notification',
      { label: 'Reply to sender', url: `mailto:${details.email}?subject=${encodeURIComponent(`Re: Tessera inquiry ${details.referenceId}`)}` },
    ),
    plainText(`New inquiry: ${typeLabel}`, [`Name: ${details.fullName}`, `Email: ${details.email}`, `Organization: ${details.organizationName || '—'}`, `Reference: ${details.referenceId}`, '', details.message]),
  );
}

export async function sendComplianceRequestConfirmationEmail(to: string, name: string, requestType: string, referenceId?: string): Promise<boolean> {
  return send(
    to,
    `We received your ${escHtml(requestType)} request — Tessera`,
    shell(
      'Compliance request received',
      `${greeting(name)}${paragraph(`Thank you for your <strong>${escHtml(requestType)}</strong> request. The AI Azimara security team has recorded it and will respond via email from <strong>${FOUNDER_EMAIL}</strong>.`)}${detailTable([
        ['Request type', requestType],
        ['Reference', referenceId],
        ['Response inbox', FOUNDER_EMAIL],
      ])}`,
      'Compliance',
    ),
    plainText(`We received your ${requestType} request`, [`Hello ${name},`, `Reference: ${referenceId || 'n/a'}`, `Reply inbox: ${FOUNDER_EMAIL}`]),
  );
}

export async function sendSupportCaseEmail(to: string, subject: string, caseId: string): Promise<boolean> {
  return send(
    to,
    `Support case received: ${escHtml(subject)}`,
    shell(
      'Support case received',
      `${paragraph('Your support case has been logged with the AI Azimara team. We will reply from <strong>' + FOUNDER_EMAIL + '</strong> according to the priority SLA.')}${detailTable([
        ['Subject', subject],
        ['Case ID', caseId],
        ['Response inbox', FOUNDER_EMAIL],
      ])}`,
      'Support',
      { label: 'Open workspace', url: `${appUrl()}/app/settings` },
    ),
    plainText('Support case received', [`Subject: ${subject}`, `Case ID: ${caseId}`, `Reply inbox: ${FOUNDER_EMAIL}`]),
  );
}

// ── Introduction / consent events ────────────────────────────────────────────

export async function sendIntroductionProposalEmail(to: string, title: string, summary: string): Promise<boolean> {
  return send(
    to,
    `New blind introduction proposal: ${escHtml(title)}`,
    shell(
      'A blind proposal awaits your review',
      `${paragraph('A new anonymized introduction proposal has been created for your review. No identity is disclosed until every required participant approves the exact proposal version.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>${paragraph(escHtml(summary))}`,
      'Mutual Consent',
      { label: 'Review proposal', url: `${appUrl()}/app/introductions` },
    ),
    plainText('New blind introduction proposal', [title, summary, `${appUrl()}/app/introductions`]),
  );
}

export async function sendIntroductionAmendedEmail(to: string, title: string, version: number): Promise<boolean> {
  return send(
    to,
    `Proposal amended to v${version}: ${escHtml(title)}`,
    shell(
      'Proposal amended — re-approval required',
      `${paragraph(`The proposal <strong>${escHtml(title)}</strong> was materially amended to <strong>version ${escHtml(version)}</strong>. Prior approvals were invalidated and every required participant must review and approve the new version.`)}`,
      'Mutual Consent',
      { label: 'Review version ' + version, url: `${appUrl()}/app/introductions` },
    ),
  );
}

export async function sendApprovalEmail(to: string, title: string): Promise<boolean> {
  return send(
    to,
    `Introduction approved: ${escHtml(title)}`,
    shell(
      'Approval recorded',
      `${paragraph('A required party approved the current proposal version. Identities remain sealed until every required approval is complete.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>`,
      'Mutual Consent',
      { label: 'Open introduction queue', url: `${appUrl()}/app/introductions` },
    ),
  );
}

export async function sendRevealEmail(to: string, title: string): Promise<boolean> {
  return send(
    to,
    `Mutual reveal complete: ${escHtml(title)}`,
    shell(
      'Mutual reveal complete',
      `${paragraph('Every required participant approved the exact proposal version. The coordinated identity reveal is complete and your private introduction room is now open.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>${paragraph('Direct contact details remain hidden until each participant separately enables contact sharing.')}`,
      'Mutual Consent',
      { label: 'Open introduction room', url: `${appUrl()}/app/introductions` },
    ),
    plainText('Mutual reveal complete', [title, `${appUrl()}/app/introductions`]),
  );
}

export async function sendDeclineEmail(to: string, title: string): Promise<boolean> {
  return send(
    to,
    `Introduction declined: ${escHtml(title)}`,
    shell(
      'Proposal declined',
      `${paragraph('An introduction proposal has been declined. No identity was revealed, and undisclosed identities remain permanently hidden.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>`,
      'Mutual Consent',
      { label: 'View queue', url: `${appUrl()}/app/introductions` },
    ),
  );
}

export async function sendWithdrawalEmail(to: string, title: string): Promise<boolean> {
  return send(
    to,
    `Introduction withdrawn: ${escHtml(title)}`,
    shell(
      'Consent withdrawn',
      `${paragraph('An introduction proposal has been withdrawn before disclosure. Consent has been revoked and linked approvals are closed.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>`,
      'Mutual Consent',
    ),
  );
}

export async function sendExpirationEmail(to: string, title: string): Promise<boolean> {
  return send(
    to,
    `Introduction expired: ${escHtml(title)}`,
    shell(
      'Proposal expired',
      `${paragraph('An introduction proposal expired without all required approvals. No identity was revealed.')}<p style="margin:0 0 8px 0;font-size:16px;font-weight:700;color:#211B1D;">${escHtml(title)}</p>`,
      'Mutual Consent',
      { label: 'Review active proposals', url: `${appUrl()}/app/introductions` },
    ),
  );
}

export async function sendMatchNotificationEmail(to: string, descriptor: string, score: number): Promise<boolean> {
  return send(
    to,
    'New match candidate — Tessera',
    shell(
      'New explainable match identified',
      `${paragraph('A new candidate passed your exclusions, blocks and visibility policy. Review the seven-signal rationale before requesting a blind introduction.')}${detailTable([
        ['Candidate', descriptor],
        ['Composite score', `${score} / 100`],
      ])}`,
      'Discovery',
      { label: 'Review match', url: `${appUrl()}/app/matches` },
    ),
  );
}

export async function sendNotificationDigestEmail(to: string, count: number): Promise<boolean> {
  return send(
    to,
    `You have ${escHtml(count)} unread notifications — Tessera`,
    shell(
      'Your Tessera notification digest',
      `${paragraph(`You have <strong>${escHtml(count)}</strong> unread notifications in your Tessera workspace.`)}`,
      'Digest',
      { label: 'View notifications', url: `${appUrl()}/app/notifications` },
    ),
  );
}

// ── Billing & commercial events ──────────────────────────────────────────────

export async function sendBillingReceiptEmail(
  to: string,
  amount: string,
  plan: string,
  details?: { invoiceNumber?: string; reference?: string; cycle?: string; seats?: number | string; orgName?: string },
): Promise<boolean> {
  return send(
    to,
    `Payment received — ${escHtml(plan)} · Tessera`,
    shell(
      'Payment received — thank you',
      `${paragraph(`Your payment of <strong>${escHtml(amount)}</strong> for the <strong>${escHtml(plan)}</strong> plan has been processed and your entitlements are active.`)}${detailTable([
        ['Plan', plan],
        ['Amount', amount],
        ['Billing cycle', details?.cycle],
        ['Seats', details?.seats ? String(details.seats) : undefined],
        ['Invoice', details?.invoiceNumber],
        ['Reference', details?.reference],
        ['Workspace', details?.orgName],
      ])}`,
      'Billing Receipt',
      { label: 'View billing & invoices', url: `${appUrl()}/org/billing` },
    ),
    plainText('Payment received', [`Plan: ${plan}`, `Amount: ${amount}`, `Invoice: ${details?.invoiceNumber || 'n/a'}`]),
  );
}

export async function sendPaymentFailedEmail(
  to: string,
  plan: string,
  details?: { amount?: string; orgName?: string; graceDays?: number },
): Promise<boolean> {
  return send(
    to,
    `Action needed: payment failed for ${escHtml(plan)} — Tessera`,
    shell(
      'Payment failed — action needed',
      `${paragraph(`We could not process the latest renewal for <strong>${escHtml(plan)}</strong>. Your data is safe during the short grace period — update billing to restore recurring billing.`)}${detailTable([
        ['Plan', plan],
        ['Amount', details?.amount],
        ['Workspace', details?.orgName],
        ['Grace period', details?.graceDays ? `${details.graceDays} days` : undefined],
      ])}`,
      'Billing',
      { label: 'Update billing', url: `${appUrl()}/org/billing` },
    ),
  );
}

export async function sendTrialWillEndEmail(to: string, plan: string, endsAt: Date, details?: { orgName?: string; hoursLeft?: number }): Promise<boolean> {
  const hours = typeof details?.hoursLeft === 'number' ? details.hoursLeft : Math.max(1, Math.ceil((endsAt.getTime() - Date.now()) / 3_600_000));
  return send(
    to,
    `Your ${escHtml(plan)} trial ends soon — Tessera`,
    shell(
      'Your trial will end soon',
      `${paragraph(`Your <strong>${escHtml(plan)}</strong> trial ends <strong>${endsAt.toISOString().slice(0, 10)}</strong> (about ${hours} hour${hours === 1 ? '' : 's'} left). Choose a plan to keep full access — your workspace data stays available for export.`)}${detailTable([['Workspace', details?.orgName], ['Trial ends', endsAt.toISOString().slice(0, 10)]])}`,
      'Billing',
      { label: 'Upgrade to keep access', url: `${appUrl()}/org/billing` },
    ),
  );
}

export async function sendSubscriptionChangedEmail(
  to: string,
  name: string,
  action: 'scheduled_cancellation' | 'resumed' | 'changed',
  plan: string,
  detail?: string,
): Promise<boolean> {
  const title =
    action === 'scheduled_cancellation'
      ? 'Renewal cancellation scheduled'
      : action === 'resumed'
        ? 'Automatic renewal resumed'
        : 'Subscription updated';
  return send(
    to,
    `${title} — ${escHtml(plan)} · Tessera`,
    shell(
      title,
      `${greeting(name)}${paragraph(
        action === 'scheduled_cancellation'
          ? `Your <strong>${escHtml(plan)}</strong> subscription will remain active through the end of the current billing period and will not renew automatically. You can resume renewal at any time before then.`
          : action === 'resumed'
            ? `Automatic renewal for your <strong>${escHtml(plan)}</strong> subscription has been resumed.`
            : `Your subscription is now on the <strong>${escHtml(plan)}</strong> plan. Your seats, feature gates and usage allowances have been updated to match.`,
      )}${detail ? paragraph(escHtml(detail)) : ''}`,
      'Billing',
      { label: 'Manage billing', url: `${appUrl()}/org/billing` },
    ),
  );
}

// ── Founder / operations notifications ───────────────────────────────────────

export async function sendOpsNotificationEmail(
  to: string,
  subject: string,
  refId: string,
  details?: Array<[string, string | null | undefined]>,
  summary?: string,
): Promise<boolean> {
  const rows: Array<[string, string | null | undefined]> = [['Reference', refId], ...(details || [])];
  return send(
    to,
    `Tessera Ops: ${escHtml(subject)}`,
    shell(
      subject,
      `${paragraph('Operational notification for AI Azimara platform operations.')}${detailTable(rows)}${summary ? `<div style="margin:18px 0 0 0;padding:16px;border-left:3px solid #C69B73;background:#F7F1EA;border-radius:0 6px 6px 0;"><p style="margin:0;white-space:pre-wrap;font-size:14px;line-height:1.65;color:#433438;">${escHtml(summary)}</p></div>` : ''}`,
      'Founder & Operations',
      { label: 'Open platform operations', url: `${appUrl()}/platform/tenants` },
    ),
    plainText(subject, [`Reference: ${refId}`, ...(details || []).map(([k, v]) => `${k}: ${v ?? ''}`), summary || '']),
  );
}

export async function sendFounderAccountEventEmail(
  event: string,
  email: string,
  displayName: string,
  provider: string,
  orgName?: string,
): Promise<boolean> {
  return sendOpsNotificationEmail(supportOpsEmail(), `${event}: ${displayName}`, `acct_${Date.now().toString(36)}`, [
    ['Event', event],
    ['Name', displayName],
    ['Email', email],
    ['Provider', provider],
    ['Workspace', orgName],
  ]);
}

export async function sendFounderBillingEventEmail(
  event: string,
  details: { organizationName?: string; plan?: string; amount?: string; reference?: string; invoiceNumber?: string; status?: string; email?: string },
): Promise<boolean> {
  return sendOpsNotificationEmail(supportOpsEmail(), `${event}${details.organizationName ? `: ${details.organizationName}` : ''}`, details.reference || details.invoiceNumber || `bill_${Date.now().toString(36)}`, [
    ['Event', event],
    ['Workspace', details.organizationName],
    ['Plan', details.plan],
    ['Amount', details.amount],
    ['Status', details.status],
    ['Customer email', details.email],
    ['Reference', details.reference],
    ['Invoice', details.invoiceNumber],
  ]);
}

export async function sendTaskDeadLetterEmail(to: string, taskId: string, error: string): Promise<boolean> {
  return send(
    to,
    `Agent task dead-lettered: ${cleanHeader(taskId)}`,
    shell(
      'Agent task dead-lettered',
      `${paragraph('An agent task stopped retrying after exhausting its attempts and needs operator review.')}${detailTable([
        ['Task', taskId],
        ['Last error', String(error).slice(0, 300)],
      ])}`,
      'Operations Alert',
      { label: 'Open Agent Control', url: `${appUrl()}/app/agent` },
    ),
  );
}
