import 'dotenv/config';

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

const RESEND_API_KEY = (process.env['RESEND_API_KEY'] || '').trim();
const RESEND_FROM = process.env['RESEND_FROM'] || 'Tessera by AI Azimara <contact@aiazimara.com>';
const RESEND_REPLY_TO = process.env['RESEND_REPLY_TO'] || 'founder@aiazimara.com';
export function appUrl(): string {
  return (process.env['APP_URL'] || 'https://tessera.aiazimara.com').trim().replace(/\/$/, '');
}

/** Routed owner for support/compliance/alert notifications (pilot on-call). */
export function supportOpsEmail(): string {
  return (process.env['SUPPORT_OPS_EMAIL'] || process.env['PLATFORM_ADMIN_EMAIL'] || 'otemaach@gmail.com').trim();
}

export function isEmailConfigured(): boolean {
  return RESEND_API_KEY.length > 0;
}

// Branded HTML shell matching the Tessera theme (aubergine + brass gold).
function shell(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${escHtml(title)}</title>
  <style>
    body{margin:0;padding:0;background:#F7F1EA;font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#211B1D;}
    .wrap{max-width:600px;margin:0 auto;padding:32px 24px;}
    .card{background:#FFFFFF;border:1px solid #DFD2C5;border-radius:6px;padding:32px 28px;}
    .mark{font-family:Georgia,serif;font-size:22px;font-weight:500;color:#F7F1EA;letter-spacing:-0.01em;}
    .head{background:#25161F;padding:20px 28px;border-radius:6px 6px 0 0;display:flex;align-items:center;gap:12px;}
    .title{font-family:Georgia,serif;font-size:20px;color:#211B1D;margin:0 0 12px;}
    .body{font-size:14px;line-height:1.6;color:#433438;}
    .btn{display:inline-block;background:#4B303B;color:#FBF7F2;text-decoration:none;padding:10px 20px;border-radius:4px;font-size:13px;font-weight:600;margin-top:16px;}
    .foot{font-size:11px;color:#614E53;margin-top:24px;text-align:center;}
    .accent{color:#8E623B;}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="head"><span class="mark">Tessera</span></div>
    <div class="card">
      <h1 class="title">${escHtml(title)}</h1>
      <div class="body">${body}</div>
    </div>
    <p class="foot">Tessera by AI Azimara · Enterprise Agentic Relationship Intelligence<br/>Discover privately. Evaluate intelligently. Request permission. Connect mutually.</p>
  </div>
</body>
</html>`;
}

async function send(to: string, subject: string, html: string): Promise<boolean> {
  if (!isEmailConfigured()) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: [to],
        reply_to: RESEND_REPLY_TO,
        subject: cleanHeader(subject),
        html,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      // Log status only (never recipient/content) so delivery failures are visible.
      console.error(`Email send failed (Resend HTTP ${res.status}).`);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Email send failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

// ── Event templates ──────────────────────────────────────────────────────────

export async function sendWelcomeEmail(to: string, name: string): Promise<boolean> {
  return send(to, 'Welcome to Tessera', shell('Welcome to Tessera', `<p>Hello ${escHtml(name)},</p><p>Your workspace is ready. Discover privately, evaluate intelligently, request permission, and connect mutually.</p><a class="btn" href="${escHtml(appUrl())}/app/home">Enter workspace</a>`));
}

export async function sendVerificationEmail(to: string, link: string): Promise<boolean> {
  return send(to, 'Verify your email — Tessera', shell('Verify your email', `<p>Please confirm your email address to activate your Tessera account.</p><a class="btn" href="${escHtml(link)}">Verify email</a><p class="accent">If you did not request this, you can ignore this message.</p>`));
}

export async function sendPasswordResetEmail(to: string, link: string): Promise<boolean> {
  return send(to, 'Reset your password — Tessera', shell('Reset your password', `<p>We received a request to reset your password. The link expires in 1 hour.</p><a class="btn" href="${escHtml(link)}">Reset password</a><p class="accent">If you did not request this, you can ignore this message.</p>`));
}

export async function sendIntroductionProposalEmail(to: string, title: string, summary: string): Promise<boolean> {
  return send(to, `New introduction proposal: ${escHtml(title)}`, shell('New introduction proposal', `<p>A new blind introduction proposal has been created for your review.</p><p><strong>${escHtml(title)}</strong></p><p>${escHtml(summary)}</p><a class="btn" href="${escHtml(appUrl())}/app/introductions">Review proposal</a>`));
}

export async function sendApprovalEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction approved: ${escHtml(title)}`, shell('Introduction approved', `<p>All required parties have approved the introduction. Identities will be revealed according to the consent protocol.</p><p><strong>${escHtml(title)}</strong></p><a class="btn" href="${escHtml(appUrl())}/app/introductions">Open introduction room</a>`));
}

export async function sendRevealEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Mutual reveal complete: ${escHtml(title)}`, shell('Mutual reveal complete', `<p>Both parties have mutually approved. The introduction room is now active.</p><p><strong>${escHtml(title)}</strong></p><a class="btn" href="${escHtml(appUrl())}/app/introductions">Open room</a>`));
}

export async function sendDeclineEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction declined: ${escHtml(title)}`, shell('Introduction declined', `<p>An introduction proposal has been declined. No identity was revealed.</p><p><strong>${escHtml(title)}</strong></p><a class="btn" href="${escHtml(appUrl())}/app/introductions">View queue</a>`));
}

export async function sendWithdrawalEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction withdrawn: ${escHtml(title)}`, shell('Introduction withdrawn', `<p>An introduction has been withdrawn before disclosure. Consent has been revoked.</p><p><strong>${escHtml(title)}</strong></p>`));
}

export async function sendExpirationEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction expired: ${escHtml(title)}`, shell('Introduction expired', `<p>An introduction proposal has expired without mutual approval. No identity was revealed.</p><p><strong>${escHtml(title)}</strong></p>`));
}

export async function sendMatchNotificationEmail(to: string, descriptor: string, score: number): Promise<boolean> {
  return send(to, 'New match candidate — Tessera', shell('New match candidate', `<p>A new explainable match has been identified.</p><p><strong>${escHtml(descriptor)}</strong></p><p>Composite score: ${escHtml(score)}</p><a class="btn" href="${escHtml(appUrl())}/app/matches">Review match</a>`));
}

export async function sendNotificationDigestEmail(to: string, count: number): Promise<boolean> {
  return send(to, `You have ${escHtml(count)} unread notifications — Tessera`, shell('Notification digest', `<p>You have ${escHtml(count)} unread notifications in your Tessera workspace.</p><a class="btn" href="${escHtml(appUrl())}/app/notifications">View notifications</a>`));
}

export async function sendBillingReceiptEmail(to: string, amount: string, plan: string): Promise<boolean> {
  return send(to, `Payment received — ${escHtml(plan)}`, shell('Payment received', `<p>Thank you. Your payment of ${escHtml(amount)} for the ${escHtml(plan)} plan has been processed.</p><a class="btn" href="${escHtml(appUrl())}/org/billing">View billing</a>`));
}

export async function sendPaymentFailedEmail(to: string, plan: string): Promise<boolean> {
  return send(to, `Action needed: payment failed for ${escHtml(plan)} — Tessera`, shell('Payment failed', `<p>We could not process the latest renewal for ${escHtml(plan)}. Your data is safe during the short grace period. Update billing to restore recurring billing.</p><a class="btn" href="${escHtml(appUrl())}/org/billing">Update billing</a>`));
}
export async function sendAccountDeletionScheduledEmail(to: string, name: string, scheduledFor: string): Promise<boolean> {
  return send(to, 'Account deletion scheduled — Tessera', shell('Account deletion scheduled', `<p>Hello ${escHtml(name)},</p><p>Your Tessera account deletion is scheduled for <strong>${escHtml(scheduledFor)}</strong>. You can cancel from Settings before then.</p>`));
}
export async function sendOpsNotificationEmail(to: string, subject: string, refId: string): Promise<boolean> {
  return send(to, `Operational notification: ${escHtml(subject)}`, shell('Operational notification', `<p>Operational notification for AI Azimara platform operations.</p><p><strong>${escHtml(subject)}</strong></p><p>Reference: ${escHtml(refId)}</p>`));
}

export async function sendSupportCaseEmail(to: string, subject: string, caseId: string): Promise<boolean> {
  return send(to, `Support case created: ${escHtml(subject)}`, shell('Support case created', `<p>Your support case has been logged.</p><p><strong>${escHtml(subject)}</strong></p><p>Case ID: ${escHtml(caseId)}</p><a class="btn" href="${escHtml(appUrl())}/app/settings">View case</a>`));
}

export async function sendInvitationEmail(to: string, orgName: string, link: string): Promise<boolean> {
  return send(to, `You're invited to ${escHtml(orgName)} on Tessera`, shell(`Invitation to ${orgName}`, `<p>You have been invited to join ${escHtml(orgName)} on Tessera.</p><a class="btn" href="${escHtml(link)}">Accept invitation</a>`));
}

export async function sendTaskDeadLetterEmail(to: string, taskId: string, error: string): Promise<boolean> {
  return send(to, `Agent task dead-lettered: ${cleanHeader(taskId)}`, shell('Agent task dead-lettered', `<p>An agent task stopped retrying after exhausting its attempts.</p><p><strong>Task:</strong> ${escHtml(taskId)}</p><p><strong>Last error:</strong> ${escHtml(String(error).slice(0, 300))}</p><a class="btn" href="${escHtml(appUrl())}/app/agent">Open Agent Control</a>`));
}

export async function sendContactConfirmationEmail(to: string, name: string): Promise<boolean> {
  return send(to, 'We received your inquiry — Tessera', shell('Inquiry received', `<p>Hello ${escHtml(name)},</p><p>Thank you for reaching out to the AI Azimara enterprise team. We have recorded your inquiry and will respond shortly.</p>`));
}

export async function sendComplianceRequestConfirmationEmail(to: string, name: string, requestType: string): Promise<boolean> {
  return send(to, `We received your ${escHtml(requestType)} request — Tessera`, shell('Compliance request received', `<p>Hello ${escHtml(name)},</p><p>Thank you for your ${escHtml(requestType)} request. The AI Azimara security team has recorded it and will respond via email.</p>`));
}