import type { IntroductionState, RedactedParticipantView } from '../domain/introductionStateMachine';
import type { RoleKey, VisibilityTier } from '../domain/policyEngine';
import type { PlanFeatureAccess } from '../domain/entitlements';

export interface ActorContext {
  userId: string;
  email: string;
  displayName: string;
  organizationId: string;
  role: RoleKey;
  platformRole: 'user' | 'platform_admin';
  isSandbox: boolean;
  accountStatus?: 'active' | 'deactivated' | 'pending_deletion';
}

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  isDemo: boolean;
}

export interface UserProfile {
  id: string;
  userId: string;
  fullName: string;
  title: string;
  currentOrganization: string;
  bio: string;
  industries: string[];
  regions: string[];
  expertise: string[];
  activeProjects: string[];
  interests: string[];
  languages: string[];
  preferredIntroTypes: string[];
  preferredChannels: string[];
  preferredMeetingFormats: string[];
  availabilityStatus: 'open' | 'selective' | 'paused';
  boundaries: string;
  fieldVisibility: Record<string, VisibilityTier>;
  privateAgentNotes: string;
  neverMatchNotes: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  domain: string;
  planTier: string;
  status: string;
  region: string;
  domainVerified: boolean;
  retentionDays: number;
  policies: Record<string, unknown>;
  isDemo: boolean;
  createdAt?: string;
}

export interface NotificationPrefs {
  introProposals: boolean;
  mutualReveals: boolean;
  connectorRequests: boolean;
  weeklyDigest: boolean;
  agentSecurityAlerts: boolean;
  soundEnabled: boolean;
}

export interface BillingAccess {
  subscriptionStatus: string;
  trialEndsAt: string | null;
  keepsAccess: boolean;
  bannerUpgrade: boolean;
  upgradeRequired: boolean;
  /** True when billing retains read access but blocks writes (paused). */
  readOnly?: boolean;
  effectivePlanKey?: string | null;
  featureAccess?: PlanFeatureAccess | null;
}

export interface SessionInfo {
  id: string;
  authMethod: string;
  deviceLabel: string;
  expiresAt: string;
  lastSeenAt: string;
}

export interface SessionPolicy {
  idleTimeoutSeconds: number;
}

export interface MeResponse {
  actor: ActorContext;
  user: UserRecord | null;
  profile: UserProfile | null;
  organization: Organization | null;
  notificationPreferences: NotificationPrefs | null;
  unreadNotifications: number;
  aiConfigured: boolean;
  billingAccess?: BillingAccess;
  session: SessionInfo | null;
  sessionPolicy: SessionPolicy | null;
}

export interface IntentExclusion {
  id?: string;
  exclusionType?: string;
  type?: string;
  value: string;
}

export interface IntentRecord {
  id: string;
  title: string;
  rawPrompt: string;
  description: string;
  category: string;
  desiredRelationship: string;
  industries: string[];
  geographies: string[];
  orgSize: string;
  seniority: string;
  expertise: string[];
  desiredOutcome: string;
  priority: 'high' | 'medium' | 'low';
  cadence: 'standing' | 'temporary' | 'event_specific';
  disclosurePermission: 'blind_mutual' | 'org_visible' | 'connector_gated';
  matchingScope: 'internal_only' | 'approved_network' | 'approved_and_federated';
  autonomyLevel: number;
  maxWeeklyRecommendations: number;
  isSharedWithOrg: boolean;
  status: 'draft' | 'active' | 'paused' | 'expired' | 'archived';
  expiresAt: string | null;
  exclusions: IntentExclusion[];
  isDemo: boolean;
  createdAt: string;
}

export interface OfferRecord {
  id: string;
  title: string;
  category: string;
  description: string;
  industries: string[];
  geographies: string[];
  availability: string;
  visibility: 'public' | 'approved_network' | 'private_agent';
  status: string;
  isDemo: boolean;
  createdAt: string;
}

export interface MatchSignal {
  key: string;
  label: string;
  score: number;
  weight: number;
  provenance: string;
  rationale: string;
}

export interface MatchCandidate {
  id: string;
  intentId: string;
  intentTitle: string;
  intentCategory: string;
  personId: string;
  connectorPersonId: string | null;
  hasConnectorPath: boolean;
  discoveryMode: string;
  status: string;
  compositeScore: number;
  confidenceBand: 'high' | 'medium' | 'low';
  provenanceTier: string;
  freshnessDays: number;
  signals: MatchSignal[];
  anonymizedDescriptor: string;
  anonymizedSummary: string;
  aiExplanation: string | null;
  industry: string;
  region: string;
  isDemo: boolean;
  createdAt: string;
  rankScore?: number;
  rankedAt?: string | null;
  explanations?: Array<{ reason: string; evidenceSource: string; isInferred?: boolean }>;
}

