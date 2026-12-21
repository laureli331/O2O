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
    export * from './apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts';
    export * from './apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts';
    export * from './apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts';
    export * from './packages/shared/src/application/claim-account-write-control.ts';
    export * from './packages/shared/src/application/run-account-identity-cleanup.ts';
    export * from './packages/shared/src/contracts/errand-service-fee.ts';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createLocalSp09RequestSelection, createCloudBaseIdentityWithdrawal, sp09IdentityCollections: tables,
  sp09BindingDocumentId, createCloudBaseSp09AccountAccess, createCloudBasePrivateAddressBookTransactionRunner,
  claimAccountWriteControl, runAccountIdentityCleanup, localTx02SelectionCollections, parseErrandServiceFee } = loaded.exports;

const appId = 'wx0000000000000001';
const owner = 'owner';
const command = { protocolVersion: 1, requestId: 'test-request', objectId: 'demand-1', operation: 'request.select',
  operationKey: 'test-operation', expectedVersion: 1, payload: { applicationId: 'application-1', acceptedTimeVersion: 1 } };
const bindingId = (openId) => sp09BindingDocumentId({ appId, openId });
const { demands, applications } = localTx02SelectionCollections;
const targets = [demands, applications, 'sp08_selection_trades', 'test_authorizations',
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
  const qualify = (accountId) => seed(tables.qualifications, accountId, { accountId, identityVersion: 1,
    phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } });
  qualify(owner);
  qualify('applicant');
  seed(demands, command.objectId, { ownerAccountId: owner, kind: demandKind, round: 1, version: 1, status: 'open',
    timeVersion: 1, serviceStartsAtEpochMs: 200, serviceExpiresAtEpochMs: 300, serviceFeeFen: 1230,
    privateAddress: 'private-address', pickupCode: 'private-code' });
  seed(applications, command.payload.applicationId, { objectId: command.objectId, round: 1, status: 'active',
    applicantAccountId: 'applicant', acceptedDemandVersion: 1, acceptedTimeVersion: 1, acceptedServiceFeeFen: 1230 });

  let nextSession = 0;
  let controlUpdateReply;
  let currentContext = { APPID: appId, OPENID: 'publisher' };
  let beforeFacts;
  let failUpdate;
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
    if (action === 'database.getDocument') {
      if (name === tables.qualifications && id !== owner) await beforeFacts?.(transactionId);
      const projection = params.projection && EJSON.parse(params.projection);
      const projected = existing && projection
        ? Object.fromEntries(Object.entries(existing).filter(([field]) => projection[field] === 1)) : existing;
      return { data: { list: projected ? [JSON.stringify(projected)] : [] }, requestId };
    }
    if (action === 'database.modifyDocument') {
      if (name === tables.controls) {
        assert.equal(params.upsert, false);
        if (controlUpdateReply) return { ...controlUpdateReply, requestId };
        if (records.get(rowKey)?.revision !== existing?.revision) return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId };
      }
      if (!existing) return { data: { updated: 0 }, requestId };
      const update = EJSON.parse(params.data);
      session.writes.set(rowKey, params.merge ? { ...existing, ...update.$set } : { _id: id, ...update });
      if (failUpdate?.collection === name) {
        if (failUpdate.receipt === 'throw') throw new Error('synthetic document update failure');
        return { data: { updated: failUpdate.receipt }, requestId };
      }
      return { data: { updated: 1 }, requestId };
    }
    assert.equal(action, 'database.insertDocument');
    const [row] = params.data.map((value) => EJSON.parse(value));
    session.writes.set(key(name, row._id), row);
    return { data: { insertedIds: [row._id] }, requestId };
  };

  const database = sdk.init({ env: 'offline-fr00-22-only' }).database();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  const service = createLocalSp09RequestSelection(database, {
    expectedWechatAppId: appId, getWXContext: () => currentContext, nowMilliseconds: () => 100,
    business: {
      insertAuthorization: (tx, id) => tx.collection('test_authorizations').add({ _id: id }),
      insertNotificationIntent: (tx, id) => tx.collection('test_notifications').add({ _id: id }),
    },
    recovery: { runReadOnly: runAtomic },
  });
  const cleanup = { accountId: owner, operationId: 'test-withdrawal', kind: 'withdraw-identity-consent',
    identityVersion: 1, credentialDigest: 'synthetic' };
  const withdrawal = createCloudBaseIdentityWithdrawal(database, tables, {
    expectedWechatAppId: appId, readVerifiedWechatIdentity: async () => ({ appId, openId: 'publisher' }), clock: () => 100,
  });
  const { writeControl } = createCloudBaseSp09AccountAccess(tables);
  return { calls, seed, read, businessState, service, qualify,
    removeFixture: (name, id) => records.delete(key(name, id)),
    pauseBeforeFacts: (pause) => { beforeFacts = pause; },
    setContext: (value) => { currentContext = value; },
    setControlUpdateReply: (value) => { controlUpdateReply = value; },
    failUpdate: (collection, receipt) => { failUpdate = { collection, receipt }; },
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
        [tables.bindings, tables.qualifications, tables.qualifications, tables.controls, tables.controls]);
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
        assert.equal(f.read(demands, command.objectId).status, 'selected');
        assert.equal(f.read(applications, command.payload.applicationId).status, 'selected');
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

