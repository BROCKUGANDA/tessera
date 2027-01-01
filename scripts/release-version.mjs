#!/usr/bin/env node
// Compute (and optionally apply) the next semantic version from conventional
// commits since the last reachable `v*` tag.
//
// Also detects when the current commit was already published by an earlier run
// of the release job (an exact tag on HEAD, or a release-bump commit whose
// parent is HEAD), so rerunning a failed publication resumes instead of
// computing a new version.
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
  isReleaseBumpSubject,
  setPackageJsonVersion,
  setPackageLockVersion,
  versionFromTag,
} from './lib/releaseVersion.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const githubOutputIndex = args.indexOf('--github-output');
const githubOutputPath = githubOutputIndex >= 0 ? args[githubOutputIndex + 1] : null;

function git(gitArgs) {
  return execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function tryGit(gitArgs) {
  try {
    return git(gitArgs);
  } catch {
    return '';
  }
}

const packagePath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');
const packageContent = fs.readFileSync(packagePath, 'utf8');
const packageVersion = JSON.parse(packageContent).version;
const headSha = git(['rev-parse', 'HEAD']);

// The highest version tag is the version source of truth once one exists. A
// tag may live on a release-bump commit that was pushed tag-only (when main
// had advanced past the tested commit), so the tag is not necessarily an
// ancestor of HEAD; `git log <tag>..HEAD` still yields the new main commits
// since its tested parent.
const tagList = git(['tag', '--list', 'v*', '--sort=-v:refname']).split('\n').map((tag) => tag.trim()).filter(Boolean);
const lastTag = tagList[0] || '';
let currentVersion = packageVersion;
if (lastTag) {
  try { currentVersion = versionFromTag(lastTag); } catch { currentVersion = packageVersion; }
}

// Tags published for this exact commit (or a release-bump child of it).
const exactTag = tryGit(['describe', '--tags', '--exact-match', '--match', 'v*', 'HEAD']);
const allTags = tryGit(['tag', '--list', 'v*']).split('\n').map((tag) => tag.trim()).filter(Boolean);
const childReleaseTag = exactTag
  ? ''
  : allTags.find((tag) => {
      const commit = tryGit(['rev-list', '-n', '1', tag]);
      if (!commit) return false;
      const parents = tryGit(['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);
      if (parents.length !== 1 || parents[0] !== headSha) return false;
      return isReleaseBumpSubject(tryGit(['log', '-1', '--format=%s', commit]));
    }) || '';

let decision;
if (exactTag || childReleaseTag) {
  const tag = exactTag || childReleaseTag;
  const version = versionFromTag(tag);
  const headSubject = tryGit(['log', '-1', '--format=%s', 'HEAD']);
  decision = {
    release: true,
    baseline: Boolean(exactTag) && !isReleaseBumpSubject(headSubject),
    alreadyTagged: true,
    bump: 'already-tagged',
    version,
    tag,
  };
} else {
  let messages = [];
  if (lastTag) {
    const raw = git(['log', `${lastTag}..HEAD`, '--format=%B%x1e']);
    messages = raw.split('\x1e').map((entry) => entry.trim()).filter(Boolean);
  }
  decision = {
    ...decideRelease({ currentVersion, messages, hasTags: Boolean(lastTag) }),
    alreadyTagged: false,
    commitsSinceTag: messages.length,
  };
}

if (apply && decision.release && !decision.baseline && !decision.alreadyTagged) {
  fs.writeFileSync(packagePath, setPackageJsonVersion(packageContent, decision.version));
  if (fs.existsSync(lockPath)) {
    const lockContent = fs.readFileSync(lockPath, 'utf8');
    fs.writeFileSync(lockPath, setPackageLockVersion(lockContent, decision.version));
  }
}

console.log(JSON.stringify({ headSha, lastTag: lastTag || null, currentVersion, ...decision }, null, 2));

if (githubOutputPath) {
  const lines = [
    `released=${decision.release}`,
    `baseline=${decision.baseline}`,
    `alreadyTagged=${decision.alreadyTagged}`,
    `bump=${decision.bump}`,
    `version=${decision.version}`,
    `tag=${decision.tag ?? ''}`,
  ];
  fs.appendFileSync(githubOutputPath, `${lines.join('\n')}\n`);
}
