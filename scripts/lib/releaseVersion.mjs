/**
 * Conventional-commit semantic versioning for the release pipeline.
 *
 * Pure functions only: the CLI (scripts/release-version.mjs) supplies the
 * current package version, the commit messages since the last reachable tag,
 * and whether any tag exists yet.
 */

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const BREAKING_SUBJECT = /^[a-zA-Z]+(\([^)]*\))?!:/;
const FEATURE_SUBJECT = /^feat(\([^)]*\))?!?:/;
const PATCH_SUBJECT = /^(fix|perf)(\([^)]*\))?!?:/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

const BUMP_RANK = { none: 0, patch: 1, minor: 2, major: 3 };

export function parseVersion(raw) {
  const value = String(raw ?? '').trim().replace(/^v/i, '');
  const match = SEMVER.exec(value);
  if (!match) throw new Error(`Invalid semantic version: ${raw}`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatVersion(version) {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export function classifyCommit(message) {
  const lines = String(message ?? '').split(/\r?\n/);
  const subject = (lines[0] ?? '').trim();
  const body = lines.slice(1).join('\n');
  if (BREAKING_SUBJECT.test(subject) || BREAKING_FOOTER.test(body)) return 'major';
  if (FEATURE_SUBJECT.test(subject)) return 'minor';
  if (PATCH_SUBJECT.test(subject)) return 'patch';
  return 'none';
}

export function highestBump(messages) {
  let highest = 'none';
  for (const message of messages) {
    const bump = classifyCommit(message);
    if (BUMP_RANK[bump] > BUMP_RANK[highest]) highest = bump;
  }
  return highest;
}

export function applyBump(current, bump) {
  const parsed = typeof current === 'string' ? parseVersion(current) : { ...current };
  if (bump === 'major') return { major: parsed.major + 1, minor: 0, patch: 0 };
  if (bump === 'minor') return { major: parsed.major, minor: parsed.minor + 1, patch: 0 };
  if (bump === 'patch') return { major: parsed.major, minor: parsed.minor, patch: parsed.patch + 1 };
  return parsed;
}

/**
 * Decide whether HEAD deserves a release.
 *
 * With no tags yet, the declared package.json version is tagged as the
 * baseline (`v1.0.0`) without a bump commit. Afterwards only breaking, feat,
 * fix and perf commits produce a new version; docs/test/chore commits do not.
 */
export function decideRelease({ currentVersion, messages, hasTags }) {
  const current = parseVersion(currentVersion);
  if (!hasTags) {
    const version = formatVersion(current);
    return { release: true, baseline: true, bump: 'baseline', version, tag: `v${version}` };
  }
  const bump = highestBump(messages);
  if (bump === 'none') {
    const version = formatVersion(current);
    return { release: false, baseline: false, bump, version, tag: null };
  }
  const version = formatVersion(applyBump(current, bump));
  return { release: true, baseline: false, bump, version, tag: `v${version}` };
}

export function releaseCommitMessage(version) {
  return `chore(release): v${version} [skip ci] [skip render]`;
}

export function versionFromTag(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(String(tag ?? '').trim());
  if (!match) throw new Error(`Invalid release tag: ${tag}`);
  return match[1];
}

export function isReleaseBumpSubject(subject) {
  return /^chore\(release\): v\d+\.\d+\.\d+(\s|$)/.test(String(subject ?? '').trim());
}

export function setPackageJsonVersion(content, version) {
  const data = JSON.parse(content);
  data.version = version;
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function setPackageLockVersion(content, version) {
  const data = JSON.parse(content);
  data.version = version;
  if (data.packages && typeof data.packages === 'object' && data.packages['']) {
    data.packages[''].version = version;
  }
  return `${JSON.stringify(data, null, 2)}\n`;
}
