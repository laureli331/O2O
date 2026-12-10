'use strict';

const CLASSIC_SCOPE = Object.freeze({
  environmentId: 'cloud1-d2gjahlq39bf141c7',
  collection: 'sp01_probe_20261028',
  runIdPattern: /^sp09_[a-f0-9]{32}$/,
});
const PG_SCOPE = Object.freeze({
  environmentId: 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a',
  collection: 'sp09_pg_control_conflict_probe',
  runIdPattern: /^sp09_pg_[a-f0-9]{32}$/,
});
const SCENARIOS = ['revoke', 'rebind'];
const BUSINESS_FIRST = 'business-first';

/** Run one explicitly scoped synthetic probe using an injected database. */
async function runProbe(scope, { environmentId, runId, openDatabase, probeConflict }) {
  requireScope(scope, environmentId, runId);
  const db = openDatabase();
  const document = (session, id) => session.collection(scope.collection).doc(id);
  const read = id => readCommitted(document(db, id), id);
  const add = (session, id, data) => insert(session.collection(scope.collection), id, data);
  const owned = (record) => record?.sp09ProbeRun === runId;
  const reservationId = `${runId}_run`;

  for (const id of recordIds(scope, runId)) {
    if (await read(id) !== null) throw new Error('SP09_PROBE_RECORD_EXISTS');
  }
  await add(db, reservationId, { sp09ProbeRun: runId, marker: 'reservation' });

  const results = [];
  for (const scenario of SCENARIOS) {
    const controlId = `${runId}_${scenario}_control`;
    const witnessId = `${runId}_${scenario}_witness`;
    await add(db, controlId, { sp09ProbeRun: runId, revision: 1, marker: 'control' });
    const result = await probeConflict({
      async openWriter() {
        const transaction = await db.startTransaction();
        return {
          async readControlRevision() {
            const reply = await document(transaction, controlId).get();
            requireResult(reply);
            return owned(reply.data) ? reply.data.revision : null;
          },
          async writeControl(revision) {
            // The competing transaction also advances the revision. Use a distinct
            // marker in PG so the stale write cannot be a same-value update.
            const patch = scope === PG_SCOPE ? { revision, marker: 'stale-write' } : { revision };
            const reply = await document(transaction, controlId).update(patch);
            requireResult(reply);
            return reply.updated;
          },
          async writeBusinessWitness() {
            const witness = { sp09ProbeRun: runId, marker: 'witness' };
            if (scope === PG_SCOPE) {
              await add(transaction, witnessId, witness);
              return;
            }
            const receipt = await document(transaction, witnessId).set(witness);
            requireResult(receipt);
            if (receipt.updated !== 0 || receipt.upserted?.length !== 1 || receipt.upserted[0]._id !== witnessId) {
              throw new Error('SP09_PROBE_WITNESS_UNCONFIRMED');
            }
          },
          commit: () => transaction.commit(),
          rollback: () => transaction.rollback(),
          get aborted() { return transaction.aborted; },
        };
      },
      async commitAccountChange() {
        return advanceControl(controlId, 1, scenario);
      },
      async readCommittedWitness() {
        const record = await read(witnessId);
        if (record === null) return 'absent';
        return owned(record) && record.marker === 'witness' ? 'present' : 'unknown';
      },
    });
    results.push({ scenario, ...result });
    if (result.outcome !== 'conflict-confirmed') break;
  }

  if (scope === PG_SCOPE && results.length === SCENARIOS.length
    && results.every(result => result.outcome === 'conflict-confirmed')) {
    results.push(await runBusinessFirst());
  }

  return { runId, results, cleanupPending: true };

  async function advanceControl(controlId, previousRevision, marker, writeWitness) {
    const transaction = await db.startTransaction();
    const control = document(transaction, controlId);
    const revision = previousRevision + 1;
    try {
      const current = await control.get();
      requireResult(current);
      if (!owned(current.data) || current.data.revision !== previousRevision) {
        throw new Error('SP09_PROBE_CONTROL_MISMATCH');
      }
      const receipt = await control.update({ revision, marker });
      requireResult(receipt);
      if (receipt.updated !== 1) throw new Error('SP09_PROBE_CONTROL_UNCONFIRMED');
      if (writeWitness) await writeWitness(transaction);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
    const committed = await transaction.commit();
    requireResult(committed);
    if (transaction.commited !== true) return 'unknown';
    const record = await read(controlId);
    return owned(record) && record.revision === revision && record.marker === marker ? 'confirmed' : 'unknown';
  }

  async function runBusinessFirst() {
    const controlId = `${runId}_${BUSINESS_FIRST}_control`;
    const witnessId = `${runId}_${BUSINESS_FIRST}_witness`;
    let stage = 'seed';
    try {
      await add(db, controlId, { sp09ProbeRun: runId, revision: 1, marker: 'control' });
      stage = 'commit-business';
      const business = await advanceControl(controlId, 1, 'business', transaction =>
        add(transaction, witnessId, { sp09ProbeRun: runId, marker: 'witness' }));
      const firstWitness = await read(witnessId);
      if (business !== 'confirmed' || !owned(firstWitness) || firstWitness.marker !== 'witness') {
        throw new Error('SP09_PROBE_BUSINESS_UNCONFIRMED');
      }

      stage = 'commit-account-change';
      if (await advanceControl(controlId, 2, 'revoke') !== 'confirmed') {
        throw new Error('SP09_PROBE_REVOCATION_UNCONFIRMED');
      }
      stage = 'readback';
      const transaction = await db.startTransaction();
      let control;
      try {
        const reply = await document(transaction, controlId).get();
        requireResult(reply);
        control = reply.data;
      } finally {
        requireResult(await transaction.rollback());
      }
      const witness = await read(witnessId);
      if (transaction.aborted === true && owned(control) && control.revision === 3 && control.marker === 'revoke'
        && owned(witness) && witness.marker === 'witness') {
        return { scenario: BUSINESS_FIRST, outcome: 'business-preserved', stage, witness: 'present', revocation: 'observed' };
      }
    } catch { /* Preserve uncertainty on any incomplete receipt or readback. */ }
    return { scenario: BUSINESS_FIRST, outcome: 'inconclusive', stage, witness: 'unknown' };
  }
}

/** Run after the invocation path is closed and its final evidence is captured. */
async function cleanProbe(scope, { environmentId, runId, openDatabase }) {
  requireScope(scope, environmentId, runId);
  const collection = openDatabase().collection(scope.collection);
  const ownedIds = [];
  for (const id of recordIds(scope, runId)) {
    const record = await readCommitted(collection.doc(id), id);
    if (record === null) continue;
    if (record.sp09ProbeRun !== runId) throw new Error('SP09_PROBE_CLEANUP_OWNERSHIP_MISMATCH');
    ownedIds.push(id);
  }
  for (const id of ownedIds) {
    const document = collection.doc(id);
    const receipt = await document.remove();
    requireResult(receipt);
    if (receipt.deleted !== 1 || await readCommitted(document, id) !== null) {
      throw new Error('SP09_PROBE_CLEANUP_UNCONFIRMED');
    }
  }
  return { runId, deletedCount: ownedIds.length };
}

function requireScope(scope, environmentId, runId) {
  if (environmentId !== scope.environmentId || typeof runId !== 'string' || !scope.runIdPattern.test(runId)) {
    throw new Error('SP09_PROBE_SCOPE_REJECTED');
  }
}

function recordIds(scope, runId) {
  const scenarios = scope === PG_SCOPE ? [...SCENARIOS, BUSINESS_FIRST] : SCENARIOS;
  const scenarioIds = scenarios.flatMap(scenario => [`${runId}_${scenario}_control`, `${runId}_${scenario}_witness`]);
  return [...scenarioIds, `${runId}_run`];
}

async function readCommitted(document, id) {
  let result;
  try {
    result = await document.get();
  } catch (error) {
    if (error?.code === 'DOCUMENT_NOT_FOUND') return null;
    throw error;
  }
  if (result?.code === 'DOCUMENT_NOT_FOUND') return null;
  requireResult(result);
  if (!Array.isArray(result.data) || result.data.length > 1) throw new Error('SP09_PROBE_READ_UNCONFIRMED');
  if (result.data.length === 0) return null;
  const record = result.data[0];
  if (!record || record._id !== id) throw new Error('SP09_PROBE_READ_UNCONFIRMED');
  return record;
}

async function insert(collection, id, data) {
  const receipt = await collection.add({ _id: id, ...data });
  requireResult(receipt);
  if (receipt.id !== id) throw new Error('SP09_PROBE_INSERT_UNCONFIRMED');
}

function requireResult(value) {
  if (value?.code === 'DATABASE_TRANSACTION_CONFLICT') {
    throw Object.assign(new Error('SP09_PROBE_WRITE_CONFLICT'), { code: 'DATABASE_TRANSACTION_CONFLICT' });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.code) {
    throw new Error('SP09_PROBE_SDK_RESULT_UNCONFIRMED');
  }
}

module.exports = {
  CLASSIC_ENVIRONMENT: CLASSIC_SCOPE.environmentId,
  PG_ENVIRONMENT: PG_SCOPE.environmentId,
  cleanIsolatedAccountControlProbe: options => cleanProbe(CLASSIC_SCOPE, options),
  runIsolatedAccountControlProbe: options => runProbe(CLASSIC_SCOPE, options),
  cleanPgAccountControlProbe: options => cleanProbe(PG_SCOPE, options),
  runPgAccountControlProbe: options => runProbe(PG_SCOPE, options),
};
