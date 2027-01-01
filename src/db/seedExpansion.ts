import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import * as s from './schema.ts';
import { generatePrefixedToken } from '../domain/securityGuards.ts';
import { encryptWebhookSecret } from '../server/services/webhookSecrets.ts';
import { encryptPiiField } from '../server/services/piiFieldEncryption.ts';

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 86_400_000);
}
function daysFromNow(n: number): Date {
  return new Date(Date.now() + n * 86_400_000);
}

export const DEFAULT_COMPLIANCE_CONTROLS = [
  { code: 'CC6.1', framework: 'SOC 2', title: 'Logical Access Controls', description: 'Every workspace API route verifies authentication and enforces organization & role boundaries.', status: 'implemented', owner: 'Platform Security' },
  { code: 'CC6.2', framework: 'SOC 2', title: 'Identity Provisioning & Revocation', description: 'Centralized member invitations, role assignment, and SCIM 2.0 bearer token provisioning endpoints.', status: 'implemented', owner: 'Identity Engineering' },
  { code: 'CC6.7', framework: 'SOC 2', title: 'Encryption in Transit', description: 'External agent endpoints and webhooks enforce HTTPS-only transport and HMAC signatures.', status: 'implemented', owner: 'Infrastructure' },
  { code: 'CC7.2', framework: 'SOC 2', title: 'Anomaly & Audit Monitoring', description: 'Append-only SHA-256 hash-chained audit ledger with on-demand integrity verification.', status: 'implemented', owner: 'Security Operations' },
  { code: 'CC8.1', framework: 'SOC 2', title: 'External Independent Audit', description: 'Formal Type I / Type II examination by an accredited independent CPA firm.', status: 'planned', owner: 'Compliance Lead' },
  { code: 'A.5.15', framework: 'ISO 27001', title: 'Access Control Policy', description: 'Least-privilege RBAC and five-tier per-field visibility classification across profiles and graphs.', status: 'implemented', owner: 'Platform Security' },
  { code: 'A.8.2', framework: 'ISO 27001', title: 'Privileged Access Rights', description: 'Agent autonomy strictly capped at Level 3; identity release requires explicit human approval.', status: 'implemented', owner: 'Governance' },
  { code: 'A.8.15', framework: 'ISO 27001', title: 'Logging & Tamper Evidence', description: 'Structured audit logs with correlation IDs and hash chaining per tenant.', status: 'implemented', owner: 'Security Operations' },
  { code: 'A.8.24', framework: 'ISO 27001', title: 'Use of Cryptography', description: 'SHA-256 token hashing for API keys, SCIM tokens, and invitations; HMAC-SHA256/512 webhook verification.', status: 'implemented', owner: 'Platform Security' },
  { code: 'A.5.36', framework: 'ISO 27001', title: 'Third-Party Certification Audit', description: 'Accredited registrar certification review (not yet conducted).', status: 'planned', owner: 'Compliance Lead' },
  { code: 'Art. 5', framework: 'GDPR', title: 'Data Minimization & Purpose Limitation', description: 'Metadata-first connector defaults; raw email body reading defaults to denied.', status: 'implemented', owner: 'Privacy Engineering' },
  { code: 'Art. 7', framework: 'GDPR', title: 'Demonstrable & Revocable Consent', description: 'Version-locked mutual-consent records with withdrawal prior to reveal and revocation tracking.', status: 'implemented', owner: 'Privacy Engineering' },
  { code: 'Art. 17', framework: 'GDPR', title: 'Right to Erasure (DSAR)', description: 'In-app data deletion request queue and suppression rule management.', status: 'in_progress', owner: 'Privacy Operations' },
  { code: 'Art. 20', framework: 'GDPR', title: 'Data Portability', description: 'One-click JSON export of permitted personal workspace records in the Privacy Center.', status: 'implemented', owner: 'Privacy Engineering' },
  { code: 'Art. 28', framework: 'GDPR', title: 'Processor DPA Execution', description: 'Customer-signed Data Processing Addendum workflow and transparent subprocessor registry.', status: 'customer_responsibility', owner: 'Legal & Privacy' },
  { code: 'NDPR 2.1', framework: 'NDPR', title: 'Lawful Basis & Explicit Consent', description: 'Blind discovery with explicit double-opt-in approval prior to disclosing identifying attributes.', status: 'implemented', owner: 'Privacy Engineering' },
  { code: 'NDPR 2.6', framework: 'NDPR', title: 'Data Protection Officer & Requests', description: 'Designated request intake for DSAR, DPA, and security pack inquiries.', status: 'implemented', owner: 'Privacy Operations' },
  { code: 'NDPR 4.1', framework: 'NDPR', title: 'Annual DPCO Audit Filing', description: 'Annual filing with a licensed Data Protection Compliance Organisation where applicable.', status: 'planned', owner: 'Legal & Privacy' },
];

