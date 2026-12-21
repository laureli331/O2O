'use strict';

const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { EJSON } = require('bson');
const { buildSync } = require('esbuild');
const sdk = require('@cloudbase/node-sdk');
const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');

const { outputFiles: [bundle] } = buildSync({
  stdin: { resolveDir: join(__dirname, '..'), contents: `
    export * from './apps/cloud-functions/src/adapters/request-selection-sp09-local.ts';
    export * from './apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts';
    export * from './apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts';
    export * from './packages/shared/src/application/claim-account-write-control.ts';
    export * from './packages/shared/src/application/run-account-identity-cleanup.ts';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createLocalSp09RequestSelection, createCloudBaseIdentityWithdrawal, sp09IdentityCollections: tables,
  sp09BindingDocumentId, createCloudBaseSp09AccountAccess, createCloudBasePrivateAddressBookTransactionRunner,
  claimAccountWriteControl, runAccountIdentityCleanup } = loaded.exports;

const appId = 'wx0000000000000001';
const owner = 'owner';
const command = { protocolVersion: 1, requestId: 'test-request', objectId: 'demand-1', operation: 'request.select',
  operationKey: 'test-operation', expectedVersion: 1, payload: { applicationId: 'application-1', acceptedTimeVersion: 1 } };
const bindingId = (openId) => sp09BindingDocumentId({ appId, openId });
const targets = ['test_demands', 'test_applications', 'sp08_selection_trades', 'test_authorizations',
  'test_notifications', 'sp08_selection_receipts'];

function latch() {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  return { waiting, release };
}

function fixture(context, demandKind) {
  assert.equal(sdk.version, '3.18.7');
  const originalRequest = requester.request;
  context.after(() => { requester.request = originalRequest; });
  const calls = [];
  const records = new Map();
  const sessions = new Map();
  const key = (name, id) => `${name}/${id}`;
  const seed = (name, id, fields) => records.set(key(name, id), { _id: id, ...fields });
  const read = (name, id) => records.get(key(name, id));
  const businessState = () => structuredClone([...records].filter(([id]) => targets.some((name) => id.startsWith(`${name}/`))));
  seed(tables.bindings, bindingId('publisher'), { appId, openId: 'publisher', active: true, accountId: owner });
  seed(tables.bindings, bindingId('visitor'), { appId, openId: 'visitor', active: true, accountId: 'other' });
  seed(tables.controls, owner, { accountId: owner, revision: 0 });
  seed(tables.qualifications, owner, { accountId: owner, identityVersion: 1, phoneVerification: 'verified',
    identity: { state: 'verified', completedYears: 26 } });
  seed('test_demands', command.objectId, { objectId: command.objectId, ownerAccountId: owner, round: 1, version: 1, openForSelection: true });
  seed('test_applications', command.payload.applicationId, { selected: false });

  let nextSession = 0;
  let controlUpdateReply;
  let currentContext = { APPID: appId, OPENID: 'publisher' };
  let beforeFacts;
  requester.request = async ({ params }) => {
    const { action, collectionName: name, transactionId } = params;
    const id = params.query && EJSON.parse(params.query)._id;
    calls.push({ action, name, id, transactionId, params });
    const requestId = `test-${calls.length}`;
    if (action === 'database.startTransaction') {
      const transactionId = `test-transaction-${++nextSession}`;
      sessions.set(transactionId, { snapshot: structuredClone(records), writes: new Map() });
      return { transactionId, requestId };
    }
    const session = sessions.get(transactionId);
    assert.ok(session, 'every SDK request uses an open transaction');
    if (action === 'database.abortTransaction' || action === 'database.commitTransaction') {
      if (action === 'database.commitTransaction') {
        for (const [id, row] of session.writes) records.set(id, row);
      }
      sessions.delete(transactionId);
      return { requestId };
    }
    const rowKey = key(name, id);
    const existing = session.writes.get(rowKey) ?? session.snapshot.get(rowKey);
    if (action === 'database.getDocument') return { data: { list: existing ? [JSON.stringify(existing)] : [] }, requestId };
    if (action === 'database.modifyDocument') {
      if (name === tables.controls) {
        assert.equal(params.upsert, false);
        if (controlUpdateReply) return { ...controlUpdateReply, requestId };
        if (records.get(rowKey)?.revision !== existing?.revision) return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId };
      }
      if (!existing) return { data: { updated: 0 }, requestId };
      const update = EJSON.parse(params.data);
      session.writes.set(rowKey, params.merge ? { ...existing, ...update.$set } : { _id: id, ...update });
      return { data: { updated: 1 }, requestId };
    }
    assert.equal(action, 'database.insertDocument');
    const [row] = params.data.map((value) => EJSON.parse(value));
    session.writes.set(key(name, row._id), row);
    return { data: { insertedIds: [row._id] }, requestId };
  };

  const database = sdk.init({ env: 'offline-fr00-22-only' }).database();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  const get = async (view, name, id) => (await view.collection(name).doc(id).get()).data;
  const service = createLocalSp09RequestSelection(database, {
    expectedWechatAppId: appId, getWXContext: () => currentContext, nowMilliseconds: () => 100,
    business: {
      readDemandForWrite: (tx, id) => get(tx, 'test_demands', id),
      async readSelectionFacts(tx, demand, applicationId) {
        const application = await get(tx, 'test_applications', applicationId);
        await beforeFacts?.();
        return { demandKind, demandId: demand.objectId, applicationDemandId: demand.objectId, applicationId,
          applicationIsActive: application?.selected === false, applicationActorId: 'applicant', demandVersion: 1, timeVersion: 1,
          applicationAcceptedDemandVersion: 1, applicationAcceptedTimeVersion: 1, serviceStartsAtEpochMs: 200,
          serviceExpiresAtEpochMs: 300, errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.30' };
      },
      selectDemandIfCurrent: async (tx, demand) => (await tx.collection('test_demands').doc(demand.objectId)
        .update({ version: 2, openForSelection: false })).updated,
      selectApplicationIfCurrent: async (tx, _demand, facts) => (await tx.collection('test_applications').doc(facts.applicationId)
        .update({ selected: true })).updated,
      insertAuthorization: (tx, id) => tx.collection('test_authorizations').add({ _id: id }),
      insertNotificationIntent: (tx, id) => tx.collection('test_notifications').add({ _id: id }),
    },
    recovery: { runReadOnly: runAtomic, readDemandForQuery: (view, id) => get(view, 'test_demands', id) },
  });
  const cleanup = { accountId: owner, operationId: 'test-withdrawal', kind: 'withdraw-identity-consent',
    identityVersion: 1, credentialDigest: 'synthetic' };
  const withdrawal = createCloudBaseIdentityWithdrawal(database, tables, {
    expectedWechatAppId: appId, readVerifiedWechatIdentity: async () => ({ appId, openId: 'publisher' }), clock: () => 100,
  });
  const { writeControl } = createCloudBaseSp09AccountAccess(tables);
  return { calls, seed, read, businessState, service,
    removeFixture: (name, id) => records.delete(key(name, id)),
    pauseBeforeFacts: (pause) => { beforeFacts = pause; },
    setContext: (value) => { currentContext = value; },
    setControlUpdateReply: (value) => { controlUpdateReply = value; },
    withdraw: () => runAccountIdentityCleanup(cleanup, withdrawal.dependencies.transactionPorts(cleanup)),
    rebind: () => runAtomic(async (tx) => {
      await claimAccountWriteControl(tx, owner, writeControl);
      const result = await tx.collection(tables.bindings).doc(bindingId('publisher')).update({ accountId: 'other' });
      assert.equal(result.updated, 1);
    }),
  };
}

const receiptWasRead = (calls) => calls.some(({ action, name }) => action === 'database.getDocument' && name === 'sp08_selection_receipts');

test('FR00-22 verifies both TX02 submit orders against withdrawal and simulated rebind', async (context) => {
  for (const kind of ['repair', 'errand']) {
    for (const change of ['withdraw', 'rebind']) {
      await context.test(`${kind}: ${change} commits first`, async (t) => {
        const f = fixture(t, kind);
        const baseline = f.businessState();
        const started = latch();
        const proceed = latch();
        f.pauseBeforeFacts(async () => { started.release(); await proceed.waiting; });
        const pending = f.service.submit(command);
        await Promise.race([started.waiting, pending.then(() => assert.fail('selection did not pause'))]);
        try { await f[change](); } finally { proceed.release(); }
        await assert.rejects(pending, /SP09_IDENTITY_SDK_RECEIPT_UNCONFIRMED/);
        assert.deepEqual(f.businessState(), baseline);
        assert.equal(f.read(tables.controls, owner).revision, 1);
        const [, write] = f.calls.filter(({ action, name }) => action === 'database.modifyDocument' && name === tables.controls);
        const oldRequests = f.calls.filter(({ transactionId }) => transactionId === write.transactionId);
        assert.deepEqual(oldRequests.filter(({ action, name }) => action === 'database.getDocument'
          && [tables.bindings, tables.qualifications, tables.controls].includes(name)).map(({ name }) => name),
        [tables.bindings, tables.qualifications, tables.controls, tables.controls]);
        assert.deepEqual(EJSON.parse(write.params.data), { $set: { revision: 1 } });
        assert.equal(oldRequests.at(-1).action, 'database.abortTransaction');
        assert.deepEqual(await f.service.submit(command), { kind: 'forbidden' });
        assert.deepEqual(f.businessState(), baseline);
      });
      await context.test(`${kind}: selection commits before ${change}`, async (t) => {
        const f = fixture(t, kind);
        const selected = await f.service.submit(command);
        assert.equal(selected.kind, 'selected');
        assert.equal(f.businessState().length, targets.length);
        assert.equal(f.read('test_demands', command.objectId).openForSelection, false);
        assert.equal(f.read('test_applications', command.payload.applicationId).selected, true);
        assert.equal(f.read('sp08_selection_trades', selected.transactionId).publisherAccountId, owner);
        assert.ok(f.read('test_authorizations', selected.transactionId));
        assert.ok(f.read('test_notifications', selected.transactionId));
        const selectedState = f.businessState();
        await f[change]();
        assert.equal(f.read(tables.controls, owner).revision, 2);
        assert.deepEqual(await f.service.submit({ ...command, operationKey: 'new-operation', expectedVersion: 2 }), { kind: 'forbidden' });

        let offset = f.calls.length;
        if (change === 'rebind') {
          assert.deepEqual(await f.service.query(command), { kind: 'forbidden' });
          assert.equal(receiptWasRead(f.calls.slice(offset)), false);
        } else {
          assert.deepEqual(await f.service.query(command), { ...selected, kind: 'replayed' });
          assert.equal(receiptWasRead(f.calls.slice(offset)), true);
        }
        assert.equal(f.calls.slice(offset).some(({ action }) => action === 'database.modifyDocument' || action === 'database.insertDocument'), false);
        f.setContext({ APPID: appId, OPENID: 'visitor' });
        offset = f.calls.length;
        assert.deepEqual(await f.service.query(command), { kind: 'forbidden' });
        assert.equal(receiptWasRead(f.calls.slice(offset)), false);
        assert.equal(f.calls.slice(offset).some(({ action }) => action === 'database.modifyDocument' || action === 'database.insertDocument'), false);
        assert.deepEqual(f.businessState(), selectedState);
      });
    }
  }
});

test('FR00-22 denies unverified contexts and aborts on malformed or unconfirmed account control', async (context) => {
  const f = fixture(context, 'repair');
  const baseline = f.businessState();
  const { service } = f;
  assert.equal((await service.submit({ ...command, openId: 'publisher' })).kind, 'invalid-command');
  assert.equal((await service.query({ ...command, accountId: owner })).kind, 'invalid-command');
  for (const invalid of [null, { APPID: 'wrong-app', OPENID: 'publisher' }, { APPID: appId, OPENID: 'no-binding' }]) {
    f.setContext(invalid);
    const offset = f.calls.length;
    assert.deepEqual(await service.submit(command), { kind: 'forbidden' });
    assert.deepEqual(await service.query(command), { kind: 'forbidden' });
    assert.equal(receiptWasRead(f.calls.slice(offset)), false);
  }
  f.setContext({ APPID: appId, OPENID: 'publisher' });
  f.seed(tables.bindings, bindingId('publisher'), { appId, openId: 'publisher', accountId: owner, active: false });
  assert.deepEqual(await service.submit(command), { kind: 'forbidden' });
  assert.deepEqual(await service.query(command), { kind: 'forbidden' });
  f.seed(tables.bindings, bindingId('publisher'), { appId, openId: 'other', accountId: owner, active: true });
  assert.deepEqual(await service.query(command), { kind: 'forbidden' });
  f.seed(tables.bindings, bindingId('publisher'), { appId, openId: 'publisher', accountId: owner, active: true });

  f.removeFixture(tables.controls, owner);
  await assert.rejects(service.submit(command), /ACCOUNT_WRITE_CONTROL_UNAVAILABLE/);
  for (const fields of [{ accountId: 'other', revision: 0 }, { accountId: owner, revision: -1 }]) {
    f.seed(tables.controls, owner, fields);
    await assert.rejects(service.submit(command), /ACCOUNT_WRITE_CONTROL_UNAVAILABLE/);
  }
  f.seed(tables.controls, owner, { accountId: owner, revision: 0 });
  for (const count of [0, 2, '1', undefined]) {
    f.setControlUpdateReply({ data: { updated: count } });
    await assert.rejects(service.submit(command), /ACCOUNT_WRITE_CONTROL_UNCONFIRMED/);
  }
  assert.deepEqual(f.businessState(), baseline);
  assert.equal(f.read(tables.controls, owner).revision, 0);
});
