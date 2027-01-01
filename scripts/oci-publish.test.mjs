import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  buildImageConfig,
  buildOciManifest,
  parseImageReference,
  publishImage,
  selectPlatformManifest,
} from './lib/ociPublisher.mjs';

function sha256(buffer) {
  return `sha256:${crypto.createHash('sha256').update(buffer).digest('hex')}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('parses Docker Hub, registry-qualified and digest image references', () => {
  assert.deepEqual(parseImageReference('node:22-bookworm-slim'), {
    registry: 'registry-1.docker.io',
    repository: 'library/node',
    tag: '22-bookworm-slim',
    digest: '',
  });
  assert.deepEqual(parseImageReference('ghcr.io/Owner/Repo:v1@sha256:abc'), {
    registry: 'ghcr.io',
    repository: 'Owner/Repo',
    tag: 'v1',
    digest: 'sha256:abc',
  });
  assert.deepEqual(parseImageReference('localhost:5000/team/app'), {
    registry: 'localhost:5000',
    repository: 'team/app',
    tag: 'latest',
    digest: '',
  });
});

test('selects the linux/amd64 descriptor from an image index', () => {
  const index = {
    manifests: [
      { digest: 'sha256:arm', platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } },
      { digest: 'sha256:amd', platform: { os: 'linux', architecture: 'amd64' } },
    ],
  };
  assert.equal(selectPlatformManifest(index).digest, 'sha256:amd');
  assert.throws(() => selectPlatformManifest({ manifests: [] }), /manifest/);
});

test('builds runtime image config from the base image config', () => {
  const base = {
    architecture: 'amd64',
    os: 'linux',
    config: {
      Env: ['PATH=/usr/local/bin:/usr/bin', 'NODE_VERSION=22.12.0'],
      Cmd: ['node'],
      WorkingDir: '/',
      Labels: { 'org.opencontainers.image.base.name': 'node:22' },
    },
    rootfs: { type: 'layers', diff_ids: ['sha256:base'] },
    history: [{ created_by: 'base image' }],
  };
  const config = buildImageConfig(base, {
    tag: 'v1.2.3',
    revision: 'abc123',
    sourceUrl: 'https://github.com/brockuganda/tessera',
    created: '2027-01-01T00:00:00.000Z',
    diffIds: ['sha256:app'],
  });
  assert.deepEqual(config.rootfs.diff_ids, ['sha256:base', 'sha256:app']);
  assert.equal(config.created, '2027-01-01T00:00:00.000Z');
  assert.equal(config.config.WorkingDir, '/app');
  assert.equal(config.config.User, 'node');
  assert.deepEqual(config.config.Cmd, ['npm', 'start']);
  assert.equal(config.config.Entrypoint, null);
  assert.deepEqual(config.config.ExposedPorts, { '10000/tcp': {} });
  assert.equal(config.config.Healthcheck.Test[0], 'CMD-SHELL');
  assert.match(config.config.Healthcheck.Test[1], /\/api\/health/);
  assert.equal(config.config.Labels['org.opencontainers.image.base.name'], 'node:22');
  assert.equal(config.config.Labels['org.opencontainers.image.version'], 'v1.2.3');
  assert.equal(config.config.Labels['org.opencontainers.image.revision'], 'abc123');
  const env = config.config.Env;
  assert.ok(env.includes('NODE_ENV=production'));
  assert.ok(env.includes('PORT=10000'));
  assert.ok(env.includes('npm_config_update_notifier=false'));
  assert.ok(env.includes('PATH=/usr/local/bin:/usr/bin'));
  assert.equal(config.history.at(-1).comment, 'release v1.2.3');
  assert.equal(base.config.WorkingDir, '/');
});

test('builds an OCI manifest and normalizes Docker layer media types', () => {
  const manifest = buildOciManifest({
    configDescriptor: { digest: 'sha256:cfg', size: 12 },
    layers: [
      { mediaType: 'application/vnd.docker.image.rootfs.diff.tar.gzip', digest: 'sha256:base', size: 10 },
      { mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: 'sha256:app', size: 20 },
    ],
  });
  assert.equal(manifest.mediaType, 'application/vnd.oci.image.manifest.v1+json');
  assert.equal(manifest.config.mediaType, 'application/vnd.oci.image.config.v1+json');
  assert.deepEqual(
    manifest.layers.map((layer) => layer.mediaType),
    ['application/vnd.oci.image.layer.v1.tar+gzip', 'application/vnd.oci.image.layer.v1.tar+gzip'],
  );
});

test('publishes base layers, app layer, config and tagged manifest through the registry API', { timeout: 20000 }, async (t) => {
  const baseLayerBytes = Buffer.from('synthetic-base-layer');
  const baseLayerDigest = sha256(baseLayerBytes);
  const baseDiffId = 'sha256:' + 'b'.repeat(64);
  const baseConfig = {
    architecture: 'amd64',
    os: 'linux',
    config: { Env: ['PATH=/usr/local/bin:/usr/bin'], Cmd: ['node'] },
    rootfs: { type: 'layers', diff_ids: [baseDiffId] },
    history: [{ created_by: 'base' }],
  };
  const baseConfigBytes = Buffer.from(JSON.stringify(baseConfig));
  const baseConfigDigest = sha256(baseConfigBytes);
  const imageManifest = {
    schemaVersion: 2,
    mediaType: 'application/vnd.docker.distribution.manifest.v2+json',
    config: {
      mediaType: 'application/vnd.docker.container.image.v1+json',
      digest: baseConfigDigest,
      size: baseConfigBytes.length,
    },
    layers: [
      {
        mediaType: 'application/vnd.docker.image.rootfs.diff.tar.gzip',
        digest: baseLayerDigest,
        size: baseLayerBytes.length,
      },
    ],
  };
  const imageManifestBytes = Buffer.from(JSON.stringify(imageManifest));
  const imageManifestDigest = sha256(imageManifestBytes);
  const index = {
    schemaVersion: 2,
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [
      { digest: 'sha256:' + '1'.repeat(64), size: 1, platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } },
      { digest: imageManifestDigest, size: imageManifestBytes.length, platform: { os: 'linux', architecture: 'amd64' } },
    ],
  };
  const indexBytes = Buffer.from(JSON.stringify(index));
  const tokenRequests = [];
  const hubState = { manifestFetches: 0 };

  const hub = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/token') {
      tokenRequests.push({ which: 'hub', service: url.searchParams.get('service'), scope: url.searchParams.get('scope') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token: 'hub-token' }));
      return;
    }
    if (url.pathname === '/cdn/base-layer') {
      assert.equal(req.headers.authorization, undefined);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(baseLayerBytes);
      return;
    }
    if (req.headers.authorization !== 'Bearer hub-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED' }] }));
      return;
    }
    if (url.pathname === '/v2/library/node/manifests/22-bookworm-slim') {
      assert.match(String(req.headers.accept), /index/);
      res.writeHead(200, { 'Content-Type': index.mediaType });
      res.end(indexBytes);
      return;
    }
    if (url.pathname === `/v2/library/node/manifests/${imageManifestDigest}`) {
      hubState.manifestFetches += 1;
      res.writeHead(200, { 'Content-Type': imageManifest.mediaType });
      res.end(imageManifestBytes);
      return;
    }
    if (url.pathname === `/v2/library/node/blobs/${baseConfigDigest}`) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(baseConfigBytes);
      return;
    }
    if (url.pathname === `/v2/library/node/blobs/${baseLayerDigest}`) {
      res.writeHead(307, { Location: '/cdn/base-layer' });
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ errors: [{ code: 'NAME_UNKNOWN' }] }));
  });

  const repo = 'brockuganda/tessera';
  const ghcrBlobs = new Map();
  const ghcrManifests = new Map();
  const uploads = new Map();
  let uploadCounter = 0;
  let patchCount = 0;
  const ghcr = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/token') {
      const expected = `Basic ${Buffer.from('testuser:test-token').toString('base64')}`;
      if (req.headers.authorization !== expected) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED' }] }));
        return;
      }
      tokenRequests.push({ which: 'ghcr', service: url.searchParams.get('service'), scope: url.searchParams.get('scope') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token: 'gh-token' }));
      return;
    }
    if (req.headers.authorization !== 'Bearer gh-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED' }] }));
      return;
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'v2' || parts.length < 4) {
      res.writeHead(404);
      res.end();
      return;
    }
    const requestRepo = `${parts[1]}/${parts[2]}`;
    if (requestRepo !== repo) {
      res.writeHead(404);
      res.end();
      return;
    }
    const rest = parts.slice(3);

    if (rest[0] === 'blobs' && rest[1] === 'uploads' && rest.length === 2 && req.method === 'POST') {
      uploadCounter += 1;
      const uploadId = `upload-${uploadCounter}`;
      uploads.set(uploadId, []);
      res.writeHead(202, { Location: `/v2/${repo}/blobs/uploads/${uploadId}`, Range: '0-0' });
      res.end();
      return;
    }
    if (rest[0] === 'blobs' && rest[1] === 'uploads' && rest.length === 3) {
      const uploadId = rest[2];
      const chunks = uploads.get(uploadId);
      if (!chunks) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.method === 'PATCH') {
        patchCount += 1;
        const declared = Number(req.headers['content-length']);
        const body = await readBody(req);
        assert.equal(body.length, declared);
        chunks.push(body);
        res.writeHead(202, { Location: `/v2/${repo}/blobs/uploads/${uploadId}?state=keep`, Range: `0-${body.length}` });
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const digest = url.searchParams.get('digest');
        const body = await reqBodyWithEmpty(req);
        if (body.length > 0) chunks.push(body);
        const assembled = Buffer.concat(chunks);
        if (sha256(assembled) !== digest) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errors: [{ code: 'DIGEST_INVALID' }] }));
          return;
        }
        ghcrBlobs.set(digest, assembled);
        res.writeHead(201, { Location: `/v2/${repo}/blobs/${digest}` });
        res.end();
        return;
      }
    }
    if (rest[0] === 'blobs' && rest.length === 2 && req.method === 'HEAD') {
      const digest = rest[1];
      res.writeHead(ghcrBlobs.has(digest) ? 200 : 404, {
        'Content-Length': ghcrBlobs.has(digest) ? String(ghcrBlobs.get(digest).length) : '0',
      });
      res.end();
      return;
    }
    if (rest[0] === 'manifests' && rest.length === 2 && req.method === 'PUT') {
      assert.equal(req.headers['content-type'], 'application/vnd.oci.image.manifest.v1+json');
      const body = await readBody(req);
      const tag = decodeURIComponent(rest[1]);
      ghcrManifests.set(tag, { body, json: JSON.parse(body.toString('utf8')) });
      res.writeHead(201, { Location: `/v2/${repo}/manifests/${tag}` });
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ errors: [{ code: 'UNSUPPORTED' }] }));
  });
  t.after(() => {
    hub.server.closeAllConnections();
    ghcr.server.closeAllConnections();
    hub.server.close();
    ghcr.server.close();
  });

  function reqBodyWithEmpty(req) {
    return readBody(req);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-test-'));
  const appBytes = Buffer.from('synthetic-app-layer');
  const appGzip = zlib.gzipSync(Buffer.from(appBytes));
  const appDiffId = sha256(appBytes);
  const appLayerPath = path.join(tempDir, 'app.tar.gz');
  fs.writeFileSync(appLayerPath, appGzip);

  try {
    const options = {
      baseImage: 'node:22-bookworm-slim',
      tags: ['v1.2.3', 'latest'],
      appLayerPath,
      appLayerDiffId: appDiffId,
      ghcrRepository: repo,
      username: 'testuser',
      token: 'test-token',
      revision: 'abc123',
      sourceUrl: 'https://github.com/brockuganda/tessera',
      created: '2027-01-01T00:00:00.000Z',
      dockerRegistry: hub.baseUrl,
      dockerAuthUrl: `${hub.baseUrl}/token`,
      ghcrRegistry: ghcr.baseUrl,
      ghcrAuthUrl: `${ghcr.baseUrl}/token`,
    };
    const summary = await publishImage(options);
    assert.match(summary.manifestDigest, /^sha256:[0-9a-f]{64}$/);
    assert.deepEqual(summary.tags, ['v1.2.3', 'latest']);
    assert.equal(hubState.manifestFetches, 1);
    assert.deepEqual(
      tokenRequests,
      [
        { which: 'hub', service: 'registry.docker.io', scope: 'repository:library/node:pull' },
        { which: 'ghcr', service: 'ghcr.io', scope: `repository:${repo}:pull,push` },
      ],
    );
    assert.equal(ghcrManifests.size, 2);
    assert.deepEqual(ghcrManifests.get('v1.2.3').body, ghcrManifests.get('latest').body);
    const manifest = ghcrManifests.get('latest').json;
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.mediaType, 'application/vnd.oci.image.manifest.v1+json');
    assert.equal(manifest.config.mediaType, 'application/vnd.oci.image.config.v1+json');
    assert.equal(manifest.layers.length, 2);
    assert.equal(manifest.layers[0].digest, baseLayerDigest);
    assert.equal(manifest.layers[0].mediaType, 'application/vnd.oci.image.layer.v1.tar+gzip');
    assert.equal(manifest.layers[1].digest, sha256(appGzip));
    assert.equal(manifest.layers[1].size, appGzip.length);
    assert.deepEqual(ghcrBlobs.get(baseLayerDigest), baseLayerBytes);
    assert.deepEqual(ghcrBlobs.get(sha256(appGzip)), appGzip);
    const configBytes = ghcrBlobs.get(manifest.config.digest);
    assert.ok(configBytes);
    assert.equal(configBytes.length, manifest.config.size);
    const publishedConfig = JSON.parse(configBytes.toString('utf8'));
    assert.equal(publishedConfig.config.WorkingDir, '/app');
    assert.equal(publishedConfig.config.User, 'node');
    assert.deepEqual(publishedConfig.config.Cmd, ['npm', 'start']);
    assert.ok(publishedConfig.config.Env.includes('NODE_ENV=production'));
    assert.ok(publishedConfig.config.Env.includes('PORT=10000'));
    assert.deepEqual(publishedConfig.rootfs.diff_ids, [baseDiffId, appDiffId]);
    assert.equal(publishedConfig.config.Labels['org.opencontainers.image.version'], 'v1.2.3');
    assert.equal(publishedConfig.config.Labels['org.opencontainers.image.revision'], 'abc123');
    assert.equal(patchCount, 3);

    const second = await publishImage(options);
    assert.equal(second.manifestDigest, summary.manifestDigest);
    assert.equal(patchCount, 3);
    assert.equal(hubState.manifestFetches, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
