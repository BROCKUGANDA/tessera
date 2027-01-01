import assert from 'node:assert/strict';
import test from 'node:test';
import { dataAtRestState, encryptDataAtRest } from './fieldEncryption.ts';
import {
  PII_FIELDS,
  PII_FIELD_KEYS,
  decryptAgentMemoryRow,
  decryptComplianceRequestRow,
  decryptContactRequestRow,
  decryptIntroductionMessageRow,
  decryptIntroductionRoomRow,
  decryptPiiField,
  decryptPiiFieldOrNull,
  decryptRelationshipRow,
  decryptSupportCaseRow,
  decryptUserProfileRow,
  encryptPiiField,
  encryptPiiFieldOrNull,
  planPiiBackfill,
  type PiiFieldKey,
} from './piiFieldEncryption.ts';

const DATA_KEY = 'unit-test-pii-key-0123456789abcdef0123456789';
const OLD_KEY = 'unit-test-pii-old-key-0123456789abcdef0123456789';

const ENV_KEYS = [
  'DATA_ENCRYPTION_KEY',
  'DATA_ENCRYPTION_KEY_PREVIOUS',
  'WEBHOOK_SECRET_ENCRYPTION_KEY',
  'WEBHOOK_SECRET_ENCRYPTION_KEY_PREVIOUS',
] as const;

/** Run `fn` with exactly the supplied data-key env vars, restoring the previous environment afterwards. */
function withEnv(vars: Partial<Record<(typeof ENV_KEYS)[number], string>>, fn: () => void): void {
  const saved: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(vars)) {
      if (value !== undefined) process.env[key] = value;
    }
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

/** Flips a non-terminal base64url character so GCM authentication must fail. */
function tamper(envelope: string): string {
  // Avoid the final character: its low bits are padding and may decode to the same byte.
  const index = envelope.length - 8;
  const current = envelope.charAt(index);
  const replacement = current === 'A' ? 'B' : 'A';
  return envelope.slice(0, index) + replacement + envelope.slice(index + 1);
}

test('PII registry has unique per-field purposes and stable table/column bindings', () => {
  assert.equal(PII_FIELD_KEYS.length, 13);
  const purposes = new Set<string>();
  for (const key of PII_FIELD_KEYS) {
    const def = PII_FIELDS[key];
    assert.equal(def.purpose, `pii:${def.table}.${def.column}`);
    assert.equal(purposes.has(def.purpose), false, `duplicate purpose for ${key}`);
    purposes.add(def.purpose);
    assert.ok(def.table.length > 0 && def.column.length > 0);
  }
  // Sibling columns on the same table must use distinct keys/purposes.
  assert.notEqual(PII_FIELDS['supportCase.description'].purpose, PII_FIELDS['supportCase.resolutionNote'].purpose);
  assert.notEqual(PII_FIELDS['contactRequest.message'].purpose, PII_FIELDS['contactRequest.reviewNote'].purpose);
  assert.notEqual(PII_FIELDS['complianceRequest.notes'].purpose, PII_FIELDS['complianceRequest.reviewNote'].purpose);
});

test('every registered PII field round-trips through AES-256-GCM and never stores plaintext', () => {
  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    for (const field of PII_FIELD_KEYS) {
      const rowId = `row_${field.replace(/\W+/g, '_')}`;
      const plaintext = `Sensitive free text for ${field}: alice@example.test / +234-000-0000`;
      const stored = encryptPiiField(field, rowId, plaintext);
      assert.ok(stored.startsWith('enc:v2:'), `${field} must produce a data-at-rest envelope`);
      assert.ok(!stored.includes('Sensitive free text'), `${field} ciphertext must not leak plaintext`);
      assert.notEqual(stored, plaintext);
      assert.equal(decryptPiiField(field, rowId, stored), plaintext, `${field} must decrypt to the original value`);
      // Legacy plaintext rows written before encryption remain readable.
      assert.equal(decryptPiiField(field, rowId, plaintext), plaintext, `${field} legacy plaintext must pass through`);
    }
  });
});

test('WEBHOOK_SECRET_ENCRYPTION_KEY remains the fallback data key', () => {
  withEnv({ WEBHOOK_SECRET_ENCRYPTION_KEY: DATA_KEY }, () => {
    const stored = encryptPiiField('agentMemory.content', 'mem_fallback', 'fallback key value');
    assert.ok(stored.startsWith('enc:v2:'));
    assert.equal(decryptPiiField('agentMemory.content', 'mem_fallback', stored), 'fallback key value');
  });
});

