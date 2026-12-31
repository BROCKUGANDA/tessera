/** Role-based landing dashboard after authentication. */
export function dashboardPathForRole(role: string | null | undefined, platformRole?: string | null): string {
  if (platformRole === 'platform_admin' || role === 'platform_admin') return '/platform/tenants';
  if (role === 'org_admin') return '/org/overview';
  if (role === 'relationship_manager' || role === 'external_participant') return '/app/introductions';
  return '/app/home';
}

/** Role-aware CTA copy for public entry points. */
export function workspaceEntryLabel(role: string | null | undefined, platformRole?: string | null): string {
  if (platformRole === 'platform_admin' || role === 'platform_admin') return 'Open Platform Ops';
  if (role === 'org_admin') return 'Open Organization';
  if (role === 'relationship_manager') return 'Open Connector Desk';
  if (role === 'external_participant') return 'Open Proposal Room';
  return 'Open Workspace';
}

export function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case 'platform_admin':
      return 'Platform steward';
    case 'org_admin':
      return 'Host';
    case 'relationship_manager':
      return 'Connector';
    case 'external_participant':
      return 'Invited guest';
    default:
      return 'Guest';
  }
}
