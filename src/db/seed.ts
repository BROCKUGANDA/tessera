import crypto from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import * as s from './schema.ts';
import { computeAuditEventHash, internalTestAgentBaseUrl } from '../domain/securityGuards.ts';
import { clampTrialEndsAt } from '../domain/subscriptionAccess.ts';
import { encryptPiiField } from '../server/services/piiFieldEncryption.ts';
import {
  ensureExpansionDemoSeed,
  ensurePromoCodes,
  seedComplianceControlsForOrg,
} from './seedExpansion.ts';

export const DEMO_ORG_ID = 'org_demo_meridian';
export const DEMO_ORG_SECONDARY_ID = 'org_demo_helios';
export const DEMO_USER_ID = 'usr_demo_elena';
export const DEMO_USER_UID = 'demo_elena_vance';
export const DEMO_COLLEAGUE_ID = 'usr_demo_marcus';
export const DEMO_HELIOS_USER_ID = 'usr_demo_amara';

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 86_400_000);
}
function daysFromNow(n: number): Date {
  return new Date(Date.now() + n * 86_400_000);
}

export async function ensureRolesAndFlags(): Promise<void> {
  const roleRows = [
    { id: 'role_member', key: 'member', label: 'Team Member', description: 'Individual professional with private profile and agent controls.' },
    { id: 'role_rm', key: 'relationship_manager', label: 'Relationship Manager', description: 'Manages portfolios, intermediary paths, and introductions.' },
    { id: 'role_ext', key: 'external_participant', label: 'External Participant', description: 'Invited party reviewing anonymized introduction proposals.' },
    { id: 'role_org_admin', key: 'org_admin', label: 'Enterprise Administrator', description: 'Configures tenant policies, teams, integrations, audit, and billing.' },
    { id: 'role_platform', key: 'platform_admin', label: 'Platform Operations', description: 'Operates multi-tenant platform aggregates without private graph access.' },
  ];
  for (const r of roleRows) {
    await db.insert(s.roles).values(r).onConflictDoNothing();
  }

  const flagRows = [
    { id: 'ff_a2a', key: 'a2a_federation', label: 'Federated A2A Gateway', description: 'Allow policy-approved external agent discovery over signed A2A.', enabled: true, scope: 'global' },
    { id: 'ff_mcp', key: 'mcp_tool_layer', label: 'MCP Tool Integration', description: 'Expose authorized internal tools to agents via MCP.', enabled: true, scope: 'global' },
    { id: 'ff_ai_extract', key: 'gemini_intent_structuring', label: 'AI Intent Structuring', description: 'Use Gemini to parse natural-language relationship objectives.', enabled: true, scope: 'global' },
    { id: 'ff_connector', key: 'intermediary_approval_gate', label: 'Intermediary Approval Gate', description: 'Require warm connector approval before releasing connector-backed intros.', enabled: true, scope: 'global' },
    { id: 'ff_scim', key: 'scim_provisioning', label: 'SCIM 2.0 Provisioning', description: 'Automated enterprise directory lifecycle sync (requires customer IdP).', enabled: false, scope: 'enterprise' },
  ];
  for (const f of flagRows) {
    await db.insert(s.featureFlags).values(f).onConflictDoNothing();
  }

  const skillRows = [
    { id: 'sk_climate', name: 'Climate Infrastructure', domain: 'Climate Tech' },
    { id: 'sk_grid', name: 'Grid Storage Software', domain: 'Climate Tech' },
    { id: 'sk_conf', name: 'Confidential Computing', domain: 'Security' },
    { id: 'sk_fintech', name: 'Cross-Border Payments', domain: 'Financial Infrastructure' },
    { id: 'sk_ai_infra', name: 'Distributed AI Systems', domain: 'AI Infrastructure' },
    { id: 'sk_health', name: 'Clinical Data Platforms', domain: 'Healthcare Tech' },
  ];
  for (const sk of skillRows) {
    await db.insert(s.skills).values(sk).onConflictDoNothing();
  }
}

// Per-process guard: once the demo tenant is verified/seeded, requireAuth does
// not need to re-run the idempotent expansion seed + demo marking on every
// sandbox API request. `forceReset` clears it and re-seeds from scratch.
let demoWorkspaceReady = false;

/** Keep the internal A2A test agent's URLs on this server's own port/base so a
 * spare-port boot repairs rows seeded by an older pinned-port boot. */
export async function ensureDemoTestAgentUrls(): Promise<void> {
  const testAgentBase = internalTestAgentBaseUrl();
  await db
    .update(s.remoteAgents)
    .set({
      endpointUrl: `${testAgentBase}/api/a2a/remote-test-agent/tasks`,
      agentCardUrl: `${testAgentBase}/api/a2a/remote-test-agent/.well-known/agent.json`,
      lastVerifiedAt: new Date(),
    })
    .where(eq(s.remoteAgents.id, 'ra_demo_helios'));
}

