'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { capacity, fits } = require('../tools/fr00-115-repair-budget.cjs');
const { requireCapacity } = require('../tools/fr00-114-repair-budget.cjs');
const { rowGuard } = require('./helpers/fr00-115-rows.cjs');

const manifest = { requestId: 'A', tradeId: 'T', feeId: 'new', applicantId: 'applicant', publisherId: 'owner',
  operationKey: 'key', decisionDigest: 'a'.repeat(64) };
const names = { outbox: 'outbox', idempotency: 'receipts', controls: 'controls', trades: 'trades', settlements: 'settlements',
  fees: 'fees', decisionFacts: 'facts', stages: 'stages', proposalFacts: 'proposals', order: 'order', stageId: 'stage', baseFeeId: 'old' };
const fixtures = ['trades/T', 'settlements/T', 'controls/applicant', 'controls/owner', 'fees/old', 'fees/new',
  'facts/new', 'stages/stage', 'proposals/T', 'order/T', ...Array.from({ length: 10 }, (_, i) => 'fixture/' + i)];
const config = { manifest, fixtures, names, mapping: { admissions: 'admissions', commissions: 'commissions' },
  receiptId: 'receipt', sha256: input => createHash('sha256').update(input).digest('hex') };
const a = { tradeId: 'T', id: 'A', kind: 'mutation' };
const insert = { action: 'database.insertDocument', collectionName: 'admissions', data: ['{"_id":"receipt"}'] };
const update = { action: 'database.modifyDocument', collectionName: 'trades', query: '{"_id":"T"}', upsert: false };

test('FR00-115 rejects missing scope, non-singleton, foreign keys, upsert, unexpected actions and read writes before dispatch', async t => {
  assert.throws(() => rowGuard({}));
  assert.throws(() => rowGuard({ ...config, fixtures: fixtures.slice(1) }));
  assert.throws(() => rowGuard({ ...config, manifest: { ...manifest, decisionDigest: undefined } }), /decision digest/);
  assert.notEqual(rowGuard(config).digest, rowGuard({ ...config, manifest: { ...manifest, decisionDigest: 'b'.repeat(64) } }).digest);
  assert.throws(() => rowGuard({ ...config, manifest: { ...manifest, publisherId: 'applicant' } }));
  const send = t.mock.fn();
  for (const [entry, params] of [
    [undefined, insert], [{ ...a, tradeId: 'other' }, insert], [{ ...a, id: 'replay' }, insert],
    [a, { ...insert, data: [] }], [a, { ...insert, data: [...insert.data, ...insert.data] }],
    [a, { ...insert, data: ['{"_id":"other"}'] }], [a, { ...insert, collectionName: 'other' }],
    [a, { ...insert, data: ['{}'] }], [a, { ...insert, action: 'database.setDocument' }],
    [a, { ...update, upsert: true }], [a, { ...update, upsert: undefined }],
    [a, { ...update, query: '{"_id":"other"}' }], [a, { ...update, query: '{"_id":"T","other":1}' }],
    [{ ...a, id: 'B1' }, insert], [{ ...a, id: 'B2' }, update], [{ ...a, id: 'B3' }, insert],
    [{ ...a, kind: 'read', id: 'R' }, insert], [{ ...a, kind: 'read', id: 'R' }, update],
  ]) {
    const { dispatch } = rowGuard(config);
    await assert.rejects(dispatch(entry, params, send));
    await assert.rejects(dispatch(a, insert, send), /stopped/);
  }
  assert.equal(send.mock.callCount(), 0);
});

test('FR00-115 debits a key before transport and rejects duplicate attempts even after a lost acknowledgement', async t => {
  for (const lost of [false, true]) {
    const guard = rowGuard(config);
    const send = t.mock.fn(async () => {
      assert.deepEqual([...guard.attempted()], ['admissions/receipt']);
      if (lost) throw new Error('lost acknowledgement');
    });
    const first = guard.dispatch(a, insert, send);
    if (lost) await assert.rejects(first, /lost acknowledgement/);
    else await first;
    await assert.rejects(guard.dispatch(a, insert, send), /insert denied/);
    assert.equal(send.mock.callCount(), 1);
    assert.throws(() => guard.assertCleanupKeys([...guard.approved()]), /incomplete/);
  }
});

