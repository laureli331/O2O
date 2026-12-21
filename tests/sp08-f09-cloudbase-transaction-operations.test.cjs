'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const filePath = path.join(root, relativePath);
  if (cache.has(filePath)) return cache.get(filePath).exports;
  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filePath,
  }).outputText;
  const loaded = { exports: {} };
  cache.set(filePath, loaded);
  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(loaded.exports, localRequire, loaded);
  return loaded.exports;
}

function createTransaction(results) {
  const calls = [];
  return {
    calls,
    transaction: {
      getTransactionId() { return 'synthetic-transaction'; },
      collection(name) {
        return {
          async add(data) {
            calls.push({ method: 'add', collection: name, data });
            return results.add;
          },
          doc(documentId) {
            return {
              async set(data) {
                calls.push({ method: 'set', collection: name, documentId, data });
                return results.set;
              },
              async update(data) {
                calls.push({ method: 'update', collection: name, documentId, data });
                return results.update;
              },
              async remove() {
                calls.push({ method: 'remove', collection: name, documentId });
                return results.remove;
              },
            };
          },
        };
      },
    },
  };
}

test('F09 CloudBase transaction operations confirm add, upsert, update, and delete receipts', async () => {
  const { createCloudBasePrivateAddressBookTransactionOperations } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  const fake = createTransaction({
    add: { id: 'idem-a', inserted: 1, ok: 1, requestId: 'req-add' },
    set: { updated: 0, upserted: [{ _id: 'owner-a' }], requestId: 'req-set' },
    update: { updated: 1, requestId: 'req-update' },
    remove: { deleted: '1', requestId: 'req-delete' },
  });
  const operations = createCloudBasePrivateAddressBookTransactionOperations();

  await operations.addDocument(fake.transaction, 'f09_command_idempotency', { _id: 'idem-a', payloadDigest: 'a'.repeat(64) });
  await operations.setDocument(fake.transaction, 'f09_owner_controls', 'owner-a', {
    _id: 'owner-a', accountId: 'acct-a', defaultAddressId: null,
  });
  await operations.updateDocument(fake.transaction, 'f09_address_entries', 'address-a', { version: 2 });
  await operations.deleteDocument(fake.transaction, 'f09_address_entries', 'address-a');

  assert.deepEqual(fake.calls, [
    { method: 'add', collection: 'f09_command_idempotency', data: { _id: 'idem-a', payloadDigest: 'a'.repeat(64) } },
    { method: 'set', collection: 'f09_owner_controls', documentId: 'owner-a', data: { accountId: 'acct-a', defaultAddressId: null } },
    { method: 'update', collection: 'f09_address_entries', documentId: 'address-a', data: { version: 2 } },
    { method: 'remove', collection: 'f09_address_entries', documentId: 'address-a' },
  ]);
});

test('FR00-12 selection trade insert is create-only and validates the transaction receipt', async () => {
  const { createCloudBaseRequestSelectionTradeInsert } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/request-selection-cloudbase-trade.ts',
  );
  const trade = { objectId: 'object-a', round: 2, publisherAccountId: 'publisher-a', applicationId: 'application-a', applicantAccountId: 'applicant-a', commissionPolicyVersion: 'v1', commissionTerms: { rateBasisPoints: 500 } };
  const hash = () => 'a'.repeat(64);
  const calls = [];
  const transaction = { collection(name) { return { async add(data) { calls.push({ name, data }); return { id: data._id, inserted: 1, ok: 1 }; } }; } };
  const insert = createCloudBaseRequestSelectionTradeInsert('injected-trades', hash);
  const id = await insert(transaction, trade);
  assert.equal(id, calls[0].data._id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'injected-trades');
  assert.deepEqual(calls[0].data, { ...trade, _id: id });

  for (const receipt of [{ code: 'DATABASE_DUPLICATE_WRITE' }, { id: 'wrong-id', inserted: 1, ok: 1 }]) {
    let count = 0;
    const tx = { collection() { return { async add() { count += 1; return receipt; } }; } };
    await assert.rejects(insert(tx, trade));
    assert.equal(count, 1);
  }
  let thrownCount = 0;
  const throwingTx = { collection() { return { async add() { thrownCount += 1; throw new Error('synthetic conflict'); } }; } };
  await assert.rejects(insert(throwingTx, trade), /synthetic conflict/);
  assert.equal(thrownCount, 1);
});

