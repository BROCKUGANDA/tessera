export interface ApiKeyOwnerRecord {
  id: string;
  status: string;
  email: string;
  displayName: string;
}

export interface ApiKeyMembershipRecord {
  userId: string;
  organizationId: string;
  status: string;
}

export interface ApiKeyOwnerLookups {
  findOwner(userId: string): Promise<ApiKeyOwnerRecord | null>;
  findMembership(userId: string, organizationId: string): Promise<ApiKeyMembershipRecord | null>;
}

export async function resolveActiveApiKeyOwner(
  ownerId: string | null,
  organizationId: string,
  lookups: ApiKeyOwnerLookups,
): Promise<ApiKeyOwnerRecord | null> {
  if (!ownerId || !organizationId) return null;

  const owner = await lookups.findOwner(ownerId);
  if (!owner || owner.id !== ownerId || owner.status !== 'active') return null;

  const membership = await lookups.findMembership(ownerId, organizationId);
  if (
    !membership ||
    membership.userId !== ownerId ||
    membership.organizationId !== organizationId ||
    membership.status !== 'active'
  ) {
    return null;
  }

  return owner;
}
