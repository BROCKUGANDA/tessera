import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  doublePrecision,
  numeric,
  index,
  uniqueIndex,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// ============================================================================
// 1. IDENTITY, TENANCY & ACCESS CONTROL (8 core tables)
// ============================================================================

export const organizations = pgTable(
  'organizations',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    domain: text('domain'),
    domainVerified: boolean('domain_verified').notNull().default(false),
    industry: text('industry').notNull().default('Venture Capital'),
    sizeTier: text('size_tier').notNull().default('11-50'),
    region: text('region').notNull().default('Europe'),
    planTier: text('plan_tier').notNull().default('network'), // professional | team | network | enterprise
    status: text('status').notNull().default('active'), // active | suspended | pending_deletion
    retentionDays: integer('retention_days').notNull().default(365),
    auditExpectedCount: integer('audit_expected_count').notNull().default(0),
    policies: jsonb('policies').$type<Record<string, unknown>>().notNull().default({}),
    federatedPeers: jsonb('federated_peers').$type<string[]>().notNull().default([]),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_organizations_is_demo').on(t.isDemo)],
);

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    // Better Auth generates users without app-only uid; the DB default supplies
    // local_<random> for those inserts while app sign-up keeps explicit uids.
    uid: text('uid').notNull().unique().default(sql`('local_' || md5(random()::text || clock_timestamp()::text))`), // local_<random> or demo_<slug>
    email: text('email').notNull(),
    passwordHash: text('password_hash'), // scrypt hash for first-party email/password auth
    passwordSalt: text('password_salt'), // per-user random salt (hex)
    displayName: text('display_name').notNull(),
    image: text('image'), // Better Auth user.image compatibility (optional)
    emailVerified: boolean('email_verified').notNull().default(false),
    platformRole: text('platform_role').notNull().default('user'), // user | platform_admin
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaSecret: text('mfa_secret'), // AES-256-GCM envelope of the TOTP seed once MFA is enabled
    mfaPendingSecret: text('mfa_pending_secret'), // AES-256-GCM envelope of the seed awaiting /verify
    status: text('status').notNull().default('active'), // active | deactivated | pending_deletion
    onboardingCompleted: boolean('onboarding_completed').notNull().default(false),
    activeOrganizationId: text('active_organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    isDemo: boolean('is_demo').notNull().default(false),
    passwordResetTokenVersion: integer('password_reset_token_version').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_users_email').on(t.email),
    index('idx_users_is_demo').on(t.isDemo),
    // A1: the uniqueness lives in the migration SQL (idx_users_email_unique on
    // lower(email)); declare it in the schema so drizzle push environments carry
    // the same guard and the two stores cannot drift.
    uniqueIndex('uq_users_email_lower').on(sql`lower(${t.email})`),
  ],
);

export const userProfiles = pgTable(
  'user_profiles',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    title: text('title').notNull().default(''),
    currentOrganization: text('current_organization').notNull().default(''),
    bio: text('bio').notNull().default(''),
    professionalHistory: jsonb('professional_history')
      .$type<Array<{ role: string; org: string; period: string }>>()
      .notNull()
      .default([]),
    industries: jsonb('industries').$type<string[]>().notNull().default([]),
    regions: jsonb('regions').$type<string[]>().notNull().default([]),
    expertise: jsonb('expertise').$type<string[]>().notNull().default([]),
    activeProjects: jsonb('active_projects').$type<string[]>().notNull().default([]),
    interests: jsonb('interests').$type<string[]>().notNull().default([]),
    languages: jsonb('languages').$type<string[]>().notNull().default(['English']),
    preferredIntroTypes: jsonb('preferred_intro_types').$type<string[]>().notNull().default([]),
    preferredChannels: jsonb('preferred_channels').$type<string[]>().notNull().default(['Introduction room']),
    preferredMeetingFormats: jsonb('preferred_meeting_formats')
      .$type<string[]>()
      .notNull()
      .default(['30-minute video call']),
    availabilityStatus: text('availability_status').notNull().default('selective'), // open | selective | paused
    boundaries: text('boundaries').notNull().default(''),
    verificationStatus: text('verification_status').notNull().default('unverified'), // verified | pending | unverified
    // 5-tier visibility map per field: public | approved_network | private_agent | confidential_enterprise | never_match
    fieldVisibility: jsonb('field_visibility').$type<Record<string, string>>().notNull().default({}),
    privateAgentNotes: text('private_agent_notes').notNull().default(''),
    neverMatchNotes: text('never_match_notes').notNull().default(''),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_user_profiles_user').on(t.userId)],
);

export const roles = pgTable('roles', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(), // member | relationship_manager | org_admin | external_participant | platform_admin
  label: text('label').notNull(),
  description: text('description').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const permissions = pgTable('permissions', {
  id: text('id').primaryKey(),
  roleId: text('role_id')
    .notNull()
    .references(() => roles.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  resource: text('resource').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const teams = pgTable(
  'teams',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    department: text('department').notNull().default('General'),
    description: text('description').notNull().default(''),
    visibilityDefault: text('visibility_default').notNull().default('approved_network'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_teams_org').on(t.organizationId)],
);

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'set null' }),
    roleKey: text('role_key').notNull().default('member').references(() => roles.key, { onDelete: 'restrict' }),
    department: text('department').notNull().default('Investments'),
    sharePersonalNetworkForOrg: boolean('share_personal_network_for_org').notNull().default(false),
    status: text('status').notNull().default('active'), // active | invited | suspended
    joinedAt: timestamp('joined_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [
    uniqueIndex('uq_org_member').on(t.organizationId, t.userId),
    index('idx_org_members_user').on(t.userId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    deviceLabel: text('device_label').notNull().default('Web browser'),
    authMethod: text('auth_method').notNull().default('firebase_google'), // firebase_google | sandbox_preview
    revoked: boolean('revoked').notNull().default(false),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_sessions_user').on(t.userId)],
);

// Better Auth owns credentials, sessions and verification tokens. It reuses the
// application users table above (mapped via src/server/betterAuth.ts) so domain
// IDs/FKs remain stable. These tables deliberately have no organization_id:
// apply-rls.mjs only tenant-isolates tables with that column, and Auth must
// resolve a session before any tenant is known.
export const betterAuthAccounts = pgTable(
  'better_auth_account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_better_auth_account_provider_account').on(t.providerId, t.accountId),
    index('idx_better_auth_account_user').on(t.userId),
  ],
);

export const betterAuthSessions = pgTable(
  'better_auth_session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [index('idx_better_auth_session_user').on(t.userId), index('idx_better_auth_session_expires').on(t.expiresAt)],
);

export const betterAuthVerifications = pgTable(
  'better_auth_verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_better_auth_verification_identifier').on(t.identifier), index('idx_better_auth_verification_expires').on(t.expiresAt)],
);

// Drizzle relations required by Better Auth's advanced.database.joins feature.
// Better Auth maps its logical models through our custom modelName values
// (user -> users, account -> better_auth_account, session ->
// better_auth_session), and the Drizzle adapter resolves relation fields by
// those mapped names: user -> better_auth_accounts and {account,session} ->
// users.
export const usersRelations = relations(users, ({ many }) => ({
  better_auth_accounts: many(betterAuthAccounts),
  better_auth_sessions: many(betterAuthSessions),
}));

export const betterAuthAccountsRelations = relations(betterAuthAccounts, ({ one }) => ({
  users: one(users, { fields: [betterAuthAccounts.userId], references: [users.id] }),
}));

export const betterAuthSessionsRelations = relations(betterAuthSessions, ({ one }) => ({
  users: one(users, { fields: [betterAuthSessions.userId], references: [users.id] }),
}));

export const webauthnCredentials = pgTable(
  'webauthn_credentials',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(), // base64url credential ID
    publicKey: text('public_key').notNull(), // base64url COSE public key
    counter: integer('counter').notNull().default(0),
    transports: jsonb('transports').$type<string[]>().notNull().default([]),
    deviceType: text('device_type').notNull().default('singleDevice'), // singleDevice | multiDevice
    backedUp: boolean('backed_up').notNull().default(false),
    aaguid: text('aaguid').notNull().default(''),
    deviceLabel: text('device_label').notNull().default('Passkey'),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [
    index('idx_webauthn_credentials_user').on(t.userId),
    index('idx_webauthn_credentials_org').on(t.organizationId),
  ],
);

// ============================================================================
// 2. AGENTS & INTEROPERABILITY (9 tables: 6 core + memories + A2A)
// ============================================================================

