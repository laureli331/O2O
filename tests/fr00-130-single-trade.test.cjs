'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const sdk = require('@cloudbase/node-sdk');
const { Db } = require('@cloudbase/database');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
const { controlledCapacity } = require('../tools/fr00-121-repair-control.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { entry, evidence, head, rows, window } = require('./helpers/fr00-128-worker.cjs');

const clock = () => 1;
const subject = 'synthetic-host-A';
const session = 'synthetic-session';
const sdkAction = { start: 'database.startTransaction', commit: 'database.commitTransaction' };

function fixture(t, request) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'fr00-130-host-'));
  const authority = controlledAnchor();
  const path = join(authority.directory, 'head');
  const verify = capacityGuard(entry.tradeId);
  const db = sdk.init({ env: 'synthetic', retries: 0, keepalive: false }).database();
  assert.equal(sdk.version, '3.18.7');
  let checked;
  let precharge;
  const anchor = {
    read: authority.read,
    advance(previous, hash) {
      const reservation = precharge;
      precharge = undefined;
      return authority.advance(previous, hash, reservation && { ...reservation, hash });
    },
  };
  singleTrade.createRowLedger(directory, 0, entry.tradeId, anchor, rows, window);
  authority.publish(head, evidence);

  const requests = t.mock.method(Db.reqClass.prototype, 'send', (action, params) => request(action, params, checked));
  const run = work => singleTrade.runSynthetic(directory, clock, [entry], work, anchor, rows,
    (bound, at, cutoff, occupied, previous, sending, record) => {
      const result = controlledCapacity(authority, verify, record, at, bound, clock, cutoff, occupied, previous, sending);
      if (sending) checked = record;
      else precharge = { host: subject, tradeId: entry.tradeId, window: bound, sdk: 128, status: 'pending',
        generation: record.head.generation, billingVersion: result.snapshot.version, occupiedStarts: result.occupiedStarts };
      return result;
    });

  function receive(action, params, expected) {
    return authority.acceptSend(record => {
      const { head, evidence, reservation, revoked, receipts = [] } = record;
      if (!head || !evidence || !reservation || head.stopped || revoked?.includes(subject) ||
          head.generation !== expected.head.generation || record.hash !== expected.hash ||
          reservation.hash !== record.hash || reservation.host !== subject || reservation.status !== 'pending' ||
          reservation.generation !== head.generation || reservation.tradeId !== evidence.tradeId ||
          reservation.billingVersion !== evidence.snapshot.version || evidence.snapshot.version !== expected.evidence.snapshot.version ||
          !receipts.every(item => item.action !== action)) throw new Error('synthetic acceptance denied');
      assert.deepEqual(head.window, expected.head.window);
      assert.deepEqual(reservation.window, head.window);
      assert.deepEqual(reservation.occupiedStarts, evidence.occupiedStarts);
      if (action === sdkAction.commit) assert.deepEqual(params, { transactionId: session });
      else assert.equal(action, sdkAction.start);
      return { id: `accepted-${receipts.length + 1}`, action, subject, transactionId: session,
        generation: head.generation, reservationHash: reservation.hash, billingVersion: evidence.snapshot.version };
    });
  }

  function restart() {
    const code = `
      const assert = require('node:assert/strict');
      const { singleTrade } = require(${JSON.stringify(require.resolve('../tools/fr00-99-repair-budget.cjs'))});
      const { controlledAnchor } = require(${JSON.stringify(require.resolve('./helpers/fr00-114-anchor.cjs'))});
      const { entry, rows } = require(${JSON.stringify(require.resolve('./helpers/fr00-128-worker.cjs'))});
      const [directory, authorityDirectory] = process.argv.slice(1);
      const anchor = controlledAnchor(authorityDirectory);
      (async () => {
        const state = singleTrade.readLedger(directory, anchor);
        assert.deepEqual(state.entries.map(item => item.sdk), [128]);
        assert.deepEqual(state.unknownIds, [entry.id]);
        assert.equal(state.frozen, true);
        await assert.rejects(singleTrade.runSynthetic(directory, () => 1, [entry],
          () => assert.fail('restart attempted another send'), anchor, rows,
          () => ({ cutoff: 1, checkedAt: 1 })), /unknown outcome/);
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
    execFileSync(process.execPath, ['-e', code, directory, authority.directory], { timeout: 5000 });
  }

  return { authority, db, path, receive, requests, restart, run };
}

function anchorReads(t, f) {
  const read = t.mock.method(fs, 'readFileSync');
  return () => read.mock.calls.filter(call => call.arguments[0] === f.path).length;
}

for (const fault of ['stop', 'revocation', 'unavailable record']) {
  test(`FR00-130 ${fault} takes effect before the receiver's joined read and prevents an acceptance receipt`, async t => {
    const f = fixture(t, (action, params, expected) => {
      assert.equal(action, sdkAction.start);
      assert.equal(f.authority.counts.guarded, 2);
      if (fault === 'stop') assert.equal(f.authority.stop(window, head.generation), true);
      if (fault === 'revocation') f.authority.revoke(subject);
      const held = `${f.path}.held`;
      if (fault === 'unavailable record') fs.renameSync(f.path, held);
      const before = reads();
      try {
        return f.receive(action, params, expected);
      } finally {
        assert.equal(reads() - before, 1);
        if (fault === 'unavailable record') fs.renameSync(held, f.path);
      }
    });
    const reads = anchorReads(t, f);
    const [outcome] = await f.run(async (_, send) => send('start', () => f.db.startTransaction()));
    assert.equal(outcome.status, 'rejected');
    assert.match(outcome.reason.message, fault === 'unavailable record' ? /ENOENT/ : /synthetic acceptance denied/);
    const record = f.authority.read(window);
    assert.equal(record.reservation.sdk, 128);
    assert.deepEqual(record.receipts ?? [], []);
    assert.equal(f.requests.mock.callCount(), 1);
    f.restart();
    assert.deepEqual(f.authority.read(window), record);
  });
}

