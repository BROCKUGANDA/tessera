import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveActiveApiKeyOwner } from './apiKeyOwner.ts';
import type { ApiKeyOwnerLookups } from './apiKeyOwner.ts';

const owner = {
  id: 'user_1',
  status: 'active',
  email: 'member@example.com',
  displayName: 'Member One',
};
const membership = {
  userId: 'user_1',
  organizationId: 'org_1',
  status: 'active',
};

function lookups(
  ownerResult: typeof owner | null = owner,
  membershipResult: typeof membership | null = membership,
): ApiKeyOwnerLookups {
  return {
    findOwner: async () => ownerResult,
    findMembership: async () => membershipResult,
  };
}

test('authorizes an active owner with active membership in the key organization', async () => {
  assert.deepEqual(await resolveActiveApiKeyOwner('user_1', 'org_1', lookups()), owner);
});

test('rejects keys without an owner and does not perform owner lookups', async () => {
  let lookupsCalled = false;
  const unavailableLookups: ApiKeyOwnerLookups = {
    findOwner: async () => {
      lookupsCalled = true;
      return owner;
    },
    findMembership: async () => membership,
  };

  assert.equal(await resolveActiveApiKeyOwner(null, 'org_1', unavailableLookups), null);
  assert.equal(lookupsCalled, false);
});

test('rejects a deleted owner', async () => {
  assert.equal(await resolveActiveApiKeyOwner('user_1', 'org_1', lookups(null)), null);
});

for (const status of ['deactivated', 'pending_deletion']) {
  test(`rejects an owner with ${status} status`, async () => {
    assert.equal(
      await resolveActiveApiKeyOwner('user_1', 'org_1', lookups({ ...owner, status })),
      null,
    );
  });
}

for (const status of ['suspended', 'invited']) {
  test(`rejects a ${status} workspace membership`, async () => {
    assert.equal(
      await resolveActiveApiKeyOwner('user_1', 'org_1', lookups(owner, { ...membership, status })),
      null,
    );
  });
}

test('rejects a missing workspace membership', async () => {
  assert.equal(await resolveActiveApiKeyOwner('user_1', 'org_1', lookups(owner, null)), null);
});

test('rejects owner records that do not match the key owner id', async () => {
  assert.equal(
    await resolveActiveApiKeyOwner('user_1', 'org_1', lookups({ ...owner, id: 'user_2' })),
    null,
  );
});

test('rejects membership records that do not match the owner or key organization', async () => {
  assert.equal(
    await resolveActiveApiKeyOwner('user_1', 'org_1', lookups(owner, { ...membership, userId: 'user_2' })),
    null,
  );
  assert.equal(
    await resolveActiveApiKeyOwner('user_1', 'org_1', lookups(owner, { ...membership, organizationId: 'org_2' })),
    null,
  );
});

test('does not let a platform administrator API key bypass active workspace membership', async () => {
  const platformAdminOwner = { ...owner, platformRole: 'platform_admin' };
  const adminLookups: ApiKeyOwnerLookups = {
    findOwner: async () => platformAdminOwner,
    findMembership: async () => null,
  };

  assert.equal(await resolveActiveApiKeyOwner('user_1', 'org_1', adminLookups), null);
});

test('rechecks live owner status so a later revocation takes effect', async () => {
  let currentOwner: typeof owner = { ...owner };
  const liveLookups: ApiKeyOwnerLookups = {
    findOwner: async () => currentOwner,
    findMembership: async () => membership,
  };

  assert.deepEqual(await resolveActiveApiKeyOwner('user_1', 'org_1', liveLookups), owner);
  currentOwner = { ...owner, status: 'deactivated' };
  assert.equal(await resolveActiveApiKeyOwner('user_1', 'org_1', liveLookups), null);
});

test('propagates persistence lookup errors so the authentication layer can fail closed', async () => {
  const ownerLookupError = new Error('owner lookup failed');
  await assert.rejects(
    resolveActiveApiKeyOwner('user_1', 'org_1', {
      findOwner: async () => {
        throw ownerLookupError;
      },
      findMembership: async () => membership,
    }),
    ownerLookupError,
  );

  const membershipLookupError = new Error('membership lookup failed');
  await assert.rejects(
    resolveActiveApiKeyOwner('user_1', 'org_1', {
      findOwner: async () => owner,
      findMembership: async () => {
        throw membershipLookupError;
      },
    }),
    membershipLookupError,
  );
});