export interface DiscoverItem {
  id: string;
  isIdentityVisible: boolean;
  displayLabel: string;
  organizationLabel: string;
  industry: string;
  region: string;
  seniority: string;
  nodeKind: string;
  expertise: string[];
  declaredOffers: string[];
  availability: string;
  verificationStatus: string;
  isFederated: boolean;
  federatedNetworkName: string | null;
  hasDirectConnection: boolean;
  lastConfirmedAt: string;
  isDemo: boolean;
}

export interface DiscoveryRun {
  id: string;
  intentId: string | null;
  mode: string;
  queryText: string;
  candidatesFound: number;
  suppressedCount: number;
  status: string;
  createdAt: string;
}

export interface IntroductionEvent {
  id: string;
  fromState: string | null;
  toState: string;
  actorLabel: string;
  summary: string;
  createdAt: string;
}

export interface IntroductionMessage {
  id: string;
  roomId: string;
  senderRole: string;
  senderName: string;
  body: string;
  createdAt: string;
}

export interface IntroductionRoom {
  id: string;
  proposalId: string;
  brief: string;
  suggestedTopics: string[];
  schedulingOptions: string[];
  status: string;
  messages: IntroductionMessage[];
}

export interface IntroductionProposal {
  id: string;
  intentId: string | null;
  matchId: string | null;
  title: string;
  anonymizedHeadline: string;
  anonymizedSummary: string;
  approvedBrief: string | null;
  sharedOverlapReasons: string[];
  sectorLabel: string;
  regionLabel: string;
  state: IntroductionState;
  version: number;
  policyVersion: string;
  requiresConnector: boolean;
  connectorLabel: string | null;
  scheduledSlot: string | null;
  expiresAt: string;
  revealedAt: string | null;
  isRevealed: boolean;
  isDemo: boolean;
  participants: RedactedParticipantView[];
  events?: IntroductionEvent[];
  room?: IntroductionRoom | null;
  createdAt: string;
  updatedAt: string;
}

export interface NetworkNode {
  id: string;
  label: string;
  title: string;
  company: string;
  industry: string;
  region: string;
  nodeKind: string;
  hop: number;
  isSelf: boolean;
  isFederated: boolean;
  visibilityScope: VisibilityTier;
  verificationStatus: string;
  source: string;
  expertise: string[];
  lastConfirmedAt: string;
  isDemo: boolean;
}

export interface NetworkEdge {
  id: string;
  source: string;
  target: string;
  relationshipType: string;
  strength: number;
  verificationStatus: string;
  provenanceSource: string;
  visibilityScope: string;
  confidence: number;
}

export interface RelationshipRecord {
  id: string;
  fromPersonId: string;
  toPersonId: string;
  fromName: string;
  toName: string;
  toTitle: string;
  toCompany: string;
  toIndustry: string;
  relationshipType: string;
  strength: number;
  verificationStatus: string;
  source: string;
  visibilityScope: string;
  status: 'active' | 'paused' | 'archived';
  privateNote: string;
  userAuthorized: boolean;
  lastConfirmedAt: string;
}

export interface OpportunityRecord {
  id: string;
  title: string;
  category: 'investor' | 'partnership' | 'recruiting' | 'research' | 'advisory';
  stage: 'exploring' | 'meeting_held' | 'diligence' | 'active_collaboration' | 'archived';
  counterpartyLabel: string;
  companyName: string;
  summary: string;
  nextStep: string;
  estimatedValueUsd?: number | null;
  followUpDate?: string | null;
  privateNotes: string;
  externalCrmRef: string | null;
  linkedIntroductionId: string | null;
  isDemo: boolean;
  updatedAt: string;
}

export interface AgentAuthorization {
  id: string;
  agentId: string;
  scopeKey: string;
  label: string;
  category: string;
  allowed: boolean;
  requiresHumanApproval: boolean;
  description: string;
}

export interface AgentCapability {
  id: string;
  agentId: string;
  capabilityKey: string;
  description: string;
  enabled: boolean;
}

