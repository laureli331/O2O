'use strict';

const ENVIRONMENT_ID = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
const COLLECTIONS = Object.freeze({
  fixture: 'sp08_selection_acceptance_fixture',
  trades: 'sp08_selection_trades',
  receipts: 'sp08_selection_receipts',
});
const HEX32 = /^[a-f0-9]{32}$/;

function assertSafeContext(db, runId) {
  if (typeof runId !== 'string' || !HEX32.test(runId)) throw new Error('invalid-run-id');
  if ((db?.config?.env || db?.env) !== ENVIRONMENT_ID) throw new Error('target-environment-not-confirmed');
}

function requireResult(value, errorCode) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.code) {
    throw new Error(errorCode);
  }
  return value;
}

function readRecord(reply, record) {
  const rows = requireResult(reply, 'read-unconfirmed').data;
  if (rows === null || Array.isArray(rows) && rows.length === 0) return null;

  const data = Array.isArray(rows) && rows.length === 1 ? rows[0] : rows;
  if (requireResult(data, 'read-unconfirmed')._id !== record.data._id) throw new Error('read-id-mismatch');
  return data;
}

function fixtureManifest(runId) {
  const objectId = runId + '_object';
  const record = (collection, kind, round) => ({
    collection,
    data: { _id: runId + '_' + kind, objectId, round, runId, synthetic: true, kind },
  });
  return {
    fixture: record(COLLECTIONS.fixture, 'fixture', 1),
    trade: record(COLLECTIONS.trades, 'trade', 1),
    receipt: record(COLLECTIONS.receipts, 'receipt', 1),
    duplicate: record(COLLECTIONS.trades, 'duplicate', 1),
    secondTrade: record(COLLECTIONS.trades, 'second-trade', 2),
    secondReceipt: record(COLLECTIONS.receipts, 'second-receipt', 2),
    rollback: record(COLLECTIONS.trades, 'rollback', 3),
    rollbackReceipt: record(COLLECTIONS.receipts, 'rollback-receipt', 3),
  };
}

/**
 * Narrow database scenario. The caller supplies a transaction runner, a receipt validator
 * and a conflict classifier. This module has no CloudBase SDK or entrypoint.
 * An unexpected or unknown outcome stops the run without further reads or cleanup.
 */
async function run(db, runId, ports) {
  assertSafeContext(db, runId);
  if (typeof ports?.runAtomic !== 'function' || typeof ports?.requireAddReceipt !== 'function'
      || typeof ports?.isLogicalConflict !== 'function') throw new Error('local-driver-required');

  const inspect = ports.inspect ?? ((_details, work) => work(reply => reply));
  const verifySameRound = ports.verifySameRound !== false;
  const normalizeAddError = ports.normalizeAddError ?? (error => error);
  const target = (phase, operation, { collection, data }) => ({ phase, operation, collection, record: data.kind });
  const document = record => db.collection(record.collection).doc(record.data._id);

  async function checkRecord(record, phase, errorCode, matches) {
    await inspect(target(phase, 'database.getDocument', record), async capture => {
      const actual = readRecord(capture(await document(record).get()), record);
      if (!matches(actual)) throw new Error(errorCode);
    });
  }
  const requireAbsent = (record, phase, errorCode) => checkRecord(record, phase, errorCode, actual => actual === null);
  const requireOwned = (record, phase, errorCode) => checkRecord(record, phase, errorCode, actual =>
    actual && Object.entries(record.data).every(([key, value]) => actual[key] === value));

  async function cleanup(records) {
    for (const record of [...records].reverse()) {
      await requireOwned(record, 'cleanup-ownership', 'cleanup-ownership-unconfirmed');
      await inspect(target('cleanup', 'database.removeDocument', record), async capture => {
        const result = requireResult(capture(await document(record).remove()), 'cleanup-remove-unconfirmed');
        if (result.deleted !== 1) throw new Error('cleanup-remove-unconfirmed');
      });
      await requireAbsent(record, 'cleanup-readback', 'cleanup-readback-present');
    }
  }

  const manifest = fixtureManifest(runId);
  for (const record of Object.values(manifest)) await requireAbsent(record, 'preflight', 'run-id-collision');

  const { fixture, trade, receipt, duplicate, secondTrade, secondReceipt, rollback, rollbackReceipt } = manifest;
  const committed = [];
  async function stage(transaction, phase, records) {
    for (const record of records) {
      const { collection, data } = record;
      await inspect(target(phase, 'database.insertDocument', record), async capture => {
        const collectionRef = transaction.collection(collection);
        let result;
        try {
          result = await collectionRef.add({ ...data });
        } catch (error) {
          throw normalizeAddError(capture(error));
        }
        const { documentId } = ports.requireAddReceipt(capture(result), 'transaction');
        if (documentId !== data._id) throw new Error('insert-id-mismatch');
      });
    }
  }
  async function insert(phase, ...records) {
    await ports.runAtomic(transaction => stage(transaction, phase, records), phase);
    committed.push(...records);
  }
  const removable = () => ports.retainRunMarker === true ? committed.filter(record => record !== fixture) : committed;

  await insert('first-round', fixture, trade, receipt);
  for (const record of committed) await requireOwned(record, 'first-round-readback', 'commit-readback-unconfirmed');

  const checks = ['commit-readback'];
  if (verifySameRound) {
    let duplicateCommitted = false;
    try {
      await insert('same-round-conflict', duplicate);
      duplicateCommitted = true;
    } catch (error) {
      if (!ports.isLogicalConflict(error)) throw error;
    }
    if (duplicateCommitted) {
      await cleanup(removable());
      throw new Error('logical-unique-index-not-enforced');
    }
    await requireAbsent(duplicate, 'same-round-readback', 'logical-unique-index-not-enforced');
    await requireOwned(trade, 'same-round-readback', 'winning-trade-changed');
    checks.push('logical-duplicate-absent');
  }

  await insert('second-round', secondTrade, secondReceipt);
  await requireOwned(secondTrade, 'second-round-readback', 'second-round-unconfirmed');
  await requireOwned(secondReceipt, 'second-round-readback', 'second-round-unconfirmed');

  const plannedRollback = new Error('planned-rollback');
  try {
    await ports.runAtomic(async transaction => {
      await stage(transaction, 'planned-rollback', [rollback, rollbackReceipt]);
      throw plannedRollback;
    }, 'planned-rollback');
    throw new Error('rollback-unconfirmed');
  } catch (error) {
    if (error !== plannedRollback) throw error;
  }
  await requireAbsent(rollback, 'rollback-readback', 'rollback-readback-present');
  await requireAbsent(rollbackReceipt, 'rollback-readback', 'rollback-readback-present');

  // A deployed, expiring probe retains its single-use marker until the function is
  // removed. The operator cleans up that exact marker after verifying the deletion.
  const cleanupRecords = removable();
  await cleanup(cleanupRecords);
  return {
    ok: true,
    environmentId: ENVIRONMENT_ID,
    checks: [...checks, 'separate-round-committed', 'rollback-absent', 'cleanup-confirmed'],
    cleanedCount: cleanupRecords.length,
    ...(ports.retainRunMarker === true ? { retainedRunMarker: fixture.data._id } : {}),
  };
}

module.exports = { ENVIRONMENT_ID, COLLECTIONS, assertSafeContext, run };
