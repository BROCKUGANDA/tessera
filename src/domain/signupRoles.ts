import type { RoleKey } from './policyEngine';

export type SignupRole = 'member' | 'relationship_manager' | 'org_admin';

export interface SignupRoleDef {
  key: SignupRole;
  roleKey: RoleKey;
  label: string;
  tagline: string;
  description: string;
  planNote: string;
  destination: string;
}

export const SIGNUP_ROLES: SignupRoleDef[] = [
  {
    key: 'member',
    roleKey: 'member',
    label: 'Guest',
    tagline: 'Meet the right people.',
    description: 'A private personal workspace for intentions, discovery, matches, and blind introductions.',
    planNote: '2-day Pro trial · 1 seat · continues on Free.',
    destination: '/app/home',
  },
  {
    key: 'relationship_manager',
    roleKey: 'relationship_manager',
    label: 'Connector',
    tagline: 'Make introductions.',
    description: 'A private desk for relationship managers and hosts running link-ups, meetings, and curated rooms.',
    planNote: '2-day Pro trial · 1 seat · continues on Free.',
    destination: '/app/introductions',
  },
  {
    key: 'org_admin',
    roleKey: 'org_admin',
    label: 'Host',
    tagline: 'Run a team or salon.',
    description: 'An organization workspace with members, policies, audit, and the Host administration console.',
    planNote: '2-day Pro trial · upgrade to Business for 15 seats.',
    destination: '/org/overview',
  },
];

export function signupRoleDef(role: SignupRole): SignupRoleDef {
  return SIGNUP_ROLES.find((entry) => entry.key === role) ?? SIGNUP_ROLES[0]!;
}
