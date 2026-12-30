import assert from 'node:assert/strict';
import test from 'node:test';
import { csvEscape } from './lib/csv.mjs';

test('finance CSV cells neutralize spreadsheet formulas but keep numeric negatives (R3-A-13)', () => {
  assert.equal(csvEscape('=HYPERLINK("http://evil")'), '"\'=HYPERLINK(""http://evil"")"');
  assert.equal(csvEscape('+1+1'), "'+1+1");
  assert.equal(csvEscape('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(csvEscape('plain text'), 'plain text');
  assert.equal(csvEscape(-42), '-42');
  assert.equal(csvEscape('a,b'), '"a,b"');
});