export async function ensurePromoCodes(): Promise<void> {
  const promos = [
    { id: 'prm_tessera20', code: 'TESSERA20', description: '20% launch partner discount on any plan', discountPercent: 20, active: true, maxRedemptions: 500, redemptionCount: 0, expiresAt: daysFromNow(180), isDemo: false },
    { id: 'prm_azimara15', code: 'AZIMARA15', description: '15% AI Azimara ecosystem member credit', discountPercent: 15, active: true, maxRedemptions: 1000, redemptionCount: 0, expiresAt: daysFromNow(365), isDemo: false },
    { id: 'prm_founder10', code: 'FOUNDER10', description: '10% early-stage founder fellowship discount', discountPercent: 10, active: true, maxRedemptions: 300, redemptionCount: 0, expiresAt: daysFromNow(120), isDemo: false },
    { id: 'prm_annual25', code: 'ANNUAL25', description: '25% institutional multi-seat welcome code', discountPercent: 25, active: true, maxRedemptions: 100, redemptionCount: 0, expiresAt: daysFromNow(90), isDemo: false },
  ];
  for (const p of promos) {
    await db.insert(s.promoCodes).values(p).onConflictDoNothing();
  }
}

export async function seedComplianceControlsForOrg(orgId: string, isDemo: boolean): Promise<void> {
  const existing = await db
    .select({ id: s.complianceControls.id })
    .from(s.complianceControls)
    .where(eq(s.complianceControls.organizationId, orgId))
    .limit(1);
  if (existing.length > 0) return;

  await db.insert(s.complianceControls).values(
    DEFAULT_COMPLIANCE_CONTROLS.map((c, idx) => ({
      id: `cc_${orgId}_${idx + 1}`,
      organizationId: orgId,
      framework: c.framework,
      code: c.code,
      title: c.title,
      description: c.description,
      status: c.status,
      owner: c.owner,
      evidenceNote:
        c.status === 'implemented'
          ? 'Verified in server architecture and audit ledger (self-assessment; not third-party certified).'
          : c.status === 'planned'
            ? 'Scheduled pending formal external examination.'
            : 'Tracked by workspace compliance owner.',
      isDemo,
    })),
  ).onConflictDoNothing();
}

