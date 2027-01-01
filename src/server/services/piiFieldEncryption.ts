import {
  dataAtRestState,
  dataEncryptionConfigured,
  decryptDataAtRest,
  encryptDataAtRest,
  isDataAtRestEnvelope,
} from './fieldEncryption.ts';

/**
 * Application-level (AES-256-GCM) encryption for free-text PII columns.
 *
 * These columns are displayed and exported by the application but are never
 * used for SQL filtering, joins, uniqueness, sorting, or public SEO pages, so
 * they can be encrypted at rest without changing query behaviour. Each field
 * gets its own HKDF-derived key (`purpose`), and the envelope is bound with
 * AAD to the owning row id + column name so ciphertext cannot be moved between
 * records or fields (or between fields on the same table, e.g. description
 * vs resolution_note).
 *
 * Read paths always decrypt envelopes back to plaintext for API responses and
 * exports. Legacy plaintext rows pass through unchanged until
 * `scripts/backfill-pii-encryption.ts` encrypts them, so deploy order does not
 * matter: code can ship first and the backfill can run afterwards.
 *
 * Writes encrypt whenever DATA_ENCRYPTION_KEY (or the documented fallback) is
 * configured. Without a key (local dev, unit tests, key-less seed runs) the
 * value is stored as plaintext so the app keeps working; the backfill script
 * refuses to run without a key so production can never silently skip it.
 */

export type PiiFieldKey =
  | 'userProfile.privateAgentNotes'
  | 'relationship.privateNote'
  | 'agentMemory.content'
  | 'introductionRoom.brief'
  | 'introductionMessage.body'
  | 'supportCase.description'
  | 'supportCase.resolutionNote'
  | 'contactRequest.message'
  | 'contactRequest.reviewNote'
  | 'complianceRequest.notes'
  | 'complianceRequest.reviewNote'
  | 'userProfile.neverMatchNotes'
  | 'opportunity.privateNotes';

export interface PiiFieldDefinition {
  /** PostgreSQL table (public schema). */
  table: string;
  /** PostgreSQL column name. */
  column: string;
  /** Stable HKDF purpose string. NEVER rename once data has been encrypted with it. */
  purpose: string;
}

const DEFINITIONS: ReadonlyArray<readonly [PiiFieldKey, string, string]> = [
  ['userProfile.privateAgentNotes', 'user_profiles', 'private_agent_notes'],
  ['relationship.privateNote', 'relationships', 'private_note'],
  ['agentMemory.content', 'agent_memories', 'content'],
  ['introductionRoom.brief', 'introduction_rooms', 'brief'],
  ['introductionMessage.body', 'introduction_messages', 'body'],
  ['supportCase.description', 'support_cases', 'description'],
  ['supportCase.resolutionNote', 'support_cases', 'resolution_note'],
  ['contactRequest.message', 'contact_requests', 'message'],
  ['contactRequest.reviewNote', 'contact_requests', 'review_note'],
  ['complianceRequest.notes', 'compliance_requests', 'notes'],
  ['complianceRequest.reviewNote', 'compliance_requests', 'review_note'],
  ['userProfile.neverMatchNotes', 'user_profiles', 'never_match_notes'],
  ['opportunity.privateNotes', 'opportunities', 'private_notes'],
];

/** Registry of encrypted PII columns, shared by route write/read paths and the backfill script. */
export const PII_FIELDS: Record<PiiFieldKey, PiiFieldDefinition> = Object.fromEntries(
  DEFINITIONS.map(([key, table, column]) => [key, { table, column, purpose: `pii:${table}.${column}` }]),
) as Record<PiiFieldKey, PiiFieldDefinition>;

export const PII_FIELD_KEYS: ReadonlyArray<PiiFieldKey> = DEFINITIONS.map(([key]) => key);

/** AAD binds ciphertext to its row and column (on top of the per-field HKDF key). */
export function piiFieldAad(field: PiiFieldKey, rowId: string): string {
  if (!rowId) throw new Error('PII field row id is required for AAD binding.');
  return `${rowId}:${PII_FIELDS[field].column}`;
}

/**
 * Encrypt a free-text value for storage. Empty strings stay empty (there is
 * nothing to protect and column defaults stay untouched). When no data key is
 * configured (local/dev/test), plaintext is stored as before.
 */
export function encryptPiiField(field: PiiFieldKey, rowId: string, plaintext: string): string {
  if (plaintext === '') return '';
  if (!dataEncryptionConfigured()) return plaintext;
  return encryptDataAtRest(plaintext, PII_FIELDS[field].purpose, piiFieldAad(field, rowId));
}

/** Nullable variant: null/undefined/empty pass through untouched. */
export function encryptPiiFieldOrNull(field: PiiFieldKey, rowId: string, plaintext: string | null): string | null {
  if (plaintext == null || plaintext === '') return plaintext;
  if (!dataEncryptionConfigured()) return plaintext;
  return encryptDataAtRest(plaintext, PII_FIELDS[field].purpose, piiFieldAad(field, rowId));
}

/**
 * Decrypt a stored value for an API response or export. Legacy plaintext rows
 * (written before encryption was enabled) pass through unchanged; genuine
 * envelopes must authenticate under this field + row, otherwise this throws.
 */
export function decryptPiiField(field: PiiFieldKey, rowId: string, stored: string): string {
  if (stored === '') return '';
  if (!isDataAtRestEnvelope(stored)) return stored;
  return decryptDataAtRest(stored, PII_FIELDS[field].purpose, piiFieldAad(field, rowId));
}

