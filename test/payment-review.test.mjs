import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lib/payment-review.ts');
const loaded = new Module(file);
loaded._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText, file);
const { moniepointLockRemaining, formatCountdown, reviewSubmissionReady, fitWithin, submissionKey, MONIEPOINT_LOCK_MS } = loaded.exports;

const now = Date.parse('2026-12-16T10:00:00.000Z');
const ago = ms => new Date(now - ms).toISOString();

test('Moniepoint lock holds for five minutes while a request is queued, pending or unknown', () => {
  for (const status of ['queued', 'pending', 'unknown']) {
    assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status, createdAt: ago(48_000) }], now), MONIEPOINT_LOCK_MS - 48_000);
  }
  assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status: 'pending', createdAt: ago(MONIEPOINT_LOCK_MS) }], now), 0);
  assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status: 'pending', createdAt: ago(6 * 60_000) }], now), 0);
});

test('Moniepoint lock lifts once the attempt fails or is paid, and ignores other providers and missing times', () => {
  for (const status of ['failed', 'paid', 'review']) {
    assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status, createdAt: ago(1000) }], now), 0);
  }
  assert.equal(moniepointLockRemaining([{ provider: 'squad', status: 'pending', createdAt: ago(1000) }], now), 0);
  assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status: 'pending' }], now), 0);
  assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status: 'pending', createdAt: 'not a date' }], now), 0);
});

test('Moniepoint lock uses the newest open attempt and never exceeds five minutes when the till clock is behind', () => {
  const attempts = [
    { provider: 'moniepoint', status: 'pending', createdAt: ago(4 * 60_000) },
    { provider: 'moniepoint', status: 'queued', createdAt: ago(60_000) },
  ];
  assert.equal(moniepointLockRemaining(attempts, now), 4 * 60_000);
  assert.equal(moniepointLockRemaining([{ provider: 'moniepoint', status: 'pending', createdAt: new Date(now + 60_000).toISOString() }], now), MONIEPOINT_LOCK_MS);
});

test('countdown shows minutes and seconds, rounding up', () => {
  assert.equal(formatCountdown(252_000), '4:12');
  assert.equal(formatCountdown(300_000), '5:00');
  assert.equal(formatCountdown(400), '0:01');
  assert.equal(formatCountdown(0), '0:00');
  assert.equal(formatCountdown(-5), '0:00');
});

test('a review submission needs a review method and a reference or a photo', () => {
  assert.equal(reviewSubmissionReady({ method: 'Transfer', reference: 'TRF-1', hasPhoto: false }), true);
  assert.equal(reviewSubmissionReady({ method: 'Card', reference: '', hasPhoto: true }), true);
  assert.equal(reviewSubmissionReady({ method: 'Other', reference: '   ', hasPhoto: false }), false);
  assert.equal(reviewSubmissionReady({ method: 'Cash', reference: 'x', hasPhoto: true }), false);
  assert.equal(reviewSubmissionReady({ method: '', reference: 'x', hasPhoto: true }), false);
});

test('photos shrink to 1600 px on the longest side and are never enlarged', () => {
  assert.deepEqual(fitWithin(4000, 3000, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(fitWithin(3000, 4000, 1600), { width: 1200, height: 1600 });
  assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 });
});

test('a retried submission keeps its clientSubmissionId until a submission lands', () => {
  let next = 0;
  const newId = () => `id-${++next}`;
  const first = submissionKey(null, 0, newId);
  assert.equal(first.id, 'id-1');
  assert.equal(submissionKey(first, 0, newId), first);
  const after = submissionKey(first, 1, newId);
  assert.equal(after.id, 'id-2');
});
