import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { isStaticAssetPath, missingStaticAssetMiddleware } from './staticAssets.ts';

test('isStaticAssetPath classifies hashed chunks and public files as assets', () => {
  const assets = [
    '/assets/AuthPages-CiQMRYAb.js',
    '/assets/index-DxS-AQRC.js?v=1',
    '/assets/chunk',
    '/assets',
    '/favicon.ico',
    '/sitemap.xml',
    '/src/assets/images/hero.webp',
    '/nested/file.css',
  ];
  for (const pathname of assets) {
    assert.equal(isStaticAssetPath(pathname), true, pathname);
  }

  const routes = [
    '/',
    '/auth/sign-in',
    '/app',
    '/for-investors',
    '/security/whitepaper',
    '/api/health',
    '/api',
    '/assets-something',
  ];
  for (const pathname of routes) {
    assert.equal(isStaticAssetPath(pathname), false, pathname);
  }
});

test('missing assets return 404 instead of the SPA HTML shell', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-static-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'assets', 'present-abc12345.js'), 'export const ok = true;');
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body>shell</body></html>');

  const app = express();
  app.use(express.static(dir, { index: false }));
  app.use(missingStaticAssetMiddleware());
  app.get('*', (_req, res) => {
    res.status(200).type('html').send('<!doctype html><html><body>shell</body></html>');
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const missing = await fetch(`${base}/assets/AuthPages-CiQMRYAb.js`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type') || '', /^text\/plain/);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    assert.equal(await missing.text(), 'Not found');

    const missingPublicFile = await fetch(`${base}/og-image.png`);
    assert.equal(missingPublicFile.status, 404);

    const present = await fetch(`${base}/assets/present-abc12345.js`);
    assert.equal(present.status, 200);
    assert.match(present.headers.get('content-type') || '', /javascript/);

    const spaRoute = await fetch(`${base}/auth/sign-in`);
    assert.equal(spaRoute.status, 200);
    assert.match(spaRoute.headers.get('content-type') || '', /text\/html/);
    assert.match(await spaRoute.text(), /shell/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
