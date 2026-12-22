import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION,
  contactImportRequestSchema,
} from './contactImport.ts';

const authorityAttestation = {
  accepted: true,
  version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION,
};

test('contact import requires an explicit authority attestation', () => {
  const result = contactImportRequestSchema.safeParse({
    content: 'Name,Email\nAri,ari@example.com',
  });

  assert.equal(result.success, false);
});

test('contact import rejects a declined authority attestation', () => {
  const result = contactImportRequestSchema.safeParse({
    content: 'Name,Email\nAri,ari@example.com',
    authorityAttestation: { accepted: false, version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION },
  });

  assert.equal(result.success, false);
});

test('contact import does not coerce an authority attestation value', () => {
  const result = contactImportRequestSchema.safeParse({
    content: 'Name,Email\nAri,ari@example.com',
    authorityAttestation: { accepted: 'true', version: CONTACT_IMPORT_AUTHORITY_ATTESTATION_VERSION },
  });

  assert.equal(result.success, false);
});

test('contact import rejects an outdated authority attestation version', () => {
  const result = contactImportRequestSchema.safeParse({
    content: 'Name,Email\nAri,ari@example.com',
    authorityAttestation: { accepted: true, version: 'outdated-v0' },
  });

  assert.equal(result.success, false);
});

test('contact import accepts CSV with safe defaults after authority attestation', () => {
  const result = contactImportRequestSchema.safeParse({
    content: 'Name,Email\nAri,ari@example.com',
    authorityAttestation,
  });

  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.format, 'csv');
  assert.equal(result.data.visibilityScope, 'private_agent');
  assert.equal(result.data.dryRun, true);
});

test('contact import accepts vCard with explicit options and authority attestation', () => {
  const result = contactImportRequestSchema.safeParse({
    format: 'vcard',
    content: 'BEGIN:VCARD\nVERSION:3.0\nFN:Ari Example\nEND:VCARD',
    visibilityScope: 'never_match',
    dryRun: false,
    authorityAttestation,
  });

  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.format, 'vcard');
  assert.equal(result.data.visibilityScope, 'never_match');
  assert.equal(result.data.dryRun, false);
});