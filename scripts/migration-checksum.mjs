import { createHash } from 'node:crypto';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function lfBytes(bytes) {
  return Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

/**
 * Canonical checksum recorded for newly applied migrations. Always LF so a
 * Windows and Linux checkout of the same migration produce the same ledger entry.
 */
export function migrationChecksum(bytes) {
  return sha256(lfBytes(bytes));
}

/**
 * Accept any checksum an earlier runner could have recorded for this file.
 * Existing ledgers contain raw-byte hashes for both LF and CRLF checkouts; new
 * ledgers use `migrationChecksum`. A mismatch in actual migration content still
 * fails because none of the variants match.
 */
export function migrationChecksumMatches(bytes, recorded) {
  if (!recorded) return false;
  const lf = lfBytes(bytes);
  const variants = new Set([
    sha256(bytes),
    sha256(lf),
    sha256(Buffer.from(lf.toString('utf8').replace(/\n/g, '\r\n'), 'utf8')),
  ]);
  return variants.has(recorded);
}
