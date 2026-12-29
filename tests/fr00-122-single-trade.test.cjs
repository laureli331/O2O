'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
const { controlledCapacity, stopAllowance } = require('../tools/fr00-121-repair-control.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');

const window = { batchId: 'batch', environmentId: 'env', instanceId: 'pg', buildDigest: 'b'.repeat(64),
  from: 0, through: 2_700_000, segmentOrigin: 0 };
const clock = () => 1;
const snapshot = { source: 'source', version: 1, cutoff: 1, balance: 30_000_000, pending: 1_000_000,
  adjustment: 0, proof: 'proof', generation: 1 };
const head = { window, snapshot, occupiedStarts: [], generation: 1, stopped: false };
const charges = { requests: 0, miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
const evidence = { tradeId: 'trade', window, snapshot, cutoff: 1, reconciledThrough: 1, validUntil: 10_000,
  segmentOrigin: 0, occupiedStarts: [0], businessThrough: 10_001, cleanupFrom: 10_001, cleanupThrough: 20_001,
  additionalWindows: [], tailThrough: 21_001, charges,
  references: { identity: 'i', rowPermissions: 'r', sharedReservation: 's', independentDigest: 'd',
    billingWindows: 'b', pendingUsage: 'p', extraCosts: 'e' } };
const rows = { digest: 'a'.repeat(64), requestId: 'A', attempted: () => new Set() };
const read = (id, phase = 0) => ({ id, tradeId: 'trade', phase, kind: 'read' });
const write = id => ({ ...read(id, 1), kind: 'mutation', original: id === 'A'
  ? { subject: 'applicant', operation: 'fee.decide', key: 'confirm' }
  : { subject: 'scheduler', operation: 'job.formCommission', key: id } });

function fixture(clock = () => 1, launch) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'fr00-122-'));
  const anchor = controlledAnchor();
  singleTrade.createRowLedger(directory, 0, 'trade', anchor, rows, window);
  anchor.publish(head, evidence);
  const verify = capacityGuard('trade');
  let ledger = { directory, anchor, control: anchor };
  const ready = launch && Promise.resolve(launch(ledger)).then(bound => { ledger = bound; });
  const run = (entry, work) => {
    const invoke = () => singleTrade.runSynthetic(directory, clock, [entry], work, ledger.anchor, rows,
      (bound, at, cutoff, occupied, previous, sending, authority) =>
        controlledCapacity(ledger.control, verify, authority, at, bound, clock, cutoff, occupied, previous, sending));
    return ledger.entry ? ledger.entry.run(invoke) : invoke();
  };
  return { directory, anchor, run, ready };
}

async function fullRun(t, launch) {
  const { directory, anchor, run, ready } = fixture(undefined, launch);
  await ready;
  const reads = t.mock.method(fs, 'readFileSync');
  const count = path => reads.mock.calls.filter(call => call.arguments[0] === path).length;
  let sent = 0;
  const send = async (entry, slots) => {
    const [outcome] = await run(entry, async (_, permit) => {
      for (let i = 0; i < slots; i++) {
        const action = i === 0 ? 'start' : i === slots - 1 ? 'rollback' : 'read';
        const result = await permit(action, async () => ++sent);
        assert.equal(result.remaining, slots - 1 - i);
      }
      return entry.id === 'A' ? 'unknown' : 'known';
    });
    assert.equal(outcome.value, entry.id === 'A' ? 'unknown' : 'known');
  };
  for (let i = 0; i < 4; i++) await send(read('P' + i), 16);
  for (const [id, slots] of [['B1', 16], ['B2', 16], ['B3', 32], ['A', 128]]) await send(write(id), slots);
  for (const id of ['R1', 'R2']) await send({ ...read(id, 2), original: { ...write('A').original, id: 'A' } }, 16);
  assert.equal(sent, projection().sdk);
  assert.deepEqual(anchor.counts, { reads: 318, guarded: 298, writes: 21, stops: 0, comparisons: 20 });
  assert.equal(count(join(directory, 'trial.jsonl')), 318);
  assert.equal(count(join(anchor.directory, 'head')), 318 + 20);
  const state = singleTrade.readLedger(directory, anchor);
  assert.equal(state.entries.length, 10);
  assert.equal(state.entries.reduce((sum, entry) => sum + entry.sdk, 0), 288);
  assert.equal(state.frozen, true);
  if (launch) {
    await assert.rejects(run(read('P5'), () => assert.fail()), /ENTRY/);
    assert.equal(count(join(directory, 'trial.jsonl')), 319);
    assert.equal(count(join(anchor.directory, 'head')), 339);
  }
}

