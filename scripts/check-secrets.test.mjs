import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scannerPath = path.join(projectRoot, 'scripts', 'check-secrets.mjs');

function runScanner(files, { ignored = [], untracked = [] } = {}) {
  const repository = mkdtempSync(path.join(projectRoot, '.secret-scan-test-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: repository });
    for (const [file, contents] of Object.entries(files)) {
      const target = path.join(repository, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    if (ignored.length > 0) {
      writeFileSync(path.join(repository, '.gitignore'), `${ignored.join('\n')}\n`);
      execFileSync('git', ['add', '.gitignore'], { cwd: repository });
    }

    const trackedFiles = Object.keys(files).filter((file) => !ignored.includes(file) && !untracked.includes(file));
    if (trackedFiles.length > 0) {
      execFileSync('git', ['add', '--', ...trackedFiles], { cwd: repository });
    }
    return spawnSync(process.execPath, [scannerPath], { cwd: repository, encoding: 'utf8' });
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}

test('secret scanner detects credentials in untracked source without printing their values', () => {
  const secret = ['sk', 'live', 'A'.repeat(16)].join('_');
  const result = runScanner({ 'src/new-file.ts': `const credential = '${secret}';` });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/new-file\.ts: matched/);
  assert.equal(result.stderr.includes(secret), false);
});

test('secret scanner checks tracked JSON credentials', () => {
  const apiKey = ['AIza', 'A'.repeat(25)].join('');
  const result = runScanner({ 'credentials.json': JSON.stringify({ apiKey }) });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /credentials\.json: matched/);
  assert.equal(result.stderr.includes(apiKey), false);
});

test('secret scanner checks untracked JSON credentials', () => {
  const apiKey = `AKIA${'A'.repeat(16)}`;
  const result = runScanner({ 'new-credentials.json': JSON.stringify({ accessKeyId: apiKey }) }, {
    untracked: ['new-credentials.json'],
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /new-credentials\.json: matched/);
  assert.equal(result.stderr.includes(apiKey), false);
});

test('secret scanner rejects environment files present in the worktree', () => {
  const result = runScanner({ '.env.production': 'SERVICE_PASSWORD=synthetic-value' });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.env\.production: environment file is present/);
  assert.equal(result.stderr.includes('synthetic-value'), false);
});

test('secret scanner skips ignored files and permits the public Firebase client configuration', () => {
  const apiKey = ['AIza', 'A'.repeat(25)].join('');
  const result = runScanner({
    'firebase-applet-config.json': JSON.stringify({ apiKey }),
    'private/ignored.ts': `const credential = '${['sk', 'live', 'A'.repeat(16)].join('_')}';`,
  }, { ignored: ['private/ignored.ts'] });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Secret scan passed/);
  assert.equal(result.stdout.includes('private/ignored.ts'), false);
});

test('secret scanner passes safe examples and source files', () => {
  const result = runScanner({
    '.env.example': 'APP_URL=http://localhost:3000\n',
    'src/safe-config.ts': "export const appName = 'Tessera';\n",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Secret scan passed/);
});