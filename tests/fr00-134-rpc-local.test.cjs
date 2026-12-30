'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { slots } = require('../tools/fr00-116-repair-limits.cjs');
const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
const { controlledCapacity } = require('../tools/fr00-121-repair-control.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { entry, evidence, guardedAnchor, head, rows, window } = require('./helpers/fr00-128-worker.cjs');

const clock = () => 1;
const host = 'A';
const subject = entry.original.subject;
const operationKey = entry.original.key;
const feeObject = 'synthetic-fee';
const command = { feeObject, requestId: entry.id, operation: entry.original.operation, subject, operationKey };

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'fr00-134-rpc-local-'));
  const recovery = controlledAnchor();
  let reservation;
  const anchor = {
    read: recovery.read,
    advance(previous, hash) {
      const pending = reservation;
      reservation = undefined;
      return recovery.advance(previous, hash, pending && { ...pending, hash });
    },
  };
  singleTrade.createRowLedger(directory, 0, entry.tradeId, anchor, rows, window);
  recovery.publish(head, evidence);

  const otherDirectory = mkdtempSync(join(tmpdir(), 'fr00-134-rpc-peer-'));
  const otherLocal = controlledAnchor();
  singleTrade.createRowLedger(otherDirectory, 0, entry.tradeId, otherLocal, rows, window);
  otherLocal.publish(head, evidence);

  const verify = capacityGuard(entry.tradeId);
  const run = work => singleTrade.runSynthetic(directory, clock, [entry], work, anchor, rows,
    (bound, at, cutoff, occupied, previous, sending, record) => {
      const capacity = controlledCapacity(recovery, verify, record, at, bound, clock, cutoff, occupied, previous, sending);
      assert.equal(sending, false, 'single-command model does not exercise the SDK transport');
      reservation = { host, tradeId: entry.tradeId, window: bound, sdk: slots.A, status: 'pending',
        generation: record.head.generation, billingVersion: capacity.snapshot.version, occupiedStarts: capacity.occupiedStarts };
      return capacity;
    });

  async function assertFrozen() {
    const record = recovery.read(window);
    const restoredAuthority = controlledAnchor(recovery.directory);
    const state = singleTrade.readLedger(directory, restoredAuthority);
    assert.equal(state.frozen, true);
    assert.deepEqual(state.entries.map(item => item.sdk), [slots.A]);
    assert.deepEqual(state.unknownIds, [entry.id]);
    assert.equal(record.reservation.sdk, slots.A);
    const denyWork = () => assert.fail('a frozen host must not invoke the model');
    const denyCapacity = () => assert.fail('neither host may claim a new precharge');
    await assert.rejects(singleTrade.runSynthetic(directory, clock, [entry], denyWork,
      restoredAuthority, rows, () => ({ cutoff: 1, checkedAt: 1 })), /unknown outcome/);
    await assert.rejects(singleTrade.runSynthetic(otherDirectory, clock, [entry], denyWork,
      guardedAnchor(otherLocal, restoredAuthority, 'B'), rows, denyCapacity), /recovery head mismatch/);
    assert.deepEqual(recovery.read(window), record);
  }

  return { recovery, run, assertFrozen };
}

function acceptance(record) {
  const { head, reservation, evidence, receipts = [], revoked } = record;
  if (head.stopped || revoked?.includes(subject) || receipts.length ||
      reservation?.host !== host || reservation.status !== 'pending' || reservation.hash !== record.hash ||
      reservation.generation !== head.generation || reservation.billingVersion !== evidence.snapshot.version) {
    throw new Error('synthetic acceptance denied');
  }
  return { ...command, generation: head.generation, reservationHash: record.hash };
}