test('FR00-122 counts physical file reads at all ten reservations and 288 SDK attempts', t => fullRun(t));
test('FR00-123 retains all 288 attempts and rejects the eleventh batch before either read', t => {
  const { supervisor } = require('../tools/fr00-123-repair-entry.cjs');
  return fullRun(t, supervisor(fs.mkdtempSync(join(tmpdir(), 'fr00-123-entry-'))));
});

test('FR00-124 a single authorized launch retains all 288 attempts and the ten-batch cap', t => {
  const { launch } = require('./helpers/fr00-124-launch.cjs');
  return fullRun(t, ledger => launch(ledger, { window, tradeId: 'trade', digest: rows.digest, validUntil: 10_000 }, clock));
});

test('FR00-122 rejects a missing or mismatched authority on the first read without a fallback', async () => {
  for (const [alter, error] of [
    [record => record.hash, /anchor mismatch/],
    [record => ({ ...record, hash: 'stale' }), /anchor mismatch/],
    [record => ({ ...record, head: undefined }), /CONTROL/],
    [record => ({ ...record, evidence: undefined }), /CAPACITY_EVIDENCE/],
    [record => ({ ...record, evidence: { ...evidence, validUntil: 1 } }), /CAPACITY_EVIDENCE/],
    [record => ({ ...record, head: { ...head, window: { ...window, batchId: 'other' } } }), /CONTROL/],
    [record => ({ ...record, evidence: { ...evidence, snapshot: { ...snapshot, balance: 29_000_000 } } }), /SNAPSHOT/],
  ]) {
    const { anchor, run } = fixture();
    const load = anchor.read;
    anchor.read = bound => alter(load(bound));
    await assert.rejects(run(read('P1'), () => assert.fail()), error);
    assert.deepEqual(anchor.counts, { reads: 1, guarded: 1, writes: 1, stops: 0, comparisons: 0 });
  }
});

test('FR00-122 refuses an SDK attempt if reading the authority consumes the validity interval', async () => {
  let now = 1;
  const { anchor, run, directory } = fixture(() => now);
  const readRecord = anchor.read;
  anchor.read = bound => {
    const response = readRecord(bound);
    if (bound && anchor.counts.guarded === 2) now = evidence.validUntil;
    return response;
  };
  const [outcome] = await run(read('P1'), async (_, send) => {
    await send('start', () => assert.fail('expired SDK attempt'));
  });
  assert.match(outcome.reason.message, /CAPACITY_EVIDENCE/);
  assert.equal(anchor.counts.guarded, 2);
  assert.equal(anchor.counts.stops, 1);
  assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
});

test('FR00-122 counts attempted stops and additional denied reads against the original hard stop', () => {
  const base = projection();
  for (const [requests, points] of [[0, '190.51480'], [1, '190.52480'], [3, '190.54480'],
    [9, '190.60480'], [32, '190.83480'], [248, '192.99480'], [249, '193.00480']]) {
    assert.equal((base.points + requests / 100).toFixed(5), points);
    assert.equal(fits({ ...charges, requests }), requests <= 248);
  }
});

test('FR00-122 retains all nine incident requests before admission and each SDK send', async () => {
  assert.equal(stopAllowance, 9);
  const { anchor, run, directory } = fixture();
  const publish = requests => anchor.publish(head, { ...evidence, charges: { ...charges, requests } });
  publish(239);
  let sent = 0;
  const [outcome] = await run(read('P1'), async (_, send) => {
    await send('read', async () => ++sent);
    publish(240);
    await send('read', async () => ++sent);
  });
  assert.match(outcome.reason.message, /EXTRA_COST/);
  assert.equal(sent, 1);
  assert.equal(anchor.counts.stops, 1);
  assert.equal(singleTrade.readLedger(directory, anchor).frozen, true);
  assert.throws(() => publish(239), /stopped authority/);
  const blocked = fixture();
  blocked.anchor.publish(head, { ...evidence, charges: { ...charges, requests: 240 } });
  await assert.rejects(blocked.run(read('P1'), () => assert.fail()), /EXTRA_COST/);
  assert.equal(blocked.anchor.counts.stops, 1);
  assert.equal(singleTrade.readLedger(blocked.directory, blocked.anchor).entries.length, 0);
});

test('FR00-122 refuses an explicit eleventh PG segment even with a valid ten-segment window', async () => {
  const { anchor, run } = fixture();
  anchor.publish(head, { ...evidence, charges: { ...charges, extraPgSegments: 1 } });
  await assert.rejects(run(read('P1'), () => assert.fail()), /EXTRA_COST/);
  assert.equal(anchor.counts.stops, 1);
});
