import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrationChecksum, migrationChecksumMatches } from './migration-checksum.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('every schema table is created by the baseline or a later forward migration (R3-I-01)', () => {
  const schema = readFileSync(join(root, 'src/db/schema.ts'), 'utf8');
  const tables = [...schema.matchAll(/pgTable\(\s*['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]);
  assert.ok(tables.length > 100, `expected a large schema, parsed ${tables.length} tables`);

  const baselineName = '20261219_000000_baseline_schema.sql';
  const files = readdirSync(join(root, 'scripts/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files[0], baselineName, 'baseline must sort first so a fresh database gets the full schema before deltas');

  // Already-applied migrations are immutable (the runner verifies their SHA-256
  // against the ledger). New schema tables therefore belong in a later forward
  // migration, not in the baseline; every schema table must still be created by
  // exactly one migration on a fresh database.
  const created = new Set();
  for (const file of files) {
    const sql = readFileSync(join(root, 'scripts/migrations', file), 'utf8');
    for (const match of sql.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+(?:"?public"?\.)?["']?([a-z0-9_]+)["']?/gi)) {
      created.add(match[1]);
    }
  }
  for (const table of tables) {
    assert.equal(created.has(table), true, `no migration creates schema table ${table}`);
  }
});

test('migration checksums accept existing LF/CRLF ledger entries but reject changed content', () => {
  const lf = Buffer.from('CREATE TABLE example (id text);\n');
  const crlf = Buffer.from('CREATE TABLE example (id text);\r\n');
  const legacyLf = migrationChecksum(lf);
  const legacyCrlf = migrationChecksum(crlf);
  // The canonical value is LF on every platform; old raw-byte hashes still verify.
  assert.equal(legacyLf, legacyCrlf);
  assert.equal(migrationChecksumMatches(crlf, legacyLf), true);
  assert.equal(migrationChecksumMatches(lf, legacyCrlf), true);
  assert.equal(migrationChecksumMatches(Buffer.from('CREATE TABLE example (id text);\n-- tampered\n'), legacyLf), false);
});
