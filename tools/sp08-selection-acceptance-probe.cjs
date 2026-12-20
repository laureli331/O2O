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

async function read(db, record) {
  const reply = requireResult(await db.collection(record.collection).doc(record.data._id).get(), 'read-unconfirmed');
  const rows = reply.data;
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

async function requireAbsent(db, record, errorCode) {
  if (await read(db, record) !== null) throw new Error(errorCode);
}

async function requireOwned(db, record, errorCode) {
  const actual = await read(db, record);
  if (!actual || !Object.entries(record.data).every(([key, value]) => actual[key] === value)) {
    throw new Error(errorCode);
  }
}

async function cleanup(db, committed) {
  for (const record of [...committed].reverse()) {
    await requireOwned(db, record, 'cleanup-ownership-unconfirmed');
    const result = requireResult(
      await db.collection(record.collection).doc(record.data._id).remove(),
      'cleanup-remove-unconfirmed',
    );
    if (result.deleted !== 1) throw new Error('cleanup-remove-unconfirmed');
    await requireAbsent(db, record, 'cleanup-readback-present');
  }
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

  const manifest = fixtureManifest(runId);
  for (const record of Object.values(manifest)) await requireAbsent(db, record, 'run-id-collision');

  const { fixture, trade, receipt, duplicate, secondTrade, secondReceipt, rollback, rollbackReceipt } = manifest;
  const committed = [];
  async function stage(transaction, records) {
    for (const { collection, data } of records) {
      const result = await transaction.collection(collection).add({ ...data });
      const { documentId } = ports.requireAddReceipt(result, 'transaction');
      if (documentId !== data._id) throw new Error('insert-id-mismatch');
    }
  }
  async function insert(...records) {
    await ports.runAtomic(transaction => stage(transaction, records));
    committed.push(...records);
  }
  const removable = () => ports.retainRunMarker === true ? committed.filter(record => record !== fixture) : committed;

  await insert(fixture, trade, receipt);
  for (const record of committed) await requireOwned(db, record, 'commit-readback-unconfirmed');

  let duplicateCommitted = false;
  try {
    await insert(duplicate);
    duplicateCommitted = true;
  } catch (error) {
    if (!ports.isLogicalConflict(error)) throw error;
  }
  if (duplicateCommitted) {
    await cleanup(db, removable());
    throw new Error('logical-unique-index-not-enforced');
  }
  await requireAbsent(db, duplicate, 'logical-unique-index-not-enforced');
  await requireOwned(db, trade, 'winning-trade-changed');

  await insert(secondTrade, secondReceipt);
  await requireOwned(db, secondTrade, 'second-round-unconfirmed');
  await requireOwned(db, secondReceipt, 'second-round-unconfirmed');

  const plannedRollback = new Error('planned-rollback');
  try {
    await ports.runAtomic(async transaction => {
      await stage(transaction, [rollback, rollbackReceipt]);
      throw plannedRollback;
    });
    throw new Error('rollback-unconfirmed');
  } catch (error) {
    if (error !== plannedRollback) throw error;
  }
  await requireAbsent(db, rollback, 'rollback-readback-present');
  await requireAbsent(db, rollbackReceipt, 'rollback-readback-present');

  // A deployed, expiring probe retains its single-use marker until the function is
  // removed. The operator cleans up that exact marker after verifying the deletion.
  const cleanupRecords = removable();
  await cleanup(db, cleanupRecords);
  return {
    ok: true,
    environmentId: ENVIRONMENT_ID,
    checks: ['commit-readback', 'logical-duplicate-absent', 'separate-round-committed', 'rollback-absent', 'cleanup-confirmed'],
    cleanedCount: cleanupRecords.length,
    ...(ports.retainRunMarker === true ? { retainedRunMarker: fixture.data._id } : {}),
  };
}

module.exports = { ENVIRONMENT_ID, COLLECTIONS, assertSafeContext, run };