test('FR00-14 selection receipt insert projects seven fields and is create-only', async () => {
  const { createCloudBaseRequestSelectionReceiptInsert } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/request-selection-cloudbase-receipt.ts',
  );
  const receipt = { accountId: 'acct', objectId: 'obj', requestId: 'req', digest: 'a'.repeat(64), round: 2, transactionId: 'txn', operationKey: 'secret-original', extra: 'drop-me' };
  const calls = [];
  const insert = createCloudBaseRequestSelectionReceiptInsert('sp08_selection_receipts');
  await insert({ collection(name) { return { async add(data) { calls.push({ name, data }); return { id: data._id, inserted: 1, ok: 1 }; } }; } }, 'stable-key', receipt);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'sp08_selection_receipts');
  assert.deepEqual(calls[0].data, { _id: 'stable-key', accountId: 'acct', objectId: 'obj', requestId: 'req', digest: 'a'.repeat(64), round: 2, transactionId: 'txn' });
  for (const result of [{ code: 'DATABASE_DUPLICATE_WRITE' }, { id: 'wrong', inserted: 1, ok: 1 }]) {
    let count = 0;
    await assert.rejects(insert({ collection() { return { async add() { count += 1; return result; } }; } }, 'stable-key', receipt));
    assert.equal(count, 1);
  }
  let thrown = 0;
  await assert.rejects(insert({ collection() { return { async add() { thrown += 1; throw new Error('conflict'); } }; } }, 'stable-key', receipt), /conflict/);
  assert.equal(thrown, 1);
  assert.throws(() => createCloudBaseRequestSelectionReceiptInsert('other_collection'));
});

test('FR00-15 reads only the stable receipt document and rejects malformed SDK results', async () => {
  const { readCloudBaseRequestSelectionReceipt } = loadTypeScriptModule('apps/cloud-functions/src/adapters/request-selection-cloudbase-receipt.ts');
  const calls = [];
  const tx = { getTransactionId: () => 'synthetic-tx', collection(name) { return { doc(id) { calls.push([name, id]); return { async get() { return { data: { _id: id, accountId: 'a', objectId: 'o', requestId: 'r', digest: 'd', round: 1, transactionId: 't', extra: 'drop' } }; } }; } }; } };
  assert.deepEqual(await readCloudBaseRequestSelectionReceipt(tx, 'stable-id'), { _id: 'stable-id', accountId: 'a', objectId: 'o', requestId: 'r', digest: 'd', round: 1, transactionId: 't' });
  assert.deepEqual(calls, [['sp08_selection_receipts', 'stable-id']]);
  await assert.rejects(readCloudBaseRequestSelectionReceipt({ ...tx, collection() { return { doc() { return { async get() { return { code: 'FAILED', data: null }; } }; } }; } }, 'stable-id'));
});

test('FR00-16 verifies demand ownership in the same view before reading the receipt', async () => {
  const { queryCloudBaseRequestSelection } = loadTypeScriptModule('apps/cloud-functions/src/adapters/request-selection-cloudbase-query.ts');
  const { createIdempotencyDocumentId } = loadTypeScriptModule('packages/shared/src/contracts/idempotency.ts');
  const command = { protocolVersion: 1, objectId: 'obj', operation: 'request.select', operationKey: 'op', requestId: 'request-1', expectedVersion: 1, payload: { applicationId: 'app', acceptedTimeVersion: 1 } };
  const sha = (value) => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const { documentId } = createIdempotencyDocumentId({ trustedScope: JSON.stringify(['acct', 'obj']), operation: 'request.select', operationKey: 'op' }, sha);
  const events = [];
  const view = { getTransactionId: () => 'view-tx', collection(name) { return { doc(id) { events.push(['receipt-read', name, id]); return { async get() { return { data: null }; } }; } }; } };
  const ports = {
    expectedWechatAppId: 'wx-test', sha256Utf8Hex: sha, runReadOnly: (work) => work(view),
    readVerifiedWechatIdentity: async () => ({ appId: 'wx-test', openId: 'openid' }),
    findBindingsForRead: async (sameView) => { assert.equal(sameView, view); return [{ accountId: 'acct', appId: 'wx-test', openId: 'openid' }]; },
    readDemandForQuery: async (sameView, id) => { assert.equal(sameView, view); events.push(['demand', id]); return { objectId: id, ownerAccountId: 'acct' }; },
  };
  assert.deepEqual(await queryCloudBaseRequestSelection(command, ports), { kind: 'unknown', requestId: 'request-1' });
  assert.deepEqual(events, [['demand', 'obj'], ['receipt-read', 'sp08_selection_receipts', documentId]]);
  events.length = 0;
  assert.deepEqual(await queryCloudBaseRequestSelection(command, { ...ports, readDemandForQuery: async () => ({ objectId: 'obj', ownerAccountId: 'other' }) }), { kind: 'forbidden' });
  assert.deepEqual(events, []);
});

