'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { probeAccountControlConflict } = require('./helpers/account-control-conflict-probe.cjs');

function createSyntheticAdapter({ conflictAt, commitUnknown, persistWitness, changeUnconfirmed,
  writeCount = 1, writeError, initialWitness = 'absent', finalWitnessUnknown, rollbackUnknown } = {}) {
  const calls = [];
  let revision = 7;
  let witness = initialWitness;
  let readCount = 0;
  const conflict = () => Object.assign(new Error('synthetic conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' });
  const writer = {
    aborted: false,
    async readControlRevision() { calls.push('read-old-control'); return revision; },
    async writeControl(nextRevision) {
      calls.push('write-old-control');
      assert.equal(revision, 8, 'the new transaction must already have updated the control');
      assert.equal(nextRevision, 8, 'the old writer must use the snapshot it originally read');
      if (conflictAt === 'write-control') throw conflict();
      if (writeError) throw writeError;
      return writeCount;
    },
    async writeBusinessWitness() { calls.push('stage-business'); },
    async commit() {
      calls.push('commit-old');
      if (persistWitness) witness = 'present';
      if (conflictAt === 'commit') throw conflict();
      if (commitUnknown) throw new Error('synthetic loss of commit receipt');
      return {};
    },
    async rollback() {
      calls.push('rollback-old');
      if (rollbackUnknown) throw new Error('synthetic loss of rollback receipt');
      this.aborted = true;
      return {};
    },
  };

  return {
    calls,
    async openWriter() { calls.push('open-old'); return writer; },
    async commitAccountChange() {
      calls.push('commit-account-change');
      revision += 1;
      return changeUnconfirmed ? 'unknown' : 'confirmed';
    },
    async readCommittedWitness() {
      calls.push('read-committed-witness');
      readCount += 1;
      if (readCount === 2 && finalWitnessUnknown) throw new Error('synthetic readback outage');
      return witness;
    },
  };
}

test('SP09 probe confirms conflicts at either write or commit only after a competing change commits', async () => {
  const writeConflict = createSyntheticAdapter({ conflictAt: 'write-control' });
  assert.deepEqual(await probeAccountControlConflict(writeConflict), {
    outcome: 'conflict-confirmed', stage: 'write-control', witness: 'absent',
  });
  assert.deepEqual(writeConflict.calls, ['read-committed-witness', 'open-old', 'read-old-control',
    'commit-account-change', 'write-old-control', 'rollback-old', 'read-committed-witness']);

  const commitConflict = createSyntheticAdapter({ conflictAt: 'commit' });
  assert.deepEqual(await probeAccountControlConflict(commitConflict), {
    outcome: 'conflict-confirmed', stage: 'commit', witness: 'absent',
  });
  assert.deepEqual(commitConflict.calls, ['read-committed-witness', 'open-old', 'read-old-control',
    'commit-account-change', 'write-old-control', 'stage-business', 'commit-old', 'read-committed-witness']);
});

