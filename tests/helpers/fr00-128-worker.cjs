'use strict';

const assert = require('node:assert/strict');
const { singleTrade } = require('../../tools/fr00-99-repair-budget.cjs');
const { capacityGuard } = require('../../tools/fr00-117-repair-capacity.cjs');
const { controlledCapacity } = require('../../tools/fr00-121-repair-control.cjs');
const { slots } = require('../../tools/fr00-116-repair-limits.cjs');
const { controlledAnchor } = require('./fr00-114-anchor.cjs');

const clock = () => 1;
const window = { batchId: 'batch', environmentId: 'env', instanceId: 'pg', buildDigest: 'b'.repeat(64),
  from: 0, through: 2_700_000, segmentOrigin: 0 };
const snapshot = { source: 'source', version: 1, cutoff: 1, balance: 30_000_000, pending: 1_000_000,
  adjustment: 0, proof: 'proof', generation: 1 };
const head = { window, snapshot, occupiedStarts: [0], generation: 1, stopped: false };
const evidence = { tradeId: 'trade', window, snapshot, cutoff: 1, reconciledThrough: 1, validUntil: 10_000,
  segmentOrigin: 0, occupiedStarts: [0], businessThrough: 10_001, cleanupFrom: 10_001, cleanupThrough: 20_001,
  additionalWindows: [], tailThrough: 21_001,
  charges: { requests: 0, miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 },
  references: { identity: 'i', rowPermissions: 'r', sharedReservation: 's', independentDigest: 'd',
    billingWindows: 'b', pendingUsage: 'p', extraCosts: 'e' } };
const rows = { digest: 'a'.repeat(64), requestId: 'A', attempted: () => new Set() };
const entry = { id: 'A', tradeId: 'trade', phase: 1, kind: 'mutation',
  original: { subject: 'applicant', operation: 'fee.decide', key: 'confirm' } };

function guardedAnchor(local, recovery, host, fault) {
  const check = () => {
    const a = recovery.read(window);
    assert.deepEqual(a.head.window, window);
    assert.equal(a.evidence.tradeId, entry.tradeId);
    return a;
  };
  return {
    read(bound) {
      const a = check();
      const b = local.read(window);
      assert.equal(b.hash, a.hash, 'recovery head mismatch');
      assert.deepEqual(b.head, a.head, 'recovery control mismatch');
      assert.deepEqual(b.evidence, a.evidence, 'recovery billing mismatch');
      return bound ? a : a.hash;
    },
    advance(previous, hash) {
      const a = check();
      if (a.reservation || a.hash !== previous || a.head.stopped) return false;
      const reservation = { host, tradeId: entry.tradeId, window, hash, sdk: slots.A, generation: a.head.generation,
        billingVersion: a.evidence.snapshot.version, occupiedStarts: a.evidence.occupiedStarts, status: 'pending' };
      if (!recovery.advance(previous, hash, reservation)) return false;
      if (fault === 'lost-ack') throw new Error('independent acknowledgement lost');
      return local.advance(previous, hash);
    },
  };
}

if (require.main === module) {
  const [directory, anchorDirectory, recoveryDirectory, host, fault] = process.argv.slice(2);
  const local = controlledAnchor(anchorDirectory);
  const recovery = controlledAnchor(recoveryDirectory);
  const anchor = guardedAnchor(local, recovery, host, fault);
  const verify = capacityGuard(entry.tradeId);

  process.once('message', async () => {
    try {
      await singleTrade.runSynthetic(directory, clock, [entry], async (_, send) => {
        const state = singleTrade.readLedger(directory, anchor);
        assert.equal(state.pending[0].sdk, slots.A);
        const command = new Promise(resolve => process.once('message', resolve));
        process.send({ type: 'admitted', host });
        assert.equal(await command, 'attempt-send');
        await send('start', () => {
          process.send({ type: 'sent', host }, () => process.exit(0));
          return new Promise(() => {});
        });
        assert.fail('synthetic worker should exit with a pending reservation');
      }, anchor, rows, (bound, at, cutoff, occupied, previous, sending, authority) =>
        controlledCapacity(local, verify, authority, at, bound, clock, cutoff, occupied, previous, sending));
      assert.fail('unexpected settlement');
    } catch (error) {
      process.send({ type: 'denied', host, code: error.code, message: error.message }, () => process.exit(0));
    }
  });
  process.send({ type: 'ready', host });
}

module.exports = { entry, evidence, guardedAnchor, head, rows, window };
