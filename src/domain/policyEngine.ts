export type RoleKey =
  | 'member'
  | 'relationship_manager'
  | 'external_participant'
  | 'org_admin'
  | 'platform_admin';

export interface BillingActor {
  userId?: string | null;
  organizationId?: string | null;
  role?: string | null;
  platformRole?: string | null;
  isSandbox?: boolean | null;
}

/**
 * Platform billing privilege is users.platform_role === 'platform_admin' only:
 * a membership roleKey of platform_admin never satisfies the platform arm.
 */
export function platformBillingAdmin(actor: BillingActor | null | undefined): boolean {
  if (!actor) return false;
  if (actor.isSandbox) return false;
  return actor.platformRole === 'platform_admin';
}

/**
 * Workspace billing is manageable by organization admins, platform operators,
 * and the owner of a self-serve personal workspace (`org_<userId>`).
 */
export function canManageBilling(actor: BillingActor | null | undefined): boolean {
  if (!actor) return false;
  if (platformBillingAdmin(actor) || actor.role === 'org_admin') {
    return true;
  }
  if (!actor.userId || !actor.organizationId) return false;
  if (actor.organizationId !== `org_${actor.userId}`) return false;
  return actor.role === 'member' || actor.role === 'relationship_manager';
}

/**
 * confidential_enterprise records are restricted to authorized tenant
 * workflows: the tenant's org administrators, or platform operators
 * (users.platform_role === 'platform_admin'). A membership roleKey of
 * platform_admin never authorizes the tier.
 */
export function confidentialEnterpriseAuthorized(actor: { role?: string | null; platformRole?: string | null } | null | undefined): boolean {
  if (!actor) return false;
  return actor.role === 'org_admin' || actor.platformRole === 'platform_admin';
}

export type VisibilityTier =
  | 'public'
  | 'approved_network'
  | 'private_agent'
  | 'confidential_enterprise'
  | 'never_match';

export type AutonomyLevel = 0 | 1 | 2 | 3;

export interface PolicyContext {
  actorUserId: string;
  actorOrganizationId: string;
  actorRole: RoleKey;
  actorPlatformRole?: 'user' | 'platform_admin';
  isSandbox?: boolean;
  targetOrganizationId: string;
  targetIsDemo?: boolean;
  resourceOwnerUserId?: string | null;
  visibilityScope?: VisibilityTier;
  action:
    | 'read_resource'
    | 'write_resource'
    | 'run_discovery'
    | 'a2a_outbound'
    | 'mcp_tool_call'
    | 'create_proposal'
    | 'org_admin_action'
    | 'platform_admin_action'
    | 'read_private_memory';
  autonomyLevel?: number;
  toolAllowed?: boolean;
  isBlocked?: boolean;
  isSuppressed?: boolean;
  consentValid?: boolean;
  sharePersonalNetworkForOrg?: boolean;
}

export interface PolicyDecision {
  allowed: boolean;
  reason: string;
  code:
    | 'ALLOWED'
    | 'SANDBOX_BOUNDARY'
    | 'CROSS_TENANT_DENIED'
    | 'ROLE_INSUFFICIENT'
    | 'BLOCKED_ENTITY'
    | 'SUPPRESSED'
    | 'NEVER_MATCH'
    | 'PRIVATE_RESOURCE'
    | 'CONFIDENTIAL_ENTERPRISE'
    | 'AUTONOMY_INSUFFICIENT'
    | 'TOOL_NOT_AUTHORIZED'
    | 'CONSENT_REQUIRED';
}