test('FR00-23 reads current demand and application records and rejects stale facts before any write', async (context) => {
  for (const kind of ['repair', 'errand']) {
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const demand = f.read(demands, command.objectId);
      const application = f.read(applications, command.payload.applicationId);
      const applicant = f.read(tables.qualifications, 'applicant');
      const cases = [
        [applications, application, { objectId: 'other-demand' }],
        [applications, application, { round: 2 }],
        [applications, application, { status: 'withdrawn' }],
        [applications, application, { status: 'selected' }],
        [applications, application, { applicantAccountId: 'unqualified' }],
        [applications, application, { acceptedDemandVersion: 2 }],
        [applications, application, { acceptedTimeVersion: 2 }],
        [tables.qualifications, applicant, { identity: { state: 'expired' } }],
        [demands, demand, { status: 'closed' }],
        [demands, demand, { version: 3 }],
        [demands, demand, { timeVersion: 2 }],
        [demands, demand, { serviceStartsAtEpochMs: 99 }],
        [demands, demand, { serviceExpiresAtEpochMs: 100 + 720 * 60 * 60 * 1000 + 1 }],
      ];
      if (kind === 'errand') cases.push([applications, application, { acceptedServiceFeeFen: 1231 }]);
      for (const [collection, row, change] of cases) {
        f.seed(collection, row._id, { ...row, ...change });
        const offset = f.calls.length;
        assert.deepEqual(await f.service.submit(command), { kind: 'stale-or-invalid' }, JSON.stringify(change));
        assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
        f.seed(collection, row._id, row);
      }
      f.seed(demands, demand._id, { ...demand, ownerAccountId: 'someone-else' });
      assert.deepEqual(await f.service.submit(command), { kind: 'forbidden' });
      f.seed(demands, demand._id, demand);
      if (kind === 'errand') {
        for (const [version, amount] of [[2, '12.31'], [3, '12.3']]) {
          f.seed(demands, demand._id, { ...demand, version, serviceFeeFen: parseErrandServiceFee(amount).valueFen });
          assert.deepEqual(await f.service.submit(command), { kind: 'stale-or-invalid' });
        }
        f.seed(demands, demand._id, { ...demand, version: 3, serviceFeeFen: parseErrandServiceFee('12.3').valueFen });
        f.seed(applications, application._id, { ...application, acceptedDemandVersion: 3,
          acceptedServiceFeeFen: parseErrandServiceFee('12.30').valueFen });
      }
      const currentCommand = kind === 'errand' ? { ...command, expectedVersion: 3 } : command;
      const offset = f.calls.length;
      const outcome = await f.service.submit(currentCommand);
      assert.equal(outcome.kind, 'selected');
      const requests = f.calls.slice(offset).filter(({ name }) => name === demands || name === applications);
      assert.equal(new Set(requests.map(({ transactionId }) => transactionId)).size, 1);
      assert.ok(requests[0].transactionId);
      assert.deepEqual(requests.filter(({ action }) => action === 'database.modifyDocument').map(({ name, id, params }) =>
        [name, id, params.upsert, EJSON.parse(params.data).$set]), [
        [demands, demand._id, false, { status: 'selected', version: currentCommand.expectedVersion + 1 }],
        [applications, application._id, false, { status: 'selected' }],
      ]);
      for (const { params } of requests.filter(({ action }) => action === 'database.getDocument')) {
        const projection = EJSON.parse(params.projection);
        assert.equal(Object.hasOwn(projection, 'privateAddress') || Object.hasOwn(projection, 'pickupCode'), false);
      }
      const queryOffset = f.calls.length;
      assert.deepEqual(await f.service.query(currentCommand), { ...outcome, kind: 'replayed' });
      const [queryDemand] = f.calls.slice(queryOffset).filter(({ name }) => name === demands);
      assert.deepEqual(EJSON.parse(queryDemand.params.projection), { _id: 1, ownerAccountId: 1 });
      assert.equal(f.calls.slice(queryOffset).some(({ name }) => name === applications), false);
    });
  }
});

