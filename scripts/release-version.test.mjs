import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBump,
  classifyCommit,
  decideRelease,
  highestBump,
  isReleaseBumpSubject,
  parseVersion,
  releaseCommitMessage,
  setPackageJsonVersion,
  setPackageLockVersion,
  versionFromTag,
} from './lib/releaseVersion.mjs';

test('conventional commit types map to semver bumps', () => {
  assert.equal(classifyCommit('feat(billing): add cohort surface'), 'minor');
  assert.equal(classifyCommit('fix(auth): keep session cookie on refresh'), 'patch');
  assert.equal(classifyCommit('perf(db): bound request slots'), 'patch');
  assert.equal(classifyCommit('docs(evidence): record preflight'), 'none');
  assert.equal(classifyCommit('test(commercial): cover refund policy'), 'none');
  assert.equal(classifyCommit('feat(api)!: drop legacy pagination'), 'major');
  assert.equal(classifyCommit('chore: rotate deps\n\nBREAKING CHANGE: node 22 required'), 'major');
});

test('highest bump wins across a commit range', () => {
  assert.equal(highestBump(['docs: x', 'fix: y', 'feat: z']), 'minor');
  assert.equal(highestBump(['fix: y', 'feat!: z']), 'major');
  assert.equal(highestBump(['chore: x', 'docs: y']), 'none');
});

test('semver parsing and bumping', () => {
  assert.deepEqual(parseVersion('v1.2.3'), { major: 1, minor: 2, patch: 3 });
  assert.equal(applyBump('1.2.3', 'patch').patch, 4);
  assert.deepEqual(applyBump('1.2.3', 'minor'), { major: 1, minor: 3, patch: 0 });
  assert.deepEqual(applyBump('1.2.3', 'major'), { major: 2, minor: 0, patch: 0 });
  assert.throws(() => parseVersion('not-a-version'));
});

test('first release tags the declared package version as baseline', () => {
  const decision = decideRelease({ currentVersion: '1.0.0', messages: ['feat: initial'], hasTags: false });
  assert.deepEqual(decision, { release: true, baseline: true, bump: 'baseline', version: '1.0.0', tag: 'v1.0.0' });
});

test('no releasable commits produce no release', () => {
  const decision = decideRelease({ currentVersion: '1.4.2', messages: ['docs: notes', 'chore: tidy', 'test: add'], hasTags: true });
  assert.equal(decision.release, false);
  assert.equal(decision.tag, null);
});

test('tagged releases bump minor for feat and major for breaking changes', () => {
  assert.equal(decideRelease({ currentVersion: '1.4.2', messages: ['feat(x): y', 'fix: z'], hasTags: true }).version, '1.5.0');
  assert.equal(decideRelease({ currentVersion: '1.4.2', messages: ['feat(x)!: y'], hasTags: true }).version, '2.0.0');
  assert.equal(decideRelease({ currentVersion: '1.4.2', messages: ['fix: z'], hasTags: true }).version, '1.4.3');
});

test('release bump commit is skipped by CI and Render', () => {
  const message = releaseCommitMessage('1.5.0');
  assert.equal(message, 'chore(release): v1.5.0 [skip ci] [skip render]');
  assert.equal(isReleaseBumpSubject(message), true);
  assert.equal(isReleaseBumpSubject('feat(billing): patch flow'), false);
  assert.equal(versionFromTag('v2.10.3'), '2.10.3');
  assert.throws(() => versionFromTag('1.0.0'));
});

test('package manifests update only the version fields', () => {
  const pkg = setPackageJsonVersion('{\n  "name": "tessera-platform",\n  "version": "1.0.0"\n}\n', '1.1.0');
  assert.equal(JSON.parse(pkg).version, '1.1.0');
  assert.equal(JSON.parse(pkg).name, 'tessera-platform');

  const lock = setPackageLockVersion(JSON.stringify({ name: 'tessera-platform', version: '1.0.0', packages: { '': { version: '1.0.0' } } }), '1.1.0');
  const parsed = JSON.parse(lock);
  assert.equal(parsed.version, '1.1.0');
  assert.equal(parsed.packages[''].version, '1.1.0');
});
