/**
 * Publish a linux/amd64 OCI image to a registry without a Docker daemon.
 *
 * The base image manifest, config and layers are read from its public
 * registry (Docker Hub by default), an application layer is appended, and the
 * resulting config, layers and multi-tag manifest are uploaded through the
 * OCI Distribution API. Used by the release job when the self-hosted runner
 * has no Docker/buildx installed; the Dockerfile path stays authoritative
 * when Docker is available.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

export const DEFAULT_PLATFORM = { os: 'linux', architecture: 'amd64' };

const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const OCI_MANIFEST_MEDIA_TYPE = 'application/vnd.oci.image.manifest.v1+json';
const OCI_CONFIG_MEDIA_TYPE = 'application/vnd.oci.image.config.v1+json';
const OCI_GZIP_LAYER_MEDIA_TYPE = 'application/vnd.oci.image.layer.v1.tar+gzip';
const OCI_TAR_LAYER_MEDIA_TYPE = 'application/vnd.oci.image.layer.v1.tar';
const TAG_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

const HEALTHCHECK_COMMAND = `node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`;

export function parseImageReference(reference) {
  const value = String(reference ?? '').trim();
  if (!value) throw new Error('Base image reference is required.');
  const atIndex = value.indexOf('@');
  const digest = atIndex >= 0 ? value.slice(atIndex + 1) : '';
  let namePart = atIndex >= 0 ? value.slice(0, atIndex) : value;
  const lastSlash = namePart.lastIndexOf('/');
  const lastColon = namePart.lastIndexOf(':');
  let tag = '';
  if (lastColon > lastSlash) {
    tag = namePart.slice(lastColon + 1);
    namePart = namePart.slice(0, lastColon);
  }
  let registry = 'registry-1.docker.io';
  let repository = namePart;
  const firstSlash = namePart.indexOf('/');
  if (firstSlash > 0) {
    const first = namePart.slice(0, firstSlash);
    if (first.includes('.') || first.includes(':') || first === 'localhost') {
      registry = first === 'docker.io' ? 'registry-1.docker.io' : first;
      repository = namePart.slice(firstSlash + 1);
    }
  }
  if (!repository.includes('/')) repository = `library/${repository}`;
  return { registry, repository, tag: tag || 'latest', digest };
}

export function selectPlatformManifest(index, platform = DEFAULT_PLATFORM) {
  const entries = Array.isArray(index?.manifests) ? index.manifests : [];
  const wantedVariant = platform.variant ?? '';
  const match = entries.find((entry) => {
    const entryPlatform = entry.platform ?? {};
    return (
      entryPlatform.os === platform.os &&
      entryPlatform.architecture === platform.architecture &&
      (entryPlatform.variant ?? '') === wantedVariant
    );
  });
  if (!match?.digest) {
    throw new Error(`No ${platform.os}/${platform.architecture} manifest in the base image index.`);
  }
  return match;
}

function mergeEnv(baseEnv, additions) {
  const merged = Array.isArray(baseEnv) ? [...baseEnv] : [];
  for (const [key, value] of Object.entries(additions)) {
    const entry = `${key}=${value}`;
    const index = merged.findIndex((item) => String(item).startsWith(`${key}=`));
    if (index >= 0) merged[index] = entry;
    else merged.push(entry);
  }
  return merged;
}

export function buildImageConfig(baseConfig, options = {}) {
  const {
    tag = '',
    revision = '',
    sourceUrl = '',
    title = 'tessera',
    created = new Date().toISOString(),
    diffIds = [],
  } = options;
  const config = JSON.parse(JSON.stringify(baseConfig ?? {}));
  const inner = { ...(config.config ?? {}) };
  inner.Env = mergeEnv(inner.Env, {
    NODE_ENV: 'production',
    PORT: '10000',
    npm_config_update_notifier: 'false',
  });
  inner.WorkingDir = '/app';
  inner.User = 'node';
  inner.Cmd = ['npm', 'start'];
  inner.Entrypoint = null;
  inner.ExposedPorts = { '10000/tcp': {} };
  inner.Healthcheck = {
    Test: ['CMD-SHELL', HEALTHCHECK_COMMAND],
    Interval: 30_000_000_000,
    Timeout: 5_000_000_000,
    StartPeriod: 20_000_000_000,
    Retries: 3,
  };
  const labels = inner.Labels && typeof inner.Labels === 'object' ? { ...inner.Labels } : {};
  labels['org.opencontainers.image.title'] = title;
  if (sourceUrl) labels['org.opencontainers.image.source'] = sourceUrl;
  if (revision) labels['org.opencontainers.image.revision'] = revision;
  if (tag) labels['org.opencontainers.image.version'] = tag;
  inner.Labels = labels;
  config.config = inner;
  config.created = created;
  config.os = config.os || DEFAULT_PLATFORM.os;
  config.architecture = config.architecture || DEFAULT_PLATFORM.architecture;
  const baseDiffIds = Array.isArray(config.rootfs?.diff_ids) ? config.rootfs.diff_ids : [];
  config.rootfs = { type: 'layers', diff_ids: [...baseDiffIds, ...diffIds] };
  const history = Array.isArray(config.history) ? [...config.history] : [];
  history.push({
    created,
    created_by: 'tessera publish-ghcr-image',
    comment: tag ? `release ${tag}` : 'release',
  });
  config.history = history;
  return config;
}

function normalizeLayerMediaType(mediaType) {
  if (mediaType === 'application/vnd.docker.image.rootfs.diff.tar.gzip') return OCI_GZIP_LAYER_MEDIA_TYPE;
  if (mediaType === 'application/vnd.docker.image.rootfs.diff.tar') return OCI_TAR_LAYER_MEDIA_TYPE;
  if (mediaType === 'application/vnd.docker.image.rootfs.diff.tar.zstd') return 'application/vnd.oci.image.layer.v1.tar+zstd';
  return mediaType || OCI_GZIP_LAYER_MEDIA_TYPE;
}

export function buildOciManifest({ configDescriptor, layers }) {
  return {
    schemaVersion: 2,
    mediaType: OCI_MANIFEST_MEDIA_TYPE,
    config: {
      mediaType: OCI_CONFIG_MEDIA_TYPE,
      digest: configDescriptor.digest,
      size: configDescriptor.size,
    },
    layers: layers.map((layer) => ({
      mediaType: normalizeLayerMediaType(layer.mediaType),
      digest: layer.digest,
      size: layer.size,
    })),
  };
}

function sha256Buffer(buffer) {
  return `sha256:${crypto.createHash('sha256').update(buffer).digest('hex')}`;
}

function responseDetail(response) {
  return response.buffer.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function ensureStatus(response, expected, label) {
  if (!expected.includes(response.status)) {
    const detail = responseDetail(response);
    throw new Error(`${label} failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
  }
}

function stripAuthorization(headers) {
  const next = { ...headers };
  for (const key of Object.keys(next)) {
    if (key.toLowerCase() === 'authorization') delete next[key];
  }
  return next;
}

function request(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    stream = null,
    redirects = 5,
    timeoutMs = 15 * 60 * 1000,
  } = options;
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(parsed, { method, headers }, (res) => {
      const status = res.statusCode || 0;
      const location = res.headers.location;
      if (method === 'GET' && redirects > 0 && location && [301, 302, 303, 307, 308].includes(status)) {
        res.resume();
        const redirectUrl = new URL(location, parsed);
        const redirectOptions = { ...options, headers: stripAuthorization(headers), redirects: redirects - 1 };
        request(redirectUrl.toString(), redirectOptions).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status, headers: res.headers, buffer: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Request timed out: ${method} ${parsed.pathname}`)));
    req.on('error', reject);
    if (stream) {
      stream.on('error', (error) => req.destroy(error));
      stream.pipe(req);
    } else if (body !== null && body !== undefined) {
      req.end(body);
    } else {
      req.end();
    }
  });
}

function openReadStream(url, headers = {}, redirects = 5) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const transport = parsed.protocol === 'http:' ? http : https;
    const req = transport.request(parsed, { method: 'GET', headers }, (res) => {
      const status = res.statusCode || 0;
      const location = res.headers.location;
      if (redirects > 0 && location && [301, 302, 303, 307, 308].includes(status)) {
        res.resume();
        const redirectUrl = new URL(location, parsed);
        openReadStream(redirectUrl.toString(), stripAuthorization(headers), redirects - 1).then(resolve, reject);
        return;
      }
      resolve({ status, headers: res.headers, stream: res });
    });
    req.setTimeout(15 * 60 * 1000, () => req.destroy(new Error(`Stream request timed out: ${parsed.pathname}`)));
    req.on('error', reject);
    req.end();
  });
}

async function digestFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let size = 0;
    fs.createReadStream(filePath)
      .on('data', (chunk) => {
        hash.update(chunk);
        size += chunk.length;
      })
      .on('error', reject)
      .on('end', () => resolve({ digest: `sha256:${hash.digest('hex')}`, size }));
  });
}

async function requestToken({ authUrl, service, scope, username, password, label }) {
  const url = new URL(authUrl);
  if (service) url.searchParams.set('service', service);
  url.searchParams.set('scope', scope);
  const headers = { Accept: 'application/json' };
  if (username && password) {
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  }
  const response = await request(url.toString(), { headers });
  ensureStatus(response, [200], label);
  return extractToken(response.buffer, label);
}

function extractToken(buffer, label) {
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new Error(`${label} returned an invalid JSON response.`);
  }
  const token = parsed.token || parsed.access_token;
  if (!token) throw new Error(`${label} response did not include a token.`);
  return token;
}

async function fetchJson(url, headers, label) {
  const response = await request(url, { headers: { Accept: 'application/json', ...headers } });
  ensureStatus(response, [200], label);
  try {
    return JSON.parse(response.buffer.toString('utf8'));
  } catch {
    throw new Error(`${label} returned an invalid JSON response.`);
  }
}

export async function publishImage(options) {
  const {
    baseImage = 'node:22-bookworm-slim',
    tags,
    appLayerPath,
    appLayerDiffId,
    ghcrRepository,
    username,
    token,
    revision = '',
    sourceUrl = '',
    created = new Date().toISOString(),
    dockerRegistry = 'https://registry-1.docker.io',
    dockerAuthUrl = 'https://auth.docker.io/token',
    dockerService = 'registry.docker.io',
    ghcrRegistry = 'https://ghcr.io',
    ghcrAuthUrl = 'https://ghcr.io/token',
    ghcrService = 'ghcr.io',
    log = () => {},
  } = options;

  const publishTags = [...new Set((tags ?? []).map((tag) => String(tag ?? '').trim()).filter(Boolean))];
  if (publishTags.length === 0) throw new Error('At least one image tag is required.');
  for (const tag of publishTags) {
    if (!TAG_PATTERN.test(tag)) throw new Error(`Invalid image tag: ${tag}`);
  }
  if (!ghcrRepository || !ghcrRepository.includes('/')) throw new Error('ghcrRepository must be owner/repository.');
  if (!token) throw new Error('Registry token is required.');
  if (!appLayerPath || !fs.existsSync(appLayerPath)) throw new Error(`Application layer not found: ${appLayerPath}`);
  if (!DIGEST_PATTERN.test(appLayerDiffId ?? '')) throw new Error('appLayerDiffId must be a sha256 digest.');

  const dockerBase = String(dockerRegistry).replace(/\/+$/, '');
  const ghcrBase = String(ghcrRegistry).replace(/\/+$/, '');
  const base = parseImageReference(baseImage);
  const baseRegistry = base.registry === 'registry-1.docker.io' ? dockerBase : `https://${base.registry}`;

  const hubToken = await requestToken({
    authUrl: dockerAuthUrl,
    service: dockerService,
    scope: `repository:${base.repository}:pull`,
    label: 'Docker Hub token request',
  });
  const hubAuth = { Authorization: `Bearer ${hubToken}`, Accept: MANIFEST_ACCEPT };
  const baseRef = base.digest || base.tag;
  let baseManifest = await fetchJson(
    `${baseRegistry}/v2/${base.repository}/manifests/${baseRef}`,
    hubAuth,
    `Fetch base manifest ${baseImage}`,
  );
  if (Array.isArray(baseManifest.manifests) && !baseManifest.config) {
    const selected = selectPlatformManifest(baseManifest);
    if (!selected.digest) throw new Error('Base image index entry is missing a digest.');
    baseManifest = await fetchJson(
      `${baseRegistry}/v2/${base.repository}/manifests/${selected.digest}`,
      hubAuth,
      `Fetch base platform manifest ${baseImage}`,
    );
  }
  if (!baseManifest.config?.digest || !Array.isArray(baseManifest.layers)) {
    throw new Error(`Base image ${baseImage} did not resolve to an image manifest.`);
  }
  const baseConfigResponse = await request(
    `${baseRegistry}/v2/${base.repository}/blobs/${baseManifest.config.digest}`,
    { headers: { Authorization: `Bearer ${hubToken}` } },
  );
  ensureStatus(baseConfigResponse, [200], 'Fetch base image config');
  const baseConfig = JSON.parse(baseConfigResponse.buffer.toString('utf8'));
  log(`Base image ${baseImage}: ${baseManifest.layers.length} layers, ${baseManifest.config.digest}`);

  const ghcrToken = await requestToken({
    authUrl: ghcrAuthUrl,
    service: ghcrService,
    scope: `repository:${ghcrRepository}:pull,push`,
    username,
    password: token,
    label: 'GHCR token request',
  });
  const ghcrAuth = { Authorization: `Bearer ${ghcrToken}` };

  const blobExists = async (digest) => {
    const response = await request(`${ghcrBase}/v2/${ghcrRepository}/blobs/${digest}`, {
      method: 'HEAD',
      headers: ghcrAuth,
    });
    if (response.status === 200) return true;
    if (response.status === 404) return false;
    ensureStatus(response, [200, 404], `Check blob ${digest}`);
    return false;
  };

  const uploadBlob = async (digest, size, openStream, { allowExisting = true } = {}) => {
    if (allowExisting && (await blobExists(digest))) {
      log(`Blob already present: ${digest} (${size} bytes)`);
      return;
    }
    const start = await request(`${ghcrBase}/v2/${ghcrRepository}/blobs/uploads/`, {
      method: 'POST',
      headers: { ...ghcrAuth, 'Content-Length': '0' },
    });
    ensureStatus(start, [202], `Start blob upload ${digest}`);
    const location = start.headers.location;
    if (!location) throw new Error(`Registry did not return an upload location for ${digest}.`);
    const openUploadUrl = new URL(location, ghcrBase);
    const stream = await openStream();
    const patch = await request(openUploadUrl.toString(), {
      method: 'PATCH',
      headers: {
        ...ghcrAuth,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(size),
      },
      stream,
    });
    ensureStatus(patch, [202], `Upload blob ${digest}`);
    const nextLocation = patch.headers.location
      ? new URL(patch.headers.location, ghcrBase)
      : openUploadUrl;
    nextLocation.searchParams.set('digest', digest);
    const finalize = await request(nextLocation.toString(), {
      method: 'PUT',
      headers: { ...ghcrAuth, 'Content-Length': '0' },
    });
    ensureStatus(finalize, [201], `Finalize blob ${digest}`);
    log(`Uploaded blob: ${digest} (${size} bytes)`);
  };

  const openHubBlob = async (digest) => {
    const response = await openReadStream(
      `${baseRegistry}/v2/${base.repository}/blobs/${digest}`,
      { Authorization: `Bearer ${hubToken}` },
    );
    if (response.status !== 200) {
      response.stream.resume();
      throw new Error(`Fetch base layer ${digest} failed (HTTP ${response.status}).`);
    }
    return response.stream;
  };

  const appLayer = await digestFile(appLayerPath);
  for (const layer of baseManifest.layers) {
    await uploadBlob(layer.digest, layer.size, () => openHubBlob(layer.digest));
  }
  await uploadBlob(appLayer.digest, appLayer.size, () => fs.createReadStream(appLayerPath));

  const imageConfig = buildImageConfig(baseConfig, {
    tag: publishTags[0],
    revision,
    sourceUrl,
    created,
    diffIds: [appLayerDiffId],
  });
  const configBuffer = Buffer.from(JSON.stringify(imageConfig));
  const configDigest = sha256Buffer(configBuffer);
  await uploadBlob(configDigest, configBuffer.length, async () => Readable.from([configBuffer]));

  const manifest = buildOciManifest({
    configDescriptor: { digest: configDigest, size: configBuffer.length },
    layers: [
      ...baseManifest.layers.map((layer) => ({
        mediaType: layer.mediaType,
        digest: layer.digest,
        size: layer.size,
      })),
      { mediaType: OCI_GZIP_LAYER_MEDIA_TYPE, digest: appLayer.digest, size: appLayer.size },
    ],
  });
  const manifestBuffer = Buffer.from(JSON.stringify(manifest));
  for (const tag of publishTags) {
    const put = await request(`${ghcrBase}/v2/${ghcrRepository}/manifests/${tag}`, {
      method: 'PUT',
      headers: {
        ...ghcrAuth,
        'Content-Type': OCI_MANIFEST_MEDIA_TYPE,
        'Content-Length': String(manifestBuffer.length),
      },
      body: manifestBuffer,
    });
    ensureStatus(put, [201, 200], `Push manifest ${ghcrRepository}:${tag}`);
    log(`Published ${ghcrRepository}:${tag} (${sha256Buffer(manifestBuffer)})`);
  }
  return {
    repository: ghcrRepository,
    tags: publishTags,
    manifestDigest: sha256Buffer(manifestBuffer),
    configDigest,
    appLayerDigest: appLayer.digest,
    appLayerDiffId,
    appLayerSize: appLayer.size,
  };
}
