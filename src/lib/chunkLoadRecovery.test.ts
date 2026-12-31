import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_GUARD_KEY,
  isChunkLoadError,
  recoverFromChunkLoadError,
} from './chunkLoadRecovery.ts';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

test('isChunkLoadError recognises Vite and browser dynamic-import failures', () => {
  assert.equal(
    isChunkLoadError(
      new Error('Failed to fetch dynamically imported module: https://tessera.aiazimara.com/assets/AuthPages-CiQMRYAb.js'),
    ),
    true,
  );
  assert.equal(isChunkLoadError(new Error('error loading dynamically imported module')), true);
  assert.equal(isChunkLoadError(new Error('Importing a module script failed.')), true);
  assert.equal(isChunkLoadError(new Error('Unable to preload CSS for /assets/x.css')), true);
  assert.equal(isChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 12 failed.' }), true);
  assert.equal(isChunkLoadError(new Error('Network request failed')), false);
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError(undefined), false);
});

test('recoverFromChunkLoadError reloads once and then respects the cooldown', () => {
  const storage = memoryStorage();
  let reloads = 0;
  const reload = () => {
    reloads += 1;
  };

  assert.equal(recoverFromChunkLoadError({ storage, now: () => 1_000, reload }), true);
  assert.equal(reloads, 1);
  assert.equal(storage.getItem(CHUNK_RELOAD_GUARD_KEY), '1000');

  assert.equal(
    recoverFromChunkLoadError({ storage, now: () => 1_000 + CHUNK_RELOAD_COOLDOWN_MS - 1, reload }),
    false,
  );
  assert.equal(reloads, 1);

  assert.equal(
    recoverFromChunkLoadError({ storage, now: () => 1_000 + CHUNK_RELOAD_COOLDOWN_MS, reload }),
    true,
  );
  assert.equal(reloads, 2);
});

test('recoverFromChunkLoadError refuses to reload without usable session storage', () => {
  let reloads = 0;
  const reload = () => {
    reloads += 1;
  };
  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
  };
  const readOnly = {
    getItem() {
      return null;
    },
    setItem() {
      throw new Error('quota exceeded');
    },
  };

  assert.equal(recoverFromChunkLoadError({ storage: throwing, reload }), false);
  assert.equal(recoverFromChunkLoadError({ storage: readOnly, reload }), false);
  assert.equal(recoverFromChunkLoadError({ storage: null, reload }), false);
  assert.equal(reloads, 0);
});
