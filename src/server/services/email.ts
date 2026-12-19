import 'dotenv/config';

const RESEND_API_KEY = (process.env['RESEND_API_KEY'] || '').trim();
const RESEND_FROM = process.env['RESEND_FROM'] || 'Tessera by AI Azimara <contact@tessera.aiazimara.com>';
const RESEND_REPLY_TO = process.env['RESEND_REPLY_TO'] || 'founder@aiazimara.com';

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
  <title>${title}</title>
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
      <h1 class="title">${title}</h1>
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
      body: JSON.stringify({ from: RESEND_FROM, to: [to], reply_to: RESEND_REPLY_TO, subject, html }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── Event templates ──────────────────────────────────────────────────────────

export async function sendWelcomeEmail(to: string, name: string): Promise<boolean> {
  return send(to, 'Welcome to Tessera', shell('Welcome to Tessera', `<p>Hello ${name},</p><p>Your workspace is ready. Discover privately, evaluate intelligently, request permission, and connect mutually.</p><a class="btn" href="https://tessera.aiazimara.com/app/home">Enter workspace</a>`));
}

export async function sendVerificationEmail(to: string, link: string): Promise<boolean> {
  return send(to, 'Verify your email — Tessera', shell('Verify your email', `<p>Please confirm your email address to activate your Tessera account.</p><a class="btn" href="${link}">Verify email</a><p class="accent">If you did not request this, you can ignore this message.</p>`));
}

export async function sendPasswordResetEmail(to: string, link: string): Promise<boolean> {
  return send(to, 'Reset your password — Tessera', shell('Reset your password', `<p>We received a request to reset your password. The link expires in 1 hour.</p><a class="btn" href="${link}">Reset password</a><p class="accent">If you did not request this, you can ignore this message.</p>`));
}

export async function sendIntroductionProposalEmail(to: string, title: string, summary: string): Promise<boolean> {
  return send(to, `New introduction proposal: ${title}`, shell('New introduction proposal', `<p>A new blind introduction proposal has been created for your review.</p><p><strong>${title}</strong></p><p>${summary}</p><a class="btn" href="https://tessera.aiazimara.com/app/introductions">Review proposal</a>`));
}

export async function sendApprovalEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction approved: ${title}`, shell('Introduction approved', `<p>All required parties have approved the introduction. Identities will be revealed according to the consent protocol.</p><p><strong>${title}</strong></p><a class="btn" href="https://tessera.aiazimara.com/app/introductions">Open introduction room</a>`));
}

export async function sendRevealEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Mutual reveal complete: ${title}`, shell('Mutual reveal complete', `<p>Both parties have mutually approved. The introduction room is now active.</p><p><strong>${title}</strong></p><a class="btn" href="https://tessera.aiazimara.com/app/introductions">Open room</a>`));
}

export async function sendDeclineEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction declined: ${title}`, shell('Introduction declined', `<p>An introduction proposal has been declined. No identity was revealed.</p><p><strong>${title}</strong></p><a class="btn" href="https://tessera.aiazimara.com/app/introductions">View queue</a>`));
}

export async function sendWithdrawalEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction withdrawn: ${title}`, shell('Introduction withdrawn', `<p>An introduction has been withdrawn before disclosure. Consent has been revoked.</p><p><strong>${title}</strong></p>`));
}

export async function sendExpirationEmail(to: string, title: string): Promise<boolean> {
  return send(to, `Introduction expired: ${title}`, shell('Introduction expired', `<p>An introduction proposal has expired without mutual approval. No identity was revealed.</p><p><strong>${title}</strong></p>`));
}

export async function sendMatchNotificationEmail(to: string, descriptor: string, score: number): Promise<boolean> {
  return send(to, 'New match candidate — Tessera', shell('New match candidate', `<p>A new explainable match has been identified.</p><p><strong>${descriptor}</strong></p><p>Composite score: ${score}</p><a class="btn" href="https://tessera.aiazimara.com/app/matches">Review match</a>`));
}

export async function sendNotificationDigestEmail(to: string, count: number): Promise<boolean> {
  return send(to, `You have ${count} unread notifications — Tessera`, shell('Notification digest', `<p>You have ${count} unread notifications in your Tessera workspace.</p><a class="btn" href="https://tessera.aiazimara.com/app/notifications">View notifications</a>`));
}

export async function sendBillingReceiptEmail(to: string, amount: string, plan: string): Promise<boolean> {
  return send(to, `Payment received — ${plan}`, shell('Payment received', `<p>Thank you. Your payment of ${amount} for the ${plan} plan has been processed.</p><a class="btn" href="https://tessera.aiazimara.com/org/billing">View billing</a>`));
}

export async function sendSupportCaseEmail(to: string, subject: string, caseId: string): Promise<boolean> {
  return send(to, `Support case created: ${subject}`, shell('Support case created', `<p>Your support case has been logged.</p><p><strong>${subject}</strong></p><p>Case ID: ${caseId}</p><a class="btn" href="https://tessera.aiazimara.com/org/support">View case</a>`));
}

export async function sendInvitationEmail(to: string, orgName: string, link: string): Promise<boolean> {
  return send(to, `You're invited to ${orgName} on Tessera`, shell(`Invitation to ${orgName}`, `<p>You have been invited to join ${orgName} on Tessera.</p><a class="btn" href="${link}">Accept invitation</a>`));
}

export async function sendContactConfirmationEmail(to: string, name: string): Promise<boolean> {
  return send(to, 'We received your inquiry — Tessera', shell('Inquiry received', `<p>Hello ${name},</p><p>Thank you for reaching out to the AI Azimara enterprise team. We have recorded your inquiry and will respond shortly.</p>`));
}