test('SP09 probe detects committed stale writes and leaves lost commit receipts unresolved', async () => {
  const stale = createSyntheticAdapter({ commitUnknown: true, persistWitness: true });
  assert.deepEqual(await probeAccountControlConflict(stale), {
    outcome: 'stale-write-observed', stage: 'commit', witness: 'present',
  });
  const unknown = createSyntheticAdapter({ commitUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(unknown), {
    outcome: 'inconclusive', stage: 'commit', witness: 'absent',
  });
  assert.equal(unknown.calls.filter(call => call === 'commit-old').length, 1);
  assert.equal(unknown.calls.includes('rollback-old'), false);
  const noReadback = createSyntheticAdapter({ conflictAt: 'commit', finalWitnessUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(noReadback), {
    outcome: 'inconclusive', stage: 'commit', witness: 'unknown',
  });
});

test('SP09 probe requires an isolated witness and a confirmed competing transaction', async () => {
  const alreadyExists = createSyntheticAdapter({ initialWitness: 'present' });
  assert.deepEqual(await probeAccountControlConflict(alreadyExists), {
    outcome: 'inconclusive', stage: 'preflight-witness', witness: 'present',
  });
  assert.deepEqual(alreadyExists.calls, ['read-committed-witness']);
  const unconfirmed = createSyntheticAdapter({ changeUnconfirmed: true });
  assert.deepEqual(await probeAccountControlConflict(unconfirmed), {
    outcome: 'inconclusive', stage: 'commit-account-change', witness: 'absent',
  });
  assert.equal(unconfirmed.calls.includes('write-old-control'), false);
  const rollbackUnknown = createSyntheticAdapter({ conflictAt: 'write-control', rollbackUnknown: true });
  assert.deepEqual(await probeAccountControlConflict(rollbackUnknown), {
    outcome: 'inconclusive', stage: 'write-control', witness: 'absent',
    writeResult: 'conflict', rollbackConfirmed: false,
  });
});

test('SP09 distinguishes write receipts from errors without returning raw SDK data', async () => {
  for (const [options, writeResult] of [
    [{ writeCount: 0 }, 'zero-updates'],
    [{ writeCount: undefined, writeError: { code: 'UNRECOGNIZED', message: 'fixture details' } },
      'unrecognized-error'],
    [{ writeCount: null }, 'unconfirmed-count'],
  ]) {
    assert.deepEqual(await probeAccountControlConflict(createSyntheticAdapter(options)), {
      outcome: 'inconclusive', stage: 'write-control', witness: 'absent',
      writeResult, rollbackConfirmed: true,
    });
  }
});

test('SP09 SDK probe confirms a conflict at commit', async (context) => {
  await checkSdkConflict(context, 'commit', {
    outcome: 'conflict-confirmed', stage: 'commit', witness: 'absent',
  });
});

test('SP09 SDK probe confirms a write conflict when rollback succeeds', async (context) => {
  await checkSdkConflict(context, 'write-confirmed', {
    outcome: 'conflict-confirmed', stage: 'write-control', witness: 'absent',
  });
});

test('SP09 SDK probe leaves a write conflict inconclusive when rollback receipt is lost', async (context) => {
  await checkSdkConflict(context, 'write-unknown', {
    outcome: 'inconclusive', stage: 'write-control', witness: 'absent',
    writeResult: 'conflict', rollbackConfirmed: false,
  });
});

async function checkSdkConflict(context, scenario, expectedOutcome) {
  const sdk = require('@cloudbase/node-sdk');
  assert.equal(sdk.version, '3.18.7');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  context.after(() => { requester.request = originalRequest; });

  const oldId = 'offline-old-writer';
  const changeId = 'offline-competing-change';
  const controlId = 'synthetic-account';
  const witnessId = 'synthetic-request';
  const controlCollection = 'synthetic_account_controls';
  const witnessCollection = 'synthetic_business_witnesses';
  const sessions = [oldId, changeId];
  const calls = [];
  let changeCommitted = false;
  requester.request = async ({ params }) => {
    const { action, transactionId, collectionName, query } = params;
    const documentId = query === undefined ? undefined : JSON.parse(query)._id;
    calls.push([action, transactionId, documentId]);
    if (action === 'database.startTransaction') {
      assert.ok(sessions.length > 0, 'the SDK must not start an extra transaction');
      return { transactionId: sessions.shift() };
    }
    if (action === 'database.getDocument' && collectionName === witnessCollection) {
      assert.equal(transactionId, undefined);
      return { data: { list: [] }, requestId: 'synthetic-witness-read' };
    }
    if (action === 'database.getDocument' && collectionName === controlCollection) {
      assert.equal(changeCommitted, false);
      return { data: { list: [JSON.stringify({ _id: controlId, revision: 7 })] }, requestId: 'synthetic-control-read' };
    }
    if (action === 'database.modifyDocument' && collectionName === controlCollection) {
      assert.deepEqual(JSON.parse(params.data), { $set: { revision: { $numberInt: '8' } } });
      assert.equal(params.upsert, false);
      assert.equal(changeCommitted, transactionId === oldId);
      if (transactionId === oldId && scenario !== 'commit') {
        return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId: 'synthetic-write-conflict' };
      }
      return { data: { updated: 1 }, requestId: 'synthetic-control-write' };
    }
    if (action === 'database.modifyDocument' && collectionName === witnessCollection) {
      assert.equal(transactionId, oldId);
      assert.equal(changeCommitted, true);
      return { data: { updated: 0, upsert_id: witnessId }, requestId: 'synthetic-witness-write' };
    }
    if (action === 'database.commitTransaction' && transactionId === changeId) {
      changeCommitted = true;
      return { requestId: 'synthetic-change-commit' };
    }
    if (action === 'database.abortTransaction' && transactionId === oldId) {
      assert.notEqual(scenario, 'commit');
      if (scenario === 'write-unknown') throw new Error('synthetic rollback response lost');
      return { requestId: 'synthetic-writer-rollback' };
    }
    if (action === 'database.commitTransaction' && transactionId === oldId) {
      assert.equal(changeCommitted, true);
      return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId: 'synthetic-conflict' };
    }
    throw new Error(`unexpected local SDK request: ${action}`);
  };

  const database = sdk.init({ env: 'offline-sp09-conflict-only' }).database();
  const readControl = (transaction) => transaction.collection(controlCollection).doc(controlId).get();
  const writeControl = (transaction, revision) => transaction.collection(controlCollection).doc(controlId).update({ revision });
  const outcome = await probeAccountControlConflict({
    async openWriter() {
      const transaction = await database.startTransaction();
      return {
        async readControlRevision() { return (await readControl(transaction)).data?.revision; },
        async writeControl(revision) {
          const receipt = await writeControl(transaction, revision);
          if (receipt.code) throw receipt;
          return receipt.updated;
        },
        async writeBusinessWitness() {
          const receipt = await transaction.collection(witnessCollection).doc(witnessId).set({ synthetic: true });
          assert.deepEqual(receipt.upserted, [{ _id: witnessId }]);
        },
        commit: () => transaction.commit(),
        rollback: () => transaction.rollback(),
        get aborted() { return transaction.aborted; },
      };
    },
    async commitAccountChange() {
      const transaction = await database.startTransaction();
      const control = (await readControl(transaction)).data;
      const update = await writeControl(transaction, control.revision + 1);
      if (update.updated !== 1) return 'unknown';
      const receipt = await transaction.commit();
      return transaction.commited && receipt.requestId === 'synthetic-change-commit' ? 'confirmed' : 'unknown';
    },
    async readCommittedWitness() {
      const receipt = await database.collection(witnessCollection).doc(witnessId).get();
      if (!Array.isArray(receipt.data)) return 'unknown';
      if (receipt.data.length === 0) return 'absent';
      return receipt.data[0]?._id === witnessId ? 'present' : 'unknown';
    },
  });
  assert.deepEqual(outcome, expectedOutcome);
  assert.deepEqual(calls, [
    ['database.getDocument', undefined, witnessId],
    ['database.startTransaction', undefined, undefined],
    ['database.getDocument', oldId, controlId],
    ['database.startTransaction', undefined, undefined],
    ['database.getDocument', changeId, controlId],
    ['database.modifyDocument', changeId, controlId],
    ['database.commitTransaction', changeId, undefined],
    ['database.modifyDocument', oldId, controlId],
    ...(scenario === 'commit' ? [
      ['database.modifyDocument', oldId, witnessId],
      ['database.commitTransaction', oldId, undefined],
    ] : [['database.abortTransaction', oldId, undefined]]),
    ['database.getDocument', undefined, witnessId],
  ]);
}
