#!/usr/bin/env node
// Create (or reuse) the GitHub Release for a tag with generated notes and
// upload the release assets through the REST API, so the release job does not
// depend on the gh CLI being installed on the self-hosted runner.
import fs from 'node:fs';
import path from 'node:path';

const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
const repo = (process.env.GITHUB_REPOSITORY || '').trim();
const tag = (process.env.TAG || '').trim();
if (!token || !repo || !tag) {
  console.error('GITHUB_TOKEN, GITHUB_REPOSITORY and TAG are required.');
  process.exit(1);
}

const apiBase = `https://api.github.com/repos/${repo}`;
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'tessera-release',
};

async function apiFetch(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { ok: response.ok, status: response.status, body };
}

let release = await apiFetch(`${apiBase}/releases/tags/${encodeURIComponent(tag)}`);
if (release.status === 404) {
  release = await apiFetch(`${apiBase}/releases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tag_name: tag,
      name: tag,
      generate_release_notes: true,
      make_latest: 'true',
      draft: false,
      prerelease: false,
    }),
  });
}
if (!release.ok || !release.body?.id) {
  console.error(`Release publish failed (HTTP ${release.status}): ${typeof release.body === 'object' ? release.body?.message : String(release.body).slice(0, 200)}`);
  process.exit(1);
}

const releaseId = release.body.id;
const existing = await apiFetch(`${apiBase}/releases/${releaseId}/assets?per_page=100`);
const existingNames = new Set(Array.isArray(existing.body) ? existing.body.map((asset) => asset.name) : []);
const assetPaths = (process.env.RELEASE_ASSETS || 'release-sbom.cdx.json,release-checksums.sha256')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean);

for (const assetPath of assetPaths) {
  const name = path.basename(assetPath);
  if (existingNames.has(name)) continue;
  if (!fs.existsSync(assetPath)) {
    console.error(`Release asset missing: ${assetPath}`);
    process.exit(1);
  }
  const content = fs.readFileSync(assetPath);
  const upload = await fetch(`https://uploads.github.com/repos/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(content.byteLength) },
    body: content,
    signal: AbortSignal.timeout(60000),
  });
  if (!upload.ok) {
    const text = await upload.text().catch(() => '');
    console.error(`Release asset upload failed for ${name} (HTTP ${upload.status}): ${text.slice(0, 200)}`);
    process.exit(1);
  }
}

console.log(`Release ${tag} published: ${release.body.html_url}`);
