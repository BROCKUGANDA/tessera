#!/usr/bin/env node
// Compute (and optionally apply) the next semantic version from conventional
// commits since the last reachable `v*` tag.
//
// Usage:
//   node scripts/release-version.mjs --dry-run
//   node scripts/release-version.mjs --apply --github-output "$GITHUB_OUTPUT"
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decideRelease,
  setPackageJsonVersion,
  setPackageLockVersion,
} from './lib/releaseVersion.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const githubOutputIndex = args.indexOf('--github-output');
const githubOutputPath = githubOutputIndex >= 0 ? args[githubOutputIndex + 1] : null;

function git(gitArgs) {
  return execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const packagePath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');
const packageContent = fs.readFileSync(packagePath, 'utf8');
const currentVersion = JSON.parse(packageContent).version;

let lastTag = '';
try {
  lastTag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*']);
} catch {
  lastTag = '';
}

let messages = [];
if (lastTag) {
  const raw = git(['log', `${lastTag}..HEAD`, '--format=%B%x1e']);
  messages = raw.split('\x1e').map((entry) => entry.trim()).filter(Boolean);
}

const decision = decideRelease({ currentVersion, messages, hasTags: Boolean(lastTag) });

if (apply && decision.release && !decision.baseline) {
  fs.writeFileSync(packagePath, setPackageJsonVersion(packageContent, decision.version));
  if (fs.existsSync(lockPath)) {
    const lockContent = fs.readFileSync(lockPath, 'utf8');
    fs.writeFileSync(lockPath, setPackageLockVersion(lockContent, decision.version));
  }
}

console.log(JSON.stringify({ lastTag: lastTag || null, currentVersion, commitsSinceTag: messages.length, ...decision }, null, 2));

if (githubOutputPath) {
  const lines = [
    `released=${decision.release}`,
    `baseline=${decision.baseline}`,
    `bump=${decision.bump}`,
    `version=${decision.version}`,
    `tag=${decision.tag ?? ''}`,
  ];
  fs.appendFileSync(githubOutputPath, `${lines.join('\n')}\n`);
}
