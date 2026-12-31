#!/usr/bin/env node
// Cross-platform production build: forces NODE_ENV=production so React's
// automatic JSX runtime is emitted for both client and SSR bundles, even when
// a local .env sets NODE_ENV=development.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const env = { ...process.env, NODE_ENV: 'production' };
const flags = process.argv.slice(2);
const buildClient = !flags.includes('--ssr');
const buildSsr = flags.length === 0 || flags.includes('--ssr');

function run(args) {
  const result = spawnSync(process.execPath, [viteBin, ...args], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (buildClient) run(['build']);
if (buildSsr) run(['build', '--ssr', 'src/entry-server.tsx', '--outDir', 'dist/server']);