test('ciphertext is bound to row id and field via AAD; tampering, cross-row and cross-field moves throw', () => {
  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    const note = 'Confidential relationship note about a co-investor.';
    const stored = encryptPiiField('relationship.privateNote', 'rel_1', note);
    assert.equal(decryptPiiField('relationship.privateNote', 'rel_1', stored), note);
    assert.throws(() => decryptPiiField('relationship.privateNote', 'rel_2', stored), 'row-id AAD must bind ciphertext to its row');
    assert.throws(
      () => decryptPiiField('userProfile.privateAgentNotes', 'rel_1', stored),
      'per-field key + column AAD must bind ciphertext to its field',
    );
    assert.throws(() => decryptPiiField('relationship.privateNote', 'rel_1', tamper(stored)), 'tampered ciphertext must be rejected');

    // Same table, sibling columns (description vs resolution_note) must not be interchangeable.
    const description = encryptPiiField('supportCase.description', 'supc_1', 'Support case details');
    assert.throws(() => decryptPiiField('supportCase.resolutionNote', 'supc_1', description));
    assert.throws(() => decryptPiiField('supportCase.description', 'supc_2', description));

    // Ciphertext from one field must not decrypt as another field even with the same row id.
    const message = encryptPiiField('contactRequest.message', 'req_1', 'Inbound message');
    assert.throws(() => decryptPiiField('contactRequest.reviewNote', 'req_1', message));
  });
});