/** Nullable variant of {@link decryptPiiField}. */
export function decryptPiiFieldOrNull(field: PiiFieldKey, rowId: string, stored: string | null): string | null {
  if (stored == null || stored === '') return stored;
  if (!isDataAtRestEnvelope(stored)) return stored;
  return decryptDataAtRest(stored, PII_FIELDS[field].purpose, piiFieldAad(field, rowId));
}

// ---------------------------------------------------------------------------
// Row-shaped decrypt helpers. Read paths map their rows through these so every
// API/export response stays plaintext and no path forgets a column.
// ---------------------------------------------------------------------------

export function decryptUserProfileRow<T extends { id: string; privateAgentNotes: string; neverMatchNotes?: string | null }>(row: T): T {
  return {
    ...row,
    privateAgentNotes: decryptPiiField('userProfile.privateAgentNotes', row.id, row.privateAgentNotes),
    ...(typeof row.neverMatchNotes === 'string'
      ? { neverMatchNotes: decryptPiiField('userProfile.neverMatchNotes', row.id, row.neverMatchNotes) }
      : {}),
  } as T;
}

export function decryptOpportunityRow<T extends { id: string; privateNotes: string }>(row: T): T {
  return { ...row, privateNotes: decryptPiiField('opportunity.privateNotes', row.id, row.privateNotes) } as T;
}

export function decryptRelationshipRow<T extends { id: string; privateNote: string }>(row: T): T {
  return { ...row, privateNote: decryptPiiField('relationship.privateNote', row.id, row.privateNote) } as T;
}

export function decryptAgentMemoryRow<T extends { id: string; content: string }>(row: T): T {
  return { ...row, content: decryptPiiField('agentMemory.content', row.id, row.content) } as T;
}

export function decryptIntroductionRoomRow<T extends { id: string; brief: string }>(row: T): T {
  return { ...row, brief: decryptPiiField('introductionRoom.brief', row.id, row.brief) } as T;
}

export function decryptIntroductionMessageRow<T extends { id: string; body: string }>(row: T): T {
  return { ...row, body: decryptPiiField('introductionMessage.body', row.id, row.body) } as T;
}

export function decryptSupportCaseRow<T extends { id: string; description: string; resolutionNote: string | null }>(row: T): T {
  return {
    ...row,
    description: decryptPiiField('supportCase.description', row.id, row.description),
    resolutionNote: decryptPiiFieldOrNull('supportCase.resolutionNote', row.id, row.resolutionNote),
  } as T;
}

export function decryptContactRequestRow<T extends { id: string; message: string; reviewNote: string }>(row: T): T {
  return {
    ...row,
    message: decryptPiiField('contactRequest.message', row.id, row.message),
    reviewNote: decryptPiiField('contactRequest.reviewNote', row.id, row.reviewNote),
  } as T;
}

export function decryptComplianceRequestRow<T extends { id: string; notes: string; reviewNote: string }>(row: T): T {
  return {
    ...row,
    notes: decryptPiiField('complianceRequest.notes', row.id, row.notes),
    reviewNote: decryptPiiField('complianceRequest.reviewNote', row.id, row.reviewNote),
  } as T;
}

// ---------------------------------------------------------------------------
// Backfill planning (shared by scripts/backfill-pii-encryption.ts and tests).
// ---------------------------------------------------------------------------

export type PiiBackfillAction = 'skip-empty' | 'skip-current' | 'encrypt' | 'rotate' | 'problem';

export interface PiiBackfillPlan {
  action: PiiBackfillAction;
  /** Replacement stored value for 'encrypt' / 'rotate'. Never log this alongside plaintext. */
  next?: string;
  /** Non-sensitive diagnostic for 'problem' rows; never contains the stored value. */
  reason?: 'key-not-configured' | 'invalid-row-id' | 'undecryptable';
}

/**
 * Decide what an idempotent backfill should do with one stored value
 * (pure with respect to the database, so dry-run and tests never write):
 *   - null/empty                      -> skip-empty
 *   - legacy plaintext                -> encrypt  (AES-256-GCM envelope with row/field AAD)
 *   - envelope already under current  -> skip-current (second run is a no-op)
 *   - envelope under previous key     -> rotate   (decrypt with fallback key, re-encrypt with current)
 *   - tampered / wrong AAD / unknown  -> problem  (caller fails non-zero)
 */
export function planPiiBackfill(field: PiiFieldKey, rowId: string, stored: string | null | undefined): PiiBackfillPlan {
  if (stored == null || stored === '') return { action: 'skip-empty' };
  if (!rowId) return { action: 'problem', reason: 'invalid-row-id' };
  if (!dataEncryptionConfigured()) return { action: 'problem', reason: 'key-not-configured' };
  const { purpose } = PII_FIELDS[field];
  try {
    const aad = piiFieldAad(field, rowId);
    if (!isDataAtRestEnvelope(stored)) {
      return { action: 'encrypt', next: encryptDataAtRest(stored, purpose, aad) };
    }
    const state = dataAtRestState(stored, purpose, aad);
    if (state === 'current') return { action: 'skip-current' };
    if (state === 'previous') {
      const plaintext = decryptDataAtRest(stored, purpose, aad);
      return { action: 'rotate', next: encryptDataAtRest(plaintext, purpose, aad) };
    }
    return { action: 'problem', reason: 'undecryptable' };
  } catch {
    return { action: 'problem', reason: 'undecryptable' };
  }
}