export async function seedDemoWorkspace(forceReset = false): Promise<void> {
  await ensureDemoTestAgentUrls();
  if (!forceReset && demoWorkspaceReady) return;
  if (forceReset) demoWorkspaceReady = false;
  await ensureRolesAndFlags();

  const existing = await db
    .select({ id: s.organizations.id })
    .from(s.organizations)
    .where(eq(s.organizations.id, DEMO_ORG_ID));

  if (existing.length > 0 && !forceReset) {
    await ensureExpansionDemoSeed(DEMO_ORG_ID, DEMO_USER_ID);
    await markDemoTenantRows();
    demoWorkspaceReady = true;
    return;
  }

  if (forceReset && existing.length > 0) {
    // Delete demo orgs; cascading FKs remove all child rows cleanly. The org
    // delete cascades into the immutable financial/usage tables, so the org
    // deletes run in one transaction that opts into the role-gated demo-reset
    // trigger bypass (migration 20270130_demo_reset_bypass). set_config(...,true)
    // is transaction-local and never persists to the session.
    await db.delete(s.contactRequests).where(eq(s.contactRequests.isDemo, true));
    await db.delete(s.complianceRequests).where(eq(s.complianceRequests.isDemo, true));
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.demo_reset', 'on', true)`);
      await tx.delete(s.organizations).where(eq(s.organizations.id, DEMO_ORG_ID));
      await tx.delete(s.organizations).where(eq(s.organizations.id, DEMO_ORG_SECONDARY_ID));
    });
    await db.delete(s.users).where(eq(s.users.id, DEMO_USER_ID));
    await db.delete(s.users).where(eq(s.users.id, DEMO_COLLEAGUE_ID));
    await db.delete(s.users).where(eq(s.users.id, DEMO_HELIOS_USER_ID));
    await deleteDemoUserRows();
  }

  // 1. Organizations (primary demo tenant + secondary isolated tenant)
  await db.insert(s.organizations).values([
    {
      id: DEMO_ORG_ID,
      slug: 'meridian-capital-demo',
      name: 'Meridian Capital Partners',
      domain: 'meridian.example',
      domainVerified: true,
      industry: 'Venture Capital & Private Equity',
      sizeTier: '11-50',
      region: 'Europe & UK',
      planTier: 'network',
      status: 'active',
      retentionDays: 730,
      policies: {
        requireBlindMutualConsent: true,
        requireConnectorApproval: true,
        allowExternalA2A: true,
        maxAgentAutonomy: 3,
        metadataOnlyEmailDefault: true,
        repeatedDeclineSuppressionDays: 180,
        requireSeparateContactConsent: true,
        personalNetworkOptInRequired: true,
      },
      federatedPeers: ['Helios Research Institute', 'Nordic Climate Syndicate', 'East Africa Founders Forum'],
      isDemo: true,
    },
    {
      id: DEMO_ORG_SECONDARY_ID,
      slug: 'helios-research-demo',
      name: 'Helios Research Institute',
      domain: 'helios.example',
      domainVerified: true,
      industry: 'Research & Innovation Ecosystem',
      sizeTier: '51-200',
      region: 'Europe',
      planTier: 'enterprise',
      status: 'active',
      retentionDays: 730,
      policies: {
        requireBlindMutualConsent: true,
        maxAgentAutonomy: 2,
      },
      federatedPeers: ['Meridian Capital Partners'],
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // 2. Users
  await db.insert(s.users).values([
    {
      id: DEMO_USER_ID,
      uid: DEMO_USER_UID,
      email: 'elena.vance@meridian.example',
      displayName: 'Elena Vance',
      emailVerified: true,
      platformRole: 'user',
      status: 'active',
      onboardingCompleted: true,
      activeOrganizationId: DEMO_ORG_ID,
      isDemo: true,
    },
    {
      id: DEMO_COLLEAGUE_ID,
      uid: 'demo_marcus_okafor',
      email: 'marcus.okafor@meridian.example',
      displayName: 'Marcus Okafor',
      emailVerified: true,
      platformRole: 'user',
      status: 'active',
      onboardingCompleted: true,
      activeOrganizationId: DEMO_ORG_ID,
      isDemo: true,
    },
    {
      id: DEMO_HELIOS_USER_ID,
      uid: 'demo_amara_diallo',
      email: 'amara.diallo@helios.example',
      displayName: 'Dr. Amara Diallo',
      emailVerified: true,
      platformRole: 'user',
      status: 'active',
      onboardingCompleted: true,
      activeOrganizationId: DEMO_ORG_SECONDARY_ID,
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // 3. Profiles
  await db.insert(s.userProfiles).values([
    {
      id: 'prof_demo_elena',
      userId: DEMO_USER_ID,
      fullName: 'Elena Vance',
      title: 'Managing Partner',
      currentOrganization: 'Meridian Capital Partners',
      bio: 'Leading Series A investments across European climate infrastructure, financial infrastructure, and privacy-preserving compute. Prefer discreet, deeply researched introductions backed by clear mutual intent.',
      professionalHistory: [
        { role: 'Managing Partner', org: 'Meridian Capital Partners', period: '2022–Present' },
        { role: 'Principal, Climate & Energy', org: 'Northbridge Ventures', period: '2018–2022' },
        { role: 'VP Strategy', org: 'Kestrel Grid Systems', period: '2014–2018' },
      ],
      industries: ['Climate Tech', 'Financial Infrastructure', 'AI Infrastructure'],
      regions: ['United Kingdom', 'Western Europe', 'Nordics', 'East Africa'],
      expertise: ['Series A Capital Allocation', 'Grid Storage Software', 'Board Governance', 'Enterprise Design Partnerships'],
      activeProjects: ['Meridian Fund III Deployment', 'European Grid Resilience Roundtable'],
      interests: ['Confidential computing', 'Industrial decarbonization', 'Cross-border settlement rails'],
      languages: ['English', 'French'],
      preferredIntroTypes: ['Founder meeting', 'Co-investor diligence', 'Research commercialization', 'Advisory'],
      preferredChannels: ['Tessera introduction room', 'Calendar invite after approval'],
      preferredMeetingFormats: ['30-minute video briefing', 'In-person coffee in London'],
      availabilityStatus: 'selective',
      boundaries: 'Maximum 4 new introductions per week. No unsolicited token raises or cold agency pitches.',
      verificationStatus: 'verified',
      fieldVisibility: {
        fullName: 'public',
        title: 'public',
        currentOrganization: 'public',
        bio: 'approved_network',
        industries: 'public',
        regions: 'public',
        expertise: 'approved_network',
        activeProjects: 'private_agent',
        boundaries: 'private_agent',
        privateAgentNotes: 'private_agent',
        neverMatchNotes: 'never_match',
      },
      privateAgentNotes: encryptPiiField(
        'userProfile.privateAgentNotes',
        'prof_demo_elena',
        'Prioritize founders who already have at least two signed European utility pilots. Open to syndicating with specialist climate funds in Zurich and Stockholm.',
      ),
      neverMatchNotes: 'Confidential portfolio succession discussion with Kestrel legacy shareholders — never surface in discovery.',
    },
  ]).onConflictDoNothing();

  // 4. Teams & Memberships
  await db.insert(s.teams).values([
    { id: 'team_demo_inv', organizationId: DEMO_ORG_ID, name: 'Investment Partnership', department: 'Investments', description: 'Partners and principals evaluating Series A–B deals.', isDemo: true },
    { id: 'team_demo_plat', organizationId: DEMO_ORG_ID, name: 'Platform & Talent', department: 'Portfolio Support', description: 'Executive search, design partners, and advisor introductions.', isDemo: true },
    { id: 'team_demo_gov', organizationId: DEMO_ORG_ID, name: 'Risk & Governance', department: 'Operations', description: 'Privacy policy, LP reporting, and federated trust oversight.', isDemo: true },
    { id: 'team_demo_helios', organizationId: DEMO_ORG_SECONDARY_ID, name: 'Applied Cryptography Lab', department: 'Research', description: 'Confidential computing and verifiable execution.', isDemo: true },
  ]).onConflictDoNothing();

  await db.insert(s.organizationMembers).values([
    { id: 'om_demo_elena', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, teamId: 'team_demo_inv', roleKey: 'org_admin', department: 'Investments', sharePersonalNetworkForOrg: true, status: 'active' },
    { id: 'om_demo_marcus', organizationId: DEMO_ORG_ID, userId: DEMO_COLLEAGUE_ID, teamId: 'team_demo_plat', roleKey: 'relationship_manager', department: 'Portfolio Support', sharePersonalNetworkForOrg: false, status: 'active' },
    { id: 'om_demo_amara', organizationId: DEMO_ORG_SECONDARY_ID, userId: DEMO_HELIOS_USER_ID, teamId: 'team_demo_helios', roleKey: 'org_admin', department: 'Research', sharePersonalNetworkForOrg: false, status: 'active' },
  ]).onConflictDoNothing();

  await db.insert(s.notificationPreferences).values({
    id: 'np_demo_elena',
    userId: DEMO_USER_ID,
    introProposals: true,
    mutualReveals: true,
    connectorRequests: true,
    weeklyDigest: true,
    agentSecurityAlerts: true,
    soundEnabled: false,
  }).onConflictDoNothing();

  // 5. Specialized Agents (8 distinct agents)
  const agentDefs = [
    { id: 'ag_demo_user', name: 'Personal Relationship Envoy', agentType: 'user_relationship', mission: 'Synthesize objectives, prepare calm briefings, and coordinate approved relationship workflows.', autonomyLevel: 2, tasksUsedThisMonth: 64 },
    { id: 'ag_demo_intent', name: 'Intent Structuring Specialist', agentType: 'intent_structuring', mission: 'Translate natural-language goals into structured schemas, exclusions, and conflict checks.', autonomyLevel: 1, tasksUsedThisMonth: 22 },
    { id: 'ag_demo_disc', name: 'Private Discovery Scout', agentType: 'discovery', mission: 'Scan approved internal and federated graphs while preserving provenance and suppression.', autonomyLevel: 2, tasksUsedThisMonth: 118 },
    { id: 'ag_demo_match', name: 'Match Evaluation Analyst', agentType: 'match_evaluation', mission: 'Evaluate multi-signal compatibility without accessing private negative preferences or granting disclosure.', autonomyLevel: 1, tasksUsedThisMonth: 91 },
    { id: 'ag_demo_ctx', name: 'Relationship Context Verifier', agentType: 'relationship_context', mission: 'Check source reliability, freshness, and authorized intermediary paths.', autonomyLevel: 1, tasksUsedThisMonth: 47 },
    { id: 'ag_demo_consent', name: 'Consent Coordination Clerk', agentType: 'consent_coordination', mission: 'Draft anonymized proposal summaries and monitor approval deadlines. Cannot authorize releases.', autonomyLevel: 2, tasksUsedThisMonth: 33 },
    { id: 'ag_demo_intro', name: 'Introduction Room Concierge', agentType: 'intro_coordination', mission: 'Prepare concise introduction briefs, suggested topics, and optional follow-up reminders after mutual reveal.', autonomyLevel: 3, tasksUsedThisMonth: 29 },
    { id: 'ag_demo_gov', name: 'Enterprise Governance Auditor', agentType: 'enterprise_governance', mission: 'Review audit integrity, flag stale integrations, and identify policy conflicts without overriding controls.', autonomyLevel: 1, tasksUsedThisMonth: 19 },
  ];
  for (const a of agentDefs) {
    await db.insert(s.agents).values({
      ...a,
      organizationId: DEMO_ORG_ID,
      ownerUserId: DEMO_USER_ID,
      status: 'active',
      schedulingPolicy: a.agentType === 'discovery' ? 'Every 12 hours' : 'On event / explicit request',
      disclosureRestriction: 'blind_until_mutual',
      monthlyTaskBudget: 500,
      modelId: 'gemini-helium',
      isDemo: true,
    }).onConflictDoNothing();

    await db.insert(s.agentVersions).values({
      id: `av_${a.id}`,
      agentId: a.id,
      version: '2026.12.2',
      promptHash: crypto.createHash('sha256').update(a.mission).digest('hex').slice(0, 16),
      modelId: 'gemini-helium',
      notes: 'Schema-constrained JSON output with prompt-injection boundary.',
    }).onConflictDoNothing();
  }

  // Agent authorizations (MCP tools, knowledge, external agents, actions)
  const authDefs = [
    { id: 'aa_1', agentId: 'ag_demo_user', scopeType: 'knowledge', scopeKey: 'profile.approved_network', label: 'Approved network profile fields', allowed: true, requiresHumanApproval: false },
    { id: 'aa_2', agentId: 'ag_demo_user', scopeType: 'knowledge', scopeKey: 'profile.private_agent', label: 'Private agent context notes', allowed: true, requiresHumanApproval: false },
    { id: 'aa_3', agentId: 'ag_demo_user', scopeType: 'knowledge', scopeKey: 'profile.never_match', label: 'Never-match exclusions vault', allowed: false, requiresHumanApproval: true },
    { id: 'aa_4', agentId: 'ag_demo_user', scopeType: 'mcp_tool', scopeKey: 'internal_graph_search', label: 'MCP: Internal relationship graph search', allowed: true, requiresHumanApproval: false },
    { id: 'aa_5', agentId: 'ag_demo_user', scopeType: 'mcp_tool', scopeKey: 'calendar_freebusy_lookup', label: 'MCP: Calendar free/busy availability', allowed: true, requiresHumanApproval: false },
    { id: 'aa_6', agentId: 'ag_demo_user', scopeType: 'mcp_tool', scopeKey: 'crm_account_lookup', label: 'MCP: CRM relationship metadata lookup', allowed: true, requiresHumanApproval: false },
    { id: 'aa_7', agentId: 'ag_demo_user', scopeType: 'mcp_tool', scopeKey: 'email_body_read', label: 'MCP: Raw email body reading (restricted)', allowed: false, requiresHumanApproval: true },
    { id: 'aa_8', agentId: 'ag_demo_user', scopeType: 'external_agent', scopeKey: 'ra_demo_helios', label: 'A2A: Helios Research Institute Agent', allowed: true, requiresHumanApproval: false },
    { id: 'aa_9', agentId: 'ag_demo_user', scopeType: 'action', scopeKey: 'release_identity', label: 'Action: Release identity (human-only)', allowed: false, requiresHumanApproval: true },
    { id: 'aa_10', agentId: 'ag_demo_user', scopeType: 'action', scopeKey: 'send_external_email', label: 'Action: Send external email (human-only)', allowed: false, requiresHumanApproval: true },
  ];
  await db.insert(s.agentAuthorizations).values(authDefs).onConflictDoNothing();

  // Remote A2A agents
  const testAgentBase = internalTestAgentBaseUrl();
  await db.insert(s.remoteAgents).values([
    {
      id: 'ra_demo_helios',
      organizationId: DEMO_ORG_ID,
      name: 'Helios Research Discovery Agent',
      operatorOrg: 'Helios Research Institute',
      endpointUrl: `${testAgentBase}/api/a2a/remote-test-agent/tasks`,
      agentCardUrl: `${testAgentBase}/api/a2a/remote-test-agent/.well-known/agent.json`,
      trustStatus: 'trusted',
      isInternalTestAgent: true,
      capabilities: ['blind_intent_overlap', 'anonymized_descriptor_reply', 'signed_nonce_verification'],
      allowedScopes: ['sector_only', 'region_only', 'availability_band'],
      lastVerifiedAt: daysAgo(1),
      isDemo: true,
    },
    {
      id: 'ra_demo_nordic',
      organizationId: DEMO_ORG_ID,
      name: 'Nordic Climate Syndicate Envoy',
      operatorOrg: 'Nordic Climate Syndicate',
      endpointUrl: 'https://agent.nordic-climate.example/a2a/tasks',
      agentCardUrl: 'https://agent.nordic-climate.example/.well-known/agent.json',
      trustStatus: 'pending_review',
      isInternalTestAgent: false,
      capabilities: ['co_investor_overlap'],
      allowedScopes: ['sector_only'],
      isDemo: true,
    },
  ]).onConflictDoNothing();

  // 6-tier separated AI memories
  const memorySeeds = [
    { id: 'mem_1', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, agentId: 'ag_demo_user', tier: 'user_persistent', content: 'Prefers concise three-line introduction briefs emphasizing technical proof before commercial traction.', source: 'User preference update', isDemo: true },
    { id: 'mem_2', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, agentId: 'ag_demo_disc', tier: 'derived_summary', content: 'Three climate infrastructure candidates in Europe satisfied all utility-pilot criteria this week.', source: 'Discovery run #disc_demo_01', expiresAt: daysFromNow(14), isDemo: true },
    { id: 'mem_3', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, agentId: 'ag_demo_user', tier: 'org_shared', content: 'Meridian Fund III investment thesis prioritizes regulated infrastructure software in Europe and UK.', source: 'Approved org charter', isDemo: true },
    { id: 'mem_4', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, agentId: 'ag_demo_user', tier: 'confidential', content: 'Internal reserve allocation remains uncommitted pending Q1 partner vote.', source: 'Private agent note', isDemo: true },
    { id: 'mem_5', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, agentId: 'ag_demo_ctx', tier: 'short_lived_task', content: 'Checked connector path freshness via Claire Moreau (last confirmed 5 days ago).', source: 'Task trace tr_8821', expiresAt: daysFromNow(2), isDemo: true },
  ];
  await db.insert(s.agentMemories).values(
    memorySeeds.map((m) => ({ ...m, content: encryptPiiField('agentMemory.content', m.id, m.content) })),
  ).onConflictDoNothing();

  // 6. Companies (12 demo organizations in the graph)
  const companyDefs = [
    { id: 'co_meridian', name: 'Meridian Capital Partners', anonymizedLabel: 'European Series A venture firm', industry: 'Venture Capital', sizeTier: '11-50', region: 'United Kingdom', stage: 'Fund III', description: 'Specialist investor in climate and financial infrastructure.' },
    { id: 'co_solstice', name: 'Solstice Grid Systems', anonymizedLabel: 'Series A grid optimization software company', industry: 'Climate Tech', sizeTier: '11-50', region: 'Western Europe', stage: 'Series A', description: 'Automated balancing software for regional transmission operators.' },
    { id: 'co_kestrel', name: 'Verve Settlement', anonymizedLabel: 'Regulated cross-border settlement platform', industry: 'Financial Infrastructure', sizeTier: '51-200', region: 'United Kingdom', stage: 'Series B', description: 'Programmable treasury rails for European and East African corridors.' },
    { id: 'co_enclave', name: 'Enclave Labs', anonymizedLabel: 'Confidential-computing research spinout', industry: 'AI Infrastructure', sizeTier: '11-50', region: 'Nordics', stage: 'Seed', description: 'Hardware-attested inference pipelines for regulated institutions.', isFederated: true },
    { id: 'co_nordic', name: 'Nordic Climate Syndicate', anonymizedLabel: 'Specialist Nordic climate co-investor', industry: 'Climate Tech', sizeTier: '1-10', region: 'Nordics', stage: 'Institutional', description: 'Co-investment syndicate across grid, storage, and industrial heat.', isFederated: true },
    { id: 'co_aether', name: 'Aether Clinical', anonymizedLabel: 'Healthcare clinical data platform', industry: 'Healthcare Tech', sizeTier: '51-200', region: 'Western Europe', stage: 'Series B', description: 'Federated trial analytics across European teaching hospitals.' },
    { id: 'co_savanna', name: 'Savanna Clearing House', anonymizedLabel: 'East African enterprise fintech distributor', industry: 'Financial Infrastructure', sizeTier: '51-200', region: 'East Africa', stage: 'Growth', description: 'B2B clearing and treasury distribution across Kenya, Rwanda, and UAE.', isFederated: true },
    { id: 'co_helios', name: 'Helios Research Institute', anonymizedLabel: 'Independent European applied research institute', industry: 'Research', sizeTier: '51-200', region: 'Western Europe', stage: 'Institution', description: 'Applied cryptography, grid modeling, and privacy-preserving AI.', isFederated: true },
    { id: 'co_alder', name: 'Alderwood Cloud', anonymizedLabel: 'Sovereign European cloud infrastructure provider', industry: 'Cloud Infrastructure', sizeTier: '201-500', region: 'Western Europe', stage: 'Growth', description: 'Hydro-powered sovereign compute regions for enterprise workloads.' },
    { id: 'co_cairn', name: 'Cairn Battery Works', anonymizedLabel: 'Hardware-only battery cell manufacturer', industry: 'Climate Tech', sizeTier: '51-200', region: 'Western Europe', stage: 'Series A', description: 'Hardware-only solid-state manufacturing facility.' },
    { id: 'co_summit', name: 'Zurich Energy Summit', anonymizedLabel: 'Invitation-only European energy ecosystem', industry: 'Climate Tech', sizeTier: '51-200', region: 'Western Europe', stage: 'Ecosystem', description: 'Annual gathering of transmission operators, founders, and LPs.' },
    { id: 'co_bosphorus', name: 'Crescent Industrial', anonymizedLabel: 'MENA industrial distribution group', industry: 'Climate Tech', sizeTier: '201-500', region: 'Middle East', stage: 'Enterprise', description: 'Enterprise deployment partner across GCC and East Africa.' },
  ];
  for (const c of companyDefs) {
    await db.insert(s.companies).values({
      ...c,
      organizationId: DEMO_ORG_ID,
      isFederated: c.isFederated ?? false,
      isDemo: true,
    }).onConflictDoNothing();
  }

  // Secondary isolated tenant secret company/person (for negative cross-tenant isolation tests!)
  await db.insert(s.companies).values({
    id: 'co_helios_private_only',
    organizationId: DEMO_ORG_SECONDARY_ID,
    name: 'Helios Confidential Patent Vault',
    anonymizedLabel: 'Private research entity',
    industry: 'Research',
    region: 'Europe',
    stage: 'Internal',
    isDemo: true,
  }).onConflictDoNothing();

  // 7. People (18+ realistic nodes across direct, internal, federated, private colleague, community, and excluded)
  const peopleDefs = [
    { id: 'per_elena', companyId: 'co_meridian', linkedUserId: DEMO_USER_ID, fullName: 'Elena Vance', anonymizedDescriptor: 'Managing Partner at a European venture firm', title: 'Managing Partner', email: 'elena.vance@meridian.example', seniority: 'Partner', industry: 'Venture Capital', region: 'United Kingdom', expertise: ['Series A Capital Allocation', 'Grid Storage Software', 'Board Governance'], declaredOffers: ['Series A lead capital', 'Board advisory'], declaredNeeds: ['Climate infrastructure founders'], verificationStatus: 'confirmed', visibilityScope: 'public', ownerUserId: DEMO_USER_ID },
    { id: 'per_marcus', companyId: 'co_meridian', linkedUserId: DEMO_COLLEAGUE_ID, fullName: 'Marcus Okafor', anonymizedDescriptor: 'Head of Platform at a European venture firm', title: 'Head of Platform', email: 'marcus.okafor@meridian.example', seniority: 'VP', industry: 'Venture Capital', region: 'United Kingdom', expertise: ['Executive Search', 'Enterprise Design Partnerships'], declaredOffers: ['Talent introductions'], declaredNeeds: ['Healthcare CTOs'], verificationStatus: 'confirmed', visibilityScope: 'approved_network', ownerUserId: DEMO_COLLEAGUE_ID },
    { id: 'per_claire', companyId: 'co_nordic', fullName: 'Claire Moreau', anonymizedDescriptor: 'Senior Climate Advisor at a Nordic syndicate', title: 'General Partner', email: 'claire.moreau@nordic.example', seniority: 'Partner', industry: 'Climate Tech', region: 'Nordics', expertise: ['Climate Infrastructure', 'Grid Storage Software', 'Co-investment'], declaredOffers: ['Warm founder introductions', 'Co-investment syndicate'], declaredNeeds: ['Series A lead co-investors'], verificationStatus: 'confirmed', visibilityScope: 'approved_network' },
    { id: 'per_tariq', companyId: 'co_solstice', fullName: 'Dr. Tariq Mensah', anonymizedDescriptor: 'Founder & CEO building grid optimization software with 3 live utility pilots', title: 'Chief Executive Officer', email: 'tariq@solstice.example', seniority: 'C-Level', industry: 'Climate Tech', region: 'Western Europe', expertise: ['Grid Storage Software', 'Energy software', 'Distributed systems'], declaredOffers: ['Series A investment opportunity', 'Utility pilot insights'], declaredNeeds: ['Series A lead climate investor'], availability: 'open', verificationStatus: 'confirmed', visibilityScope: 'approved_network' },
    { id: 'per_nadia', companyId: 'co_kestrel', fullName: 'Nadia Benali', anonymizedDescriptor: 'VP Partnerships at a regulated cross-border settlement platform', title: 'VP Strategic Partnerships', email: 'nadia@verve.example', seniority: 'VP', industry: 'Financial Infrastructure', region: 'United Kingdom', expertise: ['Cross-Border Payments', 'Treasury rails', 'Enterprise Design Partnerships'], declaredOffers: ['Enterprise design partnership', 'Settlement sandbox'], declaredNeeds: ['East Africa distribution partner'], availability: 'open', verificationStatus: 'user_declared', visibilityScope: 'approved_network' },
    { id: 'per_henrik', companyId: 'co_enclave', fullName: 'Prof. Henrik Lindholm', anonymizedDescriptor: 'Co-founder & Chief Scientist in confidential-computing AI inference', title: 'Chief Scientist', email: 'henrik@enclave.example', seniority: 'C-Level', industry: 'AI Infrastructure', region: 'Nordics', expertise: ['Confidential Computing', 'Distributed AI Systems', 'TEE attestation'], declaredOffers: ['Research collaboration', 'Advisory'], declaredNeeds: ['AI infrastructure advisor', 'Seed extension'], availability: 'selective', verificationStatus: 'user_declared', visibilityScope: 'approved_network', isFederated: true, federatedNetworkName: 'Helios Research Institute' },
    { id: 'per_priya', companyId: 'co_aether', fullName: 'Dr. Priya Nair', anonymizedDescriptor: 'Former CTO scaling federated clinical data platforms across 40 hospitals', title: 'Chief Technology Officer', email: 'priya@aether.example', seniority: 'C-Level', industry: 'Healthcare Tech', region: 'Western Europe', expertise: ['Clinical Data Platforms', 'Healthcare Tech', 'Privacy engineering'], declaredOffers: ['Executive CTO candidacy', 'Technical diligence'], declaredNeeds: ['Series B healthcare leadership role'], availability: 'selective', verificationStatus: 'confirmed', visibilityScope: 'approved_network' },
    { id: 'per_samuel', companyId: 'co_savanna', fullName: 'Samuel Mwangi', anonymizedDescriptor: 'Managing Director at an East African B2B clearing & distribution group', title: 'Managing Director', email: 'samuel@savanna.example', seniority: 'C-Level', industry: 'Financial Infrastructure', region: 'East Africa', expertise: ['Cross-Border Payments', 'Regional distribution', 'Banking partnerships'], declaredOffers: ['East Africa & Middle East distribution', 'Local licensing partner'], declaredNeeds: ['European settlement infrastructure partner'], availability: 'open', verificationStatus: 'confirmed', visibilityScope: 'approved_network', isFederated: true, federatedNetworkName: 'East Africa Founders Forum' },
    { id: 'per_sofia', companyId: 'co_alder', fullName: 'Sofia Conti', anonymizedDescriptor: 'Head of Ecosystem Alliances at a sovereign European cloud provider', title: 'Head of Alliances', email: 'sofia@alderwood.example', seniority: 'VP', industry: 'Cloud Infrastructure', region: 'Western Europe', expertise: ['Cloud Infrastructure', 'Strategic partnerships', 'Sovereign compute'], declaredOffers: ['Cloud infrastructure partnership', 'Compute credits'], declaredNeeds: ['Confidential-computing ISVs'], availability: 'open', verificationStatus: 'licensed_third_party', visibilityScope: 'approved_network' },
    { id: 'per_amara', companyId: 'co_helios', linkedUserId: DEMO_HELIOS_USER_ID, fullName: 'Dr. Amara Diallo', anonymizedDescriptor: 'Director of Applied Cryptography at a European research institute', title: 'Research Director', email: 'amara@helios.example', seniority: 'Director', industry: 'AI Infrastructure', region: 'Western Europe', expertise: ['Confidential Computing', 'Zero-knowledge proofs', 'Research commercialization'], declaredOffers: ['Joint research grant', 'Federated discovery'], declaredNeeds: ['Commercial design partners'], availability: 'selective', verificationStatus: 'confirmed', visibilityScope: 'approved_network', isFederated: true, federatedNetworkName: 'Helios Research Institute' },
    { id: 'per_lukas', companyId: 'co_cairn', fullName: 'Lukas Weber', anonymizedDescriptor: 'Hardware-only battery manufacturing executive', title: 'Chief Operating Officer', email: 'lukas@cairn.example', seniority: 'C-Level', industry: 'Climate Tech', region: 'Western Europe', expertise: ['Hardware-only manufacturing', 'Battery supply chain'], declaredOffers: ['Manufacturing tour'], declaredNeeds: ['CapEx financing'], availability: 'open', verificationStatus: 'unverified', visibilityScope: 'approved_network' },
    { id: 'per_layla', companyId: 'co_bosphorus', fullName: 'Layla Al-Mansoor', anonymizedDescriptor: 'VP Enterprise Distribution across Middle East & East Africa', title: 'VP Distribution', email: 'layla@crescent.example', seniority: 'VP', industry: 'Climate Tech', region: 'Middle East', expertise: ['Regional distribution', 'Industrial decarbonization', 'East Africa'], declaredOffers: ['Enterprise distribution channel'], declaredNeeds: ['Grid software partners'], availability: 'selective', verificationStatus: 'inferred', visibilityScope: 'approved_network' },
    { id: 'per_private_colleague', companyId: 'co_meridian', fullName: 'Private Contact (Marcus)', anonymizedDescriptor: 'Unshared personal relationship', title: 'Confidential', email: 'hidden@example.com', seniority: 'Partner', industry: 'Venture Capital', region: 'United Kingdom', expertise: ['Private'], declaredOffers: [], declaredNeeds: [], visibilityScope: 'private_agent', ownerUserId: DEMO_COLLEAGUE_ID, verificationStatus: 'user_declared' },
    { id: 'per_never_match', companyId: 'co_meridian', fullName: 'David Holloway (Never Match)', anonymizedDescriptor: 'Restricted legacy contact', title: 'Board Observer', email: 'david@example.com', seniority: 'Partner', industry: 'Climate Tech', region: 'United Kingdom', expertise: ['Grid Storage Software'], declaredOffers: [], declaredNeeds: [], visibilityScope: 'never_match', ownerUserId: DEMO_USER_ID, verificationStatus: 'confirmed' },
    { id: 'per_summit', companyId: 'co_summit', fullName: 'Zurich Energy Summit', anonymizedDescriptor: 'Invitation-only European energy ecosystem forum', title: 'Ecosystem Forum', seniority: 'Ecosystem', industry: 'Climate Tech', region: 'Western Europe', expertise: ['Grid Storage Software', 'Transmission operators'], declaredOffers: ['Curated roundtables'], declaredNeeds: [], nodeKind: 'event', visibilityScope: 'public', verificationStatus: 'confirmed' },
    { id: 'per_forum', companyId: 'co_savanna', fullName: 'East Africa Founders Forum', anonymizedDescriptor: 'Peer community of 140 vetted enterprise founders', title: 'Participating Network', seniority: 'Community', industry: 'Financial Infrastructure', region: 'East Africa', expertise: ['Cross-Border Payments', 'Regional distribution'], declaredOffers: ['Federated peer introductions'], declaredNeeds: [], nodeKind: 'community', visibilityScope: 'public', verificationStatus: 'confirmed' },
  ];
  for (const p of peopleDefs) {
    await db.insert(s.people).values({
      ...p,
      organizationId: DEMO_ORG_ID,
      availability: p.availability ?? 'selective',
      nodeKind: p.nodeKind ?? 'person',
      isFederated: p.isFederated ?? false,
      isDemo: true,
      lastConfirmedAt: daysAgo(Math.floor(Math.random() * 14) + 1),
    }).onConflictDoNothing();
  }

  // Secondary isolated tenant person (NEVER visible from DEMO_ORG_ID)
  await db.insert(s.people).values({
    id: 'per_helios_secret',
    organizationId: DEMO_ORG_SECONDARY_ID,
    companyId: 'co_helios_private_only',
    fullName: 'Secret Helios Researcher',
    anonymizedDescriptor: 'Classified tenant node',
    title: 'Principal Investigator',
    industry: 'Research',
    region: 'Europe',
    visibilityScope: 'confidential_enterprise',
    isDemo: true,
  }).onConflictDoNothing();

  // 8. Relationships with provenance (normalized edges!)
  const relDefs = [
    { id: 'rel_1', fromPersonId: 'per_elena', toPersonId: 'per_marcus', relationshipType: 'direct_colleague', strength: 0.96, source: 'Organization directory', discoveryMethod: 'directory_sync', verificationStatus: 'confirmed', confidence: 0.99 },
    { id: 'rel_2', fromPersonId: 'per_elena', toPersonId: 'per_claire', relationshipType: 'co_investor', strength: 0.89, source: 'User attestation', discoveryMethod: 'user_declared', verificationStatus: 'confirmed', confidence: 0.95 },
    { id: 'rel_3', fromPersonId: 'per_claire', toPersonId: 'per_tariq', relationshipType: 'advisor', strength: 0.86, source: 'Calendar metadata (authorized)', discoveryMethod: 'metadata_overlap', verificationStatus: 'confirmed', confidence: 0.9 },
    { id: 'rel_4', fromPersonId: 'per_elena', toPersonId: 'per_nadia', relationshipType: 'client', strength: 0.78, source: 'User attestation', discoveryMethod: 'user_declared', verificationStatus: 'user_declared', confidence: 0.85 },
    { id: 'rel_5', fromPersonId: 'per_marcus', toPersonId: 'per_priya', relationshipType: 'warm_connector', strength: 0.84, source: 'Executive search portfolio', discoveryMethod: 'user_declared', verificationStatus: 'confirmed', confidence: 0.92 },
    { id: 'rel_6', fromPersonId: 'per_claire', toPersonId: 'per_henrik', relationshipType: 'community_peer', strength: 0.71, source: 'Federated attestation', discoveryMethod: 'a2a_attestation', verificationStatus: 'user_declared', confidence: 0.78 },
    { id: 'rel_7', fromPersonId: 'per_nadia', toPersonId: 'per_samuel', relationshipType: 'community_peer', strength: 0.65, source: 'East Africa Founders Forum', discoveryMethod: 'ecosystem_link', verificationStatus: 'inferred', confidence: 0.7 },
    { id: 'rel_8', fromPersonId: 'per_elena', toPersonId: 'per_amara', relationshipType: 'warm_connector', strength: 0.74, source: 'Helios Research A2A', discoveryMethod: 'a2a_attestation', verificationStatus: 'confirmed', confidence: 0.84 },
    { id: 'rel_9', fromPersonId: 'per_amara', toPersonId: 'per_henrik', relationshipType: 'former_team', strength: 0.91, source: 'Co-authorship record', discoveryMethod: 'licensed_third_party', verificationStatus: 'confirmed', confidence: 0.93 },
    { id: 'rel_10', fromPersonId: 'per_elena', toPersonId: 'per_sofia', relationshipType: 'advisor', strength: 0.68, source: 'CRM metadata', discoveryMethod: 'crm_metadata', verificationStatus: 'licensed_third_party', confidence: 0.76 },
    { id: 'rel_11', fromPersonId: 'per_elena', toPersonId: 'per_summit', relationshipType: 'community_peer', strength: 0.8, source: 'Event roster', discoveryMethod: 'user_declared', verificationStatus: 'confirmed', confidence: 0.9 },
    { id: 'rel_12', fromPersonId: 'per_tariq', toPersonId: 'per_summit', relationshipType: 'community_peer', strength: 0.75, source: 'Event roster', discoveryMethod: 'licensed_third_party', verificationStatus: 'user_declared', confidence: 0.82 },
    { id: 'rel_13', fromPersonId: 'per_samuel', toPersonId: 'per_forum', relationshipType: 'warm_connector', strength: 0.88, source: 'Community directory', discoveryMethod: 'user_declared', verificationStatus: 'confirmed', confidence: 0.92 },
    { id: 'rel_14', fromPersonId: 'per_samuel', toPersonId: 'per_layla', relationshipType: 'community_peer', strength: 0.61, source: 'Inferred regional overlap', discoveryMethod: 'inferred', verificationStatus: 'inferred', confidence: 0.62 },
    { id: 'rel_15', fromPersonId: 'per_marcus', toPersonId: 'per_private_colleague', relationshipType: 'former_team', strength: 0.9, source: 'Marcus private vault', discoveryMethod: 'user_declared', verificationStatus: 'user_declared', confidence: 0.9, visibilityScope: 'private_agent', ownerUserId: DEMO_COLLEAGUE_ID },
  ];
  for (const r of relDefs) {
    await db.insert(s.relationships).values({
      ...r,
      organizationId: DEMO_ORG_ID,
      visibilityScope: r.visibilityScope ?? 'approved_network',
      ownerUserId: r.ownerUserId ?? DEMO_USER_ID,
      userAuthorized: true,
      observedAt: daysAgo(45),
      lastConfirmedAt: daysAgo(5),
      isDemo: true,
    }).onConflictDoNothing();

    await db.insert(s.relationshipEvidence).values({
      id: `ev_${r.id}`,
      relationshipId: r.id,
      evidenceType: r.discoveryMethod,
      summary: `Established via ${r.source} (${r.verificationStatus.replace('_', ' ')}).`,
      sourceSystem: r.source,
      source: r.source,
      sourceRecordId: (r as { sourceRecordId?: string }).sourceRecordId ?? '',
      discoveryMethod: r.discoveryMethod,
      verificationStatus: r.verificationStatus,
      userAuthorized: true,
      visibilityScope: r.visibilityScope ?? 'approved_network',
      confidence: r.confidence ?? 0.5,
      lastConfirmedAt: daysAgo(5),
      observedAt: daysAgo(5),
    }).onConflictDoNothing();
  }

  // 9. Intents & Offers (separate requirement and offer schemas)
  const intentDefs = [
    {
      id: 'int_demo_01',
      title: 'Series A grid-storage software founders in Europe',
      rawPrompt: 'Looking for Series A founders in Europe or UK building grid storage or balancing software with live utility pilots. Exclude hardware-only manufacturers.',
      description: 'Identify technical founders raising Series A for software-defined grid balancing and energy storage orchestration across Europe.',
      category: 'founder',
      desiredRelationship: 'Potential Series A portfolio founder',
      industries: ['Climate Tech'],
      geographies: ['Europe', 'Western Europe', 'Nordics', 'United Kingdom'],
      orgSize: '11-50',
      seniority: 'C-Level',
      expertise: ['Grid Storage Software', 'Energy software'],
      desiredOutcome: 'Lead €8M–€14M Series A investment',
      priority: 'high',
      cadence: 'standing',
      status: 'active',
      disclosurePermission: 'connector_gated',
      matchingScope: 'approved_and_federated',
      autonomyLevel: 2,
      isSharedWithOrg: true,
      expiresAt: daysFromNow(90),
    },
    {
      id: 'int_demo_02',
      title: 'Enterprise design partners in financial infrastructure',
      rawPrompt: 'Seeking VP-level partnership leads or design partners in regulated financial infrastructure exploring cross-border settlement rails.',
      description: 'Connect Meridian portfolio teams with enterprise design partners for regulated treasury and cross-border clearing.',
      category: 'design_partner',
      desiredRelationship: 'Enterprise design partner',
      industries: ['Financial Infrastructure'],
      geographies: ['United Kingdom', 'Western Europe'],
      orgSize: '51-200',
      seniority: 'VP',
      expertise: ['Cross-Border Payments', 'Treasury rails'],
      desiredOutcome: 'Launch 90-day scoped pilot',
      priority: 'high',
      cadence: 'standing',
      status: 'active',
      disclosurePermission: 'blind_mutual',
      matchingScope: 'approved_network',
      autonomyLevel: 1,
      isSharedWithOrg: true,
      expiresAt: daysFromNow(60),
    },
    {
      id: 'int_demo_03',
      title: 'Confidential-computing researchers for commercialization',
      rawPrompt: 'Looking for senior researchers working on confidential-computing systems and TEE attestation open to strategic partnerships.',
      description: 'Surface confidential-computing and verifiable AI researchers across federated university and institute networks without disclosing our thesis publicly.',
      category: 'research',
      desiredRelationship: 'Research collaborator or advisor',
      industries: ['AI Infrastructure'],
      geographies: ['Europe', 'Nordics', 'Western Europe'],
      orgSize: 'Any',
      seniority: 'Director / C-Level',
      expertise: ['Confidential Computing', 'Distributed AI Systems'],
      desiredOutcome: 'Explore joint spinout or advisory role',
      priority: 'medium',
      cadence: 'standing',
      status: 'active',
      disclosurePermission: 'blind_mutual',
      matchingScope: 'approved_and_federated',
      autonomyLevel: 2,
      isSharedWithOrg: false,
      expiresAt: daysFromNow(120),
    },
    {
      id: 'int_demo_04',
      title: 'Experienced CTO in healthcare technology',
      rawPrompt: 'Looking for an experienced CTO in healthcare technology who has scaled clinical data platforms.',
      description: 'Confidential executive search objective for a portfolio company scaling regulated hospital data infrastructure.',
      category: 'executive_hire',
      desiredRelationship: 'Executive engineering leader',
      industries: ['Healthcare Tech'],
      geographies: ['Western Europe', 'United Kingdom'],
      orgSize: '51-200',
      seniority: 'C-Level',
      expertise: ['Clinical Data Platforms', 'Healthcare Tech'],
      desiredOutcome: 'Confidential exploratory conversation',
      priority: 'high',
      cadence: 'temporary',
      status: 'active',
      disclosurePermission: 'connector_gated',
      matchingScope: 'approved_network',
      autonomyLevel: 1,
      isSharedWithOrg: true,
      expiresAt: daysFromNow(45),
    },
    {
      id: 'int_demo_05',
      title: 'Distributors in East Africa & Middle East',
      rawPrompt: 'Seeking regulated distribution partners in East Africa and the Middle East for financial and climate infrastructure.',
      description: 'Identify credible enterprise distribution partners across Nairobi, Kigali, and Dubai corridors.',
      category: 'distribution',
      desiredRelationship: 'Regional distribution partner',
      industries: ['Financial Infrastructure', 'Climate Tech'],
      geographies: ['East Africa', 'Middle East'],
      orgSize: '51-500',
      seniority: 'VP / C-Level',
      expertise: ['Regional distribution', 'Cross-Border Payments'],
      desiredOutcome: 'Sign regional distribution MOU',
      priority: 'medium',
      cadence: 'standing',
      status: 'active',
      disclosurePermission: 'blind_mutual',
      matchingScope: 'approved_and_federated',
      autonomyLevel: 2,
      isSharedWithOrg: true,
      expiresAt: daysFromNow(150),
    },
  ];
  for (const intent of intentDefs) {
    await db.insert(s.intents).values({
      ...intent,
      organizationId: DEMO_ORG_ID,
      userId: DEMO_USER_ID,
      isDemo: true,
    }).onConflictDoNothing();
  }

  await db.insert(s.intentExclusions).values([
    { id: 'ex_demo_01', intentId: 'int_demo_01', exclusionType: 'industry', value: 'Hardware-only', reason: 'Fund III mandates software-led margin profile.' },
    { id: 'ex_demo_02', intentId: 'int_demo_02', exclusionType: 'category', value: 'Retail crypto', reason: 'Outside regulated institutional mandate.' },
  ]).onConflictDoNothing();

  await db.insert(s.offers).values([
    { id: 'off_demo_01', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, title: 'Advising founders building AI infrastructure', category: 'advisory', description: 'Open to monthly architecture and enterprise go-to-market advisory for early-stage sovereign AI infrastructure teams.', industries: ['AI Infrastructure', 'Cloud Infrastructure'], geographies: ['Europe', 'United Kingdom'], availability: '2 conversations per month', visibility: 'approved_network', isDemo: true },
    { id: 'off_demo_02', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, title: 'Series A lead capital for climate software', category: 'capital', description: '€8M–€14M lead checks for European grid, flexibility, and industrial energy software companies.', industries: ['Climate Tech'], geographies: ['Europe', 'United Kingdom', 'Nordics'], availability: 'Active deployment', visibility: 'public', isDemo: true },
    { id: 'off_demo_03', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, title: 'Warm introductions to European transmission operators', category: 'design_partnership', description: 'Can facilitate permissioned introductions to utility innovation leads for vetted climate founders.', industries: ['Climate Tech'], geographies: ['Western Europe', 'Nordics'], availability: 'Selective · connector approval required', visibility: 'approved_network', isDemo: true },
  ]).onConflictDoNothing();

  // 10. Explainable Match Candidates
  const { evaluateMatch } = await import('../domain/matchEngine.ts');
  const matchPairs = [
    { id: 'm_demo_01', intentId: 'int_demo_01', personId: 'per_tariq', connectorPersonId: 'per_claire', mode: 'relationship', hasWarmPath: true, pathHops: 2, status: 'proposed' },
    { id: 'm_demo_02', intentId: 'int_demo_02', personId: 'per_nadia', connectorPersonId: null, mode: 'intent', hasWarmPath: false, status: 'new' },
    { id: 'm_demo_03', intentId: 'int_demo_03', personId: 'per_henrik', connectorPersonId: 'per_amara', mode: 'federated', hasWarmPath: true, pathHops: 2, status: 'proposed' },
    { id: 'm_demo_04', intentId: 'int_demo_04', personId: 'per_priya', connectorPersonId: 'per_marcus', mode: 'internal_network', hasWarmPath: true, pathHops: 2, status: 'new' },
    { id: 'm_demo_05', intentId: 'int_demo_05', personId: 'per_samuel', connectorPersonId: null, mode: 'federated', hasWarmPath: false, status: 'proposed' },
    { id: 'm_demo_06', intentId: 'int_demo_05', personId: 'per_layla', connectorPersonId: null, mode: 'opportunity', hasWarmPath: false, status: 'new' },
    { id: 'm_demo_07', intentId: 'int_demo_03', personId: 'per_sofia', connectorPersonId: null, mode: 'expertise', hasWarmPath: false, status: 'saved' },
  ];

  for (const mp of matchPairs) {
    const intent = intentDefs.find((i) => i.id === mp.intentId)!;
    const person = peopleDefs.find((p) => p.id === mp.personId)!;
    const ev = evaluateMatch(
      {
        title: intent.title,
        description: intent.description,
        category: intent.category,
        industries: intent.industries,
        geographies: intent.geographies,
        seniority: intent.seniority,
        expertise: intent.expertise,
        desiredOutcome: intent.desiredOutcome,
        exclusions: mp.intentId === 'int_demo_01' ? ['Hardware-only'] : [],
      },
      {
        id: person.id,
        anonymizedDescriptor: person.anonymizedDescriptor,
        industry: person.industry,
        region: person.region,
        seniority: person.seniority,
        expertise: person.expertise,
        declaredOffers: person.declaredOffers,
        declaredNeeds: person.declaredNeeds,
        availability: person.availability ?? 'selective',
        verificationStatus: (person.verificationStatus as 'confirmed' | 'user_declared' | 'licensed_third_party' | 'inferred' | 'unverified') ?? 'user_declared',
        hasWarmPath: mp.hasWarmPath,
        pathHops: mp.pathHops,
        freshnessDays: 4,
        visibilityScope: person.visibilityScope,
      },
    );

    await db.insert(s.matchCandidates).values({
      id: mp.id,
      organizationId: DEMO_ORG_ID,
      userId: DEMO_USER_ID,
      intentId: mp.intentId,
      personId: mp.personId,
      connectorPersonId: mp.connectorPersonId,
      discoveryMode: mp.mode,
      status: mp.status,
      compositeScore: ev.compositeScore,
      confidenceBand: ev.confidenceBand,
      provenanceTier: ev.provenanceTier,
      freshnessDays: 4,
      signals: ev.signals,
      anonymizedSummary: ev.anonymizedSummary,
      policyEligible: true,
      expiresAt: daysFromNow(30),
      isDemo: true,
    }).onConflictDoNothing();

    for (const sig of ev.signals.slice(0, 3)) {
      await db.insert(s.matchExplanations).values({
        id: `me_${mp.id}_${sig.key}`,
        matchId: mp.id,
        audience: 'authorized_owner',
        reason: sig.rationale,
        evidenceSource: sig.provenance.replace('_', ' '),
        isInferred: sig.provenance === 'inferred',
      }).onConflictDoNothing();
    }
  }

  await db.insert(s.discoveryRuns).values({
    id: 'disc_demo_01',
    organizationId: DEMO_ORG_ID,
    userId: DEMO_USER_ID,
    intentId: 'int_demo_01',
    mode: 'intent',
    queryText: 'Series A grid-storage software founders in Europe',
    candidatesFound: 4,
    suppressedCount: 2,
    status: 'completed',
    isDemo: true,
    createdAt: daysAgo(1),
  }).onConflictDoNothing();

  // 11. Mutual Introduction Proposals across distinct lifecycle states!
  // Proposal 1: Blind awaiting participant approvals (Elena not yet approved; Tariq/Samuel-style anonymous)
  await db.insert(s.introductionProposals).values([
    {
      id: 'intro_demo_blind',
      organizationId: DEMO_ORG_ID,
      intentId: 'int_demo_05',
      matchId: 'm_demo_05',
      title: 'East Africa distribution introduction',
      anonymizedHeadline: 'Managing Director · East African B2B clearing & distribution group',
      anonymizedSummary:
        'A potential professional connection has been identified with a Managing Director leading an East African B2B clearing and distribution group. Your declared objectives in regional financial infrastructure distribution overlap strongly. Identities and private profiles remain undisclosed unless both participants approve version 1.',
      sharedOverlapReasons: [
        'Both parties have enabled the regional distribution introduction category.',
        'Declared need (East Africa & Middle East distribution) complements offered licensed channel.',
        'High confidence across confirmed federated network provenance (East Africa Founders Forum).',
      ],
      sectorLabel: 'Financial Infrastructure',
      regionLabel: 'East Africa',
      state: 'awaiting_participant_approvals',
      version: 1,
      requiresConnector: false,
      expiresAt: daysFromNow(14),
      createdByUserId: DEMO_USER_ID,
      isDemo: true,
      createdAt: daysAgo(1),
    },
    {
      id: 'intro_demo_connector',
      organizationId: DEMO_ORG_ID,
      intentId: 'int_demo_01',
      matchId: 'm_demo_01',
      title: 'Series A grid-storage founder (connector-gated)',
      anonymizedHeadline: 'Founder & CEO · European grid optimization software (3 utility pilots)',
      anonymizedSummary:
        'A potential Series A connection has been identified with a founder building software-defined grid optimization in Western Europe. This introduction relies on a shared advisor as an intermediary; identities are released only once both principals and the intermediary approve.',
      sharedOverlapReasons: [
        'Both participants operate in European grid-storage software.',
        'Founder is seeking a Series A lead; matches Fund III climate mandate.',
        'Approved 2-hop relationship path via a shared Nordic climate advisor (requires connector approval).',
      ],
      sectorLabel: 'Climate Tech',
      regionLabel: 'Western Europe',
      state: 'awaiting_connector_approval',
      version: 1,
      requiresConnector: true,
      connectorLabel: 'Trusted shared advisor (Nordic syndicate)',
      expiresAt: daysFromNow(10),
      createdByUserId: DEMO_USER_ID,
      isDemo: true,
      createdAt: daysAgo(2),
    },
    {
      id: 'intro_demo_active',
      organizationId: DEMO_ORG_ID,
      intentId: 'int_demo_03',
      matchId: 'm_demo_03',
      title: 'Confidential-computing research & advisory introduction',
      anonymizedHeadline: 'Chief Scientist · Confidential-computing AI inference',
      anonymizedSummary: 'Mutually approved introduction between Elena Vance and Prof. Henrik Lindholm, coordinated via Dr. Amara Diallo.',
      sharedOverlapReasons: [
        'Overlapping interest in hardware-attested confidential AI inference.',
        'Complementary needs: European AI infrastructure advisory & institutional research commercialization.',
        'Confirmed federated path via Helios Research Institute.',
      ],
      sectorLabel: 'AI Infrastructure',
      regionLabel: 'Nordics',
      state: 'introduction_active',
      version: 1,
      requiresConnector: true,
      connectorLabel: 'Dr. Amara Diallo',
      approvedBrief:
        'Elena Vance (Managing Partner, Meridian Capital Partners) and Prof. Henrik Lindholm (Chief Scientist, Enclave Labs) mutually approved this introduction following intermediary sign-off from Dr. Amara Diallo. Shared focus: hardware-attested confidential inference pipelines for regulated European financial and energy institutions.',
      revealedAt: daysAgo(1),
      expiresAt: daysFromNow(21),
      createdByUserId: DEMO_USER_ID,
      isDemo: true,
      createdAt: daysAgo(5),
    },
    {
      id: 'intro_demo_completed',
      organizationId: DEMO_ORG_ID,
      intentId: 'int_demo_02',
      title: 'Sovereign cloud ecosystem briefing',
      anonymizedHeadline: 'Head of Alliances · Sovereign European cloud provider',
      anonymizedSummary: 'Completed introduction regarding sovereign compute partnerships.',
      sharedOverlapReasons: ['Aligned European cloud infrastructure partnership objectives.'],
      sectorLabel: 'Cloud Infrastructure',
      regionLabel: 'Western Europe',
      state: 'completed',
      version: 1,
      requiresConnector: false,
      scheduledSlot: 'Completed · Dec 11, 2026',
      revealedAt: daysAgo(12),
      expiresAt: daysFromNow(5),
      createdByUserId: DEMO_USER_ID,
      isDemo: true,
      createdAt: daysAgo(15),
    },
    {
      id: 'intro_demo_declined',
      organizationId: DEMO_ORG_ID,
      title: 'Exploratory consumer fintech proposal',
      anonymizedHeadline: 'Product Executive · Undisclosed fintech company',
      anonymizedSummary: 'One party declined before identity disclosure. Counterparty identity remains permanently undisclosed.',
      sharedOverlapReasons: ['Sector overlap in European fintech.'],
      sectorLabel: 'Financial Infrastructure',
      regionLabel: 'Western Europe',
      state: 'declined',
      version: 1,
      requiresConnector: false,
      expiresAt: daysAgo(2),
      createdByUserId: DEMO_USER_ID,
      isDemo: true,
      createdAt: daysAgo(9),
    },
  ]).onConflictDoNothing();

  // Participants for each proposal
  await db.insert(s.introductionParticipants).values([
    // intro_demo_blind
    { id: 'ip_b_req', proposalId: 'intro_demo_blind', role: 'requester', userId: DEMO_USER_ID, personId: 'per_elena', displayName: 'Elena Vance', title: 'Managing Partner', organizationName: 'Meridian Capital Partners', email: 'elena.vance@meridian.example', anonymizedLabel: 'Managing Partner at a European venture firm', approvalStatus: 'pending' },
    { id: 'ip_b_cnt', proposalId: 'intro_demo_blind', role: 'counterparty', personId: 'per_samuel', displayName: 'Samuel Mwangi', title: 'Managing Director', organizationName: 'Savanna Clearing House', email: 'samuel@savanna.example', anonymizedLabel: 'Managing Director at an East African B2B clearing & distribution group', approvalStatus: 'approved', approvedVersion: 1, respondedAt: daysAgo(1) },

    // intro_demo_connector
    { id: 'ip_c_req', proposalId: 'intro_demo_connector', role: 'requester', userId: DEMO_USER_ID, personId: 'per_elena', displayName: 'Elena Vance', title: 'Managing Partner', organizationName: 'Meridian Capital Partners', email: 'elena.vance@meridian.example', anonymizedLabel: 'Managing Partner at a European venture firm', approvalStatus: 'approved', approvedVersion: 1, respondedAt: daysAgo(2) },
    { id: 'ip_c_cnt', proposalId: 'intro_demo_connector', role: 'counterparty', personId: 'per_tariq', displayName: 'Dr. Tariq Mensah', title: 'Chief Executive Officer', organizationName: 'Solstice Grid Systems', email: 'tariq@solstice.example', anonymizedLabel: 'Founder & CEO building grid optimization software (3 utility pilots)', approvalStatus: 'approved', approvedVersion: 1, respondedAt: daysAgo(1) },
    { id: 'ip_c_con', proposalId: 'intro_demo_connector', role: 'connector', personId: 'per_claire', displayName: 'Claire Moreau', title: 'General Partner', organizationName: 'Nordic Climate Syndicate', email: 'claire.moreau@nordic.example', anonymizedLabel: 'Trusted shared advisor (Nordic syndicate)', approvalStatus: 'pending' },

    // intro_demo_active (mutually revealed; Elena hasn't shared direct email yet!)
    { id: 'ip_a_req', proposalId: 'intro_demo_active', role: 'requester', userId: DEMO_USER_ID, personId: 'per_elena', displayName: 'Elena Vance', title: 'Managing Partner', organizationName: 'Meridian Capital Partners', email: 'elena.vance@meridian.example', anonymizedLabel: 'Managing Partner at a European venture firm', approvalStatus: 'approved', approvedVersion: 1, contactShared: false, respondedAt: daysAgo(3) },
    { id: 'ip_a_cnt', proposalId: 'intro_demo_active', role: 'counterparty', personId: 'per_henrik', displayName: 'Prof. Henrik Lindholm', title: 'Chief Scientist', organizationName: 'Enclave Labs', email: 'henrik@enclave.example', anonymizedLabel: 'Chief Scientist in confidential-computing AI inference', approvalStatus: 'approved', approvedVersion: 1, contactShared: true, respondedAt: daysAgo(2) },
    { id: 'ip_a_con', proposalId: 'intro_demo_active', role: 'connector', personId: 'per_amara', displayName: 'Dr. Amara Diallo', title: 'Research Director', organizationName: 'Helios Research Institute', email: 'amara@helios.example', anonymizedLabel: 'Research Director at Helios Research Institute', approvalStatus: 'approved', approvedVersion: 1, contactShared: false, respondedAt: daysAgo(1) },

    // intro_demo_completed
    { id: 'ip_d_req', proposalId: 'intro_demo_completed', role: 'requester', userId: DEMO_USER_ID, personId: 'per_elena', displayName: 'Elena Vance', title: 'Managing Partner', organizationName: 'Meridian Capital Partners', email: 'elena.vance@meridian.example', anonymizedLabel: 'Managing Partner', approvalStatus: 'approved', approvedVersion: 1, contactShared: true, feedbackRating: 5, feedbackNote: 'Exceptional alignment on sovereign European compute.' },
    { id: 'ip_d_cnt', proposalId: 'intro_demo_completed', role: 'counterparty', personId: 'per_sofia', displayName: 'Sofia Conti', title: 'Head of Alliances', organizationName: 'Alderwood Cloud', email: 'sofia@alderwood.example', anonymizedLabel: 'Head of Alliances', approvalStatus: 'approved', approvedVersion: 1, contactShared: true },

    // intro_demo_declined
    { id: 'ip_x_req', proposalId: 'intro_demo_declined', role: 'requester', userId: DEMO_USER_ID, personId: 'per_elena', displayName: 'Elena Vance', title: 'Managing Partner', organizationName: 'Meridian Capital Partners', email: 'elena.vance@meridian.example', anonymizedLabel: 'Managing Partner', approvalStatus: 'approved', approvedVersion: 1 },
    { id: 'ip_x_cnt', proposalId: 'intro_demo_declined', role: 'counterparty', displayName: 'Redacted Counterparty', title: 'VP Product', organizationName: 'Redacted Corp', email: 'redacted@example.com', anonymizedLabel: 'Product Executive · Undisclosed fintech company', approvalStatus: 'declined', respondedAt: daysAgo(7) },
  ]).onConflictDoNothing();

  // Introduction Room for active & completed
  const roomSeeds = [
    {
      id: 'room_demo_active',
      proposalId: 'intro_demo_active',
      organizationId: DEMO_ORG_ID,
      brief:
        'Elena Vance and Prof. Henrik Lindholm mutually approved this introduction following connector sign-off from Dr. Amara Diallo. Both expressed interest in confidential-computing AI inference for regulated European institutions.',
      suggestedTopics: [
        'Hardware-attested inference latency benchmarks for financial & utility workloads',
        'European sovereign cloud deployment partnerships',
        'Potential advisory structure ahead of Enclave Labs institutional seed extension',
      ],
      schedulingOptions: [
        'Tue, Dec 22 · 10:00–10:30 GMT (Video)',
        'Wed, Dec 23 · 14:30–15:00 GMT (Video)',
        'Thu, Dec 24 · 09:30–10:00 GMT (Video)',
      ],
      status: 'open',
      createdAt: daysAgo(1),
    },
    {
      id: 'room_demo_completed',
      proposalId: 'intro_demo_completed',
      organizationId: DEMO_ORG_ID,
      brief: 'Mutually approved introduction between Elena Vance and Sofia Conti regarding sovereign European cloud alliances.',
      suggestedTopics: ['Compute credits for climate portfolio', 'Joint compliance architecture'],
      schedulingOptions: [],
      status: 'handed_off',
      createdAt: daysAgo(12),
    },
  ];
  await db.insert(s.introductionRooms).values(
    roomSeeds.map((room) => ({ ...room, brief: encryptPiiField('introductionRoom.brief', room.id, room.brief) })),
  ).onConflictDoNothing();

  const messageSeeds = [
    { id: 'msg_1', roomId: 'room_demo_active', senderRole: 'system', senderName: 'Tessera Protocol', body: 'All required approvals for proposal v1 were verified simultaneously. Agreed profile details have been released. Direct contact addresses remain private unless each party enables contact sharing.', createdAt: daysAgo(1) },
    { id: 'msg_2', roomId: 'room_demo_active', senderRole: 'counterparty', senderName: 'Prof. Henrik Lindholm', body: 'Thank you for making the connection, Amara and Elena. Happy to share a concise overview of our TEE inference benchmarks—either Tuesday morning or Wednesday afternoon GMT works well on my side.', createdAt: daysAgo(1) },
  ];
  await db.insert(s.introductionMessages).values(
    messageSeeds.map((message) => ({ ...message, body: encryptPiiField('introductionMessage.body', message.id, message.body) })),
  ).onConflictDoNothing();

  await db.insert(s.introductionEvents).values([
    { id: 'ie_1', proposalId: 'intro_demo_blind', fromState: null, toState: 'proposal_created', actorLabel: 'Consent Coordination Clerk', summary: 'Anonymized proposal v1 prepared after deterministic policy check.', createdAt: daysAgo(1) },
    { id: 'ie_2', proposalId: 'intro_demo_blind', fromState: 'proposal_created', toState: 'awaiting_participant_approvals', actorLabel: 'Counterparty (blind)', summary: 'Counterparty approved version 1. Identity remains hidden until you approve.', createdAt: daysAgo(1) },
    { id: 'ie_3', proposalId: 'intro_demo_connector', fromState: 'awaiting_participant_approvals', toState: 'awaiting_connector_approval', actorLabel: 'Tessera Policy Engine', summary: 'Both principals approved version 1; awaiting intermediary confirmation from trusted advisor.', createdAt: daysAgo(1) },
    { id: 'ie_4', proposalId: 'intro_demo_active', fromState: 'identity_release_pending', toState: 'introduction_active', actorLabel: 'Tessera Consent Service', summary: 'Atomic coordinated reveal completed. Introduction room opened.', createdAt: daysAgo(1) },
  ]).onConflictDoNothing();

  // 12. Opportunities (post-intro relationship pipelines)
  await db.insert(s.opportunities).values([
    { id: 'opp_demo_01', organizationId: DEMO_ORG_ID, ownerUserId: DEMO_USER_ID, title: 'Enclave Labs — Advisory & Seed Extension', category: 'research', stage: 'exploring', counterpartyLabel: 'Prof. Henrik Lindholm', companyName: 'Enclave Labs', linkedIntroductionId: 'intro_demo_active', estimatedValueUsd: 350000, summary: 'Exploring monthly technical advisory ahead of institutional seed extension.', nextStep: 'Confirm 30-minute video briefing slot', followUpDate: daysFromNow(3), privateNotes: 'Strong attestation roadmap; verify Alderwood compatibility.', isDemo: true },
    { id: 'opp_demo_02', organizationId: DEMO_ORG_ID, ownerUserId: DEMO_USER_ID, title: 'Alderwood Cloud — Portfolio Alliance', category: 'partnership', stage: 'active_collaboration', counterpartyLabel: 'Sofia Conti', companyName: 'Alderwood Cloud', linkedIntroductionId: 'intro_demo_completed', externalCrmRef: 'AFF-4082', estimatedValueUsd: 480000, summary: 'Joint sovereign compute credit program for Fund III companies.', nextStep: 'Share draft MOU with legal counsel', followUpDate: daysFromNow(7), privateNotes: 'Sofia responded warmly; pilot with two startups.', isDemo: true },
    { id: 'opp_demo_03', organizationId: DEMO_ORG_ID, ownerUserId: DEMO_USER_ID, title: 'Healthcare Portfolio CTO Search', category: 'recruiting', stage: 'exploring', counterpartyLabel: 'Confidential Candidate (pending intro)', companyName: 'Undisclosed', estimatedValueUsd: null, summary: 'Evaluating seasoned clinical data engineering leaders via Marcus Okafor.', nextStep: 'Request intermediary permission before proposing', followUpDate: daysFromNow(5), isDemo: true },
    { id: 'opp_demo_04', organizationId: DEMO_ORG_ID, ownerUserId: DEMO_USER_ID, title: 'Nordic Grid Storage — Series A Lead', category: 'investor', stage: 'diligence', counterpartyLabel: 'Founding CEO (connector-gated)', companyName: 'Nordic Grid Systems', linkedIntroductionId: 'intro_demo_connector', estimatedValueUsd: 2500000, summary: 'Software-defined dispatch and interconnection analytics for European utilities.', nextStep: 'Review two utility pilot references with Claire Moreau', followUpDate: daysFromNow(4), privateNotes: 'High gross margin profile; confirm 2027 grid queue pipeline.', isDemo: true },
    { id: 'opp_demo_05', organizationId: DEMO_ORG_ID, ownerUserId: DEMO_USER_ID, title: 'Kestrel Rails — East Africa Settlement', category: 'partnership', stage: 'meeting_held', counterpartyLabel: 'Nadia Benali', companyName: 'Kestrel Clearing', estimatedValueUsd: 180000, summary: 'Cross-border treasury distribution partnership across Nairobi and Lagos.', nextStep: 'Send compliance scoping checklist ahead of Q1 pilot', followUpDate: daysFromNow(6), isDemo: true },
  ]).onConflictDoNothing();

  // 13. Consent Ledger & Blocks
  await db.insert(s.consentRecords).values([
    { id: 'con_demo_01', organizationId: DEMO_ORG_ID, proposalId: 'intro_demo_active', userId: DEMO_USER_ID, actingAgentId: 'ag_demo_consent', humanAuthorized: true, requestedAction: 'approve_mutual_introduction_v1', authorizedCategories: ['name', 'title', 'organization', 'approved_summary'], intendedRecipient: 'Prof. Henrik Lindholm (Enclave Labs)', purpose: 'Confidential-computing research & advisory introduction', policyVersion: '2026.12.1', revocationState: 'active', correlationId: 'corr_demo_901', expiresAt: daysFromNow(21), isDemo: true, createdAt: daysAgo(3) },
    { id: 'con_demo_02', organizationId: DEMO_ORG_ID, proposalId: 'intro_demo_connector', userId: DEMO_USER_ID, actingAgentId: 'ag_demo_consent', humanAuthorized: true, requestedAction: 'approve_blind_proposal_v1', authorizedCategories: ['name', 'title', 'organization'], intendedRecipient: 'Undisclosed (pending intermediary approval)', purpose: 'Series A grid-storage founder evaluation', policyVersion: '2026.12.1', revocationState: 'active', correlationId: 'corr_demo_902', expiresAt: daysFromNow(10), isDemo: true, createdAt: daysAgo(2) },
    { id: 'con_demo_03', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, actingAgentId: 'ag_demo_disc', humanAuthorized: true, requestedAction: 'enable_federated_a2a_discovery', authorizedCategories: ['sector_only', 'region_only', 'availability_band'], intendedRecipient: 'Helios Research Discovery Agent', purpose: 'Scoped blind overlap search', policyVersion: '2026.12.1', revocationState: 'active', correlationId: 'corr_demo_903', expiresAt: daysFromNow(180), isDemo: true, createdAt: daysAgo(14) },
  ]).onConflictDoNothing();

  await db.insert(s.blocks).values([
    { id: 'blk_demo_01', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, targetType: 'category', targetValue: 'Unsolicited token launches', reason: 'Outside fund mandate and communication boundaries.', isDemo: true },
    { id: 'blk_demo_02', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, targetType: 'company', targetValue: 'Cairn Battery Works', reason: 'Hardware-only exclusion; keep suppressed across agents.', isDemo: true },
  ]).onConflictDoNothing();

  await db.insert(s.suppressionRules).values([
    { id: 'sup_demo_01', organizationId: DEMO_ORG_ID, subjectKey: DEMO_USER_ID, counterpartyKey: 'per_lukas', ruleReason: 'user_block', active: true },
  ]).onConflictDoNothing();

  // 14. Integrations Catalog (honest configuration statuses!)
  const integrationDefs = [
    { id: 'intg_a2a', providerKey: 'a2a_gateway', providerName: 'Agent2Agent (A2A) Gateway', category: 'agent_interop', status: 'active_local_adapter', connectedAccount: 'Helios Research Test Agent (1 peer)', metadataOnly: true, dataCategories: ['Scoped sector overlap', 'Signed Agent Cards'], retentionNote: 'Nonces retained 24h; no private memory transferred.' },
    { id: 'intg_mcp', providerKey: 'mcp_server', providerName: 'MCP Tool Integration Layer', category: 'agent_interop', status: 'active_local_adapter', connectedAccount: '3 internal read-only tools', metadataOnly: true, dataCategories: ['Graph metadata', 'Free/busy windows'], retentionNote: 'Every tool call audited in agent_tool_calls.' },
    { id: 'intg_export', providerKey: 'secure_export', providerName: 'Secure JSON / Audit Export', category: 'data_analytics', status: 'active_local_adapter', connectedAccount: 'Built-in compliance exporter', metadataOnly: false, dataCategories: ['Profile', 'Consent ledger', 'Audit log'], retentionNote: 'Generated on demand; never stored externally.' },
    { id: 'intg_gcal', providerKey: 'google_workspace', providerName: 'Google Workspace & Calendar', category: 'email_calendar', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Header metadata only (default)', 'Free/busy calendar slots'], retentionNote: 'Requires workspace OAuth app consent. Email bodies remain excluded unless separately enabled.' },
    { id: 'intg_ms365', providerKey: 'microsoft_365', providerName: 'Microsoft 365 & Outlook', category: 'email_calendar', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Header metadata', 'Free/busy slots'], retentionNote: 'Requires Entra ID tenant admin consent.' },
    { id: 'intg_affinity', providerKey: 'affinity', providerName: 'Affinity CRM', category: 'crm', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Relationship strength metadata', 'Organization IDs'], retentionNote: 'Requires customer Affinity API key in deployment environment.' },
    { id: 'intg_attio', providerKey: 'attio', providerName: 'Attio', category: 'crm', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Workspace records', 'List associations'], retentionNote: 'Requires Attio OAuth credentials.' },
    { id: 'intg_salesforce', providerKey: 'salesforce', providerName: 'Salesforce', category: 'crm', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Account & opportunity references'], retentionNote: 'Requires Connected App OAuth credentials.' },
    { id: 'intg_hubspot', providerKey: 'hubspot', providerName: 'HubSpot', category: 'crm', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Company & deal references'], retentionNote: 'Requires HubSpot private app token.' },
    { id: 'intg_slack', providerKey: 'slack', providerName: 'Slack', category: 'collaboration', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Approval notification DMs'], retentionNote: 'Requires Slack bot OAuth installation.' },
    { id: 'intg_teams', providerKey: 'microsoft_teams', providerName: 'Microsoft Teams', category: 'collaboration', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Approval cards', 'Meeting links'], retentionNote: 'Requires Microsoft Teams app credentials.' },
    { id: 'intg_saml', providerKey: 'saml_sso', providerName: 'SAML 2.0 / OIDC SSO', category: 'identity', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Identity assertions', 'Group claims'], retentionNote: 'Requires IdP metadata XML and X.509 certificate.' },
    { id: 'intg_scim', providerKey: 'scim_provisioning', providerName: 'SCIM 2.0 Provisioning', category: 'identity', status: 'available_requires_credentials', connectedAccount: null, metadataOnly: true, dataCategories: ['Directory lifecycle events'], retentionNote: 'Available on Enterprise plan with IdP SCIM token.' },
  ];
  for (const ig of integrationDefs) {
    await db.insert(s.connectedIntegrations).values({
      ...ig,
      organizationId: DEMO_ORG_ID,
      userId: DEMO_USER_ID,
      lastSyncedAt: ig.status === 'active_local_adapter' ? daysAgo(0) : null,
      isDemo: true,
    }).onConflictDoNothing();

    await db.insert(s.integrationScopes).values([
      { id: `sc_${ig.id}_1`, integrationId: ig.id, scopeKey: `${ig.providerKey}:metadata.read`, description: 'Read minimal relationship metadata and identifiers', sensitivity: 'metadata', granted: ig.status === 'active_local_adapter' },
      { id: `sc_${ig.id}_2`, integrationId: ig.id, scopeKey: `${ig.providerKey}:content.read`, description: 'Read private message bodies (disabled by default)', sensitivity: 'sensitive_content', granted: false },
    ]).onConflictDoNothing();
  }

  // 15. Agent tasks chronicle
  await db.insert(s.agentTasks).values([
    { id: 'tsk_demo_01', organizationId: DEMO_ORG_ID, agentId: 'ag_demo_disc', userId: DEMO_USER_ID, traceId: 'tr_9401', taskType: 'federated_discovery', purpose: 'Evaluate regional distribution overlaps via trusted A2A peer', source: 'Standing intent int_demo_05', status: 'completed', policyCheckResult: 'allowed', summary: 'Found 1 eligible counterparty via East Africa Founders Forum; suppressed 0.', latencyMs: 312, isDemo: true, createdAt: daysAgo(1) },
    { id: 'tsk_demo_02', organizationId: DEMO_ORG_ID, agentId: 'ag_demo_consent', userId: DEMO_USER_ID, traceId: 'tr_9402', taskType: 'proposal_draft', purpose: 'Prepare anonymized blind proposal for mutual review', source: 'Match m_demo_05', status: 'completed', policyCheckResult: 'allowed', summary: 'Prepared blind proposal v1. Zero identifying attributes included.', latencyMs: 148, isDemo: true, createdAt: daysAgo(1) },
    { id: 'tsk_demo_03', organizationId: DEMO_ORG_ID, agentId: 'ag_demo_gov', userId: DEMO_USER_ID, traceId: 'tr_9403', taskType: 'policy_guard', purpose: 'Blocked attempt to index "never_match" profile note', source: 'Scheduled hygiene check', status: 'denied', policyCheckResult: 'denied', summary: 'Deterministic policy engine excluded never_match record per_never_match.', latencyMs: 14, isDemo: true, createdAt: daysAgo(2) },
    { id: 'tsk_demo_04', organizationId: DEMO_ORG_ID, agentId: 'ag_demo_intro', userId: DEMO_USER_ID, traceId: 'tr_9404', taskType: 'room_brief', purpose: 'Assemble approved introduction brief after atomic reveal', source: 'Introduction intro_demo_active', status: 'completed', policyCheckResult: 'allowed', summary: 'Generated 3 suggested topics for Elena Vance and Prof. Henrik Lindholm.', latencyMs: 640, isDemo: true, createdAt: daysAgo(1) },
  ]).onConflictDoNothing();

  // 16. Hash-chained Audit Events (verifiable chain starting from GENESIS)
  const rawAudit = [
    { id: 'aud_demo_01', actorUserId: DEMO_USER_ID, actorLabel: 'Elena Vance', action: 'organization.policy_updated', resourceType: 'organization', resourceId: DEMO_ORG_ID, outcome: 'allowed', summary: 'Enforced blind mutual consent and separate post-reveal contact sharing.', correlationId: 'corr_demo_801', createdAt: daysAgo(14) },
    { id: 'aud_demo_02', actorUserId: DEMO_USER_ID, actorLabel: 'Elena Vance', action: 'intent.created', resourceType: 'intent', resourceId: 'int_demo_01', outcome: 'allowed', summary: 'Activated standing intent: Series A grid-storage software founders in Europe.', correlationId: 'corr_demo_802', createdAt: daysAgo(10) },
    { id: 'aud_demo_03', actorUserId: DEMO_USER_ID, actorLabel: 'Private Discovery Scout', action: 'policy.suppression_hit', resourceType: 'person', resourceId: 'per_lukas', outcome: 'denied', summary: 'Suppressed blocked/excluded entity during discovery run.', correlationId: 'corr_demo_803', createdAt: daysAgo(4) },
    { id: 'aud_demo_04', actorUserId: DEMO_USER_ID, actorLabel: 'Elena Vance', action: 'consent.approved', resourceType: 'introduction', resourceId: 'intro_demo_active', outcome: 'allowed', summary: 'Approved proposal v1 for confidential-computing research introduction.', correlationId: 'corr_demo_901', createdAt: daysAgo(3) },
    { id: 'aud_demo_05', actorUserId: null, actorLabel: 'Tessera Consent Service', action: 'introduction.revealed', resourceType: 'introduction', resourceId: 'intro_demo_active', outcome: 'allowed', summary: 'Atomic coordinated identity release completed after all 3 required approvals.', correlationId: 'corr_demo_904', createdAt: daysAgo(1) },
  ];
  let prevHash = 'GENESIS';
  for (const ev of rawAudit) {
    const eventHash = computeAuditEventHash(prevHash, {
      id: ev.id,
      organizationId: DEMO_ORG_ID,
      action: ev.action,
      resourceType: ev.resourceType,
      resourceId: ev.resourceId,
      outcome: ev.outcome,
      summary: ev.summary,
      correlationId: ev.correlationId,
      actorUserId: ev.actorUserId ?? null,
      actorLabel: ev.actorLabel ?? '',
      createdAt: ev.createdAt,
      isDemo: true,
    });
    await db.insert(s.auditEvents).values({
      ...ev,
      organizationId: DEMO_ORG_ID,
      prevHash,
      eventHash,
      isDemo: true,
    }).onConflictDoNothing();
    prevHash = eventHash;
  }

  await db.insert(s.securityEvents).values([
    { id: 'sec_demo_01', organizationId: DEMO_ORG_ID, severity: 'low', eventType: 'suppression_enforced', summary: 'Excluded entity Cairn Battery Works filtered automatically across 2 discovery runs.', resolved: true, isDemo: true, createdAt: daysAgo(2) },
    { id: 'sec_demo_02', organizationId: DEMO_ORG_ID, severity: 'medium', eventType: 'prompt_injection_sanitized', summary: 'Untrusted directive phrase stripped from external metadata preview before summarization.', resolved: true, isDemo: true, createdAt: daysAgo(5) },
  ]).onConflictDoNothing();

  // 17. Billing, Usage, Invoices, Support Cases, Notifications
  await db.insert(s.subscriptions).values([
    { id: 'sub_demo_meridian', organizationId: DEMO_ORG_ID, planKey: 'network', planName: 'Network', planVersionId: 'pv_network_v1', billingCycle: 'annual', seatLimit: 50, seatsUsed: 12, monthlyPriceUsd: 1400, status: 'active', renewsAt: daysFromNow(240), isDemo: true },
    { id: 'sub_demo_helios', organizationId: DEMO_ORG_SECONDARY_ID, planKey: 'enterprise', planName: 'Enterprise', planVersionId: 'pv_enterprise_v1', billingCycle: 'annual', seatLimit: 250, seatsUsed: 68, monthlyPriceUsd: 4200, status: 'active', renewsAt: daysFromNow(310), isDemo: true },
  ]).onConflictDoNothing();

  await db.insert(s.usageRecords).values([
    { id: 'use_1', organizationId: DEMO_ORG_ID, metricKey: 'active_agents', quantity: 8, limitValue: 25, periodLabel: '2026-12' },
    { id: 'use_2', organizationId: DEMO_ORG_ID, metricKey: 'discovery_runs', quantity: 42, limitValue: 1000, periodLabel: '2026-12' },
    { id: 'use_3', organizationId: DEMO_ORG_ID, metricKey: 'mutual_intros', quantity: 14, limitValue: 200, periodLabel: '2026-12' },
    { id: 'use_4', organizationId: DEMO_ORG_ID, metricKey: 'a2a_requests', quantity: 19, limitValue: 1000, periodLabel: '2026-12' },
    { id: 'use_5', organizationId: DEMO_ORG_ID, metricKey: 'ai_tasks', quantity: 12, limitValue: 2000, periodLabel: '2026-12' },
  ]).onConflictDoNothing();

  await db.insert(s.invoices).values([
    { id: 'inv_demo_01', organizationId: DEMO_ORG_ID, invoiceNumber: 'TES-2026-1201', amountUsd: 1400, status: 'paid', periodLabel: 'Dec 2026 (Demo)', issuedAt: daysAgo(15), isDemo: true },
    { id: 'inv_demo_02', organizationId: DEMO_ORG_ID, invoiceNumber: 'TES-2026-1101', amountUsd: 1400, status: 'paid', periodLabel: 'Nov 2026 (Demo)', issuedAt: daysAgo(45), isDemo: true },
  ]).onConflictDoNothing();

  const supportCaseSeeds = [
    { id: 'supc_demo_01', organizationId: DEMO_ORG_ID, createdByUserId: DEMO_USER_ID, subject: 'Enable SAML SSO with Okta for London team', category: 'integration', priority: 'normal', status: 'in_progress', description: 'Requesting metadata exchange window to onboard 12 additional investment associates.', isDemo: true, createdAt: daysAgo(3) },
    { id: 'supc_demo_02', organizationId: DEMO_ORG_SECONDARY_ID, createdByUserId: DEMO_HELIOS_USER_ID, subject: 'Federated trust review for Nordic Climate Syndicate', category: 'governance', priority: 'normal', status: 'open', description: 'Verify A2A agent card fingerprint before approving federated overlap queries.', isDemo: true, createdAt: daysAgo(1) },
  ];
  await db.insert(s.supportCases).values(
    supportCaseSeeds.map((c) => ({ ...c, description: encryptPiiField('supportCase.description', c.id, c.description) })),
  ).onConflictDoNothing();

  await db.insert(s.notifications).values([
    { id: 'not_demo_01', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, kind: 'proposal', title: 'Blind proposal awaiting your decision', body: 'A counterparty in East African financial infrastructure has approved version 1. Review anonymized overlap.', actionUrl: '/app/introductions/intro_demo_blind', read: false, isDemo: true, createdAt: daysAgo(0) },
    { id: 'not_demo_02', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, kind: 'connector', title: 'Awaiting intermediary confirmation', body: 'Both principals approved the European grid-storage introduction. Waiting on shared advisor sign-off.', actionUrl: '/app/introductions/intro_demo_connector', read: false, isDemo: true, createdAt: daysAgo(1) },
    { id: 'not_demo_03', organizationId: DEMO_ORG_ID, userId: DEMO_USER_ID, kind: 'reveal', title: 'Introduction room opened', body: 'Prof. Henrik Lindholm (Enclave Labs) sent a message in your active introduction room.', actionUrl: '/app/introductions/intro_demo_active', read: true, isDemo: true, createdAt: daysAgo(1) },
  ]).onConflictDoNothing();

  await ensureExpansionDemoSeed(DEMO_ORG_ID, DEMO_USER_ID);
  await markDemoTenantRows();
  demoWorkspaceReady = true;
}

async function deleteDemoUserRows(): Promise<void> {
  try {
    const cols = await db.execute(
      sql`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id' AND column_name <> 'organization_id' AND table_name IN (SELECT table_name FROM information_schema.columns WHERE column_name = 'is_demo')`,
    );
    const tables = (cols.rows ?? []) as Array<{ table_name: string }>;
    for (const row of tables) {
      await db.execute(
        sql.raw(`DELETE FROM ${row.table_name} WHERE user_id IN ('${DEMO_USER_ID}', '${DEMO_COLLEAGUE_ID}', '${DEMO_HELIOS_USER_ID}')`),
      ).catch(() => undefined);
    }
  } catch {
    // best-effort
  }
}

async function markDemoTenantRows(): Promise<void> {
  try {
    const cols = await db.execute(
      sql`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'organization_id' AND table_name IN (SELECT table_name FROM information_schema.columns WHERE column_name = 'is_demo')`,
    );
    const tables = (cols.rows ?? []) as Array<{ table_name: string }>;
    for (const row of tables) {
      await db.execute(
        sql.raw(`UPDATE ${row.table_name} SET is_demo = true WHERE organization_id IN ('${DEMO_ORG_ID}', '${DEMO_ORG_SECONDARY_ID}') AND is_demo = false`),
      ).catch(() => undefined);
    }
  } catch {
    // Marking demo rows is best-effort; seeding itself must not fail on it.
  }
}

export async function provisionRealUserWorkspace(
  userId: string,
  email: string,
  displayName: string,
  workspaceRole: 'org_admin' | 'member' | 'relationship_manager' = 'member',
): Promise<string> {
  await ensureRolesAndFlags();
  const orgId = `org_${userId}`;
  const slug = `ws-${userId.slice(0, 12).toLowerCase()}`;
  const isHost = workspaceRole === 'org_admin';
  const workspaceName = `${displayName}'s ${isHost ? '' : 'Private '}Workspace`;
  const personaTitle = isHost ? 'Host' : workspaceRole === 'relationship_manager' ? 'Connector' : 'Guest';

  await db.insert(s.organizations).values({
    id: orgId,
    slug,
    name: workspaceName,
    industry: 'Professional Network',
    sizeTier: '1-10',
    region: 'Global',
    planTier: 'professional',
    status: 'active',
    retentionDays: 90,
    policies: {
      requireBlindMutualConsent: true,
      requireConnectorApproval: true,
      allowExternalA2A: false,
      maxAgentAutonomy: 2,
      metadataOnlyEmailDefault: true,
      requireSeparateContactConsent: true,
    },
    isDemo: false,
  }).onConflictDoNothing();

  await db.insert(s.userProfiles).values({
    id: `prof_${userId}`,
    userId,
    fullName: displayName,
    title: personaTitle,
    currentOrganization: workspaceName,
    verificationStatus: 'pending',
    fieldVisibility: {
      fullName: 'public',
      title: 'approved_network',
      currentOrganization: 'approved_network',
      bio: 'approved_network',
      privateAgentNotes: 'private_agent',
      neverMatchNotes: 'never_match',
    },
  }).onConflictDoNothing();

  await db.insert(s.organizationMembers).values({
    id: `om_${userId}`,
    organizationId: orgId,
    userId,
    roleKey: workspaceRole,
    department: 'Primary',
    sharePersonalNetworkForOrg: false,
    status: 'active',
  }).onConflictDoNothing();

  await db.insert(s.notificationPreferences).values({
    id: `np_${userId}`,
    userId,
  }).onConflictDoNothing();

  const trialStart = new Date();
  const [proVersion] = await db
    .select({ id: s.planVersions.id, includedSeats: s.planVersions.includedSeats })
    .from(s.planVersions)
    .where(and(eq(s.planVersions.planKey, 'professional'), eq(s.planVersions.active, true)))
    .orderBy(desc(s.planVersions.version))
    .limit(1);
  const [proPlan] = await db
    .select({ name: s.plans.name })
    .from(s.plans)
    .where(eq(s.plans.key, 'professional'))
    .limit(1);
  const planName = proPlan?.name ?? 'Pro';
  const seatLimit = proVersion?.includedSeats ?? 1;
  await db.insert(s.subscriptions).values({
    id: `sub_${orgId}`,
    organizationId: orgId,
    planKey: 'professional',
    planName,
    planVersionId: proVersion?.id ?? null,
    billingCycle: 'monthly',
    seatLimit,
    seatsUsed: 1,
    monthlyPriceUsd: 0,
    status: 'trialing',
    renewsAt: daysFromNow(2),
    trialStartAt: trialStart,
    // Clamped trial window: exactly two days from the trial start
    // (trial_ends_at = min(renews_at, trialStart + 2 days)); never longer.
    trialEndsAt: clampTrialEndsAt(trialStart, daysFromNow(2)),
    isDemo: false,
  }).onConflictDoNothing();

  await db.insert(s.agents).values({
    id: `ag_${userId}_user`,
    organizationId: orgId,
    ownerUserId: userId,
    name: 'Personal Relationship Envoy',
    agentType: 'user_relationship',
    mission: 'Discover private overlaps within your approved scope and prepare blind mutual-consent proposals.',
    autonomyLevel: 1,
    status: 'active',
    isDemo: false,
  }).onConflictDoNothing();

  await db.insert(s.agentAuthorizations).values([
    { id: `aa_${userId}_1`, agentId: `ag_${userId}_user`, scopeType: 'knowledge', scopeKey: 'profile.approved_network', label: 'Approved network profile fields', allowed: true, requiresHumanApproval: false },
    { id: `aa_${userId}_2`, agentId: `ag_${userId}_user`, scopeType: 'mcp_tool', scopeKey: 'internal_graph_search', label: 'MCP: Internal relationship graph search', allowed: true, requiresHumanApproval: false },
    { id: `aa_${userId}_3`, agentId: `ag_${userId}_user`, scopeType: 'action', scopeKey: 'release_identity', label: 'Action: Release identity (human-only)', allowed: false, requiresHumanApproval: true },
  ]).onConflictDoNothing();

  await db.insert(s.people).values({
    id: `per_${userId}`,
    organizationId: orgId,
    linkedUserId: userId,
    ownerUserId: userId,
    fullName: displayName,
    anonymizedDescriptor: 'Verified professional member',
    title: 'Member',
    email,
    industry: 'General',
    region: 'Global',
    visibilityScope: 'public',
    verificationStatus: 'user_declared',
    isDemo: false,
  }).onConflictDoNothing();

  await ensurePromoCodes();
  await seedComplianceControlsForOrg(orgId, false);
  return orgId;
}
