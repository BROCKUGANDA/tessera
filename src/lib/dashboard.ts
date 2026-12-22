export type WorkspaceRole = 'member' | 'relationship_manager' | 'org_admin' | 'platform_admin';

/** Role-based landing dashboard after authentication. */
export function dashboardPathForRole(role: string | null | undefined, platformRole?: string | null): string {
  if (platformRole === 'platform_admin' || role === 'platform_admin') return '/platform/tenants';
  if (role === 'org_admin') return '/org/overview';
  return '/app/home';
}

export function roleLabel(role: string | null | undefined): string {
  switch (role) {
    case 'platform_admin':
      return 'Platform administrator';
    case 'org_admin':
      return 'Organization administrator';
    case 'relationship_manager':
      return 'Relationship manager';
    default:
      return 'Member';
  }
}