export async function ensureExpansionDemoSeed(demoOrgId: string, demoUserId: string): Promise<void> {
  await ensurePromoCodes();
  await seedComplianceControlsForOrg(demoOrgId, true);

  // Idempotent re-runs: all rows below use fixed ids with onConflictDoNothing,
  // so a partial previous run completes instead of early-returning here.
  // Billing profile & Paystack transactions
  await db.insert(s.billingProfiles).values({
    id: 'bp_demo_meridian',
    organizationId: demoOrgId,
    legalName: 'Meridian Capital Partners LLP',
    billingEmail: 'finance@meridian.example',
    addressLine: '14 Bishopsgate, Level 22',
    city: 'London',
    country: 'United Kingdom',
    taxId: 'GB-948271604',
    preferredCurrency: 'USD',
    lastCardBrand: 'Visa',
    lastCardLast4: '4081',
    lastCardBank: 'Paystack Sandbox Bank',
    isDemo: true,
  }).onConflictDoNothing();

  await db.insert(s.paystackTransactions).values([
    {
      id: 'ptx_demo_01',
      organizationId: demoOrgId,
      userId: demoUserId,
      reference: 'TSR-SBX-202611-8841',
      planKey: 'network',
      billingCycle: 'annual',
      currency: 'USD',
      amountMinor: 1344000,
      amountUsd: 13440,
      extraSeats: 0,
      addons: [],
      promoCode: null,
      discountMinor: 336000,
      channel: 'card',
      status: 'success',
      mode: 'sandbox',
      gatewayResponse: 'Approved (synthetic sandbox record)',
      paidAt: daysAgo(28),
      isDemo: true,
      createdAt: daysAgo(28),
    },
    {
      id: 'ptx_demo_02',
      organizationId: demoOrgId,
      userId: demoUserId,
      reference: 'TSR-SBX-202612-1092',
      planKey: 'network',
      billingCycle: 'monthly',
      currency: 'NGN',
      amountMinor: 28440000,
      amountUsd: 180,
      extraSeats: 0,
      addons: ['a2a_relay'],
      promoCode: null,
      discountMinor: 0,
      channel: 'bank_transfer',
      status: 'success',
      mode: 'sandbox',
      gatewayResponse: 'Approved add-on sample',
      paidAt: daysAgo(5),
      isDemo: true,
      createdAt: daysAgo(5),
    },
  ]).onConflictDoNothing();

  // Workspace invitations
  const inv1 = generatePrefixedToken('inv_demo_');
  const inv2 = generatePrefixedToken('inv_demo_');
  await db.insert(s.workspaceInvitations).values([
    {
      id: 'winv_demo_01',
      organizationId: demoOrgId,
      email: 'sophie.laurent@meridian.example',
      roleKey: 'relationship_manager',
      invitedByUserId: demoUserId,
      invitedByName: 'Elena Vance',
      tokenHash: inv1.hash,
      status: 'pending',
      expiresAt: daysFromNow(7),
      isDemo: true,
    },
    {
      id: 'winv_demo_02',
      organizationId: demoOrgId,
      email: 'david.adebayo@meridian.example',
      roleKey: 'member',
      invitedByUserId: demoUserId,
      invitedByName: 'Elena Vance',
      tokenHash: inv2.hash,
      status: 'pending',
      expiresAt: daysFromNow(10),
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // SSO config & SCIM log
  await db.insert(s.ssoConfigs).values({
    id: 'sso_demo_meridian',
    organizationId: demoOrgId,
    providerType: 'saml',
    enabled: false,
    enforceForDomain: false,
    allowAdminBypass: true,
    jitProvisioning: false,
    defaultRole: 'member',
    idpEntityId: 'https://www.okta.com/exk-meridian-sample',
    idpSsoUrl: 'https://meridian.okta.example/app/tessera/sso/saml',
    idpCertificate: '',
    oidcIssuerUrl: 'https://accounts.google.com',
    oidcClientId: '',
    allowedDomains: ['meridian.example'],
    domainVerifyToken: 'tessera-verify=meridian-9f4a2c8e1b7d',
    isDemo: true,
  }).onConflictDoNothing();

  const scimTok = generatePrefixedToken('scim_demo_');
  await db.insert(s.scimTokens).values({
    id: 'scim_tok_demo_01',
    organizationId: demoOrgId,
    label: 'Okta Directory Sync (sandbox sample)',
    tokenPrefix: scimTok.prefix,
    tokenHash: scimTok.hash,
    createdByUserId: demoUserId,
    revoked: false,
    lastUsedAt: daysAgo(2),
    isDemo: true,
  }).onConflictDoNothing();

  await db.insert(s.scimSyncLogs).values([
    {
      id: 'scim_log_demo_01',
      organizationId: demoOrgId,
      method: 'GET',
      resourcePath: '/api/scim/v2/Users',
      statusCode: 200,
      summary: 'Listed 2 provisioned tenant directory users.',
      isDemo: true,
      createdAt: daysAgo(2),
    },
  ]).onConflictDoNothing();

  // API keys & outbound webhooks
  const ak1 = generatePrefixedToken('tsk_demo_');
  const wh1 = generatePrefixedToken('whsec_demo_');
  await db.insert(s.apiKeys).values({
    id: 'ak_demo_01',
    organizationId: demoOrgId,
    userId: demoUserId,
    name: 'Portfolio Analytics Read-Only',
    keyPrefix: ak1.prefix,
    keyHash: ak1.hash,
    scopes: ['read:intents', 'read:introductions', 'read:network'],
    revoked: false,
    expiresAt: daysFromNow(180),
    lastUsedAt: daysAgo(1),
    isDemo: true,
  }).onConflictDoNothing();

  await db.insert(s.webhookEndpoints).values({
    id: 'whe_demo_01',
    organizationId: demoOrgId,
    url: 'https://hooks.meridian.example/tessera/events',
    description: 'Internal CRM consent sync listener',
    events: ['introduction.revealed', 'introduction.declined', 'billing.payment_settled', 'consent.revoked'],
    signingSecret: encryptWebhookSecret(wh1.raw),
    secretPrefix: wh1.prefix,
    active: true,
    isDemo: true,
  }).onConflictDoNothing();

  await db.insert(s.webhookDeliveries).values([
    {
      id: 'whd_demo_01',
      endpointId: 'whe_demo_01',
      organizationId: demoOrgId,
      eventType: 'introduction.revealed',
      statusCode: 200,
      success: true,
      latencyMs: 118,
      responsePreview: '{"received":true} (sandbox delivery sample)',
      payloadSummary: 'intro_demo_active transitioned to introduction_active',
      isDemo: true,
      createdAt: daysAgo(1),
    },
    {
      id: 'whd_demo_02',
      endpointId: 'whe_demo_01',
      organizationId: demoOrgId,
      eventType: 'billing.payment_settled',
      statusCode: 200,
      success: true,
      latencyMs: 94,
      responsePreview: '{"received":true} (sandbox delivery sample)',
      payloadSummary: 'Paystack reference TSR-SBX-202612-1092 settled',
      isDemo: true,
      createdAt: daysAgo(5),
    },
  ]).onConflictDoNothing();

  await db.insert(s.webhookEvents).values({
    id: 'wev_demo_paystack_01',
    organizationId: demoOrgId,
    providerKey: 'paystack',
    eventType: 'charge.success',
    signatureVerified: true,
    status: 'processed',
    payloadSummary: 'Reference TSR-SBX-202611-8841 · Network Annual (USD 13,440)',
    createdAt: daysAgo(28),
  }).onConflictDoNothing();

  // Intro & outreach templates
  await db.insert(s.introTemplates).values([
    {
      id: 'tpl_demo_01',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: 'Double Opt-In Investor Inquiry',
      category: 'double_opt_in',
      subject: 'Private introduction inquiry: {{topic}}',
      body: 'I am exploring a focused conversation around {{topic}}. Our shared overlap points to {{mutual_signal}}. No identifying details are shared until both sides approve this proposal version.',
      isFavorite: true,
      usageCount: 12,
      isShared: true,
      isDemo: true,
    },
    {
      id: 'tpl_demo_02',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: 'Warm Connector Sign-Off Request',
      category: 'connector_ask',
      subject: 'Quick permission check before introducing {{recipient}}',
      body: 'Hi {{connector}}, both principals expressed interest in a discreet introduction on {{topic}} because of {{mutual_signal}}. Would you be comfortable approving this connector-gated introduction?',
      isFavorite: true,
      usageCount: 8,
      isShared: true,
      isDemo: true,
    },
    {
      id: 'tpl_demo_03',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: '30-Minute Exploratory Agenda',
      category: 'meeting_agenda',
      subject: 'Brief agenda: {{topic}}',
      body: '1. Context & current priorities (8 min)\n2. Specific overlap around {{mutual_signal}} (14 min)\n3. Concrete next step or graceful pass (8 min)',
      isFavorite: false,
      usageCount: 15,
      isShared: true,
      isDemo: true,
    },
    {
      id: 'tpl_demo_04',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: 'Post-Meeting Thoughtful Follow-Up',
      category: 'follow_up',
      subject: 'Thank you — next step on {{topic}}',
      body: 'Thank you for the thoughtful exchange today, {{recipient}}. As discussed, I will share the concise summary on {{mutual_signal}} by Thursday and let you set the pace.',
      isFavorite: false,
      usageCount: 9,
      isShared: true,
      isDemo: true,
    },
    {
      id: 'tpl_demo_05',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: 'Gracious Blind Decline Note',
      category: 'decline_note',
      subject: 'Pass for now',
      body: 'Thank you for the thoughtful proposal around {{topic}}. Our current mandate capacity is committed elsewhere this quarter, so we will step back while keeping identities private.',
      isFavorite: false,
      usageCount: 4,
      isShared: true,
      isDemo: true,
    },
    {
      id: 'tpl_demo_06',
      organizationId: demoOrgId,
      userId: demoUserId,
      title: 'Private Salon Roundtable Invitation',
      category: 'double_opt_in',
      subject: 'Invitation: {{topic}} roundtable',
      body: 'We are convening twelve principals off-the-record to discuss {{topic}}. Attendees may opt into blind pre-event matching without exposing the guest roster.',
      isFavorite: false,
      usageCount: 6,
      isShared: true,
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // Meetings
  await db.insert(s.meetings).values([
    {
      id: 'mtg_demo_01',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Confidential Computing Advisory Exchange',
      attendeeLabel: 'Prof. Henrik Lindholm (Enclave Labs)',
      scheduledAt: daysFromNow(2),
      durationMinutes: 30,
      timezone: 'Europe/London',
      locationOrLink: 'Private video room (link posted 15 min prior)',
      agenda: 'Review institutional TEE deployment requirements and advisory availability for Q1.',
      status: 'confirmed',
      isDemo: true,
    },
    {
      id: 'mtg_demo_02',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Grid Storage Series A Diligence Call',
      attendeeLabel: 'Claire Moreau (Advisor) · Post-connector pending',
      scheduledAt: daysFromNow(5),
      durationMinutes: 45,
      timezone: 'Europe/Zurich',
      locationOrLink: 'Pending connector approval',
      agenda: 'Walk through European utility pilot contracts and software margin profile.',
      status: 'proposed',
      isDemo: true,
    },
    {
      id: 'mtg_demo_03',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Sovereign Cloud Ecosystem Debrief',
      attendeeLabel: 'Sofia Conti',
      scheduledAt: daysAgo(6),
      durationMinutes: 30,
      timezone: 'Europe/Rome',
      locationOrLink: 'Completed via video',
      agenda: 'Captured follow-up design partner introductions for Q1.',
      status: 'completed',
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // Follow-up tasks
  await db.insert(s.followUpTasks).values([
    {
      id: 'ftsk_demo_01',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Review East Africa distribution blind proposal v1',
      notes: 'Counterparty already approved. Verify overlap summary before deciding.',
      priority: 'high',
      status: 'open',
      dueAt: daysFromNow(1),
      linkedType: 'introduction',
      linkedId: 'intro_demo_blind',
      linkedLabel: 'East Africa distribution introduction',
      isDemo: true,
    },
    {
      id: 'ftsk_demo_02',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Send concise prep memo ahead of Henrik Lindholm call',
      notes: 'Include two technical diligence questions on enclave attestation.',
      priority: 'high',
      status: 'open',
      dueAt: daysAgo(1), // overdue!
      linkedType: 'meeting',
      linkedId: 'mtg_demo_01',
      linkedLabel: 'Confidential Computing Advisory Exchange',
      isDemo: true,
    },
    {
      id: 'ftsk_demo_03',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Share Okta SAML SP metadata XML with IT security',
      notes: 'Download from Security & SSO tab and attach to internal ticket.',
      priority: 'medium',
      status: 'open',
      dueAt: daysFromNow(4),
      isDemo: true,
    },
    {
      id: 'ftsk_demo_04',
      organizationId: demoOrgId,
      ownerUserId: demoUserId,
      title: 'Check in with Sofia Conti on Q1 sovereign cloud pilot',
      notes: 'Two-week post-introduction follow-up.',
      priority: 'low',
      status: 'done',
      dueAt: daysAgo(3),
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // Curated salon events
  await db.insert(s.salonEvents).values([
    {
      id: 'evt_demo_01',
      organizationId: demoOrgId,
      hostUserId: demoUserId,
      title: 'Lagos Cross-Border Infrastructure Salon',
      description: 'An off-the-record twelve-seat dinner for clearing operators, fintech founders, and institutional backers across West and East Africa.',
      format: 'dinner',
      location: 'Victoria Island, Lagos',
      startsAt: daysFromNow(14),
      capacity: 12,
      matchingEnabled: true,
      isDemo: true,
    },
    {
      id: 'evt_demo_02',
      organizationId: demoOrgId,
      hostUserId: demoUserId,
      title: 'Zurich Grid-Scale Energy Roundtable',
      description: 'Working session on European utility storage software, interconnection queues, and Series A/B co-investment syndication.',
      format: 'roundtable',
      location: 'Paradeplatz, Zurich',
      startsAt: daysFromNow(26),
      capacity: 18,
      matchingEnabled: true,
      isDemo: true,
    },
    {
      id: 'evt_demo_03',
      organizationId: demoOrgId,
      hostUserId: demoUserId,
      title: 'Sovereign AI & Privacy Governance Briefing',
      description: 'Virtual briefing exploring institutional agent governance, A2A trust boundaries, and mutual-consent architectures.',
      format: 'virtual',
      location: 'Private video salon (UTC)',
      startsAt: daysFromNow(9),
      capacity: 40,
      matchingEnabled: true,
      isDemo: true,
    },
  ]).onConflictDoNothing();

  await db.insert(s.salonEventRsvps).values([
    { id: 'rsvp_demo_01', eventId: 'evt_demo_01', userId: demoUserId, status: 'attending', openToBlindMatch: true },
    { id: 'rsvp_demo_02', eventId: 'evt_demo_03', userId: demoUserId, status: 'interested', openToBlindMatch: true },
  ]).onConflictDoNothing();

  // Endorsements & referral link
  await db.insert(s.endorsements).values([
    {
      id: 'end_demo_01',
      organizationId: demoOrgId,
      authorUserId: demoUserId,
      authorName: 'Elena Vance',
      targetName: 'Claire Moreau',
      domain: 'Climate Infrastructure',
      note: 'Exceptionally thoughtful connector across European grid operators; never makes an unvetted introduction.',
      isDemo: true,
    },
    {
      id: 'end_demo_02',
      organizationId: demoOrgId,
      authorUserId: demoUserId,
      authorName: 'Elena Vance',
      targetName: 'Prof. Henrik Lindholm',
      domain: 'Confidential Computing',
      note: 'Rare combination of deep cryptographic rigor and pragmatic enterprise deployment judgment.',
      isDemo: true,
    },
  ]).onConflictDoNothing();

  await db.insert(s.referralLinks).values({
    id: 'ref_demo_elena',
    organizationId: demoOrgId,
    ownerUserId: demoUserId,
    code: 'MERIDIAN-ELENA-26',
    label: 'Partner fellowship referral',
    clicks: 19,
    signups: 4,
    isDemo: true,
  }).onConflictDoNothing();

  // Saved views
  await db.insert(s.savedViews).values([
    { id: 'sv_demo_01', organizationId: demoOrgId, userId: demoUserId, module: 'introductions', name: 'Pending my approval', filters: { tab: 'pending' } },
    { id: 'sv_demo_02', organizationId: demoOrgId, userId: demoUserId, module: 'tasks', name: 'High priority open', filters: { priority: 'high', status: 'open' } },
  ]).onConflictDoNothing();

  // Synthetic Platform Ops request queue items (strictly isDemo=true)
  const contactRequestSeeds = [
    {
      id: 'creq_demo_01',
      organizationId: demoOrgId,
      requestType: 'demo',
      fullName: 'Tunde Adeyemi',
      email: 'tunde@savannahventures.example',
      organizationName: 'Savannah Ventures',
      roleTitle: 'Managing Director',
      audience: 'Investors',
      message: 'Evaluating Tessera Network tier for 35 investment partners and portfolio advisors across Lagos and London.',
      status: 'received',
      reviewNote: '',
      isDemo: true,
      createdAt: daysAgo(1),
    },
    {
      id: 'creq_demo_02',
      organizationId: demoOrgId,
      requestType: 'enterprise',
      fullName: 'Miriam Lindqvist',
      email: 'miriam@nordicguild.example',
      organizationName: 'Nordic Founders Guild',
      roleTitle: 'Head of Community',
      audience: 'Communities',
      message: 'Interested in SAML 2.0 federation, SCIM provisioning, and annual NGN/USD Paystack billing for 180 members.',
      status: 'qualified',
      reviewNote: 'Enterprise architecture overview scheduled with security team.',
      isDemo: true,
      createdAt: daysAgo(3),
    },
    {
      id: 'creq_demo_03',
      organizationId: demoOrgId,
      requestType: 'contact',
      fullName: 'David Mensah',
      email: 'david@accracapital.example',
      organizationName: 'Accra Capital Desk',
      roleTitle: 'Operations Lead',
      audience: 'Enterprise',
      message: 'Question regarding data residency in europe-west2 and 7-year audit archive add-on.',
      status: 'scheduled',
      reviewNote: '30-minute walkthrough booked for Thursday 11:00 UTC.',
      isDemo: true,
      createdAt: daysAgo(5),
    },
  ];
  await db.insert(s.contactRequests).values(
    contactRequestSeeds.map((r) => ({
      ...r,
      message: encryptPiiField('contactRequest.message', r.id, r.message),
      reviewNote: encryptPiiField('contactRequest.reviewNote', r.id, r.reviewNote),
    })),
  ).onConflictDoNothing();

  const complianceRequestSeeds = [
    {
      id: 'cmpr_demo_01',
      organizationId: demoOrgId,
      requestType: 'security_pack',
      requesterName: 'Elena Vance',
      requesterEmail: 'elena@meridian.example',
      companyName: 'Meridian Capital Partners',
      notes: 'Annual LP diligence request for architecture brief, subprocessor list, and self-assessment questionnaire.',
      status: 'in_review',
      reviewNote: 'Preparing current questionnaire export.',
      isDemo: true,
      createdAt: daysAgo(2),
    },
    {
      id: 'cmpr_demo_02',
      organizationId: null,
      requestType: 'dpa',
      requesterName: 'Miriam Lindqvist',
      requesterEmail: 'legal@nordicguild.example',
      companyName: 'Nordic Founders Guild',
      notes: 'Requesting countersigned DPA draft ahead of Enterprise onboarding.',
      status: 'received',
      reviewNote: '',
      isDemo: true,
      createdAt: daysAgo(1),
    },
  ];
  await db.insert(s.complianceRequests).values(
    complianceRequestSeeds.map((r) => ({
      ...r,
      notes: encryptPiiField('complianceRequest.notes', r.id, r.notes),
      reviewNote: encryptPiiField('complianceRequest.reviewNote', r.id, r.reviewNote),
    })),
  ).onConflictDoNothing();
}
