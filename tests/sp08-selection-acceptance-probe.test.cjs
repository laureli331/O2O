'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { ENVIRONMENT_ID, COLLECTIONS, run } = require('../tools/sp08-selection-acceptance-probe.cjs');

function loadAdapter(name) {
  const file = path.resolve(__dirname, '../apps/cloud-functions/src/adapters', name + '.ts');
  const source = fs.readFileSync(file, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', outputText)(exports);
  return exports;
}

const { createCloudBasePrivateAddressBookTransactionRunner } = loadAdapter('private-address-book-cloudbase-transaction-runner');
const { requireSingleDocumentAddReceipt } = loadAdapter('cloudbase-add-result');
const RUN_ID = 'a'.repeat(32);
const LOGICAL_CONFLICT = new Error('in-memory-logical-conflict');

function createDatabase(options = {}) {
  let stores = new Map(Object.values(COLLECTIONS).map(name => [name, new Map()]));
  let transactionCount = 0;
  const events = [];
  const db = {
    env: ENVIRONMENT_ID,
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              events.push(['read', name, id]);
              const row = stores.get(name).get(id);
              return row ? { data: [{ ...row }] } : { data: [] };
            },
            async remove() {
              events.push(['remove', name, id]);
              return { deleted: Number(stores.get(name).delete(id)) };
            },
          };
        },
      };
    },
    async startTransaction() {
      const txId = ++transactionCount;
      events.push(['start', txId]);
      const pending = structuredClone(stores);
      return {
        commited: false,
        aborted: false,
        getTransactionId: () => String(txId),
        collection(name) {
          return {
            async add(row) {
              events.push(['add', txId, name, row._id]);
              assert.match(row._id, /^[a-f0-9]{32}_[a-z-]+$/);
              const rows = pending.get(name);
              assert.equal(rows.has(row._id), false, 'probe must use distinct ids');
              if (options.genericDuplicateFailure && row.kind === 'duplicate') throw new Error('unclassified-write-error');
              if (!options.allowLogicalDuplicate && name === COLLECTIONS.trades
                  && [...rows.values()].some(value => value.objectId === row.objectId && value.round === row.round)) {
                throw LOGICAL_CONFLICT;
              }
              rows.set(row._id, { ...row });
              const id = options.invalidReceipt && row.kind === 'receipt' ? 'wrong-id' : row._id;
              return { id, inserted: 1, ok: 1 };
            },
          };
        },
        async commit() {
          events.push(['commit', txId]);
          stores = pending;
          this.commited = true;
          if (options.lostCommitResponse) throw new Error('simulated-response-lost-after-commit');
          return { requestId: 'commit-' + txId };
        },
        async rollback() {
          events.push(['rollback', txId]);
          if (options.failedRollback && txId === 4) throw new Error('simulated-rollback-unknown');
          this.aborted = true;
          if (options.changeOwnerBeforeCleanup && txId === 4) {
            stores.get(COLLECTIONS.receipts).get(RUN_ID + '_second-receipt').runId = 'foreign-run';
          }
          return { requestId: 'rollback-' + txId };
        },
      };
    },
  };
  const ports = {
    runAtomic: createCloudBasePrivateAddressBookTransactionRunner(db),
    requireAddReceipt: requireSingleDocumentAddReceipt,
    isLogicalConflict: error => error === LOGICAL_CONFLICT,
  };
  return {
    db,
    ports,
    events,
    rows: () => [...stores.values()].flatMap(records => [...records.values()]),
    seed: (collection, data) => stores.get(collection).set(data._id, data),
  };
}

test('FR00-20 rejects a wrong environment, a malformed run id and a missing local driver', async () => {
  await assert.rejects(run({ env: 'wrong' }, RUN_ID), /target-environment-not-confirmed/);
  await assert.rejects(run({ env: ENVIRONMENT_ID }, 'bad'), /invalid-run-id/);
  const { db, events } = createDatabase();
  await assert.rejects(run(db, RUN_ID), /local-driver-required/);
  assert.deepEqual(events, []);
});