export const agents = pgTable(
  'agents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    agentType: text('agent_type').notNull(), // user_relationship | intent_structuring | discovery | match_evaluation | relationship_context | consent_coordination | intro_coordination | enterprise_governance
    mission: text('mission').notNull(),
    autonomyLevel: integer('autonomy_level').notNull().default(1), // strictly 0..3 (never unrestricted)
    status: text('status').notNull().default('active'), // active | paused | disabled
    schedulingPolicy: text('scheduling_policy').notNull().default('Daily digest at 08:30'),
    disclosureRestriction: text('disclosure_restriction').notNull().default('blind_until_mutual'),
    monthlyTaskBudget: integer('monthly_task_budget').notNull().default(500),
    tasksUsedThisMonth: integer('tasks_used_this_month').notNull().default(0),
    modelId: text('model_id').notNull().default('gemini-helium'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_agents_org').on(t.organizationId), index('idx_agents_owner').on(t.ownerUserId)],
);

export const agentVersions = pgTable('agent_versions', {
  id: text('id').primaryKey(),
  agentId: text('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  version: text('version').notNull(),
  promptHash: text('prompt_hash').notNull(),
  modelId: text('model_id').notNull(),
  notes: text('notes').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const agentCapabilities = pgTable('agent_capabilities', {
  id: text('id').primaryKey(),
  agentId: text('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  capabilityKey: text('capability_key').notNull(),
  description: text('description').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const agentAuthorizations = pgTable(
  'agent_authorizations',
  {
    id: text('id').primaryKey(),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    scopeType: text('scope_type').notNull(), // knowledge | mcp_tool | external_agent | action
    scopeKey: text('scope_key').notNull(),
    label: text('label').notNull(),
    allowed: boolean('allowed').notNull().default(false),
    requiresHumanApproval: boolean('requires_human_approval').notNull().default(true),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_agent_auth_agent').on(t.agentId)],
);

export const agentTasks = pgTable(
  'agent_tasks',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    traceId: text('trace_id').notNull(),
    taskType: text('task_type').notNull(),
    purpose: text('purpose').notNull(),
    source: text('source').notNull().default('user_request'),
    status: text('status').notNull().default('completed'), // queued | running | completed | failed | cancelled | denied
    policyCheckResult: text('policy_check_result').notNull().default('allowed'), // allowed | denied
    summary: text('summary').notNull(),
    modelUsed: text('model_used'),
    tokenCount: integer('token_count').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_agent_tasks_org').on(t.organizationId), index('idx_agent_tasks_agent').on(t.agentId)],
);

export const agentToolCalls = pgTable('agent_tool_calls', {
  id: text('id').primaryKey(),
  taskId: text('task_id')
    .notNull()
    .references(() => agentTasks.id, { onDelete: 'cascade' }),
  agentId: text('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  toolName: text('tool_name').notNull(),
  protocol: text('protocol').notNull().default('mcp'), // mcp | a2a | internal
  authorized: boolean('authorized').notNull().default(true),
  status: text('status').notNull().default('succeeded'), // succeeded | denied | failed | timeout
  inputSummary: text('input_summary').notNull().default(''),
  outputSummary: text('output_summary').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_agentToolCalls_taskId').on(t.taskId), index('idx_agentToolCalls_agentId').on(t.agentId)],
);

export const agentMemories = pgTable(
  'agent_memories',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    // 6-tier separated memory
    tier: text('tier').notNull(), // short_lived_task | user_persistent | org_shared | derived_summary | confidential | execution_meta
    content: text('content').notNull(),
    source: text('source').notNull(),
    expiresAt: timestamp('expires_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_agent_memories_user').on(t.userId), index('idx_agent_memories_organizationId').on(t.organizationId)],
);

export const remoteAgents = pgTable(
  'remote_agents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    operatorOrg: text('operator_org').notNull(),
    endpointUrl: text('endpoint_url').notNull(),
    agentCardUrl: text('agent_card_url').notNull(),
    trustStatus: text('trust_status').notNull().default('pending_review'), // trusted | pending_review | revoked
    isInternalTestAgent: boolean('is_internal_test_agent').notNull().default(false),
    capabilities: jsonb('capabilities').$type<string[]>().notNull().default([]),
    allowedScopes: jsonb('allowed_scopes').$type<string[]>().notNull().default([]),
    // Optional A2A OAuth 2.0/OIDC workload identity client config (directive 5.10).
    // isOAuth=true switches outbound dispatch to the X-A2A-OAuth Bearer path; the
    // HMAC signing path is unchanged while it stays false.
    isOAuth: boolean('is_oauth').notNull().default(false),
    oauthClientId: text('oauth_client_id'),
    oauthClientSecret: text('oauth_client_secret'), // AES-256-GCM envelope via encryptWebhookSecret; raw when WEBHOOK_SECRET_ENCRYPTION_KEY unset
    oauthTokenEndpoint: text('oauth_token_endpoint'),
    oauthScopes: jsonb('oauth_scopes').$type<string[]>().notNull().default([]),
    lastVerifiedAt: timestamp('last_verified_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_remote_agents_org').on(t.organizationId)],
);

export const a2aNonces = pgTable('a2a_nonces', {
  nonce: text('nonce').primaryKey(),
  remoteAgentId: text('remote_agent_id').notNull(),
  seenAt: timestamp('seen_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});

// ============================================================================
// 3. INTENTS, OFFERS & CAPABILITIES (7 core tables)
// ============================================================================

export const intents = pgTable(
  'intents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    rawPrompt: text('raw_prompt').notNull().default(''),
    description: text('description').notNull(),
    category: text('category').notNull(), // investor | founder | design_partner | executive_hire | advisor | research | distribution | ecosystem
    desiredRelationship: text('desired_relationship').notNull(),
    industries: jsonb('industries').$type<string[]>().notNull().default([]),
    geographies: jsonb('geographies').$type<string[]>().notNull().default([]),
    orgSize: text('org_size').notNull().default('Any'),
    seniority: text('seniority').notNull().default('Partner / C-Level'),
    expertise: jsonb('expertise').$type<string[]>().notNull().default([]),
    desiredOutcome: text('desired_outcome').notNull(),
    priority: text('priority').notNull().default('high'), // high | medium | low
    cadence: text('cadence').notNull().default('standing'), // standing | temporary | event_specific
    status: text('status').notNull().default('active'), // draft | active | paused | expired | archived
    disclosurePermission: text('disclosure_permission').notNull().default('blind_mutual'), // blind_mutual | org_visible | connector_gated
    matchingScope: text('matching_scope').notNull().default('approved_and_federated'), // internal_only | approved_network | approved_and_federated
    requiredEvidence: text('required_evidence').notNull().default('user_declared'),
    maxWeeklyRecommendations: integer('max_weekly_recommendations').notNull().default(5),
    autonomyLevel: integer('autonomy_level').notNull().default(1), // strictly 0..3
    reviewSchedule: text('review_schedule').notNull().default('Bi-weekly'),
    isSharedWithOrg: boolean('is_shared_with_org').notNull().default(false),
    startsAt: timestamp('starts_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_intents_org').on(t.organizationId), index('idx_intents_user').on(t.userId)],
);

export const intentConstraints = pgTable('intent_constraints', {
  id: text('id').primaryKey(),
  intentId: text('intent_id')
    .notNull()
    .references(() => intents.id, { onDelete: 'cascade' }),
  field: text('field').notNull(),
  operator: text('operator').notNull(),
  value: text('value').notNull(),
  required: boolean('required').notNull().default(true),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const intentExclusions = pgTable('intent_exclusions', {
  id: text('id').primaryKey(),
  intentId: text('intent_id')
    .notNull()
    .references(() => intents.id, { onDelete: 'cascade' }),
  exclusionType: text('exclusion_type').notNull(), // industry | geography | company | person | category
  value: text('value').notNull(),
  reason: text('reason').notNull().default(''),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const offers = pgTable(
  'offers',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    category: text('category').notNull(), // advisory | capital | design_partnership | research_access | executive_mentorship | distribution
    description: text('description').notNull(),
    industries: jsonb('industries').$type<string[]>().notNull().default([]),
    geographies: jsonb('geographies').$type<string[]>().notNull().default([]),
    availability: text('availability').notNull().default('2 introductions per month'),
    visibility: text('visibility').notNull().default('approved_network'),
    status: text('status').notNull().default('active'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_offers_user').on(t.userId), index('idx_offers_organizationId').on(t.organizationId)],
);

export const skills = pgTable('skills', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  domain: text('domain').notNull(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const expertiseRecords = pgTable('expertise_records', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  skillId: text('skill_id')
    .notNull()
    .references(() => skills.id, { onDelete: 'cascade' }),
  years: integer('years').notNull().default(3),
  verificationStatus: text('verification_status').notNull().default('user_declared'),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const opportunities = pgTable(
  'opportunities',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    category: text('category').notNull(), // investor | partnership | recruiting | research | advisory
    stage: text('stage').notNull().default('exploring'), // exploring | meeting_held | diligence | active_collaboration | archived
    counterpartyLabel: text('counterparty_label').notNull(),
    companyName: text('company_name').notNull().default(''),
    linkedIntroductionId: text('linked_introduction_id').references(() => introductionProposals.id, { onDelete: 'set null' }),
    externalCrmRef: text('external_crm_ref'),
    summary: text('summary').notNull().default(''),
    nextStep: text('next_step').notNull().default(''),
    estimatedValueUsd: integer('estimated_value_usd'),
    followUpDate: timestamp('follow_up_date'),
    privateNotes: text('private_notes').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_opportunities_org').on(t.organizationId)],
);

// ============================================================================
// 4. RELATIONSHIP GRAPH & PROVENANCE (5 core tables)
// ============================================================================

export const companies = pgTable(
  'companies',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    anonymizedLabel: text('anonymized_label').notNull(),
    domain: text('domain'),
    industry: text('industry').notNull(),
    sizeTier: text('size_tier').notNull().default('51-200'),
    region: text('region').notNull(),
    stage: text('stage').notNull().default('Series A'),
    description: text('description').notNull().default(''),
    isFederated: boolean('is_federated').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_companies_org').on(t.organizationId)],
);

export const people = pgTable(
  'people',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    companyId: text('company_id').references(() => companies.id, { onDelete: 'set null' }),
    linkedUserId: text('linked_user_id').references(() => users.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    anonymizedDescriptor: text('anonymized_descriptor').notNull(),
    title: text('title').notNull(),
    email: text('email'),
    seniority: text('seniority').notNull().default('Partner'),
    industry: text('industry').notNull(),
    region: text('region').notNull(),
    expertise: jsonb('expertise').$type<string[]>().notNull().default([]),
    declaredOffers: jsonb('declared_offers').$type<string[]>().notNull().default([]),
    declaredNeeds: jsonb('declared_needs').$type<string[]>().notNull().default([]),
    availability: text('availability').notNull().default('selective'),
    nodeKind: text('node_kind').notNull().default('person'), // person | community | event | project
    visibilityScope: text('visibility_scope').notNull().default('approved_network'), // public | approved_network | private_agent | confidential_enterprise | never_match
    ownerUserId: text('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    source: text('source').notNull().default('user_declared'),
    verificationStatus: text('verification_status').notNull().default('user_declared'), // confirmed | user_declared | licensed_third_party | inferred | unverified
    isFederated: boolean('is_federated').notNull().default(false),
    federatedNetworkName: text('federated_network_name'),
    isDemo: boolean('is_demo').notNull().default(false),
    lastConfirmedAt: timestamp('last_confirmed_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_people_org').on(t.organizationId), index('idx_people_visibility').on(t.visibilityScope)],
);

export const relationships = pgTable(
  'relationships',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    fromPersonId: text('from_person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    toPersonId: text('to_person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    relationshipType: text('relationship_type').notNull(), // direct_colleague | co_investor | advisor | former_team | community_peer | warm_connector | client
    strength: doublePrecision('strength').notNull().default(0.7), // 0..1
    status: text('status').notNull().default('active'), // active | archived | paused
    source: text('source').notNull(),
    sourceRecordId: text('source_record_id').notNull().default(''),
    discoveryMethod: text('discovery_method').notNull().default('user_declared'),
    verificationStatus: text('verification_status').notNull().default('confirmed'), // confirmed | user_declared | licensed_third_party | inferred | unverified
    userAuthorized: boolean('user_authorized').notNull().default(true),
    visibilityScope: text('visibility_scope').notNull().default('approved_network'),
    confidence: doublePrecision('confidence').notNull().default(0.85),
    retentionDays: integer('retention_days').notNull().default(365),
    ownerUserId: text('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    privateNote: text('private_note').notNull().default(''),
    observedAt: timestamp('observed_at').notNull().defaultNow(),
    lastConfirmedAt: timestamp('last_confirmed_at').notNull().defaultNow(),
    isDemo: boolean('is_demo').notNull().default(false),
    healthScore: integer('health_score'),
    healthBand: text('health_band'),
    healthComputedAt: timestamp('health_computed_at'),
    freshnessDays: integer('freshness_days'),
    evidenceCount: integer('evidence_count').notNull().default(0),
  },
  (t) => [
    index('idx_relationships_org').on(t.organizationId),
    index('idx_relationships_from').on(t.fromPersonId),
    index('idx_relationships_to').on(t.toPersonId),
    index('idx_relationships_org_health').on(t.organizationId, t.healthScore),
  ],
);

export const relationshipEvidence = pgTable('relationship_evidence', {
  id: text('id').primaryKey(),
  relationshipId: text('relationship_id')
    .notNull()
    .references(() => relationships.id, { onDelete: 'cascade' }),
  evidenceType: text('evidence_type').notNull(), // calendar_metadata | user_attestation | co_authorship | shared_board | a2a_attestation | directory_sync | metadata_overlap | ecosystem_link | crm_metadata | inferred | licensed_third_party | user_declared
  summary: text('summary').notNull(),
  sourceSystem: text('source_system').notNull(),
  source: text('source').notNull().default(''),
  sourceRecordId: text('source_record_id').notNull().default(''),
  discoveryMethod: text('discovery_method').notNull().default('user_declared'),
  verificationStatus: text('verification_status').notNull().default('user_declared'),
  userAuthorized: boolean('user_authorized').notNull().default(true),
  visibilityScope: text('visibility_scope').notNull().default('approved_network'),
  confidence: doublePrecision('confidence').notNull().default(0.5),
  retentionDays: integer('retention_days'),
  lastConfirmedAt: timestamp('last_confirmed_at'),
  observedAt: timestamp('observed_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const relationshipPaths = pgTable('relationship_paths', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  sourcePersonId: text('source_person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  targetPersonId: text('target_person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  hopPersonIds: jsonb('hop_person_ids').$type<string[]>().notNull(),
  hopCount: integer('hop_count').notNull(),
  requiresConnectorApproval: boolean('requires_connector_approval').notNull().default(true),
  computedAt: timestamp('computed_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  pathScore: doublePrecision('path_score').notNull().default(0),
  edgeIds: jsonb('edge_ids').$type<string[]>().notNull().default([]),
  evidenceConfidence: doublePrecision('evidence_confidence').notNull().default(0),
  expiresAt: timestamp('expires_at'),
});

// ============================================================================
// 5. DISCOVERY & MATCH INTELLIGENCE (4 core tables)
// ============================================================================

export const discoveryRuns = pgTable(
  'discovery_runs',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    intentId: text('intent_id').references(() => intents.id, { onDelete: 'set null' }),
    mode: text('mode').notNull(), // intent | relationship | expertise | opportunity | event_ecosystem | internal_network | federated
    queryText: text('query_text').notNull().default(''),
    candidatesFound: integer('candidates_found').notNull().default(0),
    suppressedCount: integer('suppressed_count').notNull().default(0),
    status: text('status').notNull().default('completed'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_discovery_runs_org').on(t.organizationId)],
);

export const matchCandidates = pgTable(
  'match_candidates',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    intentId: text('intent_id')
      .notNull()
      .references(() => intents.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    connectorPersonId: text('connector_person_id').references(() => people.id, {
      onDelete: 'set null',
    }),
    discoveryMode: text('discovery_mode').notNull().default('intent'),
    status: text('status').notNull().default('new'), // new | saved | proposed | dismissed | suppressed | expired
    compositeScore: doublePrecision('composite_score').notNull(), // 0..100, always shown with signal breakdown
    confidenceBand: text('confidence_band').notNull(), // high | medium | exploratory
    provenanceTier: text('provenance_tier').notNull().default('inferred'), // confirmed | user_declared | licensed_third_party | inferred | unverified
    freshnessDays: integer('freshness_days').notNull().default(4),
    signals: jsonb('signals')
      .$type<
        Array<{
          key: string;
          label: string;
          score: number;
          weight: number;
          provenance: string;
          rationale: string;
        }>
      >()
      .notNull(),
    anonymizedSummary: text('anonymized_summary').notNull(),
    aiExplanation: text('ai_explanation'),
    policyEligible: boolean('policy_eligible').notNull().default(true),
    expiresAt: timestamp('expires_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    rankScore: doublePrecision('rank_score').notNull().default(0),
    rankedAt: timestamp('ranked_at'),
    rankingVersion: integer('ranking_version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('uq_match_intent_person').on(t.intentId, t.personId),
    index('idx_matches_org').on(t.organizationId),
    index('idx_matches_org_rank').on(t.organizationId, t.rankScore, t.compositeScore),
    index('idx_matches_org_intent_status').on(t.organizationId, t.intentId, t.status),
  ],
);

export const matchExplanations = pgTable('match_explanations', {
  id: text('id').primaryKey(),
  matchId: text('match_id')
    .notNull()
    .references(() => matchCandidates.id, { onDelete: 'cascade' }),
  audience: text('audience').notNull().default('authorized_owner'), // authorized_owner | limited_counterparty
  reason: text('reason').notNull(),
  evidenceSource: text('evidence_source').notNull(),
  isInferred: boolean('is_inferred').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const matchFeedback = pgTable('match_feedback', {
  id: text('id').primaryKey(),
  matchId: text('match_id')
    .notNull()
    .references(() => matchCandidates.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  verdict: text('verdict').notNull(), // relevant | not_relevant | false_positive | duplicate | exclude_entity
  note: text('note').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});

// ============================================================================
// 6. INTRODUCTIONS & MUTUAL CONSENT (8 core tables)
// ============================================================================

export const introductionProposals = pgTable(
  'introduction_proposals',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    intentId: text('intent_id').references(() => intents.id, { onDelete: 'set null' }),
    matchId: text('match_id').references(() => matchCandidates.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    anonymizedHeadline: text('anonymized_headline').notNull(),
    anonymizedSummary: text('anonymized_summary').notNull(),
    sharedOverlapReasons: jsonb('shared_overlap_reasons').$type<string[]>().notNull().default([]),
    sectorLabel: text('sector_label').notNull(),
    regionLabel: text('region_label').notNull(),
    // Explicit 18-state lifecycle
    state: text('state').notNull().default('awaiting_participant_approvals'),
    version: integer('version').notNull().default(1),
    requiresConnector: boolean('requires_connector').notNull().default(false),
    connectorLabel: text('connector_label'),
    policyVersion: text('policy_version').notNull().default('2026.12.1'),
    disclosureScope: jsonb('disclosure_scope')
      .$type<string[]>()
      .notNull()
      .default(['name', 'title', 'organization', 'approved_summary']),
    approvedBrief: text('approved_brief'),
    scheduledSlot: text('scheduled_slot'),
    revealedAt: timestamp('revealed_at'),
    expiresAt: timestamp('expires_at').notNull(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdByUserId: text('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_intros_org').on(t.organizationId),
    index('idx_intros_state').on(t.state),
  ],
);

export const introductionParticipants = pgTable(
  'introduction_participants',
  {
    id: text('id').primaryKey(),
    proposalId: text('proposal_id')
      .notNull()
      .references(() => introductionProposals.id, { onDelete: 'cascade' }),
    role: text('role').notNull(), // requester | counterparty | connector
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    personId: text('person_id').references(() => people.id, { onDelete: 'set null' }),
    displayName: text('display_name').notNull(),
    title: text('title').notNull(),
    organizationName: text('organization_name').notNull(),
    email: text('email'),
    anonymizedLabel: text('anonymized_label').notNull(),
    approvalStatus: text('approval_status').notNull().default('pending'), // pending | approved | declined | withdrawn | context_requested
    approvedVersion: integer('approved_version'),
    contactShared: boolean('contact_shared').notNull().default(false), // separate post-reveal consent!
    feedbackRating: integer('feedback_rating'),
    feedbackNote: text('feedback_note'),
    respondedAt: timestamp('responded_at'),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [
    uniqueIndex('uq_intro_participant_role').on(t.proposalId, t.role),
    index('idx_intro_participants_proposal').on(t.proposalId),
  ],
);

export const introductionApprovals = pgTable('introduction_approvals', {
  id: text('id').primaryKey(),
  proposalId: text('proposal_id')
    .notNull()
    .references(() => introductionProposals.id, { onDelete: 'cascade' }),
  participantId: text('participant_id')
    .notNull()
    .references(() => introductionParticipants.id, { onDelete: 'cascade' }),
  proposalVersion: integer('proposal_version').notNull(),
  decision: text('decision').notNull(), // approved | declined | withdrawn
  authorizedCategories: jsonb('authorized_categories').$type<string[]>().notNull().default([]),
  note: text('note').notNull().default(''),
  actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  isSimulatedCounterparty: boolean('is_simulated_counterparty').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const introductionRooms = pgTable('introduction_rooms', {
  id: text('id').primaryKey(),
  proposalId: text('proposal_id')
    .notNull()
    .unique()
    .references(() => introductionProposals.id, { onDelete: 'cascade' }),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  brief: text('brief').notNull(),
  suggestedTopics: jsonb('suggested_topics').$type<string[]>().notNull().default([]),
  schedulingOptions: jsonb('scheduling_options').$type<string[]>().notNull().default([]),
  status: text('status').notNull().default('open'), // open | handed_off | closed
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const introductionMessages = pgTable('introduction_messages', {
  id: text('id').primaryKey(),
  roomId: text('room_id')
    .notNull()
    .references(() => introductionRooms.id, { onDelete: 'cascade' }),
  senderRole: text('sender_role').notNull(), // requester | counterparty | connector | system
  senderName: text('sender_name').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_introductionMessages_roomId').on(t.roomId)],
);

export const introductionEvents = pgTable('introduction_events', {
  id: text('id').primaryKey(),
  proposalId: text('proposal_id')
    .notNull()
    .references(() => introductionProposals.id, { onDelete: 'cascade' }),
  fromState: text('from_state'),
  toState: text('to_state').notNull(),
  actorLabel: text('actor_label').notNull(),
  summary: text('summary').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const consentRecords = pgTable(
  'consent_records',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    proposalId: text('proposal_id').references(() => introductionProposals.id, {
      onDelete: 'set null',
    }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actingAgentId: text('acting_agent_id').references(() => agents.id, { onDelete: 'set null' }),
    humanAuthorized: boolean('human_authorized').notNull().default(true),
    requestedAction: text('requested_action').notNull(),
    authorizedCategories: jsonb('authorized_categories').$type<string[]>().notNull().default([]),
    intendedRecipient: text('intended_recipient').notNull(),
    purpose: text('purpose').notNull(),
    policyVersion: text('policy_version').notNull().default('2026.12.1'),
    revocationState: text('revocation_state').notNull().default('active'), // active | revoked | expired
    requestOrigin: text('request_origin').notNull().default('web_workbench'),
    correlationId: text('correlation_id').notNull(),
    expiresAt: timestamp('expires_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_consent_user').on(t.userId), index('idx_consent_org').on(t.organizationId)],
);

export const agentTaskRetries = pgTable('agent_task_retries', {
  id: text('id').primaryKey(),
  taskId: text('task_id')
    .notNull()
    .references(() => agentTasks.id, { onDelete: 'cascade' }),
  attempt: integer('attempt').notNull().default(1),
  status: text('status').notNull().default('pending'), // pending | retrying | dead_lettered | recovered
  lastError: text('last_error').notNull().default(''),
  nextAttemptAt: timestamp('next_attempt_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});

export const consentRevocations = pgTable('consent_revocations', {
  id: text('id').primaryKey(),
  consentRecordId: text('consent_record_id')
    .notNull()
    .references(() => consentRecords.id, { onDelete: 'cascade' }),
  revokedByUserId: text('revoked_by_user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  reason: text('reason').notNull().default('User revoked consent'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_consentRevocations_consentRecordId').on(t.consentRecordId)],
);

// ============================================================================
// 7. SAFETY & SUPPRESSION (2 core tables)
// ============================================================================

export const blocks = pgTable(
  'blocks',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetType: text('target_type').notNull(), // person | company | category | email
    targetValue: text('target_value').notNull(),
    reason: text('reason').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_blocks_org').on(t.organizationId)],
);

export const suppressionRules = pgTable(
  'suppression_rules',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    subjectKey: text('subject_key').notNull(),
    counterpartyKey: text('counterparty_key').notNull(),
    ruleReason: text('rule_reason').notNull(), // user_block | repeated_decline | org_policy | abuse_report
    active: boolean('active').notNull().default(true),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_suppression_org').on(t.organizationId)],
);

// ============================================================================
// 8. INTEGRATIONS (4 core tables)
// ============================================================================

export const connectedIntegrations = pgTable(
  'connected_integrations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    providerKey: text('provider_key').notNull(),
    providerName: text('provider_name').notNull(),
    category: text('category').notNull(), // identity | email_calendar | crm | collaboration | data_analytics | agent_interop
    status: text('status').notNull().default('available_requires_credentials'), // available_requires_credentials | configured_metadata_only | active_local_adapter | disconnected | error
    connectedAccount: text('connected_account'),
    metadataOnly: boolean('metadata_only').notNull().default(true),
    dataCategories: jsonb('data_categories').$type<string[]>().notNull().default([]),
    retentionNote: text('retention_note').notNull().default(''),
    errorMessage: text('error_message'),
    reauthRequired: boolean('reauth_required').notNull().default(false),
    lastSyncedAt: timestamp('last_synced_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_org_provider').on(t.organizationId, t.providerKey)],
);

export const integrationScopes = pgTable('integration_scopes', {
  id: text('id').primaryKey(),
  integrationId: text('integration_id')
    .notNull()
    .references(() => connectedIntegrations.id, { onDelete: 'cascade' }),
  scopeKey: text('scope_key').notNull(),
  description: text('description').notNull(),
  sensitivity: text('sensitivity').notNull().default('metadata'), // metadata | directory | calendar_freebusy | sensitive_content
  granted: boolean('granted').notNull().default(false),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const syncRuns = pgTable('sync_runs', {
  id: text('id').primaryKey(),
  integrationId: text('integration_id')
    .notNull()
    .references(() => connectedIntegrations.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('completed'),
  recordsProcessed: integer('records_processed').notNull().default(0),
  summary: text('summary').notNull().default(''),
  startedAt: timestamp('started_at').notNull().defaultNow(),
  finishedAt: timestamp('finished_at'),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const webhookEvents = pgTable('webhook_events', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  providerKey: text('provider_key').notNull(),
  eventType: text('event_type').notNull(),
  signatureVerified: boolean('signature_verified').notNull().default(false),
  status: text('status').notNull().default('received'), // received | processed | rejected
  payloadSummary: text('payload_summary').notNull().default(''),
  provider: text('provider').notNull().default('paystack'),
  providerEventId: text('provider_event_id'),
  payloadHash: text('payload_hash'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  processedAt: timestamp('processed_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [
    index('idx_webhookEvents_organizationId').on(t.organizationId),
    uniqueIndex('uq_webhookEvents_provider_event').on(t.provider, t.providerEventId),
  ],
);

// ============================================================================
// 9. GOVERNANCE, AUDIT & SECURITY (2 core tables — SHA-256 hash chained)
// ============================================================================

export const auditEvents = pgTable(
  'audit_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorLabel: text('actor_label').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    outcome: text('outcome').notNull().default('allowed'), // allowed | denied | error
    summary: text('summary').notNull(),
    correlationId: text('correlation_id').notNull(),
    prevHash: text('prev_hash').notNull(),
    eventHash: text('event_hash').notNull(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_audit_org_created').on(t.organizationId, t.createdAt),
    index('idx_audit_action').on(t.action),
  ],
);

export const securityEvents = pgTable(
  'security_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    severity: text('severity').notNull().default('medium'), // low | medium | high | critical
    eventType: text('event_type').notNull(),
    summary: text('summary').notNull(),
    resolved: boolean('resolved').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_security_events_org').on(t.organizationId)],
);

// ============================================================================
// 10. COMMERCIAL, NOTIFICATIONS & OPERATIONS (8 tables)
// ============================================================================

export const subscriptions = pgTable('subscriptions', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  planKey: text('plan_key').notNull().default('network'), // professional | team | network | enterprise
  planName: text('plan_name').notNull().default('Network'),
  billingCycle: text('billing_cycle').notNull().default('annual'), // monthly | annual
  seatLimit: integer('seat_limit').notNull().default(50),
  seatsUsed: integer('seats_used').notNull().default(12),
  monthlyPriceUsd: integer('monthly_price_usd').notNull().default(1400),
  extraSeats: integer('extra_seats').notNull().default(0),
  addons: jsonb('addons').$type<string[]>().notNull().default([]),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('active'), // pending | incomplete | trialing | active | past_due | unpaid | paused | cancelled | expired | payment_action_required
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  cancelledReason: text('cancelled_reason'),
  paystackSubscriptionCode: text('paystack_subscription_code'),
  paystackEmailTokenEnc: text('paystack_email_token_enc'), // AES-256-GCM envelope of the Paystack email token
  paystackEmailTokenHash: text('paystack_email_token_hash'), // stable SHA-256 lookup hash; never the token
  paystackCustomerCode: text('paystack_customer_code'),
  planVersionId: text('plan_version_id').references(() => planVersions.id, { onDelete: 'set null' }),
  provider: text('provider').notNull().default('paystack'),
  providerSubscriptionId: text('provider_subscription_id'),
  providerCustomerId: text('provider_customer_id'),
  currentPeriodStart: timestamp('current_period_start'),
  cancelAt: timestamp('cancel_at'),
  cancelledAt: timestamp('cancelled_at'),
  pausedAt: timestamp('paused_at'),
  paymentMethodId: text('payment_method_id'),
  taxConfigId: text('tax_config_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  renewsAt: timestamp('renews_at'),
  trialStartAt: timestamp('trial_start_at'),
  trialEndsAt: timestamp('trial_ends_at'),
  isDemo: boolean('is_demo').notNull().default(false),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const usageRecords = pgTable('usage_records', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  metricKey: text('metric_key').notNull(), // active_agents | discovery_runs | mutual_intros | a2a_requests | ai_tasks
  quantity: integer('quantity').notNull(),
  limitValue: integer('limit_value').notNull(),
  periodLabel: text('period_label').notNull(),
  recordedAt: timestamp('recorded_at').notNull().defaultNow(),  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [
    index('idx_usageRecords_organizationId').on(t.organizationId),
    uniqueIndex('uq_usage_records_org_metric_period').on(t.organizationId, t.metricKey, t.periodLabel),
  ],
);

export const aiCostEvents = pgTable(
  'ai_cost_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    feature: text('feature').notNull(), // intent_extract | match_explain | intro_brief | home_summary | message_draft | meeting_prep
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    cachedTokens: integer('cached_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    thoughtTokens: integer('thought_tokens').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
    latencyMs: integer('latency_ms').notNull().default(0),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_ai_cost_events_org_created').on(t.organizationId, t.createdAt),
    index('idx_ai_cost_events_created').on(t.createdAt),
  ],
);

export const invoices = pgTable('invoices', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  invoiceNumber: text('invoice_number').notNull().unique(),
  amountUsd: integer('amount_usd').notNull(),
  currency: text('currency').notNull().default('USD'),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull().default(0),
  planName: text('plan_name').notNull().default('Network'),
  billingCycle: text('billing_cycle').notNull().default('annual'),
  paystackReference: text('paystack_reference'),
  status: text('status').notNull().default('paid'), // draft | issued | pending | paid | partially_paid | overdue | void
  periodLabel: text('period_label').notNull(),
  subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).notNull().default(0),
  discountMinor: bigint('discount_minor', { mode: 'number' }).notNull().default(0),
  taxMinor: bigint('tax_minor', { mode: 'number' }).notNull().default(0),
  amountPaidMinor: bigint('amount_paid_minor', { mode: 'number' }).notNull().default(0),
  amountDueMinor: bigint('amount_due_minor', { mode: 'number' }).notNull().default(0),
  servicePeriodStart: timestamp('service_period_start'),
  servicePeriodEnd: timestamp('service_period_end'),
  dueAt: timestamp('due_at'),
  paidAt: timestamp('paid_at'),
  issuedAt: timestamp('issued_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_invoices_organizationId').on(t.organizationId)],
);

export const supportCases = pgTable('support_cases', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  subject: text('subject').notNull(),
  category: text('category').notNull().default('governance'), // onboarding | integration | governance | security | billing | abuse
  priority: text('priority').notNull().default('normal'), // low | normal | high | urgent
  status: text('status').notNull().default('open'), // open | in_progress | resolved
  description: text('description').notNull(),
  resolutionNote: text('resolution_note'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),  },
  (t) => [index('idx_supportCases_organizationId').on(t.organizationId)],
);

export const featureFlags = pgTable('feature_flags', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  label: text('label').notNull(),
  description: text('description').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  scope: text('scope').notNull().default('global'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const notificationPreferences = pgTable('notification_preferences', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  introProposals: boolean('intro_proposals').notNull().default(true),
  mutualReveals: boolean('mutual_reveals').notNull().default(true),
  connectorRequests: boolean('connector_requests').notNull().default(true),
  weeklyDigest: boolean('weekly_digest').notNull().default(true),
  agentSecurityAlerts: boolean('agent_security_alerts').notNull().default(true),
  soundEnabled: boolean('sound_enabled').notNull().default(false),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
});
export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // proposal | reveal | connector | match | governance | system
    title: text('title').notNull(),
    body: text('body').notNull(),
    actionUrl: text('action_url'),
    read: boolean('read').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_notifications_user').on(t.userId), index('idx_notifications_organizationId').on(t.organizationId)],
);

export const contactRequests = pgTable('contact_requests', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  requestType: text('request_type').notNull().default('demo'), // demo | contact | enterprise
  fullName: text('full_name').notNull(),
  email: text('email').notNull(),
  organizationName: text('organization_name').notNull().default(''),
  roleTitle: text('role_title').notNull().default(''),
  audience: text('audience').notNull().default('Enterprise'),
  message: text('message').notNull(),
  status: text('status').notNull().default('received'), // received | qualified | scheduled | closed | archived
  reviewNote: text('review_note').notNull().default(''),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// ============================================================================
// 11. V2 EXPANSION: PAYSTACK BILLING, ENTERPRISE & WORKFLOW HUBS (21 tables)
// ============================================================================

export const billingProfiles = pgTable('billing_profiles', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  legalName: text('legal_name').notNull().default(''),
  billingEmail: text('billing_email').notNull().default(''),
  addressLine: text('address_line').notNull().default(''),
  city: text('city').notNull().default(''),
  country: text('country').notNull().default('United Kingdom'),
  taxId: text('tax_id').notNull().default(''),
  preferredCurrency: text('preferred_currency').notNull().default('USD'),
  lastCardBrand: text('last_card_brand'),
  lastCardLast4: text('last_card_last4'),
  lastCardBank: text('last_card_bank'),
  isDemo: boolean('is_demo').notNull().default(false),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const promoCodes = pgTable('promo_codes', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  description: text('description').notNull(),
  discountPercent: integer('discount_percent').notNull(),
  active: boolean('active').notNull().default(true),
  maxRedemptions: integer('max_redemptions').notNull().default(500),
  redemptionCount: integer('redemption_count').notNull().default(0),
  appliesToPlanKeys: jsonb('applies_to_plan_keys').$type<string[]>().notNull().default([]),
  durationMonths: integer('duration_months'),
  maxRedemptionsPerOrg: integer('max_redemptions_per_org').notNull().default(1),
  expiresAt: timestamp('expires_at'),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const paystackTransactions = pgTable(
  'paystack_transactions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    reference: text('reference').notNull().unique(),
    planKey: text('plan_key').notNull(),
    billingCycle: text('billing_cycle').notNull().default('annual'),
    currency: text('currency').notNull().default('USD'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    amountUsd: integer('amount_usd').notNull(),
    providerFeeMinor: bigint('provider_fee_minor', { mode: 'number' }),
    extraSeats: integer('extra_seats').notNull().default(0),
    addons: jsonb('addons').$type<string[]>().notNull().default([]),
    promoCode: text('promo_code'),
    discountMinor: bigint('discount_minor', { mode: 'number' }).notNull().default(0),
    channel: text('channel').notNull().default('card'),
    status: text('status').notNull().default('initialized'), // initialized | success | failed | abandoned
    mode: text('mode').notNull().default('sandbox'), // live | sandbox
    authorizationUrl: text('authorization_url'),
    accessCode: text('access_code'),
    gatewayResponse: text('gateway_response'),
    idempotencyKey: text('idempotency_key').unique(),
    providerEventId: text('provider_event_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    refundedMinor: bigint('refunded_minor', { mode: 'number' }).notNull().default(0),
    paidAt: timestamp('paid_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_paystack_tx_org').on(t.organizationId)],
);

export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    roleKey: text('role_key').notNull().default('member'),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'set null' }),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    invitedByName: text('invited_by_name').notNull().default('Workspace Admin'),
    tokenHash: text('token_hash').notNull().unique(),
    status: text('status').notNull().default('pending'), // pending | accepted | revoked | expired
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_ws_invites_org').on(t.organizationId)],
);

export const ssoConfigs = pgTable('sso_configs', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  providerType: text('provider_type').notNull().default('none'), // none | saml | oidc
  enabled: boolean('enabled').notNull().default(false),
  enforceForDomain: boolean('enforce_for_domain').notNull().default(false),
  allowAdminBypass: boolean('allow_admin_bypass').notNull().default(true),
  jitProvisioning: boolean('jit_provisioning').notNull().default(false),
  defaultRole: text('default_role').notNull().default('member'),
  idpEntityId: text('idp_entity_id').notNull().default(''),
  idpSsoUrl: text('idp_sso_url').notNull().default(''),
  idpCertificate: text('idp_certificate').notNull().default(''),
  oidcIssuerUrl: text('oidc_issuer_url').notNull().default(''),
  oidcClientId: text('oidc_client_id').notNull().default(''),
  allowedDomains: jsonb('allowed_domains').$type<string[]>().notNull().default([]),
  domainVerifyToken: text('domain_verify_token').notNull().default(''),
  isDemo: boolean('is_demo').notNull().default(false),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const scimTokens = pgTable(
  'scim_tokens',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdByUserId: text('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    revoked: boolean('revoked').notNull().default(false),
    lastUsedAt: timestamp('last_used_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_scim_tokens_org').on(t.organizationId)],
);

export const scimSyncLogs = pgTable(
  'scim_sync_logs',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    resourcePath: text('resource_path').notNull(),
    statusCode: integer('status_code').notNull().default(200),
    summary: text('summary').notNull(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_scim_logs_org').on(t.organizationId)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    revoked: boolean('revoked').notNull().default(false),
    expiresAt: timestamp('expires_at'),
    lastUsedAt: timestamp('last_used_at'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_api_keys_org').on(t.organizationId)],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    description: text('description').notNull().default(''),
    events: jsonb('events').$type<string[]>().notNull().default([]),
    signingSecret: text('signing_secret').notNull(),
    previousSigningSecret: text('previous_signing_secret'),
    secretRotatedAt: timestamp('secret_rotated_at'),
    secretPrefix: text('secret_prefix').notNull().default('whsec_'),
    active: boolean('active').notNull().default(true),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_wh_endpoints_org').on(t.organizationId)],
);

export const webhookRetryQueue = pgTable(
  'webhook_retry_queue',
  {
    id: text('id').primaryKey(),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    envelope: text('envelope').notNull(),
    payloadSummary: text('payload_summary').notNull().default(''),
    attempt: integer('attempt').notNull().default(1),
    nextAttemptAt: timestamp('next_attempt_at').notNull(),
    key: text('key').notNull().unique(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_wh_retry_org').on(t.organizationId), index('idx_wh_retry_due').on(t.nextAttemptAt)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    statusCode: integer('status_code').notNull().default(200),
    success: boolean('success').notNull().default(true),
    latencyMs: integer('latency_ms').notNull().default(42),
    responsePreview: text('response_preview').notNull().default(''),
    payloadSummary: text('payload_summary').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_wh_deliveries_org').on(t.organizationId), index('idx_webhookDeliveries_endpointId').on(t.endpointId)],
);

export const complianceControls = pgTable(
  'compliance_controls',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    framework: text('framework').notNull(), // SOC 2 | ISO 27001 | GDPR | NDPR
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('implemented'), // implemented | in_progress | planned | customer_responsibility
    owner: text('owner').notNull().default('Security & Platform'),
    evidenceNote: text('evidence_note').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_comp_controls_org').on(t.organizationId)],
);

export const complianceRequests = pgTable('compliance_requests', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  requestType: text('request_type').notNull().default('dpa'), // dpa | security_pack | dsar_export | dsar_delete
  requesterName: text('requester_name').notNull(),
  requesterEmail: text('requester_email').notNull(),
  companyName: text('company_name').notNull().default(''),
  notes: text('notes').notNull().default(''),
  status: text('status').notNull().default('received'), // received | in_review | fulfilled | rejected
  reviewNote: text('review_note').notNull().default(''),
  isDemo: boolean('is_demo').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),  },
  (t) => [index('idx_complianceRequests_organizationId').on(t.organizationId)],
);

export const introTemplates = pgTable(
  'intro_templates',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    category: text('category').notNull().default('double_opt_in'), // double_opt_in | connector_ask | follow_up | meeting_agenda | decline_note
    subject: text('subject').notNull().default(''),
    body: text('body').notNull(),
    isFavorite: boolean('is_favorite').notNull().default(false),
    usageCount: integer('usage_count').notNull().default(0),
    isShared: boolean('is_shared').notNull().default(true),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_intro_templates_org').on(t.organizationId)],
);

export const meetings = pgTable(
  'meetings',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    linkedIntroductionId: text('linked_introduction_id').references(() => introductionProposals.id, { onDelete: 'set null' }),
    linkedOpportunityId: text('linked_opportunity_id').references(() => opportunities.id, { onDelete: 'set null' }),
    attendeeLabel: text('attendee_label').notNull(),
    scheduledAt: timestamp('scheduled_at').notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(30),
    timezone: text('timezone').notNull().default('UTC'),
    locationOrLink: text('location_or_link').notNull().default('Video link shared in introduction room'),
    agenda: text('agenda').notNull().default(''),
    status: text('status').notNull().default('proposed'), // proposed | confirmed | completed | cancelled
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_meetings_org').on(t.organizationId)],
);

export const followUpTasks = pgTable(
  'follow_up_tasks',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    notes: text('notes').notNull().default(''),
    priority: text('priority').notNull().default('medium'), // high | medium | low
    status: text('status').notNull().default('open'), // open | done
    dueAt: timestamp('due_at'),
    linkedType: text('linked_type'), // introduction | relationship | opportunity | meeting
    linkedId: text('linked_id'),
    linkedLabel: text('linked_label'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_tasks_org').on(t.organizationId)],
);

export const relationshipNotes = pgTable(
  'relationship_notes',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    relationshipId: text('relationship_id')
      .notNull()
      .references(() => relationships.id, { onDelete: 'cascade' }),
    interactionType: text('interaction_type').notNull().default('note'), // meeting | call | email | dinner | intro | note
    content: text('content').notNull(),
    occurredAt: timestamp('occurred_at').notNull().defaultNow(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_rel_notes_owner').on(t.ownerUserId, t.relationshipId)],
);

export const salonEvents = pgTable(
  'salon_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    hostUserId: text('host_user_id').references(() => users.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    format: text('format').notNull().default('roundtable'), // dinner | roundtable | summit | virtual
    location: text('location').notNull(),
    startsAt: timestamp('starts_at').notNull(),
    capacity: integer('capacity').notNull().default(24),
    matchingEnabled: boolean('matching_enabled').notNull().default(true),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_salon_events_org').on(t.organizationId)],
);

export const salonEventRsvps = pgTable(
  'salon_event_rsvps',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => salonEvents.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('attending'), // attending | interested | declined
    openToBlindMatch: boolean('open_to_blind_match').notNull().default(true),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [uniqueIndex('uq_event_rsvp').on(t.eventId, t.userId)],
);

export const endorsements = pgTable(
  'endorsements',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    authorUserId: text('author_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorName: text('author_name').notNull(),
    targetPersonId: text('target_person_id').references(() => people.id, { onDelete: 'set null' }),
    targetName: text('target_name').notNull(),
    domain: text('domain').notNull(),
    note: text('note').notNull(),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_endorsements_org').on(t.organizationId)],
);

export const referralLinks = pgTable(
  'referral_links',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    label: text('label').notNull().default('Personal invite link'),
    clicks: integer('clicks').notNull().default(0),
    signups: integer('signups').notNull().default(0),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_referral_org').on(t.organizationId)],
);

export const savedViews = pgTable(
  'saved_views',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    module: text('module').notNull(), // intents | matches | introductions | templates | tasks
    name: text('name').notNull(),
    filters: jsonb('filters').$type<Record<string, string>>().notNull().default({}),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_saved_views_user').on(t.userId, t.module)],
);


export const webauthnChallenges = pgTable(
  'webauthn_challenges',
  {
    key: text('key').primaryKey(),
    challenge: text('challenge').notNull(),
    email: text('email').notNull().default(''),
    userId: text('user_id'),
    orgId: text('org_id'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_wa_challenges_expires').on(t.expiresAt)],
);

export const billingAdjustments = pgTable(
  'billing_adjustments',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    reference: text('reference').notNull(),
    kind: text('kind').notNull(), // refund | dispute
    status: text('status').notNull(), // pending | processed | failed | created | resolved:<outcome>
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    paystackEventId: text('paystack_event_id'),
    providerEventId: text('provider_event_id'),
    providerObjectId: text('provider_object_id'),
    reason: text('reason').notNull().default(''),
    gatewayResponse: text('gateway_response').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_billing_adjustments_org').on(t.organizationId), index('idx_billing_adjustments_ref').on(t.reference)],
);

export const serviceHealthSamples = pgTable(
  'service_health_samples',
  {
    id: text('id').primaryKey(),
    sampledAt: timestamp('sampled_at').notNull().defaultNow(),
    healthy: boolean('healthy').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    detail: text('detail').notNull().default(''),
  },
  (t) => [index('idx_service_health_sampled_at').on(t.sampledAt)],
);

// CR-012 shared security state (global; no organization_id / no RLS).
export const rateLimitBuckets = pgTable(
  'rate_limit_buckets',
  {
    bucketKey: text('bucket_key').primaryKey(),
    capacity: doublePrecision('capacity').notNull(),
    refillPerSecond: doublePrecision('refill_per_second').notNull(),
    tokens: doublePrecision('tokens').notNull(),
    lastRefill: timestamp('last_refill', { withTimezone: true }).notNull().defaultNow(),
    lastUsed: timestamp('last_used', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('idx_rate_limit_buckets_expires').on(t.expiresAt)],
);

export const authLockoutRecords = pgTable('auth_lockout_records', {
  keyHash: text('key_hash').primaryKey(),
  failures: integer('failures').notNull().default(0),
  windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const totpStepWatermarks = pgTable('totp_step_watermarks', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  lastStep: bigint('last_step', { mode: 'number' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const mfaChallengeConsumed = pgTable(
  'mfa_challenge_consumed',
  {
    jti: text('jti').primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('idx_mfa_challenge_consumed_expires').on(t.expiresAt)],
);

// Inline email verification codes (global auth table; no organization_id, like
// the Better Auth tables). Codes are never stored in plaintext: only an
// HMAC-SHA-256 digest keyed by the server secret and bound to user + email.
export const emailVerificationCodes = pgTable(
  'email_verification_codes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_email_verification_codes_user').on(t.userId, t.consumedAt),
    index('idx_email_verification_codes_expires').on(t.expiresAt),
  ],
);

// CR-015 durable email outbox (global worker table).
export const emailOutbox = pgTable(
  'email_outbox',
  {
    id: text('id').primaryKey(),
    label: text('label').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject').notNull(),
    htmlBody: text('html_body').notNull(),
    textBody: text('text_body'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastError: text('last_error'),
    providerMessageId: text('provider_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    deadLetteredAt: timestamp('dead_lettered_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_email_outbox_due').on(t.status, t.nextAttemptAt),
    index('idx_email_outbox_created').on(t.createdAt),
  ],
);

// ============================================================================
// 12. COMMERCIAL OPERATING SYSTEM (catalog, usage, credits, invoices, ledger)
// ============================================================================

export const plans = pgTable('plans', {
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  active: boolean('active').notNull().default(true),
  isPublic: boolean('is_public').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const planVersions = pgTable(
  'plan_versions',
  {
    id: text('id').primaryKey(),
    planKey: text('plan_key').notNull().references(() => plans.key, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    monthlyPriceUsd: integer('monthly_price_usd'),
    annualDiscountPercent: integer('annual_discount_percent').notNull().default(20),
    includedSeats: integer('included_seats').notNull().default(1),
    extraSeatMonthlyUsd: integer('extra_seat_monthly_usd').notNull().default(0),
    maxExtraSeats: integer('max_extra_seats').notNull().default(0),
    trialDays: integer('trial_days').notNull().default(0),
    active: boolean('active').notNull().default(true),
    effectiveFrom: timestamp('effective_from').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_plan_versions_plan_version').on(t.planKey, t.version)],
);

export const planFeatures = pgTable(
  'plan_features',
  {
    planVersionId: text('plan_version_id').notNull().references(() => planVersions.id, { onDelete: 'cascade' }),
    featureKey: text('feature_key').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    limitValue: bigint('limit_value', { mode: 'number' }),
    unit: text('unit').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.planVersionId, t.featureKey] })],
);

export const addOns = pgTable('add_ons', {
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  monthlyPriceUsd: integer('monthly_price_usd').notNull(),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const usageMeters = pgTable('usage_meters', {
  featureKey: text('feature_key').primaryKey(),
  unit: text('unit').notNull().default('units'),
  creditCost: integer('credit_cost').notNull().default(0),
  overagePriceMinor: bigint('overage_price_minor', { mode: 'number' }).notNull().default(0),
  allowOverage: boolean('allow_overage').notNull().default(false),
  active: boolean('active').notNull().default(true),
});

export const creditPackages = pgTable('credit_packages', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  credits: integer('credits').notNull(),
  priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  active: boolean('active').notNull().default(true),
  expiresInDays: integer('expires_in_days'),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const taxConfigurations = pgTable('tax_configurations', {
  id: text('id').primaryKey(),
  countryCode: text('country_code').notNull(),
  region: text('region').notNull().default(''),
  taxName: text('tax_name').notNull(),
  ratePercent: numeric('rate_percent', { precision: 8, scale: 4 }).notNull().default('0'),
  inclusive: boolean('inclusive').notNull().default(false),
  active: boolean('active').notNull().default(true),
  effectiveFrom: timestamp('effective_from').notNull().defaultNow(),
});

export const currencyRates = pgTable('currency_rates', {
  currency: text('currency').primaryKey(),
  rateFromUsd: numeric('rate_from_usd', { precision: 18, scale: 8 }).notNull(),
  minorFactor: integer('minor_factor').notNull().default(100),
  providerSupported: boolean('provider_supported').notNull().default(false),
  active: boolean('active').notNull().default(true),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const pricingRules = pgTable('pricing_rules', {
  id: text('id').primaryKey(),
  scope: text('scope').notNull(),
  ruleKey: text('rule_key').notNull(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull().default({}),
  active: boolean('active').notNull().default(true),
  effectiveFrom: timestamp('effective_from').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const subscriptionItems = pgTable(
  'subscription_items',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id').notNull().references(() => subscriptions.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    refKey: text('ref_key').notNull().default(''),
    quantity: integer('quantity').notNull().default(1),
    unitAmountMinor: bigint('unit_amount_minor', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    proration: boolean('proration').notNull().default(false),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_subscription_items_sub').on(t.subscriptionId)],
);

export const usageEvents = pgTable(
  'usage_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
    featureKey: text('feature_key').notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(),
    unit: text('unit').notNull().default('units'),
    status: text('status').notNull().default('reserved'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    executionId: text('execution_id'),
    billable: boolean('billable').notNull().default(false),
    allowanceConsumed: numeric('allowance_consumed', { precision: 18, scale: 4 }).notNull().default('0'),
    creditConsumed: integer('credit_consumed').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
    occurredAt: timestamp('occurred_at').notNull().defaultNow(),
    committedAt: timestamp('committed_at'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index('idx_usage_events_org_feature').on(t.organizationId, t.featureKey, t.occurredAt),
    index('idx_usage_events_status').on(t.status),
  ],
);

export const creditWallets = pgTable('credit_wallets', {
  organizationId: text('organization_id').primaryKey().references(() => organizations.id, { onDelete: 'cascade' }),
  purchasedBalance: integer('purchased_balance').notNull().default(0),
  promotionalBalance: integer('promotional_balance').notNull().default(0),
  grantedBalance: integer('granted_balance').notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const creditTransactions = pgTable(
  'credit_transactions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    walletId: text('wallet_id').notNull(),
    kind: text('kind').notNull(),
    category: text('category').notNull(),
    amount: integer('amount').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    referenceType: text('reference_type').notNull().default(''),
    referenceId: text('reference_id').notNull().default(''),
    expiresAt: timestamp('expires_at'),
    reason: text('reason').notNull().default(''),
    createdBy: text('created_by'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_credit_transactions_org_created').on(t.organizationId, t.createdAt)],
);

export const creditAllocations = pgTable('credit_allocations', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  teamId: text('team_id').references(() => teams.id, { onDelete: 'set null' }),
  amount: integer('amount').notNull(),
  expiresAt: timestamp('expires_at'),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const creditAllocationUsages = pgTable(
  'credit_allocation_usages',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    allocationId: text('allocation_id').notNull().references(() => creditAllocations.id, { onDelete: 'cascade' }),
    amount: integer('amount').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_credit_allocation_usage_key').on(t.organizationId, t.allocationId, t.idempotencyKey),
    index('idx_credit_allocation_usage_allocation').on(t.allocationId),
  ],
);

export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull().default('paystack'),
    providerMethodRef: text('provider_method_ref').notNull().unique(),
    providerMethodRefEnc: text('provider_method_ref_enc'), // AES-256-GCM envelope of the reusable card authorization
    brand: text('brand').notNull().default(''),
    last4: text('last4').notNull().default(''),
    expMonth: integer('exp_month'),
    expYear: integer('exp_year'),
    isDefault: boolean('is_default').notNull().default(false),
    status: text('status').notNull().default('active'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_payment_methods_org').on(t.organizationId)],
);

export const creditAutoTopupMandates = pgTable('credit_auto_topup_mandates', {
  organizationId: text('organization_id').primaryKey().references(() => organizations.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  packageId: text('package_id').notNull().references(() => creditPackages.id, { onDelete: 'restrict' }),
  paymentMethodId: text('payment_method_id').notNull().references(() => paymentMethods.id, { onDelete: 'restrict' }),
  thresholdCredits: integer('threshold_credits').notNull().default(0),
  monthlyMaxCharges: integer('monthly_max_charges').notNull().default(2),
  monthlyMaxSpendMinor: bigint('monthly_max_spend_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  contactEmail: text('contact_email').notNull(),
  consentVersion: text('consent_version').notNull().default('auto-topup-v1'),
  consentAt: timestamp('consent_at'),
  consentByUserId: text('consent_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const creditAutoTopupAttempts = pgTable(
  'credit_auto_topup_attempts',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    reference: text('reference').notNull().unique(),
    packageId: text('package_id').notNull(),
    paymentMethodId: text('payment_method_id'),
    credits: integer('credits').notNull(),
    expiresInDays: integer('expires_in_days'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    providerFeeMinor: bigint('provider_fee_minor', { mode: 'number' }),
    status: text('status').notNull().default('pending'),
    providerResponse: text('provider_response').notNull().default(''),
    periodLabel: text('period_label').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    resolvedByUserId: text('resolved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    resolvedByLabel: text('resolved_by_label'),
    resolvedAt: timestamp('resolved_at'),
    evidenceRef: text('evidence_ref').notNull().default(''),
    resolutionNote: text('resolution_note').notNull().default(''),
  },
  (t) => [
    uniqueIndex('uq_credit_auto_topup_open_attempt').on(t.organizationId).where(sql`status IN ('pending', 'unknown')`),
    index('idx_credit_auto_topup_attempts_org_created').on(t.organizationId, t.createdAt),
  ],
);

export const subscriptionMovements = pgTable(
  'subscription_movements',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id').notNull().references(() => subscriptions.id, { onDelete: 'cascade' }),
    previousStatus: text('previous_status').notNull(),
    newStatus: text('new_status').notNull(),
    previousPlanKey: text('previous_plan_key').notNull().default(''),
    newPlanKey: text('new_plan_key').notNull().default(''),
    previousMrrUsdMinor: integer('previous_mrr_usd_minor').notNull().default(0),
    newMrrUsdMinor: integer('new_mrr_usd_minor').notNull().default(0),
    movementType: text('movement_type').notNull(), // new | expansion | contraction | churn | reactivation | paused
    sourceReference: text('source_reference').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    occurredAt: timestamp('occurred_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_subscription_movements_occurred').on(t.isDemo, t.occurredAt),
    index('idx_subscription_movements_subscription').on(t.subscriptionId, t.occurredAt),
  ],
);

export const providerReconciliationRuns = pgTable(
  'provider_reconciliation_runs',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull().default('paystack'),
    windowFrom: timestamp('window_from').notNull(),
    windowTo: timestamp('window_to').notNull(),
    reconciledAt: timestamp('reconciled_at').notNull().defaultNow(),
    reconciled: boolean('reconciled').notNull(),
    localSettled: integer('local_settled').notNull().default(0),
    remoteSettled: integer('remote_settled').notNull().default(0),
    matched: integer('matched').notNull().default(0),
    feeComparable: integer('fee_comparable').notNull().default(0),
    feeUnknown: integer('fee_unknown').notNull().default(0),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text('created_by').notNull().default(''),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_provider_reconciliation_runs_reconciled').on(t.reconciledAt)],
);

export const revenueRecognitionSchedules = pgTable(
  'revenue_recognition_schedules',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id').notNull().references(() => invoices.id, { onDelete: 'restrict' }),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'cascade' }),
    currency: text('currency').notNull().default('USD'),
    totalDeferredMinor: bigint('total_deferred_minor', { mode: 'number' }).notNull(),
    recognizedMinor: bigint('recognized_minor', { mode: 'number' }).notNull().default(0),
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    status: text('status').notNull().default('active'), // active | completed | cancelled
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_revenue_schedule_invoice').on(t.invoiceId),
    index('idx_revenue_schedule_status_period').on(t.status, t.periodEnd),
    index('idx_revenue_schedule_org').on(t.organizationId),
  ],
);

export const creditRecognitionSchedules = pgTable(
  'credit_recognition_schedules',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    creditTransactionId: text('credit_transaction_id').notNull().unique().references(() => creditTransactions.id, { onDelete: 'cascade' }),
    currency: text('currency').notNull().default('USD'),
    totalCredits: integer('total_credits').notNull(),
    totalDeferredMinor: bigint('total_deferred_minor', { mode: 'number' }).notNull(),
    recognizedMinor: bigint('recognized_minor', { mode: 'number' }).notNull().default(0),
    recognizedCredits: integer('recognized_credits').notNull().default(0),
    status: text('status').notNull().default('active'), // active | completed
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_credit_recognition_org_status').on(t.organizationId, t.status),
    index('idx_credit_recognition_org_created').on(t.organizationId, t.createdAt),
  ],
);

/**
 * Monthly per-workspace MRR baselines for cohort retention. One row per
 * organization per calendar month (UTC), captured by the lifecycle worker on
 * its first tick of the month. Amounts are USD-normalized minor units (cents)
 * summed from active subscriptions' monthlyPriceUsd at capture time; history
 * before capture was deployed does not exist and is never backfilled.
 */
export const customerCohortSnapshots = pgTable(
  'customer_cohort_snapshots',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    periodStart: timestamp('period_start').notNull(),
    mrrUsdMinor: bigint('mrr_usd_minor', { mode: 'number' }).notNull().default(0),
    activeSubscriptionCount: integer('active_subscription_count').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    capturedAt: timestamp('captured_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_cohort_snapshot_org_period').on(t.organizationId, t.periodStart),
    index('idx_cohort_snapshot_period').on(t.periodStart),
  ],
);

export const dunningAttempts = pgTable(
  'dunning_attempts',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    subscriptionId: text('subscription_id').notNull().references(() => subscriptions.id, { onDelete: 'cascade' }),
    invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
    attemptNo: integer('attempt_no').notNull(),
    scheduledAt: timestamp('scheduled_at').notNull(),
    executedAt: timestamp('executed_at'),
    status: text('status').notNull().default('scheduled'),
    providerReference: text('provider_reference'),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_dunning_attempts_due').on(t.status, t.scheduledAt),
    uniqueIndex('uq_dunning_attempt_invoice_no').on(t.invoiceId, t.attemptNo),
  ],
);

export const creditNotes = pgTable('credit_notes', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  invoiceId: text('invoice_id').notNull().references(() => invoices.id, { onDelete: 'restrict' }),
  number: text('number').notNull().unique(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  reason: text('reason').notNull().default(''),
  status: text('status').notNull().default('issued'),
  allocationPolicy: text('allocation_policy').notNull().default('standard'), // standard | goodwill
  taxReversedMinor: bigint('tax_reversed_minor', { mode: 'number' }).notNull().default(0),
  deferredReversedMinor: bigint('deferred_reversed_minor', { mode: 'number' }).notNull().default(0),
  revenueReversedMinor: bigint('revenue_reversed_minor', { mode: 'number' }).notNull().default(0),
  sourceRef: text('source_ref'),
  issuedAt: timestamp('issued_at').notNull().defaultNow(),
  createdBy: text('created_by'),
});

export const financeResolutionRequests = pgTable(
  'finance_resolution_requests',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    billingAdjustmentId: text('billing_adjustment_id').notNull().references(() => billingAdjustments.id, { onDelete: 'cascade' }),
    action: text('action').notNull(), // confirm_refund | release_reservation
    status: text('status').notNull().default('pending'), // pending | approved | rejected
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('USD'),
    providerObjectId: text('provider_object_id'),
    evidenceRef: text('evidence_ref').notNull(),
    requestReason: text('request_reason').notNull(),
    decisionNote: text('decision_note'),
    requestedByUserId: text('requested_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    requestedByLabel: text('requested_by_label').notNull(),
    requestedAt: timestamp('requested_at').notNull().defaultNow(),
    decidedByUserId: text('decided_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    decidedByLabel: text('decided_by_label'),
    decidedAt: timestamp('decided_at'),
    idempotencyKey: text('idempotency_key').notNull(),
  },
  (t) => [
    uniqueIndex('uq_finance_resolution_org_idempotency').on(t.organizationId, t.idempotencyKey),
    uniqueIndex('uq_finance_resolution_pending_adjustment').on(t.billingAdjustmentId).where(sql`status = 'pending'`),
    index('idx_finance_resolution_status').on(t.status, t.requestedAt),
  ],
);

export const financialLedgerEntries = pgTable(
  'financial_ledger_entries',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    occurredAt: timestamp('occurred_at').notNull().defaultNow(),
    account: text('account').notNull(),
    debitMinor: bigint('debit_minor', { mode: 'number' }).notNull().default(0),
    creditMinor: bigint('credit_minor', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    referenceType: text('reference_type').notNull(),
    referenceId: text('reference_id').notNull(),
    description: text('description').notNull().default(''),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    reversalOf: text('reversal_of'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_financial_ledger_org_created').on(t.organizationId, t.createdAt)],
);

export const entitlements = pgTable(
  'entitlements',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    featureKey: text('feature_key').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    limitValue: bigint('limit_value', { mode: 'number' }),
    source: text('source').notNull().default('admin'),
    effectiveFrom: timestamp('effective_from').notNull().defaultNow(),
    effectiveTo: timestamp('effective_to'),
    createdBy: text('created_by'),
    reason: text('reason').notNull().default(''),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('idx_entitlements_org_feature').on(t.organizationId, t.featureKey)],
);

export const acquisitionCosts = pgTable('acquisition_costs', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  channel: text('channel').notNull(),
  campaign: text('campaign').notNull().default(''),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  periodStart: timestamp('period_start').notNull(),
  periodEnd: timestamp('period_end').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: text('id').primaryKey(),
    invoiceId: text('invoice_id').notNull().references(() => invoices.id, { onDelete: 'cascade' }),
    description: text('description').notNull(),
    kind: text('kind').notNull().default('plan'),
    quantity: numeric('quantity', { precision: 12, scale: 4 }).notNull().default('1'),
    unitAmountMinor: bigint('unit_amount_minor', { mode: 'number' }).notNull().default(0),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull().default(0),
    taxRatePercent: numeric('tax_rate_percent', { precision: 8, scale: 4 }).notNull().default('0'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index('idx_invoice_items_invoice').on(t.invoiceId)],
);

export const promotionRedemptions = pgTable(
  'promotion_redemptions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    promoCode: text('promo_code').notNull(),
    subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    redeemedAt: timestamp('redeemed_at').notNull().defaultNow(),
  },
  (t) => [index('idx_promotion_redemptions_org').on(t.organizationId, t.promoCode)],
);

export const customerHealthScores = pgTable('customer_health_scores', {
  organizationId: text('organization_id').primaryKey().references(() => organizations.id, { onDelete: 'cascade' }),
  score: integer('score').notNull().default(0),
  band: text('band').notNull().default('unknown'),
  factors: jsonb('factors').$type<Record<string, unknown>>().notNull().default({}),
  computedAt: timestamp('computed_at').notNull().defaultNow(),
});

// ============================================================================
// 13. COMMERCIAL EXPANSION: add-ons, enterprise, partners, marketplace
// ============================================================================

export const addOnPurchases = pgTable('add_on_purchases', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  addonKey: text('addon_key').notNull(),
  subscriptionId: text('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
  quantity: integer('quantity').notNull().default(1),
  status: text('status').notNull().default('active'),
  providerReference: text('provider_reference'),
  startsAt: timestamp('starts_at').notNull().defaultNow(),
  endsAt: timestamp('ends_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const enterpriseContracts = pgTable('enterprise_contracts', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  contractNumber: text('contract_number').notNull().unique(),
  status: text('status').notNull().default('draft'),
  startAt: timestamp('start_at').notNull(),
  endAt: timestamp('end_at').notNull(),
  billingCycle: text('billing_cycle').notNull().default('annual'),
  currency: text('currency').notNull().default('USD'),
  customPriceMinor: bigint('custom_price_minor', { mode: 'number' }).notNull().default(0),
  paymentTermsDays: integer('payment_terms_days').notNull().default(30),
  purchaseOrderRef: text('purchase_order_ref').notNull().default(''),
  documentUrl: text('document_url').notNull().default(''),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const purchaseOrders = pgTable('purchase_orders', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  contractId: text('contract_id').references(() => enterpriseContracts.id, { onDelete: 'set null' }),
  poNumber: text('po_number').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('received'),
  receivedAt: timestamp('received_at').notNull().defaultNow(),
});

export const costCenters = pgTable('cost_centers', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  budgetMinor: bigint('budget_minor', { mode: 'number' }).notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  active: boolean('active').notNull().default(true),
});

export const spendingApprovals = pgTable('spending_approvals', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  costCenterId: text('cost_center_id').references(() => costCenters.id, { onDelete: 'set null' }),
  requestedByUserId: text('requested_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('pending'),
  approvedByUserId: text('approved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  reason: text('reason').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const workspaceLicenses = pgTable('workspace_licenses', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  parentOrganizationId: text('parent_organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  seats: integer('seats').notNull().default(1),
  status: text('status').notNull().default('active'),
  priceMinor: bigint('price_minor', { mode: 'number' }).notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  startsAt: timestamp('starts_at').notNull().defaultNow(),
  endsAt: timestamp('ends_at'),
});

export const whiteLabelLicenses = pgTable('white_label_licenses', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  brandName: text('brand_name').notNull(),
  customDomain: text('custom_domain').notNull().default(''),
  logoUrl: text('logo_url').notNull().default(''),
  status: text('status').notNull().default('pending'),
  annualFeeMinor: bigint('annual_fee_minor', { mode: 'number' }).notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  contractId: text('contract_id').references(() => enterpriseContracts.id, { onDelete: 'set null' }),
});

export const partnerAccounts = pgTable('partner_accounts', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  type: text('type').notNull().default('referral'),
  status: text('status').notNull().default('active'),
  referralCode: text('referral_code').notNull(),
  commissionPercent: integer('commission_percent').notNull().default(0),
  payoutTerms: text('payout_terms').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const referralEvents = pgTable('referral_events', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  partnerId: text('partner_id').references(() => partnerAccounts.id, { onDelete: 'set null' }),
  referredOrganizationId: text('referred_organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  eventType: text('event_type').notNull(),
  occurredAt: timestamp('occurred_at').notNull().defaultNow(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  uniqueIndex('uq_referral_events_partner_org_event').on(t.partnerId, t.referredOrganizationId, t.eventType),
]);

export const partnerCommissions = pgTable('partner_commissions', {
  id: text('id').primaryKey(),
  partnerId: text('partner_id').notNull().references(() => partnerAccounts.id, { onDelete: 'cascade' }),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  invoiceId: text('invoice_id').references(() => invoices.id, { onDelete: 'set null' }),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('accrued'),
  accruedAt: timestamp('accrued_at').notNull().defaultNow(),
  approvedAt: timestamp('approved_at'),
  paidAt: timestamp('paid_at'),
}, (t) => [
  uniqueIndex('uq_partner_commissions_invoice').on(t.partnerId, t.invoiceId),
]);

export const partnerPayouts = pgTable('partner_payouts', {
  id: text('id').primaryKey(),
  partnerId: text('partner_id').notNull().references(() => partnerAccounts.id, { onDelete: 'cascade' }),
  organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
  amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('pending'),
  reference: text('reference').notNull().default(''),
  paidAt: timestamp('paid_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const marketplaceListings = pgTable('marketplace_listings', {
  id: text('id').primaryKey(),
  providerKey: text('provider_key').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  pricingModel: text('pricing_model').notNull().default('one_time'),
  priceMinor: bigint('price_minor', { mode: 'number' }).notNull().default(0),
  currency: text('currency').notNull().default('USD'),
  status: text('status').notNull().default('pending'),
  fulfilmentMode: text('fulfilment_mode').notNull().default('manual'), // manual | entitlement | connector
  fulfilmentFeatureKey: text('fulfilment_feature_key'),
  fulfilmentAdapterKey: text('fulfilment_adapter_key'),
  approvedBy: text('approved_by'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const marketplacePurchases = pgTable('marketplace_purchases', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  listingId: text('listing_id').notNull().references(() => marketplaceListings.id, { onDelete: 'restrict' }),
  status: text('status').notNull().default('pending'),
  providerReference: text('provider_reference'),
  fulfilmentStatus: text('fulfilment_status').notNull().default('unfulfilled'), // unfulfilled | fulfilled
  fulfilledAt: timestamp('fulfilled_at'),
  entitlementId: text('entitlement_id').references(() => entitlements.id, { onDelete: 'set null' }),
  fulfilmentReference: text('fulfilment_reference'),
  fulfilmentAttempts: integer('fulfilment_attempts').notNull().default(0),
  fulfilmentLastError: text('fulfilment_last_error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const cancellationEvents = pgTable('cancellation_events', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  reasonCode: text('reason_code').notNull().default('unspecified'),
  reasonText: text('reason_text').notNull().default(''),
  offeredAlternative: text('offered_alternative').notNull().default(''),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const lifecycleCampaigns = pgTable('lifecycle_campaigns', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  trigger: text('trigger').notNull(),
  active: boolean('active').notNull().default(false),
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// SG-05 purpose-bound support access grants (privileged access workflow).
export const supportAccessGrants = pgTable(
  'support_access_grants',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
    requesterUserId: text('requester_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(),
    scope: jsonb('scope').$type<{ mode: 'read' | 'write'; resources?: string[] }>().notNull().default({ mode: 'read' }),
    ticketRef: text('ticket_ref').notNull(),
    customerConsentRef: text('customer_consent_ref'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    durationHours: integer('duration_hours').notNull(),
    emergency: boolean('emergency').notNull().default(false),
    incidentRef: text('incident_ref'),
    status: text('status').notNull().default('pending'), // pending | active | denied | revoked | expired
    approvedByUserId: text('approved_by_user_id').references(() => users.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedByUserId: text('revoked_by_user_id').references(() => users.id),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    customerDecision: text('customer_decision'), // approved | denied
    customerDecidedByUserId: text('customer_decided_by_user_id').references(() => users.id),
    customerDecidedAt: timestamp('customer_decided_at', { withTimezone: true }),
    postReviewedByUserId: text('post_reviewed_by_user_id').references(() => users.id),
    postReviewedAt: timestamp('post_reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_support_access_grants_org').on(t.organizationId, t.status),
    index('idx_support_access_grants_requester').on(t.requesterUserId, t.status),
    index('idx_support_access_grants_expires').on(t.expiresAt),
  ],
);

// ============================================================================
// 27. RELATIONSHIP INTELLIGENCE ENGINES & MISSING BUSINESS MODULES
// ============================================================================

export const portfolios = pgTable(
  'portfolios',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    segmentFilters: jsonb('segment_filters').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('active'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [index('idx_portfolios_org').on(t.organizationId)],
);

export const portfolioItems = pgTable(
  'portfolio_items',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    portfolioId: text('portfolio_id')
      .notNull()
      .references(() => portfolios.id, { onDelete: 'cascade' }),
    itemType: text('item_type').notNull(), // person | company | opportunity | relationship
    itemId: text('item_id').notNull(),
    notes: text('notes').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_portfolio_item').on(t.portfolioId, t.itemType, t.itemId),
    index('idx_portfolio_items_org').on(t.organizationId),
  ],
);

export const abuseReports = pgTable(
  'abuse_reports',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    reporterUserId: text('reporter_user_id').references(() => users.id, { onDelete: 'set null' }),
    targetType: text('target_type').notNull(), // person | organization | message | agent | other
    targetRef: text('target_ref').notNull().default(''),
    category: text('category').notNull(),
    severity: text('severity').notNull().default('medium'), // low | medium | high | critical
    summary: text('summary').notNull(),
    status: text('status').notNull().default('open'), // open | investigating | resolved | dismissed
    resolution: text('resolution').notNull().default(''),
    assignedToUserId: text('assigned_to_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at'),
    isDemo: boolean('is_demo').notNull().default(false),
  },
  (t) => [index('idx_abuse_reports_org_status').on(t.organizationId, t.status)],
);