test('FR00-17 composes submit add/read adapters in one synthetic transaction and replays without adds', async () => {
  const { createCloudBaseRequestSelectionSubmit } = loadTypeScriptModule('apps/cloud-functions/src/adapters/request-selection-cloudbase-submit.ts');
  const sha = (value) => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const input = { protocolVersion: 1, requestId: 'req-1', objectId: 'demand-1', operation: 'request.select', operationKey: 'op-key', expectedVersion: 1, payload: { applicationId: 'application-1', acceptedTimeVersion: 1 } };
  const persisted = new Map();
  const calls = [];
  let transaction;
  let failTrade = false;
  const injected = {
    expectedWechatAppId: 'app', sha256Utf8Hex: sha, nowMilliseconds: () => 100,
    readVerifiedWechatIdentity: async () => ({ appId: 'app', openId: 'publisher' }),
    async runAtomic(work) {
      const tx = { getTransactionId: () => 'synthetic-selection-tx', commit: async () => ({}), rollback: async () => ({}), commited: false, aborted: false,
        collection(name) { return { doc(id) { return { async get() { assert.equal(transaction, tx); calls.push(['get', name, id]); return { data: persisted.get(`${name}:${id}`) ?? null }; } }; }, async add(data) {
          assert.equal(transaction, tx);
          calls.push(['add', name, data]);
          if (name === 'sp08_selection_trades' && failTrade) throw new Error('synthetic add failure');
          if (name === 'sp08_selection_trades') persisted.set(`${name}:${data._id}`, data);
          if (name === 'sp08_selection_receipts') persisted.set(`${name}:${data._id}`, data);
          return { id: data._id, inserted: 1, ok: 1 };
        } }; } };
      transaction = tx;
      return work(tx);
    },
    findBindingsForWrite: async (tx) => { assert.equal(tx, transaction); return [{ appId: 'app', openId: 'publisher', accountId: 'owner' }]; },
    readDemandForWrite: async (tx, id) => { assert.equal(tx, transaction); return { objectId: id, ownerAccountId: 'owner', round: 1, version: 1, openForSelection: true }; },
    readPublisherQualification: async () => ({ accountId: 'owner', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } }),
    readSelectionFacts: async (tx, demand, applicationId) => { assert.equal(tx, transaction); return { demandId: demand.objectId, applicationDemandId: demand.objectId, demandVersion: 1, timeVersion: 1, applicationAcceptedDemandVersion: 1, applicationAcceptedTimeVersion: 1, serviceStartsAtEpochMs: 200, serviceExpiresAtEpochMs: 300, applicationId, applicationIsActive: true, applicationActorId: 'applicant', demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.30' }; },
    readAccountControl: async (_tx, accountId) => ({ accountId, revision: 0 }),
    updateAccountControlIfCurrent: async () => 1,
    selectDemandIfCurrent: async () => 1,
    selectApplicationIfCurrent: async () => 1,
    insertAuthorization: async (tx) => { assert.equal(tx, transaction); },
    insertNotificationIntent: async (tx) => { assert.equal(tx, transaction); },
  };
  const submit = createCloudBaseRequestSelectionSubmit(sha, injected);
  assert.equal((await submit(input)).kind, 'selected');
  const firstAdds = calls.filter(([kind]) => kind === 'add');
  assert.deepEqual(firstAdds.map(([, name]) => name), ['sp08_selection_trades', 'sp08_selection_receipts']);
  const { createRequestSelectionRoundDocumentId } = loadTypeScriptModule('packages/shared/src/contracts/idempotency.ts');
  assert.equal(firstAdds[0][2]._id, createRequestSelectionRoundDocumentId('demand-1', 1, sha).documentId);
  const tradeId = firstAdds[0][2]._id;
  const receiptId = firstAdds[1][2]._id;
  assert.equal(persisted.get(`sp08_selection_receipts:${receiptId}`).transactionId, tradeId);
  const readsBeforeReplay = calls.filter(([kind]) => kind === 'get').length;
  assert.equal((await submit(input)).kind, 'replayed');
  assert.equal(calls.filter(([kind]) => kind === 'add').length, 2);
  assert.equal(calls.filter(([kind]) => kind === 'get').length, readsBeforeReplay + 1);
  calls.length = 0;
  failTrade = true;
  await assert.rejects(submit({ ...input, operationKey: 'another-key' }), /synthetic add failure/);
  assert.deepEqual(calls.filter(([kind]) => kind === 'add').map(([, name]) => name), ['sp08_selection_trades']);
});

test('F09 CloudBase transaction operations reject unconfirmed SDK results and invalid payloads', async (context) => {
  const { createCloudBasePrivateAddressBookTransactionOperations } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  const cases = [
    ['add error-shaped receipt', { add: { code: 'DATABASE_DUPLICATE_WRITE' } }, (ops, tx) => ops.addDocument(tx, 'f09_command_idempotency', { _id: 'idem-a' })],
    ['add different returned ID', { add: { id: 'other-id', inserted: 1, ok: 1 } }, (ops, tx) => ops.addDocument(tx, 'f09_command_idempotency', { _id: 'idem-a' })],
    ['set error-shaped result', { set: { code: 'DATABASE_REQUEST_FAILED' } }, (ops, tx) => ops.setDocument(tx, 'f09_owner_controls', 'owner-a', { _id: 'owner-a' })],
    ['set without confirmed update or upsert', { set: { updated: 0, upserted: [] } }, (ops, tx) => ops.setDocument(tx, 'f09_owner_controls', 'owner-a', { _id: 'owner-a' })],
    ['update count is not one', { update: { updated: 0 } }, (ops, tx) => ops.updateDocument(tx, 'f09_address_entries', 'address-a', { version: 2 })],
    ['delete count is not one', { remove: { deleted: 0 } }, (ops, tx) => ops.deleteDocument(tx, 'f09_address_entries', 'address-a')],
  ];
  for (const [name, results, invoke] of cases) {
    await context.test(name, async () => {
      const fake = createTransaction(results);
      await assert.rejects(invoke(createCloudBasePrivateAddressBookTransactionOperations(), fake.transaction), {
        code: name === 'add error-shaped receipt' ? 'CLOUDBASE_ADD_UNCONFIRMED' : 'CLOUDBASE_F09_WRITE_UNCONFIRMED',
      });
    });
  }

  const fake = createTransaction({});
  const operations = createCloudBasePrivateAddressBookTransactionOperations();
  await assert.rejects(operations.setDocument(fake.transaction, 'f09_owner_controls', 'owner-a', { _id: 'other-id' }), {
    code: 'CLOUDBASE_F09_WRITE_UNCONFIRMED',
  });
  await assert.rejects(operations.updateDocument(fake.transaction, 'f09_address_entries', 'address-a', { _id: 'address-a' }), {
    code: 'CLOUDBASE_F09_WRITE_UNCONFIRMED',
  });
  await assert.rejects(operations.updateDocument(fake.transaction, 'f09_address_entries', 'address-a', {}), {
    code: 'CLOUDBASE_F09_WRITE_UNCONFIRMED',
  });
});

test('locked CloudBase SDK builds F09 transaction add, set, update, and remove requests through a local request stub', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'apps/cloud-functions/package.json'), 'utf8'));
  assert.equal(manifest.dependencies['@cloudbase/node-sdk'], '3.18.7');
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  assert.equal(cloudbaseSdk.version, '3.18.7');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const calls = [];
  requester.request = async ({ params }) => {
    calls.push(params);
    if (params.action === 'database.startTransaction') return { transactionId: 'offline-f09-tx' };
    if (params.action === 'database.insertDocument') {
      return { data: { insertedIds: ['idem-a'] }, requestId: 'req-add' };
    }
    if (params.action === 'database.modifyDocument') {
      if (JSON.parse(params.data).$set) return { data: { updated: 1 }, requestId: 'req-update' };
      return { data: { updated: 0, upsert_id: 'owner-a' }, requestId: 'req-set' };
    }
    if (params.action === 'database.removeDocument') return { data: { deleted: 1 }, requestId: 'req-remove' };
    throw new Error(`unexpected SDK action: ${params.action}`);
  };

  try {
    const db = cloudbaseSdk.init({ env: 'offline-f09-write-adapter' }).database();
    const transaction = await db.startTransaction();
    const operations = loadTypeScriptModule(
      'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
    ).createCloudBasePrivateAddressBookTransactionOperations();
    await operations.addDocument(transaction, 'f09_command_idempotency', { _id: 'idem-a', payloadDigest: 'a'.repeat(64) });
    await operations.setDocument(transaction, 'f09_owner_controls', 'owner-a', { _id: 'owner-a', accountId: 'acct-a' });
    await operations.updateDocument(transaction, 'f09_address_entries', 'address-a', { version: 2 });
    await operations.deleteDocument(transaction, 'f09_address_entries', 'address-a');

    assert.deepEqual(calls.map(({ action }) => action), [
      'database.startTransaction', 'database.insertDocument', 'database.modifyDocument',
      'database.modifyDocument', 'database.removeDocument',
    ]);
    assert.ok(calls.slice(1).every(({ transactionId }) => transactionId === 'offline-f09-tx'));
    assert.equal(JSON.parse(calls[1].data[0])._id, 'idem-a');
    assert.deepEqual(JSON.parse(calls[2].data), { accountId: 'acct-a' });
    assert.deepEqual(JSON.parse(calls[2].query), { _id: 'owner-a' });
    assert.deepEqual(JSON.parse(calls[3].data), { $set: { version: { $numberInt: '2' } } });
    assert.deepEqual(JSON.parse(calls[4].query), { _id: 'address-a' });
  } finally {
    requester.request = originalRequest;
  }
});

