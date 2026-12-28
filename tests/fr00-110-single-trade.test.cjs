'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { model, singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const plan = model(true);

// Synthetic capacity only. All balances use hundredths of a point.
function requireFunds({ balance, pending, background, overlap, reserve, cash, approved }) {
  for (const amount of [balance, pending, background, overlap, reserve, cash, approved]) {
    assert.ok(Number.isSafeInteger(amount) && amount >= 0, 'missing or invalid bound');
  }
  assert.equal(cash, 0, 'cash');
  assert.ok(overlap <= Math.min(background, plan.buckets), 'overlap');
  const required = plan.estimate * 100 + pending + reserve + (background - overlap) * 1425;
  assert.ok(Number.isSafeInteger(required) && required <= approved && required <= balance, 'points');
  return required;
}

test('FR00-110 rejects unknown billing bounds and deducts only proven overlapping PG intervals', () => {
  const input = { balance: 866838, pending: 0, background: 577, overlap: 0, reserve: 0, cash: 0, approved: 866838 };
  assert.equal(48 * 12 * 1425, 820800);
  assert.equal(requireFunds(input), 841525);
  assert.equal(requireFunds({ ...input, overlap: 9 }), 828700);
  assert.throws(() => requireFunds({ ...input, overlap: 10 }), /overlap/);
  for (const key of Object.keys(input)) assert.throws(() => requireFunds({ ...input, [key]: undefined }), /missing/);
  assert.throws(() => requireFunds({ ...input, cash: 1 }), /cash/);
  assert.throws(() => requireFunds({ ...input, approved: 0 }), /points/);
  assert.equal(requireFunds({ ...input, reserve: 25313 }), input.balance);
  assert.throws(() => requireFunds({ ...input, pending: 1, reserve: 25313 }), /points/);
});

function makeSender(limits, duration) {
  const remaining = { ...limits };
  let last = 0;
  let stopped = false;
  return (action, time, stub) => {
    assert.ok(!stopped, 'frozen');
    stopped = true;
    assert.ok(Number.isSafeInteger(time) && time >= last && time < duration, 'time');
    assert.ok(Object.hasOwn(remaining, action) && remaining[action] > 0, 'capacity');
    last = time;
    remaining[action]--;
    stub();
    stopped = false;
  };
}

test('FR00-110 synthetic setup and cleanup reserve each attempt and stop on limits or unknown outcomes', () => {
  for (const [limits, duration, count] of [[plan.setup, 600000, 243], [plan.cleanup, 900000, 2323]]) {
    let sent = 0;
    const stub = () => sent++;
    const send = makeSender(limits, duration);
    for (const [action, limit] of Object.entries(limits)) {
      for (let i = 0; i < limit; i++) send(action, sent * 387, stub);
    }
    assert.equal(sent, count);
    assert.throws(() => send('management', sent * 387, stub), /capacity/);
    assert.throws(() => makeSender(limits, duration)('management', duration, stub), /time/);
    const failed = makeSender(limits, duration);
    assert.throws(() => failed('management', 0, () => { throw new Error('unknown'); }), /unknown/);
    assert.throws(() => failed('management', 1, stub), /frozen/);
    assert.equal(sent, count);
  }
  assert.equal(2323 * 387, 899001);
  assert.equal(2323 * 388, 901324);
  assert.equal(plan.fixtureRows, 32);
});

test('FR00-110 single trade cannot admit three concurrent requests or start during an unfinished pair', async () => {
  const directory = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'fr110-'));
  singleTrade.createLedger(directory, 0, 'trade');
  const batch = ['A', 'B1', 'B2'].map(id => ({ id, tradeId: 'trade', phase: 1, kind: 'mutation',
    original: { subject: id, operation: 'test', key: id } }));
  let calls = 0;
  const run = entries => singleTrade.runSynthetic(directory, () => 1, entries, async () => {
    calls++;
    return 'known';
  });
  await assert.rejects(run(batch), /invalid batch/);
  const pending = run(batch.slice(0, 2));
  await assert.rejects(run(batch.slice(2)), /unresolved reservation/);
  await pending;
  assert.equal(calls, 2);
});

test('FR00-110 sensitivity only: 60 fixture rows exceed the unchanged 32-row capacity', () => {
  const rows = 60 + plan.sdk;
  const pages = plan.resources.collections * (Math.ceil(rows / 100) + 1);
  const setup = plan.setup.management + 60 * 2;
  const cleanup = plan.cleanup.management + pages + rows * 3;
  const total = setup + cleanup + plan.entries + plan.sdk;
  assert.deepEqual([rows, pages, setup, cleanup, total], [668, 224, 299, 2407, 3324]);
  const points = Object.values(plan.points).reduce((sum, value) => sum + value, 0) + (total - plan.api) / 100;
  assert.equal(points.toFixed(5), '193.73480');
  assert.equal(Math.ceil(points), 194);
  assert.equal(plan.fixtureRows, 32);
});

test('FR00-110 links the blocked handoff and retains approval boundaries', () => {
  const read = file => readFileSync(join(__dirname, '../docs', file), 'utf8');
  const file = 'fr00-110-repair-single-trade-preflight.md';
  const detail = read(file);
  for (const item of ['60 条', '32 行次', '8222.25', '253.13', '实际吞吐未证', '新增现金批准额 ¥0',
    'FR00/SP08 未通过', 'FR01 未放行', 'OPPO B 挂起', 'A3-03 保持 HOLD', '12/31']) {
    assert.ok(detail.includes(item), item);
  }
  for (const name of ['fr00-dispatch-handoff.md', 'first-release-plan-20261123.md']) {
    assert.ok(read(name).includes('(' + file + ')'));
  }
});
