'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const sdk = require('@cloudbase/node-sdk');
const { Db } = require('@cloudbase/database');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
const { controlledCapacity } = require('../tools/fr00-121-repair-control.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { entry, evidence, head, rows, window } = require('./helpers/fr00-128-worker.cjs');

function noNetworkSdk(t, send) {
  assert.equal(sdk.version, '3.18.7');
  assert.equal(require('@cloudbase/database/package.json').version, '1.4.3');
  const db = sdk.init({ env: 'synthetic', retries: 0, keepalive: false }).database();
  const requester = t.mock.method(Db.reqClass.prototype, 'send', send);
  return { db, requester };
}

test('FR00-129 the locked SDK serializes WHERE updates and document transactions differently', async t => {
  let updated = 1;
  const { db, requester } = noNetworkSdk(t, async action => {
    switch (action) {
      case 'database.startTransaction': return { transactionId: 'synthetic-session' };
      case 'database.modifyDocument': return { data: { updated }, requestId: 'synthetic-modify' };
      case 'database.commitTransaction': return { requestId: 'synthetic-commit' };
      default: assert.fail(action);
    }
  });
  const filter = { _id: 'batch', generation: 'g1', consumed: false, stopped: false };
  const tx = await db.startTransaction();
  assert.deepEqual(await tx.collection('reservations').where(filter).update({ consumed: true }),
    { updated: 1, requestId: 'synthetic-modify', upsertId: undefined });
  updated = 0;
  assert.equal((await db.collection('reservations').options({ multiple: false })
    .where(filter).update({ consumed: true })).updated, 0);
  updated = 1;
  assert.equal((await tx.collection('reservations').doc('batch').update({ consumed: true })).updated, 1);
  assert.deepEqual(await tx.commit(), { requestId: 'synthetic-commit' });

  const calls = requester.mock.calls.map(call => call.arguments);
  assert.deepEqual(calls.map(([action]) => action), ['database.startTransaction', 'database.modifyDocument',
    'database.modifyDocument', 'database.modifyDocument', 'database.commitTransaction']);
  for (const [, params] of calls.slice(1, 3)) {
    assert.deepEqual(JSON.parse(params.query), filter);
    assert.equal(params.queryType, 'WHERE');
    assert.equal(params.upsert, false);
    assert.equal(Object.hasOwn(params, 'transactionId'), false);
  }
  assert.equal(calls[1][1].multi, true);
  assert.equal(calls[2][1].multi, false);
  assert.deepEqual(JSON.parse(calls[3][1].query), { _id: 'batch' });
  assert.equal(calls[3][1].transactionId, 'synthetic-session');
  assert.equal(calls[3][1].queryType, 'DOC');
  assert.deepEqual(calls[4][1], { transactionId: 'synthetic-session' });
});

function fixture() {
  const directory = fs.mkdtempSync(join(tmpdir(), 'fr00-129-'));
  const anchor = controlledAnchor();
  const clock = () => 1;
  const verify = capacityGuard(entry.tradeId);
  let checkedGeneration;
  singleTrade.createRowLedger(directory, 0, entry.tradeId, anchor, rows, window);
  anchor.publish(head, evidence);
  return {
    anchor,
    checkedGeneration: () => checkedGeneration,
    state: () => singleTrade.readLedger(directory, anchor),
    run: work => singleTrade.runSynthetic(directory, clock, [entry], work, anchor, rows,
      (bound, at, cutoff, occupied, previous, sending, authority) => {
        const check = controlledCapacity(anchor, verify, authority, at, bound, clock, cutoff, occupied, previous, sending);
        if (sending) checkedGeneration = authority.head.generation;
        return check;
      }),
  };
}

// Test-only authoritative receiver. Its state transitions and acceptance execute in one synchronous
// event loop. No caller-side reread or asynchronous handoff intervenes between the check and acceptance.
function receiver(fenced) {
  const accepted = [];
  let generation = head.generation;
  let authorized = true;
  let reachable = true;
  return {
    accepted,
    change(fault) {
      switch (fault) {
        case 'stop': generation++; break;
        case 'revoke': authorized = false; break;
        case 'disconnect': reachable = false; break;
        default: assert.fail(fault);
      }
    },
    accept(action, expectedGeneration) {
      if (fenced && (!reachable || !authorized || generation !== expectedGeneration)) {
        throw new Error('synthetic acceptance denied');
      }
      accepted.push(action);
    },
  };
}

function barrier() {
  let reached;
  let advance;
  const ready = new Promise(resolve => { reached = resolve; });
  const wait = new Promise(resolve => { advance = resolve; });
  return { ready, reached, advance, wait };
}

for (const fault of ['stop', 'revoke', 'disconnect']) {
  for (const fenced of [false, true]) {
    test(`FR00-129 ${fault} after the host's last check, before ${fenced ? 'conditional' : 'direct'} SDK acceptance`,
      { timeout: 5_000 }, async t => {
        const f = fixture();
        const gate = barrier();
        t.after(gate.advance);
        const endpoint = receiver(fenced);
        const { db, requester } = noNetworkSdk(t, async action => {
          assert.equal(action, 'database.startTransaction');
          gate.reached(f.anchor.counts.guarded);
          await gate.wait;
          endpoint.accept(action, f.checkedGeneration());
          return { transactionId: 'synthetic-session' };
        });
        const run = f.run(async (_, send) => {
          const { result } = await send('start', () => db.startTransaction());
          assert.equal(result.getTransactionId(), 'synthetic-session');
          return 'unknown';
        });
        assert.equal(await Promise.race([gate.ready, run.then(() => assert.fail('request never reached SDK'))]), 2);
        assert.deepEqual(endpoint.accepted, []);
        endpoint.change(fault);
        gate.advance();
        const [outcome] = await run;
        if (fenced) {
          assert.deepEqual(endpoint.accepted, []);
          assert.equal(outcome.status, 'rejected');
          assert.match(outcome.reason.message, /synthetic acceptance denied/);
        } else {
          assert.deepEqual(endpoint.accepted, ['database.startTransaction']);
          assert.deepEqual(outcome, { status: 'fulfilled', value: 'unknown' });
        }
        assert.equal(f.anchor.counts.guarded, 2);
        assert.equal(requester.mock.callCount(), 1);
        assert.deepEqual(f.state().entries.map(item => item.sdk), [128]);
        assert.equal(f.state().frozen, true);
        await assert.rejects(f.run(() => assert.fail('a new sender must not start')), /unknown outcome/);
        assert.equal(requester.mock.callCount(), 1);
      });
  }
}

test('FR00-129 acceptance before stop with a lost commit response leaves the remote outcome unknown',
  { timeout: 5_000 }, async t => {
    const f = fixture();
    const gate = barrier();
    t.after(gate.advance);
    const endpoint = receiver(true);
    const { db, requester } = noNetworkSdk(t, async (action, params) => {
      endpoint.accept(action, f.checkedGeneration());
      if (action === 'database.startTransaction') return { transactionId: 'synthetic-session' };
      assert.equal(action, 'database.commitTransaction');
      assert.deepEqual(params, { transactionId: 'synthetic-session' });
      gate.reached();
      await gate.wait;
      throw new Error('synthetic commit response lost');
    });
    const run = f.run(async (_, send) => {
      const { result: tx } = await send('start', () => db.startTransaction());
      await send('commit', () => tx.commit());
      assert.fail('commit has no receipt');
    });
    await Promise.race([gate.ready, run.then(() => assert.fail('commit never reached SDK'))]);
    assert.deepEqual(endpoint.accepted, ['database.startTransaction', 'database.commitTransaction']);
    endpoint.change('stop');
    gate.advance();
    const [outcome] = await run;
    assert.equal(outcome.status, 'rejected');
    assert.match(outcome.reason.message, /synthetic commit response lost/);
    assert.equal(requester.mock.callCount(), 2);
    assert.equal(f.anchor.counts.guarded, 3);
    assert.deepEqual(f.state().entries.map(item => item.sdk), [128]);
    assert.deepEqual(f.state().unknownIds, [entry.id]);
    assert.equal(f.state().frozen, true);
    await assert.rejects(f.run(() => assert.fail('commit must not replay')), /unknown outcome/);
    assert.equal(requester.mock.callCount(), 2);
  });

test('FR00-129 incremental condition costs use the same 288 SDK and ten-segment envelope', () => {
  const base = projection();
  const opts = { miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  const guardedReads = 10 + base.sdk;
  const conditions = 1 + 20 + 3 + 2 + 1 + 4; // FR00-128 scenario, including failed attempt and cleanup.
  assert.equal(base.sdk, 288);
  assert.equal(base.pgSegments, 10);
  for (const [extra, requests, points, allowed] of [
    [0, 1616, '190.90480', true],
    [conditions, 1647, '191.21480', true],
    [209, 1825, '192.99480', true],
    [210, 1826, '193.00480', false],
    [base.sdk, 1904, '193.78480', false],
    [guardedReads, 1914, '193.88480', false],
    [guardedReads + conditions, 1945, '194.19480', false],
  ]) {
    assert.equal(base.api + allowance + extra, requests);
    assert.equal((base.points + (allowance + extra) / 100).toFixed(5), points);
    assert.equal(fits({ ...opts, requests: allowance + extra }), allowed);
  }
  assert.equal(fits({ ...opts, requests: allowance + conditions, otherPoints: 1.78521 }), false);
  assert.equal(fits({ ...opts, requests: allowance + conditions, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...opts, requests: allowance + conditions, cash: 0.01 }), false);
  assert.equal(fits({ ...opts, requests: allowance + conditions, retries: 1 }), false);
});