test('FR00-23 aborts both document updates and downstream writes if either receipt is unconfirmed', async (context) => {
  for (const kind of ['repair', 'errand']) {
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const baseline = f.businessState();
      for (const collection of [demands, applications]) {
        for (const receipt of [0, 2, 'throw']) {
          f.failUpdate(collection, receipt);
          const offset = f.calls.length;
          await assert.rejects(f.service.submit(command), /SELECTION_WRITE_CONFLICT|synthetic document update failure/);
          assert.equal(f.calls.at(-1).action, 'database.abortTransaction');
          assert.equal(f.calls.slice(offset).some(({ action }) => action === 'database.insertDocument'), false);
          assert.deepEqual(f.businessState(), baseline);
          assert.equal(f.read(tables.controls, owner).revision, 0);
        }
      }
    });
  }
});

test('FR00-23 keeps only the winning candidate across both selection orders', async (context) => {
  const second = { ...command, operationKey: 'second-operation', requestId: 'second-request',
    payload: { ...command.payload, applicationId: 'application-2' } };
  for (const kind of ['repair', 'errand']) {
    for (const [winner, loser] of [[command, second], [second, command]]) {
      await context.test(`${kind}: ${winner.payload.applicationId} first`, async (t) => {
        const f = fixture(t, kind);
        const application = f.read(applications, command.payload.applicationId);
        f.qualify('another-applicant');
        f.seed(applications, second.payload.applicationId, { ...application, _id: second.payload.applicationId,
          applicantAccountId: 'another-applicant' });
        const pendingRead = latch();
        const resume = latch();
        f.pauseBeforeFacts(async () => {
          f.pauseBeforeFacts(undefined);
          pendingRead.release();
          await resume.waiting;
        });
        const pending = f.service.submit(loser);
        await Promise.race([pendingRead.waiting, pending.then(() => assert.fail('selection did not pause'))]);
        let outcome;
        try { outcome = await f.service.submit(winner); } finally { resume.release(); }
        assert.equal(outcome.kind, 'selected');
        await assert.rejects(pending, /SP09_IDENTITY_SDK_RECEIPT_UNCONFIRMED/);
        assert.equal(f.read(applications, winner.payload.applicationId).status, 'selected');
        assert.equal(f.read(applications, loser.payload.applicationId).status, 'active');
        assert.equal(f.read('sp08_selection_trades', outcome.transactionId).applicationId, winner.payload.applicationId);
        assert.equal(f.businessState().length, targets.length + 1);
        assert.deepEqual(await f.service.query(loser), { kind: 'unknown', requestId: loser.requestId });
      });
    }
  }
});