test('FR00-20 proves both committed rounds, rejected duplicate, rollback and complete exact-id cleanup in the local model', async () => {
  const { db, ports, events, rows, seed } = createDatabase();
  const unrelated = { _id: 'keep', runId: 'another-run', objectId: 'other', round: 1 };
  seed(COLLECTIONS.trades, unrelated);
  const result = await run(db, RUN_ID, ports);
  assert.deepEqual(result, {
    ok: true,
    environmentId: ENVIRONMENT_ID,
    checks: ['commit-readback', 'logical-duplicate-absent', 'separate-round-committed', 'rollback-absent', 'cleanup-confirmed'],
    cleanedCount: 5,
  });
  assert.deepEqual(rows(), [unrelated]);
  assert.deepEqual(events.filter(([action]) => action === 'remove').map(([, name, id]) => [name, id]), [
    [COLLECTIONS.receipts, RUN_ID + '_second-receipt'],
    [COLLECTIONS.trades, RUN_ID + '_second-trade'],
    [COLLECTIONS.receipts, RUN_ID + '_receipt'],
    [COLLECTIONS.trades, RUN_ID + '_trade'],
    [COLLECTIONS.fixture, RUN_ID + '_fixture'],
  ]);
});

test('FR00-20 checks all planned ids before issuing writes, including the receipt', async () => {
  const { db, ports, events, rows, seed } = createDatabase();
  const occupied = { _id: RUN_ID + '_receipt', runId: 'foreign-owner', synthetic: true };
  seed(COLLECTIONS.receipts, occupied);
  await assert.rejects(run(db, RUN_ID, ports), /run-id-collision/);
  assert(events.every(([action]) => action === 'read'));
  assert.deepEqual(rows(), [occupied]);
});

test('FR00-20 deployed mode retains its run marker and refuses replay before a write', async () => {
  const { db, ports, events, rows } = createDatabase();
  const guardedPorts = { ...ports, retainRunMarker: true };
  const result = await run(db, RUN_ID, guardedPorts);
  assert.equal(result.cleanedCount, 4);
  assert.equal(result.retainedRunMarker, RUN_ID + '_fixture');
  assert.deepEqual(rows().map(record => record._id), [RUN_ID + '_fixture']);
  const beforeReplay = events.length;
  await assert.rejects(run(db, RUN_ID, guardedPorts), /run-id-collision/);
  assert(events.slice(beforeReplay).every(([action]) => action === 'read'));
});

test('FR00-20 rolls back partial staging if an insert receipt does not identify the requested row', async () => {
  const { db, ports, events, rows } = createDatabase({ invalidReceipt: true });
  await assert.rejects(run(db, RUN_ID, ports), /insert-id-mismatch/);
  assert.deepEqual(events.at(-1), ['rollback', 1]);
  assert.deepEqual(rows(), []);
});

test('FR00-20 fails if a duplicate was committed and cleans both committed trades by exact id', async () => {
  const { db, ports, events, rows } = createDatabase({ allowLogicalDuplicate: true });
  await assert.rejects(run(db, RUN_ID, ports), /logical-unique-index-not-enforced/);
  assert.equal(events.filter(([action]) => action === 'start').length, 2);
  assert.deepEqual(rows(), []);
});

test('FR00-20 does not mistake an unrelated write failure for a logical duplicate', async () => {
  const { db, ports, events } = createDatabase({ genericDuplicateFailure: true });
  await assert.rejects(run(db, RUN_ID, ports), /unclassified-write-error/);
  assert.deepEqual(events.at(-1), ['rollback', 2]);
  assert(!events.some(([action]) => action === 'remove'));
});

test('FR00-20 stops immediately when the first commit may have applied but its response was lost', async () => {
  const { db, ports, events, rows } = createDatabase({ lostCommitResponse: true });
  await assert.rejects(run(db, RUN_ID, ports), {
    code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN',
  });
  assert.deepEqual(events.at(-1), ['commit', 1]);
  assert.equal(rows().length, 3, 'committed records model a response lost after commit');
  assert(!events.some(([action]) => action === 'rollback' || action === 'remove'));
});

test('FR00-20 stops on unknown rollback or changed ownership before cleanup', async (context) => {
  await context.test('unknown rollback', async () => {
    const { db, ports, events } = createDatabase({ failedRollback: true });
    await assert.rejects(run(db, RUN_ID, ports), {
      code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN',
    });
    assert.deepEqual(events.at(-1), ['rollback', 4]);
    assert(!events.some(([action]) => action === 'remove'));
  });

  await context.test('changed ownership', async () => {
    const { db, ports, events, rows } = createDatabase({ changeOwnerBeforeCleanup: true });
    await assert.rejects(run(db, RUN_ID, ports), /cleanup-ownership-unconfirmed/);
    assert(!events.some(([action]) => action === 'remove'));
    assert(rows().some(row => row.runId === 'foreign-run'));
  });
});
