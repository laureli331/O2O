'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { syntheticAnchor } = require('./helpers/fr00-114-anchor.cjs');

test('FR00-116 retains double reads and the tenth PG segment with both API rates', () => {
  const { points, ...counts } = projection();
  assert.deepEqual(counts, { sdk: 288, beforeSend: 576, setup: 241, business: 1002, cleanup: 334,
    api: 1577, pgSegments: 10, estimate: 191 });
  assert.equal(points.toFixed(5), '190.51480');
  const base = { requests: 0, miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  assert.equal(fits(base), true);
  assert.equal(fits({ ...base, requests: 248, otherPoints: 0.0052 }), true);
  assert.equal(fits({ ...base, requests: 248, otherPoints: 0.0053 }), false);
  assert.equal(fits({ ...base, requests: 249 }), false);
  assert.equal(fits({ ...base, requests: 244, miniProgramCalls: 4 }), true);
  assert.equal(fits({ ...base, requests: 245, miniProgramCalls: 4 }), false);
  assert.equal(fits({ ...base, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...base, cash: 0.01 }), false);
  assert.equal(fits({ ...base, retries: 1 }), false);
  for (const field of Object.keys(base)) {
    assert.equal(fits({ ...base, [field]: undefined }), false);
    assert.equal(fits({ ...base, [field]: -1 }), false);
  }
});

test('FR00-116 precharges all ten slots and prevents the former 608-call fallback', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'fr00-116-'));
  const anchor = syntheticAnchor();
  const rows = { digest: 'a'.repeat(64), requestId: 'A', attempted: () => new Set() };
  singleTrade.createRowLedger(directory, 0, 'trade', anchor, rows);
  const read = (id, phase = 0) => ({ id, tradeId: 'trade', phase, kind: 'read' });
  const write = id => ({ ...read(id, 1), kind: 'mutation', original: id === 'A'
    ? { subject: 'applicant', operation: 'fee.decide', key: 'confirm' }
    : { subject: 'scheduler', operation: 'job.formCommission', key: id } });
  const run = entry => singleTrade.runSynthetic(directory, () => 1, [entry], async () => 'known', anchor, rows);
  await assert.rejects(run(write('other')), /unlisted trial request/);
  await assert.rejects(singleTrade.runSynthetic(directory, () => 1, [write('A')], () => assert.fail(), anchor), /row manifest mismatch/);
  for (let n = 0; n < 4; n++) await run(read('pre' + n));
  for (const id of ['B1', 'B2', 'B3']) await run(write(id));
  await singleTrade.runSynthetic(directory, () => 1, [write('A')], async () => 'unknown', anchor, rows);
  for (const id of ['R1', 'R2']) await run({ ...read(id, 2), original: { ...write('A').original, id: 'A' } });
  const state = singleTrade.readLedger(directory, anchor);
  assert.deepEqual(state.entries.map(item => item.sdk), [16, 16, 16, 16, 16, 16, 32, 128, 16, 16]);
  assert.equal(state.entries.reduce((total, item) => total + item.sdk, 0), projection().sdk);
  await assert.rejects(run({ ...read('R3', 2), original: { ...write('A').original, id: 'A' } }), /phase exhausted/);
  assert.throws(() => singleTrade.assertCleanup(directory, anchor, () => assert.fail(), rows), /cleanup blocked/);
});

test('FR00-116 records the local scope, remaining stop conditions and release gates in both handoffs', () => {
  const doc = name => readFileSync(join(__dirname, '../docs', name), 'utf8');
  const file = 'fr00-116-repair-single-trade-send.md';
  const detail = doc(file);
  for (const phrase of ['1577', '190.51480', '3184 次、193 点', '200.11480', '新增现金批准额 ¥0',
    '隔离试跑继续阻塞', 'FR00/SP08 未通过', 'FR01 未放行', 'A3-03 保持 HOLD', 'OPPO B 挂起', '12/31 检查点不变']) {
    assert.ok(detail.includes(phrase), phrase);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(doc(name).includes('[FR00-116](' + file + ')'));
  }
});