export interface AgentVersion {
  id: string;
  agentId: string;
  version: string;
  promptHash: string;
  modelId: string;
  notes: string;
  createdAt: string;
}

export interface AgentRecord {
  id: string;
  name: string;
  agentType: string;
  description: string;
  autonomyLevel: number;
  status: 'active' | 'paused' | 'disabled';
  schedulingPolicy: string;
  monthlyTaskBudget: number;
  tasksUsedThisMonth: number;
  lastActiveAt: string | null;
  authorizations: AgentAuthorization[];
  capabilities?: AgentCapability[];
  versions?: AgentVersion[];
}

export interface Portfolio {
  id: string;
  organizationId: string;
  ownerUserId: string | null;
  name: string;
  description: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface PortfolioCoverage {
  portfolioId: string;
  totalItems: number;
  byType: Record<string, number>;
  industries: Array<{ value: string; count: number }>;
  regions: Array<{ value: string; count: number }>;
  warmPaths: { connected: number; viaConnector: number; none: number };
  gapAnalysis: Array<{ intentId: string; title: string; missingIndustries: string[]; missingRegions: string[] }>;
}

export type PortfolioItemType = 'person' | 'company' | 'opportunity' | 'relationship';

export interface PortfolioItem {
  id: string;
  itemType: PortfolioItemType;
  itemId: string;
  notes: string;
  createdAt: string;
  label: string;
  secondary: string;
}

export interface PortfolioOptions {
  people: Array<{ id: string; label: string }>;
  companies: Array<{ id: string; label: string }>;
  opportunities: Array<{ id: string; label: string }>;
  relationships: Array<{ id: string; label: string }>;
}

export interface AbuseReport {
  id: string;
  organizationId: string;
  reporterUserId: string | null;
  targetType: string;
  targetRef: string;
  category: string;
  severity: string;
  summary: string;
  status: string;
  resolution: string;
  assignedToUserId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface NetworkInsight {
  topConnectors: Array<{ personId: string; label: string; pathsThrough: number; totalScore: number }>;
  centrality: Array<{ personId: string; label: string; degree: number; weightedDegree: number; closeness: number; betweenness: number; pagerank: number }>;
  health: { warm: number; steady: number; cooling: number; dormant: number };
}

export interface AgentTask {
  id: string;
  agentId: string;
  agentName: string;
  traceId: string;
  taskType: string;
  purpose: string;
  source: string;
  status: string;
  policyCheckResult: string;
  summary: string;
  modelUsed: string | null;
  latencyMs: number | null;
  createdAt: string;
}

export interface AgentMemory {
  id: string;
  tier: string;
  category: string;
  content: string;
  source: string;
  createdAt: string;
}

export interface RemoteAgent {
  id: string;
  name: string;
  operatorOrg: string;
  endpointUrl: string;
  agentCardUrl: string;
  trustStatus: string;
  isInternalTestAgent: boolean;
  allowedScopes: string[];
  lastVerifiedAt: string | null;
  isOAuth?: boolean;
  oauthClientId?: string | null;
  oauthTokenEndpoint?: string | null;
  oauthScopes?: string[];
}

export interface McpTool {
  key: string;
  name: string;
  category: string;
  risk: string;
  description: string;
  allowed: boolean;
}

export interface IntegrationRecord {
  id: string;
  providerKey: string;
  providerName: string;
  category: string;
  status: string;
  metadataOnly: boolean;
  connectedAccount: string | null;
  description: string;
  lastSyncedAt: string | null;
  scopes: Array<{ id: string; scopeKey: string; label: string; granted: boolean; isWrite: boolean }>;
  syncRuns: Array<{ id: string; status: string; recordsProcessed: number; summary: string; startedAt: string }>;
}

export interface ConsentRecord {
  id: string;
  proposalId: string | null;
  requestedAction: string;
  authorizedCategories: string[];
  intendedRecipient: string;
  purpose: string;
  policyVersion: string;
  revocationState: string;
  requestOrigin: string;
  humanAuthorized: boolean;
  createdAt: string;
  expiresAt: string | null;
}

export interface BlockRecord {
  id: string;
  targetType: 'person' | 'company' | 'category' | 'email';
  targetValue: string;
  reason: string;
  createdAt: string;
}

export interface AuditEvent {
  id: string;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: string;
  summary: string;
  correlationId: string;
  previousHash: string;
  eventHash: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body: string;
  linkTo?: string | null;
  actionUrl?: string | null;
  read: boolean;
  createdAt: string;
}
