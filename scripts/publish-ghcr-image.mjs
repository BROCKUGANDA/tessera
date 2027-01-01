#!/usr/bin/env node
// Build the release OCI image layer and push it to GHCR through the registry
// API, for runners without a Docker daemon. Mirrors the runtime stage of the
// Dockerfile (node:22-bookworm-slim base, /app tree with installed
// dependencies and built dist, non-root node user, port 10000, healthcheck).
//
// Usage:
//   node scripts/publish-ghcr-image.mjs --tag v1.2.3 --latest
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';
import { publishImage } from './lib/ociPublisher.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(flag) {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : null;
}

function collectValues(flag) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === flag && index + 1 < args.length) values.push(args[index + 1]);
  }
  return values;
}

const tags = collectValues('--tag');
if (args.includes('--latest')) tags.push('latest');
const fallbackTag = (process.env.TAG || '').trim();
if (tags.length === 0 && fallbackTag) tags.push(fallbackTag);
if (tags.length === 0) {
  console.error('Provide --tag <tag> (or set TAG).');
  process.exit(1);
}

const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
const repository = (process.env.GITHUB_REPOSITORY || '').trim();
if (!token || !repository) {
  console.error('GITHUB_TOKEN and GITHUB_REPOSITORY are required.');
  process.exit(1);
}

const contextDir = path.resolve(argValue('--context') || repoRoot);
const baseImage = argValue('--base-image') || process.env.BASE_IMAGE || 'node:22-bookworm-slim';
const created = process.env.SOURCE_DATE_EPOCH
  ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
  : new Date().toISOString();

const IGNORED_ENTRIES = new Set([
  '.git',
  '.github',
  'node_modules',
  'dist',
  'coverage',
  '.aistudio',
  '.junie',
  'docs',
  'release-sbom.cdx.json',
  'release-checksums.sha256',
]);

function ignoreEntry(name) {
  if (IGNORED_ENTRIES.has(name)) return true;
  if (name === '.env') return true;
  if (name.startsWith('.env.') && name !== '.env.example') return true;
  return name.endsWith('.log');
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(`sha256:${hash.digest('hex')}`));
  });
}

function gunzipDigest(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(filePath)
      .pipe(createGunzip())
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(`sha256:${hash.digest('hex')}`));
  });
}

function stageAppTree(stagingRoot) {
  const appDir = path.join(stagingRoot, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  for (const entry of fs.readdirSync(contextDir)) {
    if (ignoreEntry(entry)) continue;
    fs.cpSync(path.join(contextDir, entry), path.join(appDir, entry), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  for (const requiredDir of ['node_modules', 'dist']) {
    const source = path.join(contextDir, requiredDir);
    if (!fs.existsSync(source)) {
      throw new Error(`${requiredDir} is missing in ${contextDir}; run npm ci --legacy-peer-deps and npm run build first.`);
    }
    fs.cpSync(source, path.join(appDir, requiredDir), { recursive: true, verbatimSymlinks: true });
  }
  return appDir;
}

const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-image-'));
const layerPath = path.join(os.tmpdir(), `tessera-app-layer-${process.pid}.tar.gz`);
try {
  stageAppTree(stagingRoot);
  execFileSync('tar', ['-czf', path.basename(layerPath), '-C', stagingRoot, 'app'], {
    cwd: path.dirname(layerPath),
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const layerSize = fs.statSync(layerPath).size;
  const layerDigest = await hashFile(layerPath);
  const diffId = await gunzipDigest(layerPath);
  console.log(`Built app layer: ${layerDigest} (${layerSize} bytes, diff ${diffId})`);

  const summary = await publishImage({
    baseImage,
    tags,
    appLayerPath: layerPath,
    appLayerDiffId: diffId,
    ghcrRepository: repository.toLowerCase(),
    username: (process.env.GITHUB_ACTOR || 'github-actions').trim(),
    token,
    revision: (process.env.GITHUB_SHA || '').trim(),
    sourceUrl: `https://github.com/${repository}`,
    created,
    dockerRegistry: process.env.TESSERA_DOCKER_REGISTRY || 'https://registry-1.docker.io',
    dockerAuthUrl: process.env.TESSERA_DOCKER_AUTH_URL || 'https://auth.docker.io/token',
    dockerService: process.env.TESSERA_DOCKER_SERVICE || 'registry.docker.io',
    ghcrRegistry: process.env.TESSERA_GHCR_REGISTRY || 'https://ghcr.io',
    ghcrAuthUrl: process.env.TESSERA_GHCR_AUTH_URL || 'https://ghcr.io/token',
    ghcrService: process.env.TESSERA_GHCR_SERVICE || 'ghcr.io',
    log: (message) => console.log(message),
  });
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  console.error(`Image publish failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  fs.rmSync(stagingRoot, { recursive: true, force: true });
  fs.rmSync(layerPath, { force: true });
}