test('SP09 locked CloudBase SDK serializes document and conditional updates with different transaction scope', async () => {
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  assert.equal(cloudbaseSdk.version, '3.18.7');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const calls = [];
  requester.request = async ({ params }) => {
    calls.push(params);
    if (params.action === 'database.startTransaction') return { transactionId: 'offline-sp09-control' };
    if (params.action === 'database.modifyDocument') return { data: { updated: 1 }, requestId: 'synthetic-update' };
    if (params.action === 'database.abortTransaction') return { requestId: 'synthetic-abort' };
    throw new Error(`unexpected local SDK action: ${params.action}`);
  };

  try {
    const database = cloudbaseSdk.init({ env: 'offline-sp09-only' }).database();
    const transaction = await database.startTransaction();
    const controls = transaction.collection('synthetic_account_controls');
    const recordId = 'synthetic-control';
    await controls.doc(recordId).update({ revision: 8 });
    await controls.where({ _id: recordId, revision: 7 }).update({ revision: 8 });
    await transaction.rollback();

    assert.deepEqual(calls.map(({ action }) => action), ['database.startTransaction',
      'database.modifyDocument', 'database.modifyDocument', 'database.abortTransaction']);
    const [, documentUpdate, conditionalUpdate] = calls;
    assert.equal(documentUpdate.transactionId, 'offline-sp09-control');
    assert.deepEqual(JSON.parse(documentUpdate.query), { _id: recordId });
    assert.equal(documentUpdate.multi, false);
    assert.equal(conditionalUpdate.transactionId, undefined);
    assert.deepEqual(JSON.parse(conditionalUpdate.query), { _id: recordId, revision: { $numberInt: '7' } });
    assert.deepEqual(JSON.parse(documentUpdate.data), JSON.parse(conditionalUpdate.data));
  } finally {
    requester.request = originalRequest;
  }
});

