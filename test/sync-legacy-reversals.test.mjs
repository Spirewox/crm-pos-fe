import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireHere = createRequire(import.meta.url);

function loadSync(outbox) {
  const dropped = [];
  const synced = [];
  const db = {
    getOutbox: async () => [...outbox],
    dropOutboxItem: async (item) => { dropped.push(item.id); outbox.splice(outbox.indexOf(item), 1); },
    markSynced: async (item, state) => {
      synced.push([item.id, state]);
      if (state === 'synced') outbox.splice(outbox.indexOf(item), 1);
    },
  };
  const file = path.resolve(here, '../lib/sync.ts');
  const loaded = new Module(file);
  loaded.require = id => (id === './db' ? db : id === './remote' ? { posBackend: {} } : requireHere(id));
  loaded._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file);
  return { flushOutbox: loaded.exports.flushOutbox, dropped, synced };
}
const item = (id, type, createdAt) => ({ id, type, refId: id, payload: {}, attempts: 0, createdAt, state: 'pending' });

test('refund and void items queued before the update are dropped without being sent', async () => {
  const outbox = [
    item('ob-refund', 'refund', '2026-12-01T09:00:00Z'),
    item('ob-sale', 'sale', '2026-12-01T09:01:00Z'),
    item('ob-void', 'void', '2026-12-01T09:02:00Z'),
  ];
  const { flushOutbox, dropped, synced } = loadSync(outbox);
  const pushed = [];
  const result = await flushOutbox({ reachable: async () => true, push: async (next) => { pushed.push(next.id); } });
  assert.deepEqual(pushed, ['ob-sale']);
  assert.deepEqual(dropped, ['ob-refund', 'ob-void']);
  assert.deepEqual(synced, [['ob-sale', 'synced']]);
  assert.deepEqual(result, { pushed: 1, failed: 0, dropped: 2, remaining: 0 });
});