// Only the business store shares this transaction. Its control row cannot order a
// stop or revocation published to another store after the authority snapshot.
function businessTransaction({ failBeforeCommit = false } = {}) {
  const initial = { generation: 1, version: 1, receipt: null, notices: [] };
  let state = initial;
  return {
    initial,
    read: () => state,
    decide(admitted) {
      if (admitted.generation !== state.generation) throw new Error('stale business generation');
      const staged = { ...state, version: state.version + 1,
        receipt: { ...command, version: state.version + 1 },
        notices: [subject, 'synthetic-owner'].map(recipient => ({ recipient, requestId: command.requestId, operationKey })) };
      if (failBeforeCommit) throw new Error('synthetic business rollback');
      state = staged;
    },
  };
}

for (const [change, publish, inspect] of [
  ['stop', recovery => assert.equal(recovery.stop(window, 1), true),
    record => assert.deepEqual([record.head.stopped, record.head.generation], [true, 2])],
  ['revocation', recovery => recovery.revoke(subject), record => assert.deepEqual(record.revoked, [subject])],
]) {
  test(`FR00-134 local RPC counterexample: business transaction accepts a snapshot taken before ${change}`, async () => {
    const f = fixture();
    const business = businessTransaction();
    let precharge;
    const [outcome] = await f.run(() => {
      const snapshot = f.recovery.read(window);
      precharge = snapshot.reservation;
      const checked = acceptance(snapshot);
      publish(f.recovery);
      inspect(f.recovery.read(window));
      // The business store still compares generation 1 and admits the stale command.
      business.decide(checked);
      return 'known';
    });
    assert.deepEqual(outcome, { status: 'fulfilled', value: 'known' });
    assert.deepEqual(business.read().receipt, { ...command, version: 2 });
    assert.equal(business.read().notices.length, 2);
    const record = f.recovery.read(window);
    assert.equal(precharge.sdk, slots.A);
    assert.deepEqual(record.reservation, precharge);
    assert.deepEqual(record.receipts ?? [], []);
  });

  test(`FR00-134 local RPC control: ${change} wins before admission in one authority lock`, async () => {
    const f = fixture();
    const business = businessTransaction();
    const [outcome] = await f.run(() => {
      publish(f.recovery);
      business.decide(f.recovery.acceptSend(acceptance));
      return 'known';
    });
    assert.equal(outcome.status, 'rejected');
    assert.match(outcome.reason.message, /synthetic acceptance denied/);
    inspect(f.recovery.read(window));
    assert.deepEqual(business.read(), business.initial);
    assert.deepEqual(f.recovery.read(window).receipts ?? [], []);
    await f.assertFrozen();
  });
}

for (const fault of ['business rollback', 'independent acknowledgement lost', 'response lost']) {
  test(`FR00-134 local RPC ${fault} preserves the independent admission, precharge, and unknown state`, async () => {
    const f = fixture();
    const business = businessTransaction({ failBeforeCommit: fault === 'business rollback' });
    const requestAdmission = () => {
      const accepted = f.recovery.acceptSend(acceptance);
      // The caller never receives the acknowledgement, even though the record was saved.
      if (fault === 'independent acknowledgement lost') throw new Error(fault);
      return accepted;
    };
    const [outcome] = await f.run(() => {
      const admitted = requestAdmission();
      if (fault === 'response lost') {
        assert.equal(f.recovery.stop(window, admitted.generation), true);
        const stopped = f.recovery.read(window);
        assert.equal(stopped.head.stopped, true);
        assert.equal(stopped.head.generation, admitted.generation + 1);
        assert.deepEqual(stopped.receipts, [admitted]);
        assert.deepEqual(business.read(), business.initial);
      }
      business.decide(admitted);
      throw new Error(fault);
    });
    assert.equal(outcome.status, 'rejected');
    assert.match(outcome.reason.message, new RegExp(fault));
    const record = f.recovery.read(window);
    assert.deepEqual(record.receipts, [{ ...command, generation: 1, reservationHash: record.reservation.hash }]);
    if (fault === 'response lost') {
      assert.deepEqual(business.read().receipt, { ...command, version: 2 });
      assert.deepEqual(business.read().notices, [subject, 'synthetic-owner']
        .map(recipient => ({ recipient, requestId: command.requestId, operationKey })));
    } else {
      assert.deepEqual(business.read(), business.initial);
    }
    await f.assertFrozen();
  });
}