test('locked CloudBase runTransaction retries a conflict in a new transaction ID without locally issuing rollback first', async () => {
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const calls = [];
  let transactionSequence = 0;
  requester.request = async ({ params }) => {
    calls.push(params.action);
    if (params.action === 'database.startTransaction') {
      transactionSequence += 1;
      return { transactionId: `offline-conflict-tx-${transactionSequence}` };
    }
    if (params.action === 'database.commitTransaction' || params.action === 'database.abortTransaction') return {};
    throw new Error(`unexpected SDK action: ${params.action}`);
  };

  try {
    const db = cloudbaseSdk.init({ env: 'offline-f09-conflict-retry' }).database();
    const callbackTransactionIds = [];
    let callbackCount = 0;
    const result = await db.runTransaction(async (transaction) => {
      callbackCount += 1;
      callbackTransactionIds.push(transaction.getTransactionId());
      if (callbackCount === 1) {
        throw Object.assign(new Error('synthetic conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' });
      }
      return 'committed-candidate';
    });

    assert.equal(callbackCount, 2);
    assert.deepEqual(callbackTransactionIds, ['offline-conflict-tx-1', 'offline-conflict-tx-2']);
    assert.deepEqual(calls, [
      'database.startTransaction',
      'database.startTransaction',
      'database.commitTransaction',
    ]);
    assert.equal(result, 'committed-candidate');
  } finally {
    requester.request = originalRequest;
  }
});
