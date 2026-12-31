import { requireOrgAdmin, requirePlatformAdmin } from './auth.ts';

/** Centralizes the organization/platform administrator boundary. */
export function requireAdminSurface(surface: 'org' | 'platform') {
  return surface === 'platform' ? requirePlatformAdmin : requireOrgAdmin;
}