test('empty/null values stay untouched and key-less local runs keep legacy plaintext', () => {
  withEnv({}, () => {
    assert.equal(encryptPiiField('agentMemory.content', 'mem_1', 'plain no key'), 'plain no key');
    assert.equal(decryptPiiField('agentMemory.content', 'mem_1', 'plain no key'), 'plain no key');
    assert.equal(encryptPiiField('agentMemory.content', 'mem_1', ''), '');
  });
  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    assert.equal(encryptPiiField('agentMemory.content', 'mem_1', ''), '');
    assert.equal(encryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', null), null);
    assert.equal(encryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', ''), '');
    assert.equal(decryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', null), null);
    assert.equal(decryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', ''), '');
    assert.equal(decryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', 'legacy resolution'), 'legacy resolution');
    const stored = encryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', 'Resolution text');
    assert.ok(stored?.startsWith('enc:v2:'));
    assert.equal(decryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', stored), 'Resolution text');
  });
});

test('row decrypt helpers restore plaintext for every API-shaped row and pass legacy rows through', () => {
  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    const profilePlain = { id: 'prof_1', privateAgentNotes: 'Private agent note' };
    assert.deepEqual(
      decryptUserProfileRow({
        ...profilePlain,
        privateAgentNotes: encryptPiiField('userProfile.privateAgentNotes', 'prof_1', profilePlain.privateAgentNotes),
      }),
      profilePlain,
    );

    const relPlain = { id: 'rel_1', privateNote: 'Private relationship note' };
    assert.deepEqual(
      decryptRelationshipRow({ ...relPlain, privateNote: encryptPiiField('relationship.privateNote', 'rel_1', relPlain.privateNote) }),
      relPlain,
    );

    const memPlain = { id: 'mem_1', content: 'Agent memory content' };
    assert.deepEqual(
      decryptAgentMemoryRow({ ...memPlain, content: encryptPiiField('agentMemory.content', 'mem_1', memPlain.content) }),
      memPlain,
    );

    const roomPlain = { id: 'room_1', brief: 'Introduction room brief' };
    assert.deepEqual(
      decryptIntroductionRoomRow({ ...roomPlain, brief: encryptPiiField('introductionRoom.brief', 'room_1', roomPlain.brief) }),
      roomPlain,
    );

    const messagePlain = { id: 'msg_1', body: 'Introduction message body' };
    assert.deepEqual(
      decryptIntroductionMessageRow({ ...messagePlain, body: encryptPiiField('introductionMessage.body', 'msg_1', messagePlain.body) }),
      messagePlain,
    );

    const supportPlain = { id: 'supc_1', description: 'Support case description', resolutionNote: 'Resolved over email' as string | null };
    assert.deepEqual(
      decryptSupportCaseRow({
        ...supportPlain,
        description: encryptPiiField('supportCase.description', 'supc_1', supportPlain.description),
        resolutionNote: encryptPiiFieldOrNull('supportCase.resolutionNote', 'supc_1', supportPlain.resolutionNote),
      }),
      supportPlain,
    );
    // Unresolved case: nullable resolution note stays null.
    assert.deepEqual(decryptSupportCaseRow({ id: 'supc_2', description: 'legacy description', resolutionNote: null }), {
      id: 'supc_2',
      description: 'legacy description',
      resolutionNote: null,
    });

    const contactPlain = { id: 'req_1', message: 'Inbound contact message', reviewNote: 'Triage note' };
    assert.deepEqual(
      decryptContactRequestRow({
        ...contactPlain,
        message: encryptPiiField('contactRequest.message', 'req_1', contactPlain.message),
        reviewNote: encryptPiiField('contactRequest.reviewNote', 'req_1', contactPlain.reviewNote),
      }),
      contactPlain,
    );

    const compliancePlain = { id: 'creq_1', notes: 'Compliance request notes', reviewNote: 'Reviewer note' };
    assert.deepEqual(
      decryptComplianceRequestRow({
        ...compliancePlain,
        notes: encryptPiiField('complianceRequest.notes', 'creq_1', compliancePlain.notes),
        reviewNote: encryptPiiField('complianceRequest.reviewNote', 'creq_1', compliancePlain.reviewNote),
      }),
      compliancePlain,
    );
  });
});

test('backfill planner encrypts legacy values, is idempotent, rotates previous-key envelopes and flags problems', () => {
  // No key: refuse to plan an encryption.
  withEnv({}, () => {
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', 'legacy'), { action: 'problem', reason: 'key-not-configured' });
    // Empty values need no key at all.
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', ''), { action: 'skip-empty' });
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', null), { action: 'skip-empty' });
  });

  let oldEnvelope = '';
  withEnv({ DATA_ENCRYPTION_KEY: OLD_KEY }, () => {
    oldEnvelope = encryptDataAtRest(
      'Old-key memory',
      PII_FIELDS['agentMemory.content'].purpose,
      'mem_1:content',
    );
    assert.ok(oldEnvelope.startsWith('enc:v2:'));
  });

  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    // Legacy plaintext -> encrypted envelope.
    const first = planPiiBackfill('agentMemory.content', 'mem_1', 'Legacy memory');
    assert.equal(first.action, 'encrypt');
    assert.ok(first.next?.startsWith('enc:v2:'));
    assert.equal(decryptPiiField('agentMemory.content', 'mem_1', first.next!), 'Legacy memory');

    // Re-running over the produced envelope is a no-op (idempotent).
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', first.next), { action: 'skip-current' });
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', ''), { action: 'skip-empty' });
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', null), { action: 'skip-empty' });

    // Tampered ciphertext, wrong row id and wrong field are reported as problems.
    assert.equal(planPiiBackfill('agentMemory.content', 'mem_1', tamper(first.next!)).action, 'problem');
    assert.equal(planPiiBackfill('agentMemory.content', 'mem_2', first.next).action, 'problem');
    assert.equal(planPiiBackfill('agentMemory.content', 'mem_1', first.next).reason, undefined);
    assert.equal(planPiiBackfill('agentMemory.content', '', 'Legacy memory').action, 'problem');

    // Envelope under the old key (no previous key configured) is undecryptable.
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', oldEnvelope), {
      action: 'problem',
      reason: 'undecryptable',
    });
  });

  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY, DATA_ENCRYPTION_KEY_PREVIOUS: OLD_KEY }, () => {
    // Reads accept the previous key during rotation...
    assert.equal(decryptPiiField('agentMemory.content', 'mem_1', oldEnvelope), 'Old-key memory');
    // ...and the backfill re-encrypts with the current key so a later pass is a no-op.
    const rotated = planPiiBackfill('agentMemory.content', 'mem_1', oldEnvelope);
    assert.equal(rotated.action, 'rotate');
    assert.ok(rotated.next?.startsWith('enc:v2:'));
    assert.notEqual(rotated.next, oldEnvelope);
    assert.equal(decryptPiiField('agentMemory.content', 'mem_1', rotated.next!), 'Old-key memory');
    assert.equal(
      dataAtRestState(rotated.next!, PII_FIELDS['agentMemory.content'].purpose, 'mem_1:content'),
      'current',
    );
    assert.deepEqual(planPiiBackfill('agentMemory.content', 'mem_1', rotated.next), { action: 'skip-current' });
  });
});

test('PII fields are keyed per purpose, so identical plaintext in different fields yields different ciphertext', () => {
  withEnv({ DATA_ENCRYPTION_KEY: DATA_KEY }, () => {
    const plaintext = 'same text in two columns';
    const fields: PiiFieldKey[] = ['supportCase.description', 'supportCase.resolutionNote', 'contactRequest.message'];
    const values = fields.map((field) => encryptPiiField(field, 'shared_row_id', plaintext));
    assert.equal(new Set(values).size, values.length);
    fields.forEach((field, i) => assert.equal(decryptPiiField(field, 'shared_row_id', values[i]!), plaintext));
  });
});