export function evaluatePolicy(ctx: PolicyContext): PolicyDecision {
  // 1. Sandbox can never touch non-demo data
  if (ctx.isSandbox && ctx.targetIsDemo === false) {
    return {
      allowed: false,
      code: 'SANDBOX_BOUNDARY',
      reason: 'Demonstration sandbox sessions cannot access live customer tenants.',
    };
  }

  // 2. Platform admin explicitly allowed only for aggregate platform ops (never private memory)
  if (ctx.action === 'platform_admin_action') {
    if (ctx.actorPlatformRole === 'platform_admin') {
      return { allowed: true, code: 'ALLOWED', reason: 'Platform operations role verified.' };
    }
    return {
      allowed: false,
      code: 'ROLE_INSUFFICIENT',
      reason: 'Platform operations access requires platform_admin privileges.',
    };
  }

  // 3. Private memory strictly belongs to its owner (even platform_admin / org_admin cannot read)
  if (ctx.action === 'read_private_memory') {
    if (ctx.resourceOwnerUserId && ctx.resourceOwnerUserId === ctx.actorUserId) {
      return { allowed: true, code: 'ALLOWED', reason: 'Owner verified for private agent memory.' };
    }
    return {
      allowed: false,
      code: 'PRIVATE_RESOURCE',
      reason: 'Personal agent memory is private to its owner and cannot be accessed by administrators or peers.',
    };
  }

  // 4. Strict tenant isolation
  if (ctx.actorOrganizationId !== ctx.targetOrganizationId) {
    return {
      allowed: false,
      code: 'CROSS_TENANT_DENIED',
      reason: 'Cross-tenant access is denied by server-side isolation policy.',
    };
  }

  // 5. Org admin operations
  if (ctx.action === 'org_admin_action') {
    if (ctx.actorRole === 'org_admin' || ctx.actorPlatformRole === 'platform_admin') {
      return { allowed: true, code: 'ALLOWED', reason: 'Organization administrator role verified.' };
    }
    return {
      allowed: false,
      code: 'ROLE_INSUFFICIENT',
      reason: 'Enterprise administration requires org_admin privileges.',
    };
  }

  // 6. Block & suppression checks
  if (ctx.isBlocked) {
    return {
      allowed: false,
      code: 'BLOCKED_ENTITY',
      reason: 'Action prevented because one party has blocked this entity or category.',
    };
  }
  if (ctx.isSuppressed) {
    return {
      allowed: false,
      code: 'SUPPRESSED',
      reason: 'Action prevented by active repeated-decline or policy suppression rule.',
    };
  }

  // 7. Visibility tier checks
  if (ctx.visibilityScope === 'never_match' && ctx.action !== 'read_resource') {
    return {
      allowed: false,
      code: 'NEVER_MATCH',
      reason: 'Information marked "Never use for matching" cannot participate in discovery or proposals.',
    };
  }

  if (
    ctx.visibilityScope === 'private_agent' &&
    ctx.resourceOwnerUserId &&
    ctx.resourceOwnerUserId !== ctx.actorUserId &&
    ctx.sharePersonalNetworkForOrg !== true
  ) {
    return {
      allowed: false,
      code: 'PRIVATE_RESOURCE',
      reason: 'Private colleague records cannot be exposed without explicit opt-in permission.',
    };
  }

  // confidential_enterprise is restricted to authorized tenant workflows: org
  // administrators of the owning tenant (or platform operators). Membership role
  // platform_admin never satisfies the authorization - platform privilege is
  // users.platform_role === 'platform_admin' only.
  if (ctx.visibilityScope === 'confidential_enterprise') {
    const authorized =
      ctx.actorRole === 'org_admin' || ctx.actorPlatformRole === 'platform_admin';
    if (!authorized) {
      return {
        allowed: false,
        code: 'CONFIDENTIAL_ENTERPRISE',
        reason: 'Confidential enterprise records are restricted to authorized tenant workflows.',
      };
    }
  }

  // 8. Autonomy gate for outbound A2A negotiation
  if (ctx.action === 'a2a_outbound') {
    const level = ctx.autonomyLevel ?? 0;
    if (level < 2) {
      return {
        allowed: false,
        code: 'AUTONOMY_INSUFFICIENT',
        reason: 'Outbound A2A agent negotiation requires Autonomy Level 2 (Private agent negotiation) or higher.',
      };
    }
    if (level > 3) {
      return {
        allowed: false,
        code: 'AUTONOMY_INSUFFICIENT',
        reason: 'Unrestricted autonomy beyond Level 3 is prohibited.',
      };
    }
  }

  // 9. MCP tool execution gate
  if (ctx.action === 'mcp_tool_call') {
    if (!ctx.toolAllowed) {
      return {
        allowed: false,
        code: 'TOOL_NOT_AUTHORIZED',
        reason: 'Requested MCP tool is not authorized in this agent permission profile.',
      };
    }
  }

  // 10. Explicit consent check where supplied
  if (ctx.consentValid === false) {
    return {
      allowed: false,
      code: 'CONSENT_REQUIRED',
      reason: 'Required user consent is missing, expired, or revoked.',
    };
  }

  return { allowed: true, code: 'ALLOWED', reason: 'Authorized by policy engine.' };
}

export function clampAutonomyLevel(level: number): AutonomyLevel {
  if (!Number.isFinite(level) || level <= 0) return 0;
  if (level >= 3) return 3;
  return Math.floor(level) as AutonomyLevel;
}

export const AUTONOMY_LEVEL_INFO: Record<
  AutonomyLevel,
  { name: string; summary: string; externalAllowed: boolean }
> = {
  0: {
    name: 'Manual',
    summary: 'Analyzes information only when you explicitly run a task.',
    externalAllowed: false,
  },
  1: {
    name: 'Assisted discovery',
    summary: 'Discovers and ranks opportunities privately. Cannot communicate externally.',
    externalAllowed: false,
  },
  2: {
    name: 'Private agent negotiation',
    summary:
      'Sends limited, purpose-bound queries to trusted external agents. Cannot approve disclosures or introductions.',
    externalAllowed: true,
  },
  3: {
    name: 'Conditional orchestration',
    summary:
      'Executes pre-approved administrative tasks (drafting briefs, reminders). Every introduction still requires human approval.',
    externalAllowed: true,
  },
};

export const VISIBILITY_TIER_INFO: Record<
  VisibilityTier,
  { label: string; description: string; stageIndex: number }
> = {
  public: {
    label: 'Public',
    description: 'Visible on verified public previews and directory profiles.',
    stageIndex: 0,
  },
  approved_network: {
    label: 'Approved network',
    description: 'Visible only inside your authorized organization or participating network.',
    stageIndex: 1,
  },
  private_agent: {
    label: 'Private agent context',
    description: 'Used solely by your personal agent during evaluation; never disclosed directly.',
    stageIndex: 2,
  },
  confidential_enterprise: {
    label: 'Confidential enterprise',
    description: 'Restricted to authorized tenant workflows under organizational policy.',
    stageIndex: 3,
  },
  never_match: {
    label: 'Never use for matching',
    description: 'Excluded from all discovery, matching, and external agent queries.',
    stageIndex: 4,
  },
};
