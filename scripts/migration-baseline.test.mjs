import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('baseline migration is complete and sorts before every other migration (R3-I-01)', () => {
  const schema = readFileSync(join(root, 'src/db/schema.ts'), 'utf8');
  const tables = [...schema.matchAll(/pgTable\(\s*['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]);
  assert.ok(tables.length > 100, `expected a large schema, parsed ${tables.length} tables`);

  const baselineName = '20261219_000000_baseline_schema.sql';
  const baseline = readFileSync(join(root, 'scripts/migrations', baselineName), 'utf8');
  const created = new Set(
    [...baseline.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+(?:"public"\.)?["']?([a-z0-9_]+)["']?/gi)].map((m) => m[1]),
  );
  for (const table of tables) {
    assert.equal(created.has(table), true, `baseline migration is missing table ${table}`);
  }

  const files = readdirSync(join(root, 'scripts/migrations')).filter((f) => f.endsWith('.sql')).sort();
  assert.equal(files[0], baselineName, 'baseline must sort first so a fresh database gets the full schema before deltas');
});