test('FR00-130 a persisted commit acceptance preceding stop survives a lost response and process restart', async t => {
  const f = fixture(t, (action, params, expected) => {
    const before = reads();
    const receipt = f.receive(action, params, expected);
    assert.equal(reads() - before, 1);
    if (action === sdkAction.start) return { transactionId: session };
    assert.equal(receipt.id, 'accepted-2');
    assert.equal(f.authority.stop(window, receipt.generation), true);
    throw new Error('synthetic commit response lost');
  });
  const reads = anchorReads(t, f);
  const [outcome] = await f.run(async (_, send) => {
    const { result: tx } = await send('start', () => f.db.startTransaction());
    await send('commit', () => tx.commit());
    assert.fail('commit response should be unknown');
  });
  assert.equal(outcome.status, 'rejected');
  assert.match(outcome.reason.message, /synthetic commit response lost/);
  assert.deepEqual(f.requests.mock.calls.map(call => call.arguments[0]), [sdkAction.start, sdkAction.commit]);
  assert.equal(f.authority.counts.guarded, 3);
  const record = f.authority.read(window);
  assert.equal(record.head.stopped, true);
  assert.equal(record.head.generation, 2);
  assert.equal(record.reservation.sdk, 128);
  assert.deepEqual(record.receipts, [sdkAction.start, sdkAction.commit].map((action, index) => ({
    id: `accepted-${index + 1}`, action, subject, transactionId: session, generation: 1,
    reservationHash: record.reservation.hash, billingVersion: 1,
  })));
  f.restart();
  assert.deepEqual(f.authority.read(window), record);
});

test('FR00-130 any additional entry, receipt or resource cost shares the remaining 193-point allowance', () => {
  const base = projection();
  assert.equal(base.sdk, 288);
  assert.equal(base.pgSegments, 10);
  const conditions = 31;
  const options = { miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  for (const [extra, count, points, allowed] of [
    [0, 1616, '190.90480', true],
    [conditions, 1647, '191.21480', true],
    [conditions + 10, 1657, '191.31480', true],
    [base.sdk, 1904, '193.78480', false],
    [conditions + base.sdk, 1935, '194.09480', false],
    [conditions + 10 + base.sdk, 1945, '194.19480', false],
  ]) {
    assert.equal(base.api + allowance + extra, count);
    assert.equal((base.points + (allowance + extra) / 100).toFixed(5), points);
    assert.equal(fits({ ...options, requests: allowance + extra }), allowed);
  }
  for (const [fixed, remaining] of [[conditions, 178], [conditions + 10, 168]]) {
    const requests = allowance + fixed + remaining;
    assert.equal(fits({ ...options, requests }), true);
    assert.equal(fits({ ...options, requests: requests + 1 }), false);
  }
  for (const [cost, allowed] of [[1.68520, true], [1.68521, false]]) {
    assert.equal(fits({ ...options, requests: allowance + conditions + 10, otherPoints: cost }), allowed);
  }
  assert.equal(fits({ ...options, requests: allowance + conditions, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...options, requests: allowance + conditions, cash: 0.01 }), false);
});