test('FR00-115 verifies all 25 approved keys and rejects missing, substituted or repeated rows', async t => {
  const guards = Array.from({ length: 4 }, () => rowGuard(config));
  const send = t.mock.fn();
  const approved = [...guards[0].approved()];
  const recipients = [manifest.applicantId, manifest.publisherId];
  for (const target of approved.slice(20)) {
    const [collectionName, id] = target.split('/');
    const entry = collectionName === 'commissions' ? { ...a, id: 'B3' } : a;
    const row = { _id: id };
    if (collectionName === 'outbox') {
      const recipientId = recipients.shift();
      const eventKey = 'sel_repair-fee_' + config.sha256(JSON.stringify(['repair-fee', 1, 'T', 'receipt', 'fee-approved', recipientId]));
      Object.assign(row, manifest, { recipientId, eventKey, receiptId: 'receipt', result: 'fee-approved' });
    }
    for (const guard of guards) await guard.dispatch(entry, { ...insert, collectionName, data: [JSON.stringify(row)] }, send);
  }
  const [guard, missing, substituted, repeated] = guards;
  assert.equal(send.mock.callCount(), 20);
  guard.assertCleanupKeys(approved);
  assert.throws(() => missing.assertCleanupKeys(approved.slice(1)), /count/);
  assert.throws(() => substituted.assertCleanupKeys([...approved.slice(1), 'other/key']), /key/);
  assert.throws(() => repeated.assertCleanupKeys([...approved.slice(1), approved[1]]), /key/);
  for (const rejected of [missing, substituted, repeated]) assert.throws(() => rejected.assertCleanupKeys(approved), /incomplete/);
  await assert.rejects(guard.dispatch(a, { ...insert, data: ['{"_id":"sixth"}'] }, send), /denied/);
  assert.equal(send.mock.callCount(), 20);
});

test('FR00-115 preserves the old hard stop and charges every guard, control resource and offline review', () => {
  assert.throws(requireCapacity, /exceeds/);
  const maximum = capacity();
  assert.deepEqual(maximum.setup, { management: 179, fixture: 42, controls: 18, create: 2 });
  assert.deepEqual(maximum.cleanup, { management: 179, pages: 56, ownership: 25, deletion: 25, verify: 25, controls: 18, gate: 6 });
  assert.equal(maximum.counts.beforeSend, 1216);
  assert.equal(maximum.counts.beforeEntry, 20);
  for (const [scenario, business, api, points] of [
    [capacity(8, false), 1938, 2513, '185.62480'], [capacity(10, false), 1954, 2529, '185.78480'],
    [maximum, 1962, 2537, '185.86480'],
  ]) {
    assert.deepEqual([scenario.rows, scenario.business, scenario.api, scenario.points.toFixed(5), scenario.estimate],
      [25, business, api, points, 186]);
  }
  assert.throws(() => capacity(9));
  const extra = { requests: 647, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  assert.equal(fits(extra), true);
  assert.equal(fits({ ...extra, requests: 648 }), false);
  assert.equal(fits({ ...extra, otherPoints: 0.6652 }), true);
  assert.equal(fits({ ...extra, otherPoints: 0.6653 }), false);
  assert.equal(fits({ ...extra, requests: 0, extraPgSegments: 1 }), false);
  for (const field of Object.keys(extra)) {
    assert.equal(fits({ ...extra, [field]: undefined }), false);
    assert.equal(fits({ ...extra, [field]: -1 }), false);
  }
  assert.equal(fits({ ...extra, retries: 1 }), false);
  assert.equal(fits({ ...extra, cash: 1 }), false);
});

test('FR00-115 preserves the release gates and conditional budget in both handoffs', () => {
  const doc = name => readFileSync(join(__dirname, '../docs', name), 'utf8');
  const file = 'fr00-115-repair-single-trade-rows.md';
  const detail = doc(file);
  for (const phrase of ['2537', '185.86480', '3184 次、193 点', '200.11480', '新增现金批准额 ¥0',
    '隔离试跑继续阻塞', 'FR00/SP08 未通过', 'FR01 未放行', 'A3-03 保持 HOLD', 'OPPO B 挂起', '12/31 检查点不变']) {
    assert.ok(detail.includes(phrase), phrase);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(doc(name).includes('[FR00-115](' + file + ')'));
  }
});
