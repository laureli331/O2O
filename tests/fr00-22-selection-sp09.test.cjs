'use strict';

const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { EJSON } = require('bson');
const repair = require('./helpers/repair-version-synthetic.cjs');
const { buildSync } = require('esbuild');
const sdk = require('@cloudbase/node-sdk');
const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');

const { outputFiles: [bundle] } = buildSync({
  stdin: { resolveDir: join(__dirname, '..'), contents: `
    export * from './apps/cloud-functions/src/adapters/request-selection-sp09-local.ts';
    export * from './apps/cloud-functions/src/entrypoints/request-selection-local.ts';
    export * from './apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts';
    export * from './apps/cloud-functions/src/adapters/request-selection-cloudbase-effects.ts';
    export * from './apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts';
    export * from './apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts';
    export * from './apps/cloud-functions/src/adapters/request-writes-cloudbase.ts';
    export * from './apps/cloud-functions/src/entrypoints/request-writes-local.ts';
    export * from './apps/cloud-functions/src/entrypoints/verified-invocation-identity.ts';
    export * from './packages/shared/src/application/request-write-service.ts';
    export { standaloneProofs, proofGrants, matchesUploadedProofs } from './packages/shared/src/application/repair-linked-proposal.ts';
    export { supplementEligibility, buildRepairMainCommission } from './packages/shared/src/application/repair-supplement.ts';
    export { createRepairFeeService } from './packages/shared/src/application/repair-fee.ts';
    export { canSubmitErrandReview, createErrandReviewEligibility } from './packages/shared/src/application/errand-accounting.ts';
    export { isCurrentErrandRatingContentCandidate } from './packages/shared/src/application/errand-rating.ts';
    export { createAccountCursor } from './apps/cloud-functions/src/adapters/notification-inbox-cloudbase.ts';
    export { errandReviewId } from './packages/shared/src/application/errand-accounting.ts';
    export { updateErrandReviewDisputeState } from './packages/shared/src/application/errand-objection.ts';
    export { createCloudBaseRepairPublicGateway } from './apps/cloud-functions/src/adapters/repair-public-cloudbase.ts';
    export * from './apps/cloud-functions/src/adapters/request-selection-cloudbase-submit.ts';
    export * from './apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-document-reader.ts';
    export * from './apps/cloud-functions/src/adapters/cloudbase-add-result.ts';
    export * from './apps/cloud-functions/src/adapters/repair-version-cloudbase.ts';
    export * from './packages/shared/src/application/claim-account-write-control.ts';
    export * from './packages/shared/src/application/run-account-identity-cleanup.ts';
    export * from './packages/shared/src/contracts/errand-service-fee.ts';
    export * from './packages/shared/src/contracts/errand-request-publication.ts';
    export * from './packages/shared/src/contracts/repair-request-publication.ts';
    export * from './packages/shared/src/contracts/request-application-command.ts';
    export * from './packages/shared/src/contracts/request-selection-command.ts';
    export * from './packages/shared/src/contracts/idempotency.ts';
    export * from './packages/shared/src/contracts/commission-policy.ts';
    export * from './packages/shared/src/contracts/repair-public-command.ts';
    export * from './packages/shared/src/contracts/operation-result-query.ts';
    export * from './packages/shared/src/application/repair-publication-client.ts';
    export * from './packages/shared/src/application/repair-selection-client.ts';
    export * from './packages/shared/src/application/repair-runtime.ts';
    export * from './packages/shared/src/application/use-repair-detail.ts';
    export * from './packages/shared/src/application/use-repair-orders.ts';
    export * from './packages/wechat-adapter/src/repair.ts';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createLocalSp09RequestSelection, createCloudBaseIdentityWithdrawal, sp09IdentityCollections: tables,
  sp09BindingDocumentId, createCloudBaseSp09AccountAccess, createCloudBasePrivateAddressBookTransactionRunner,
  claimAccountWriteControl, runAccountIdentityCleanup, localTx02SelectionCollections, localTx02EffectsCollections,
  parseErrandServiceFee, createLocalRequestSelectionEntrypoints, parseErrandRequestPublicationCommand,
  parseRepairRequestPublicationCommand, parseRequestApplicationCommand, createCloudBaseLocalRequestWriteEntrypoint,
  createCloudBaseLocalRequestWriteQuery, createCloudBaseRepairVersionPorts, readCloudBasePublicRepairDetail,
  createCloudBaseRequestWritePorts, createLocalRequestWriteEntrypoint, persistNewRequestCommand,
  createCloudBaseRequestSelectionSubmit, createLocalCloudBaseSelectionRecords, createLocalSelectionEffects,
  readCloudBaseTransactionDocument, requireSingleDocumentAddReceipt, readVerifiedInvocationIdentity,
  createRequestSelectionRoundDocumentId } = loaded.exports;

const appId = 'wx2414399d423dfb65';
const environmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
const invocation = { source: 'wechat-mini-program', environmentId, appId, openId: 'publisher' };
const owner = 'owner';
const fixtureHash = (parts) => require('node:crypto').createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fixtureApplicationId = (round, account) => 'repair_app_v1_' + fixtureHash(['o2o.repair.application.v1', round, account]);
const fixtureApplicationRevisionId = (id, revision) => id.startsWith('errand_app_v1_')
  ? 'errand_app_rev_v1_' + fixtureHash(['o2o.errand.application-revision.v1', id, revision])
  : 'repair_app_rev_v1_' + fixtureHash(['o2o.repair.application-revision.v1', id, revision]);
const selectionPayload = (kind, applicationId, acceptedTimeVersion = 1, applicationVersion = 1) => ({
  applicationId, acceptedTimeVersion, ...(kind === 'repair'
    ? { applicationVersion, applicationRevisionId: fixtureApplicationRevisionId(applicationId, applicationVersion) } : {}),
});
const command = { protocolVersion: 1, requestId: 'test-request', objectId: 'demand-1', operation: 'request.select',
  operationKey: 'test-operation', expectedVersion: 1, payload: { applicationId: fixtureApplicationId('round-1', 'applicant'), acceptedTimeVersion: 1,
    applicationVersion: 1, applicationRevisionId: fixtureApplicationRevisionId(fixtureApplicationId('round-1', 'applicant'), 1) } };
const legacyCommand = { ...command, payload: { applicationId: command.payload.applicationId, acceptedTimeVersion: 1 } };
const repairCommand = command;
const bindingId = (openId) => sp09BindingDocumentId({ appId, openId });
const { demands, applications } = localTx02SelectionCollections;
const { grants, outbox, notices } = localTx02EffectsCollections;
const targets = [demands, applications, 'sp08_selection_trades', grants, outbox, notices, 'sp08_selection_receipts',
  repair.collections.revisions, repair.collections.rounds, repair.collections.applicationRevisions];

function latch() {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  return { waiting, release };
}

function fixture(context, demandKind, settings = {}) {
  assert.equal(sdk.version, '3.18.7');
  const originalRequest = requester.request;
  context.after(() => { requester.request = originalRequest; });
  const calls = [];
  let records = new Map();
  const sessions = new Map();
  const key = (name, id) => `${name}/${id}`;
  const seed = (name, id, fields) => records.set(key(name, id), { _id: id, ...fields });
  const read = (name, id) => records.get(key(name, id));
  const all = (name) => [...records].filter(([id]) => id.startsWith(`${name}/`)).map(([, row]) => structuredClone(row));
  const businessState = () => structuredClone([...records].filter(([id]) => targets.some((name) => id.startsWith(`${name}/`))));
  seed(tables.bindings, bindingId('publisher'), { appId, openId: 'publisher', active: true, accountId: owner });
  seed(tables.bindings, bindingId('visitor'), { appId, openId: 'visitor', active: true, accountId: 'other' });
  seed(tables.bindings, bindingId('provider'), { appId, openId: 'provider', active: true, accountId: 'applicant' });
  seed(tables.controls, owner, { accountId: owner, revision: 0 });
  const qualify = (accountId) => seed(tables.qualifications, accountId, { accountId, identityVersion: 1,
    phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } });
  qualify(owner);
  qualify('applicant');
  seed(demands, command.objectId, { ownerAccountId: owner, kind: demandKind, round: 1, version: 1, status: 'open',
    timeVersion: 1, serviceStartsAtEpochMs: 200, serviceExpiresAtEpochMs: 300, serviceFeeFen: 1230,
    ...(demandKind === 'repair' ? { activeRevisionId: 'revision-1', currentRoundId: 'round-1', repairApplicationKeyVersion: 1 } : {}),
    privateAddress: 'private-address', pickupCode: 'private-code', applicationIds: [command.payload.applicationId] });
  if (demandKind === 'repair') {
    seed(repair.collections.revisions, 'revision-1', { demandId: command.objectId, revision: 1, version: 1,
      timeVersion: 1, priceVersion: 1, title: '合成标题', description: '合成说明', communityId: 'community-1', categoryId: 'category-1',
      imageIds: [], reviewState: 'approved', startAt: 200, dueAt: 300 });
    seed(repair.collections.rounds, 'round-1', { demandId: command.objectId, revisionId: 'revision-1', roundNo: 1, version: 1, state: 'open' });
    const revisionId = fixtureApplicationRevisionId(command.payload.applicationId, 1);
    seed(repair.collections.applicationRevisions, revisionId, { applicationId: command.payload.applicationId, revision: 1,
      version: 1, action: 'submit', demandRevisionId: 'revision-1', timeVersion: 1, priceVersion: 1 });
  }
  if (!settings.noInitialApplication) seed(applications, command.payload.applicationId, { objectId: command.objectId, round: 1, status: 'active',
    ...(demandKind === 'repair' ? { roundId: 'round-1', acceptedDemandRevisionId: 'revision-1', version: 1,
      activeRevisionId: fixtureApplicationRevisionId(command.payload.applicationId, 1) } : {}),
    applicantAccountId: 'applicant', acceptedDemandVersion: 1, acceptedTimeVersion: 1, acceptedServiceFeeFen: 1230 });

  let nextSession = 0;
  let controlUpdateReply;
  let currentContext = { APPID: appId, OPENID: 'publisher' };
  let beforeFacts;
  let beforeDemandRead;
  let failUpdate;
  let failInsert;
  let readOverride;
  let beforeCommit;
  let loseAbortResponse = false;
  let nowMilliseconds = 100;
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
        const loseResponse = await beforeCommit?.(session);
        for (const [id, row] of session.writes) {
          if (id.startsWith(tables.controls + '/') && records.get(id)?.revision !== session.snapshot.get(id)?.revision) {
            sessions.delete(transactionId);
            throw new Error('synthetic concurrent proposal conflict');
          }
          if ((row?._id?.startsWith('application_withdraw_message_v1_') || row?._id?.startsWith('sel_notice_')
            || row?._id?.startsWith('application_withdraw_notice_v1_'))
            && JSON.stringify(records.get(id)) !== JSON.stringify(session.snapshot.get(id))) {
            sessions.delete(transactionId);
            throw new Error('synthetic concurrent notice conflict');
          }
          if (id.startsWith('synthetic_fr97_') && JSON.stringify(records.get(id)) !== JSON.stringify(session.snapshot.get(id))) {
            sessions.delete(transactionId);
            throw new Error('synthetic concurrent scan conflict');
          }
        }
        for (const [id, row] of session.writes) records.set(id, row);
        sessions.delete(transactionId);
        if (loseResponse) throw new Error('synthetic commit response lost');
      }
      sessions.delete(transactionId);
      if (action === 'database.abortTransaction' && loseAbortResponse) throw new Error('synthetic rollback response lost');
      return { requestId };
    }
    const rowKey = key(name, id);
    const existing = session.writes.get(rowKey) ?? session.snapshot.get(rowKey);
    if (action === 'database.getDocument') {
      const filter = params.query && EJSON.parse(params.query);
      const field = name === notices ? 'recipientId' : name === applications ? 'applicantAccountId'
        : name === 'sp08_selection_trades' ? (filter?.publisherAccountId ? 'publisherAccountId' : 'applicantAccountId')
        : ['synthetic_errand_commissions', 'synthetic_bill_bills', 'synthetic_bill_items', 'synthetic_bill_dues',
          'synthetic_bill_adjustments', 'synthetic_bill_credits', 'synthetic_bill_allocations',
          'synthetic_bill_cases', 'synthetic_bill_case_actions', 'synthetic_bill_admin_access'].includes(name) && filter
          ? Object.keys(filter).find(key => key !== '_id') : null;
      if (field && filter && typeof filter[field] === 'string') {
        assert.equal(typeof transactionId, 'string');
        assert.deepEqual(EJSON.parse(params.order), { _id: -1 });
        const combined = new Map([...session.snapshot, ...session.writes]);
        const rows = [...combined].filter(([key, row]) => key.startsWith(name + '/') && row[field] === filter[field])
          .map(([, row]) => row).sort((a, b) => a._id < b._id ? 1 : a._id > b._id ? -1 : 0)
          .slice(params.offset ?? 0, (params.offset ?? 0) + params.limit);
        const projection = params.projection && EJSON.parse(params.projection);
        assert.deepEqual(projection, { _id: 1, [field]: 1 });
        return { data: { list: rows.map(row => JSON.stringify(projection
          ? Object.fromEntries(Object.entries(row).filter(([field]) => projection[field] === 1)) : row)) }, requestId };
      }
      if (name === demands && !params.projection) await beforeDemandRead?.(transactionId);
      if (name === tables.qualifications && id !== owner) await beforeFacts?.(transactionId);
      const observed = readOverride?.(name, id, existing) ?? existing;
      const projection = params.projection && EJSON.parse(params.projection);
      const projected = observed && projection
        ? Object.fromEntries(Object.entries(observed).filter(([field]) => projection[field] === 1)) : observed;
      return { data: { list: projected ? [JSON.stringify(projected)] : [] }, requestId };
    }
    if (action === 'database.modifyDocument') {
      if (name === applications && JSON.stringify(records.get(rowKey)) !== JSON.stringify(session.snapshot.get(rowKey))) {
        return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId };
      }
      if (name === demands && JSON.stringify(records.get(rowKey)?.applicationIds) !== JSON.stringify(session.snapshot.get(rowKey)?.applicationIds)) {
        return { code: 'DATABASE_TRANSACTION_CONFLICT', requestId };
      }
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
    assert.equal(session.writes.has(key(name, row._id)) || records.has(key(name, row._id)), false, 'create-only document');
    session.writes.set(key(name, row._id), row);
    if (name === failInsert || (typeof failInsert === 'function' && failInsert(name, row))) return { data: { insertedIds: ['incorrect-document-id'] }, requestId };
    return { data: { insertedIds: [row._id] }, requestId };
  };

  const database = sdk.init({ env: environmentId }).database();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(database);
  const privateReads = [];
  const options = {
    expectedWechatAppId: appId, nowMilliseconds: () => nowMilliseconds,
    repairCollections: repair.collections,
    async readPrivateValue(_view, grant) {
      privateReads.push(grant);
      return grant.scope === 'trade-contact' ? `verified-contact:${grant.subjectId}` : 'private-address';
    },
    recovery: { runReadOnly: runAtomic },
  };
  const service = createLocalSp09RequestSelection(database, { ...options, getWXContext: () => currentContext });
  const entrypointOptions = {
    ...options, expectedEnvironmentId: environmentId,
    readVerifiedInvocation(runtime) {
      if (runtime === 'unavailable') throw new Error('synthetic verifier error');
      return runtime;
    },
  };
  const entrypoints = settings.selectionBinder
    ? { submit: settings.selectionBinder('submit', database, entrypointOptions),
      query: settings.selectionBinder('query', database, entrypointOptions) }
    : createLocalRequestSelectionEntrypoints(database, entrypointOptions);
  const cleanup = { accountId: owner, operationId: 'test-withdrawal', kind: 'withdraw-identity-consent',
    identityVersion: 1, credentialDigest: 'synthetic' };
  const withdrawal = createCloudBaseIdentityWithdrawal(database, tables, {
    expectedWechatAppId: appId, readVerifiedWechatIdentity: async () => ({ appId, openId: 'publisher' }), clock: () => 100,
  });
  const { writeControl } = createCloudBaseSp09AccountAccess(tables);
  const accountAccess = createCloudBaseSp09AccountAccess(tables);
  const writeCollections = {
    demands, demandPrivate: 'sp08_fr00_26_demand_private_candidate', applications,
    applicationPrivate: 'sp08_fr00_26_application_private_candidate', idempotency: 'sp08_fr00_26_idempotency_candidate',
  };
  const time = { nowMilliseconds: () => nowMilliseconds, nowEpochMilliseconds: () => nowMilliseconds,
    toEpochMilliseconds: (value) => Date.parse(`${value}:00+08:00`) };
  const sha = (value) => require('node:crypto').createHash('sha256').update(value, 'utf8').digest('hex');
  const writeHost = {
    expectedWechatAppId: appId, expectedEnvironmentId: environmentId,
    readVerifiedInvocation: (runtime) => runtime,
    findWechatAccountBindingsForWrite: (tx, key) => accountAccess.readBinding(tx, key, true),
    readAccountQualificationForWrite: (tx, accountId) => accountAccess.readQualification(tx, accountId, true),
    ...accountAccess.writeControl,
  };
  const repairPorts = { collections: repair.collections, withdrawalOutbox: settings.disableWithdrawal ? undefined : outbox,
    resolvePublicationFacts: settings.resolvePublicationFacts ?? repair.resolvePublicationFacts };
  const writeEntrypoint = (settings.writeBinder ?? createCloudBaseLocalRequestWriteEntrypoint)(
    database, writeCollections, time, sha, writeHost, repairPorts);
  const guards = require('../tools/fr00-59-isolation-guards.cjs');
  const isolatedStorage = guards.isolatedWritePorts(createCloudBaseRequestWritePorts(database, writeCollections, time, sha, repairPorts));
  let isolatedWriteError;
  const isolatedWrite = createLocalRequestWriteEntrypoint({ ...writeHost, runAtomic,
    persist: async (tx, accountId, command) => {
      try { return await persistNewRequestCommand(tx, accountId, command, isolatedStorage); }
      catch (error) { isolatedWriteError = error.message; throw error; }
    } });
  const selectionRecords = createLocalCloudBaseSelectionRecords((tx, id) => accountAccess.readQualification(tx, id, true), repair.collections);
  const { readDemandForQuery: _query, ...submitRecords } = selectionRecords;
  const isolatedSelectionAs = (openId) => createCloudBaseRequestSelectionSubmit(sha, guards.isolatedSelectionPorts({
    ...createLocalSelectionEffects(), ...submitRecords, ...accountAccess.writeControl,
    expectedWechatAppId: appId, readVerifiedWechatIdentity: async () => ({ appId, openId }),
    sha256Utf8Hex: sha, nowMilliseconds: time.nowMilliseconds, runAtomic,
    findBindingsForWrite: (tx, principal) => accountAccess.readBinding(tx, principal, true),
    readPublisherQualification: (tx, id) => accountAccess.readQualification(tx, id, true),
  }, async (tx, id) => (await readCloudBaseTransactionDocument(tx, demands, id, { _id: true, applicationIds: true }))?.applicationIds));
  const isolatedSelection = isolatedSelectionAs('publisher');
  const writeQueryOptions = { expectedWechatAppId: appId, expectedEnvironmentId: environmentId,
    readVerifiedInvocation: (runtime) => runtime, runReadOnly: runAtomic,
    findBindingsForRead: (view, principal) => accountAccess.readBinding(view, principal, true),
    idempotencyCollection: 'sp08_fr00_26_idempotency_candidate',
    sha256Utf8Hex: (value) => require('node:crypto').createHash('sha256').update(value, 'utf8').digest('hex') };
  const writeQuery = (settings.queryBinder ?? createCloudBaseLocalRequestWriteQuery)(writeQueryOptions);
  return { calls, seed, read, all, businessState, service, entrypoints, qualify, privateReads, database,
    guardRequests: guard => {
      const stub = requester.request;
      requester.request = input => guard(input.params, () => stub(input));
    },
    gatewayConfig: { collections: writeCollections, time, sha256: sha, write: writeHost, repair: repairPorts,
      selection: entrypointOptions, query: writeQueryOptions },
    control: accountAccess.writeControl,
    readBinding: (view, principal) => accountAccess.readBinding(view, principal, true),
    snapshotKeys: () => new Set(records.keys()),
    useFreshStore: () => {
      assert.equal(sessions.size, 0);
      records = new Map();
    },
    setClock: (value) => { nowMilliseconds = value; },
    setReadOverride: (value) => { readOverride = value; },
    writeFixtures: (work) => runAtomic(work), writeEntrypoint, writeQuery, isolatedWrite, isolatedSelection, isolatedSelectionAs,
    isolatedWriteError: () => isolatedWriteError,
    detail: (id) => runAtomic((tx) => readCloudBasePublicRepairDetail(tx, demands, id,
      createCloudBaseRepairVersionPorts(repair.collections, repair.resolvePublicationFacts))),
    removeFixture: (name, id) => records.delete(key(name, id)),
    pauseBeforeFacts: (pause) => { beforeFacts = pause; },
    pauseBeforeDemandRead: (pause) => { beforeDemandRead = pause; },
    setContext: (value) => { currentContext = value; },
    setControlUpdateReply: (value) => { controlUpdateReply = value; },
    failUpdate: (collection, receipt) => { failUpdate = { collection, receipt }; },
    failInsert: (collection) => { failInsert = collection; },
    onCommit: (callback) => { beforeCommit = callback; },
    loseAbortResponse: () => { loseAbortResponse = true; },
    withdraw: () => runAccountIdentityCleanup(cleanup, withdrawal.dependencies.transactionPorts(cleanup)),
    rebind: () => runAtomic(async (tx) => {
      await claimAccountWriteControl(tx, owner, writeControl);
      const result = await tx.collection(tables.bindings).doc(bindingId('publisher')).update({ accountId: 'other' });
      assert.equal(result.updated, 1);
    }),
  };
}

const receiptWasRead = (calls) => calls.some(({ action, name }) => action === 'database.getDocument' && name === 'sp08_selection_receipts');

test('FR00-57 recovers original repair writes and rejects invalid linked versions', async (t) => {
  const f = fixture(t, 'repair');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: 'publish-57', objectId: 'repair-57', operation: 'repair.publish', operationKey: 'publish-57',
    payload: { title: '维修服务', description: '检查设备', business: 'repair', community: '幸福社区', repairCategory: '家电',
      landmark: '东门', imageAssetIds: [], privateDetailAddress: '合成私密地址', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.writeEntrypoint(publish, invocation), { status: 'unknown' });
  const offset = f.calls.length;
  const replay = await f.writeQuery({ ...publish, requestId: 'new-request' }, invocation);
  assert.deepEqual(replay, { kind: 'replayed', result: { kind: 'publication', resultId: publish.objectId } });
  assert.equal(f.calls.length - offset, 4);
  assert.deepEqual(await f.writeQuery({ ...publish, payload: { ...publish.payload, privateDetailAddress: '其他地址' } }, invocation), { kind: 'payload-mismatch' });
  assert.deepEqual(await f.writeQuery(publish, { ...invocation, openId: 'provider' }), { kind: 'unknown' });
  assert.deepEqual(await f.writeQuery(publish, { ...invocation, environmentId: 'wrong' }), { kind: 'forbidden' });
  assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  const demand = f.read(demands, publish.objectId);
  const revision = f.read(repair.collections.revisions, demand.activeRevisionId);
  const round = f.read(repair.collections.rounds, demand.currentRoundId);
  const detailOffset = f.calls.length;
  const detail = await f.detail(publish.objectId);
  assert.equal(f.calls.length - detailOffset, 5);
  assert.equal(detail.title, publish.payload.title);
  assert.equal(detail.categoryId, 'category-1');
  assert.doesNotMatch(JSON.stringify(detail), /合成私密地址|ownerAccountId|applicationIds/);
  for (const change of [{ reviewState: 'pending' }, { landmark: { private: 'secret' } }, { timeVersion: 0 }, { demandId: 'other' }]) {
    f.seed(repair.collections.revisions, revision._id, { ...revision, ...change });
    assert.equal(await f.detail(publish.objectId), null);
  }
  f.seed(repair.collections.revisions, revision._id, revision);
  f.seed(repair.collections.rounds, round._id, { ...round, version: 'invalid' });
  assert.equal(await f.detail(publish.objectId), null);
  f.seed(repair.collections.rounds, round._id, round);
  const apply = { protocolVersion: 1, requestId: 'apply-57', objectId: publish.objectId, operation: 'repair.apply',
    operationKey: 'apply-57', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  f.qualify('applicant');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const applicant = { ...invocation, openId: 'provider' };
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.writeEntrypoint(apply, applicant), { status: 'unknown' });
  const recovered = await f.writeQuery(apply, applicant);
  assert.equal(recovered.kind, 'replayed');
  const application = f.read(applications, recovered.result.resultId);
  assert.equal(application.roundId, round._id);
  assert.equal(application.acceptedDemandRevisionId, revision._id);
});

test('FR00-57 rolls back the selected round and rejects mismatched application snapshots', async (t) => {
  const f = fixture(t, 'repair');
  const [winner] = await persistLocalJourney(f, 'repair');
  const demand = f.read(demands, winner.objectId);
  const application = f.read(applications, winner.payload.applicationId);
  const legacy = { ...demand };
  delete legacy.activeRevisionId;
  delete legacy.currentRoundId;
  f.seed(demands, demand._id, legacy);
  const legacyState = f.businessState();
  assert.equal(await f.detail(demand._id), null);
  assert.deepEqual(await f.service.submit(winner), { kind: 'stale-or-invalid' });
  const apply = { protocolVersion: 1, requestId: 'legacy-apply', objectId: demand._id, operation: 'repair.apply',
    operationKey: 'legacy-apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  assert.equal((await f.writeEntrypoint(apply, { ...invocation, openId: 'provider' })).status, 'rejected');
  assert.deepEqual(f.businessState(), legacyState);
  f.seed(demands, demand._id, demand);
  f.seed(applications, application._id, { ...application, acceptedDemandRevisionId: 'wrong' });
  assert.deepEqual(await f.service.submit(winner), { kind: 'stale-or-invalid' });
  f.seed(applications, application._id, application);
  const before = f.businessState();
  f.failUpdate(repair.collections.rounds, 0);
  await assert.rejects(f.service.submit(winner), /SELECTION_WRITE_CONFLICT/);
  assert.deepEqual(f.businessState(), before);
  f.failUpdate(undefined);
  const result = await f.service.submit(winner);
  const round = f.read(repair.collections.rounds, demand.currentRoundId);
  const trade = f.read('sp08_selection_trades', result.transactionId);
  assert.equal(round.state, 'selected');
  assert.equal(round.selectedApplicationId, application._id);
  assert.equal(trade.roundId, round._id);
  assert.equal(trade.demandRevisionId, demand.activeRevisionId);
});

test('FR00-57 publication rejects untrusted references and rolls back every candidate insert', async (t) => {
  const f = fixture(t, 'repair');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: 'publish', objectId: 'rollback-57', operation: 'repair.publish', operationKey: 'publish',
    payload: { title: '维修服务', description: '检查设备', business: 'repair', community: '幸福社区', repairCategory: '家电',
      imageAssetIds: [], privateDetailAddress: '合成私密地址', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const baseline = f.businessState();
  for (const payload of [{ community: '未知社区' }, { repairCategory: '未知分类' }, { imageAssetIds: ['unapproved'] }]) {
    assert.equal((await f.writeEntrypoint({ ...publish, payload: { ...publish.payload, ...payload } }, invocation)).status, 'rejected');
    assert.deepEqual(f.businessState(), baseline);
  }
  for (const name of [repair.collections.revisions, repair.collections.rounds, demands,
    'sp08_fr00_26_demand_private_candidate', 'sp08_fr00_26_idempotency_candidate']) {
    f.failInsert(name);
    assert.equal((await f.writeEntrypoint(publish, invocation)).status, 'rejected', name);
    assert.deepEqual(f.businessState(), baseline);
    assert.deepEqual(await f.writeQuery(publish, invocation), { kind: 'unknown' });
  }
});

test('FR00-58 measures repair selection by distinct active roster size', async (t) => {
  const model = require('../tools/fr00-58-repair-budget.cjs');
  // Each size is measured against a fresh selection state.
  for (const size of [1, 2, 3]) {
    await t.test(`roster ${size}`, async (sub) => {
    const g = fixture(sub, 'repair');
    const [command] = await persistLocalJourney(g, 'repair');
    const d = g.read(demands, command.objectId);
    const a = g.read(applications, command.payload.applicationId);
    const roster = [a._id, ...['second', 'third'].slice(0, size - 1)];
    for (const id of roster.slice(1)) g.seed(applications, id, { ...a, _id: id, applicantAccountId: id });
    g.seed(demands, d._id, { ...d, applicationIds: roster });
    const offset = g.calls.length;
    assert.equal((await g.service.submit(command)).kind, 'selected');
      assert.equal(g.calls.length - offset, model.selectionCalls(size) + 2);
    const queryOffset = g.calls.length;
    assert.equal((await g.service.query(command)).kind, 'replayed');
    assert.equal(g.calls.length - queryOffset, 5);
    });
  }
});

test('FR00-58 separates rejected, rolled-back and unknown selection requests', async (t) => {
  const f = fixture(t, 'repair');
  const [winner] = await persistLocalJourney(f, 'repair');
  const before = f.businessState();
  const trace = async (action) => {
    const offset = f.calls.length;
    await action();
    return f.calls.slice(offset).reduce((counts, { action }) => ({ ...counts, [action]: (counts[action] ?? 0) + 1 }), {});
  };
  const wrongSource = await trace(async () => assert.equal((await f.entrypoints.submit(winner,
    { ...invocation, source: 'unverified' })).status, 'rejected'));
  assert.deepEqual(wrongSource, {});
  const wrongOwner = await trace(async () => assert.equal((await f.entrypoints.submit(winner,
    { ...invocation, openId: 'visitor' })).code, 'forbidden'));
  assert.deepEqual(wrongOwner, { 'database.startTransaction': 1, 'database.getDocument': 2, 'database.commitTransaction': 1 });
  f.failUpdate(repair.collections.rounds, 0);
  const rolledBack = await trace(async () => assert.equal((await f.entrypoints.submit(winner, invocation)).code, 'write-conflict'));
  assert.deepEqual(rolledBack, { 'database.startTransaction': 1, 'database.getDocument': 19,
    'database.modifyDocument': 3, 'database.abortTransaction': 1 });
  assert.equal(rolledBack['database.abortTransaction'], 1);
  assert.equal(rolledBack['database.commitTransaction'], undefined);
  assert.equal(rolledBack['database.modifyDocument'], 3);
  assert.deepEqual(f.businessState(), before);
  f.failUpdate(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const unknown = await trace(async () => assert.equal((await f.entrypoints.submit(winner, invocation)).status, 'unknown'));
  assert.equal(Object.values(unknown).reduce((sum, n) => sum + n, 0), 35);
  assert.equal(unknown['database.commitTransaction'], 1);
  assert.equal(unknown['database.abortTransaction'], undefined);
  const recovery = await trace(async () => assert.equal((await f.entrypoints.query(winner, invocation)).status, 'succeeded'));
  assert.deepEqual(recovery, { 'database.startTransaction': 1, 'database.getDocument': 3, 'database.commitTransaction': 1 });
});

test('FR00-59 rejects overlong and malformed raw rosters before business writes', async (t) => {
  const f = fixture(t, 'repair');
  const [winner] = await persistLocalJourney(f, 'repair');
  const demand = f.read(demands, winner.objectId);
  const control = f.read(tables.controls, 'other');
  const third = { protocolVersion: 1, requestId: 'third', operationKey: 'third', objectId: demand._id,
    operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const assertNoBusinessWrite = (offset) => {
    const writes = f.calls.slice(offset).filter(({ action, name }) =>
      ['database.modifyDocument', 'database.insertDocument'].includes(action) && name !== tables.controls);
    assert.equal(writes.length, 0);
  };
  f.seed(tables.bindings, bindingId('third'), { appId, openId: 'third', active: true, accountId: 'third' });
  f.qualify('third');
  f.seed(tables.controls, 'third', { accountId: 'third', revision: 0 });
  let offset = f.calls.length;
  assert.deepEqual(await f.isolatedSelectionAs('visitor')(winner), { kind: 'forbidden' });
  assertNoBusinessWrite(offset);
  offset = f.calls.length;
  assert.equal((await f.isolatedWrite(third, { ...invocation, openId: 'third' })).status, 'rejected');
  assert.equal(f.isolatedWriteError(), 'FR00_59_ISOLATED_ROSTER_LIMIT');
  assertNoBusinessWrite(offset);
  assert.deepEqual(f.read(tables.controls, 'other'), control);
  assert.deepEqual(await f.writeQuery(third, { ...invocation, openId: 'third' }), { kind: 'unknown' });
  const original = { protocolVersion: 1, requestId: 'retry', operationKey: 'apply-repair-application-1',
    objectId: demand._id, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  offset = f.calls.length;
  assert.equal((await f.isolatedWrite(original, { ...invocation, openId: 'provider' })).status, 'succeeded');
  assertNoBusinessWrite(offset);
  for (const applicationIds of [[...demand.applicationIds, ''], ['duplicate', 'duplicate'], undefined]) {
    f.seed(demands, demand._id, { ...demand, applicationIds });
    const before = f.businessState();
    offset = f.calls.length;
    await assert.rejects(f.isolatedSelection(winner), /FR00_59_ISOLATED_ROSTER_LIMIT/);
    assertNoBusinessWrite(offset);
    assert.deepEqual(f.businessState(), before);
  }
  f.seed(demands, demand._id, demand);
  assert.equal((await f.isolatedSelection(winner)).kind, 'selected');
});

test('FR00-59 isolated concurrent selection commits one trade and one receipt', async (t) => {
  const f = fixture(t, 'repair');
  const [winner, loser] = await persistLocalJourney(f, 'repair');
  const paused = latch();
  const resume = latch();
  f.pauseBeforeFacts(async () => { f.pauseBeforeFacts(undefined); paused.release(); await resume.waiting; });
  const pending = f.isolatedSelection(loser);
  await Promise.race([paused.waiting, pending.then(() => assert.fail('selection did not pause'))]);
  try { assert.equal((await f.isolatedSelection(winner)).kind, 'selected'); }
  finally { resume.release(); }
  await assert.rejects(pending, /SP09_IDENTITY_SDK_RECEIPT_UNCONFIRMED/);
  assert.equal(f.all('sp08_selection_trades').length, 1);
  assert.equal(f.all('sp08_selection_receipts').length, 1);
  assert.equal((await f.service.query(winner)).kind, 'replayed');
  assert.equal((await f.service.query(loser)).kind, 'unknown');
});

test('FR00-59 concurrent appends require a demand write conflict to keep the raw roster bounded', async (t) => {
  const f = fixture(t, 'repair');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const pub = { protocolVersion: 1, requestId: 'publish', objectId: 'append-race', operation: 'repair.publish', operationKey: 'publish',
    payload: { title: '维修服务', description: '检查设备', business: 'repair', community: '幸福社区', repairCategory: '家电',
      imageAssetIds: [], startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  assert.equal((await f.isolatedWrite(pub, invocation)).status, 'succeeded');
  f.qualify('applicant'); f.qualify('other');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  f.seed(tables.controls, 'other', { accountId: 'other', revision: 0 });
  const apply = { protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: pub.objectId,
    operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const provider = { ...invocation, openId: 'provider' };
  assert.equal((await f.isolatedWrite(apply, provider)).status, 'succeeded');
  f.seed(tables.bindings, bindingId('third'), { appId, openId: 'third', active: true, accountId: 'third' });
  f.qualify('third');
  f.seed(tables.controls, 'third', { accountId: 'third', revision: 0 });
  const paused = latch(); const resume = latch();
  f.pauseBeforeDemandRead(async () => { f.pauseBeforeDemandRead(undefined); paused.release(); await resume.waiting; });
  const pendingCommand = { ...apply, requestId: 'pending', operationKey: 'pending' };
  const pending = f.isolatedWrite(pendingCommand, { ...invocation, openId: 'visitor' });
  await Promise.race([paused.waiting, pending.then(() => assert.fail('append did not pause'))]);
  try { assert.equal((await f.isolatedWrite({ ...apply, requestId: 'winner', operationKey: 'winner' },
    { ...invocation, openId: 'third' })).status, 'succeeded'); }
  finally { resume.release(); }
  assert.equal((await pending).status, 'rejected');
  assert.equal(f.read(demands, pub.objectId).applicationIds.length, 2);
  assert.equal(f.all(applications).filter((row) => row.objectId === pub.objectId).length, 2);
  assert.deepEqual(await f.writeQuery(pendingCommand, { ...invocation, openId: 'visitor' }), { kind: 'unknown' });
});

test('FR00-59 bounds modeled SDK paths against actual candidate traces', async (t) => {
  const f = fixture(t, 'repair');
  const model = require('../tools/fr00-59-repair-budget.cjs').sdkPerPath;
  const [winner] = await persistLocalJourney(f, 'repair');
  const groups = [];
  for (const call of f.calls) {
    if (call.action === 'database.startTransaction') groups.push([]);
    groups.at(-1).push(call);
  }
  assert.deepEqual(groups.map((g) => g.length), [model.publish, model.apply + 2, model.apply + 2]);
  const count = async (work, limit) => {
    const offset = f.calls.length;
    const result = await work();
    assert.equal(f.calls.length - offset, limit);
    return result;
  };
  const pub = { protocolVersion: 1, requestId: 'publish', objectId: winner.objectId, operation: 'repair.publish', operationKey: 'publish',
    payload: { title: '社区服务', description: '请帮忙处理', community: '幸福社区', business: 'repair', repairCategory: '家电',
      imageAssetIds: [], startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const app = { protocolVersion: 1, requestId: 'apply-repair-application-1', operationKey: 'apply-repair-application-1',
    objectId: winner.objectId, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  assert.equal((await count(() => f.writeQuery(pub, invocation), model.publishQuery)).kind, 'replayed');
  assert.equal((await count(() => f.writeQuery(app, { ...invocation, openId: 'provider' }), model.applyQuery)).kind, 'replayed');
  assert.ok(await count(() => f.detail(winner.objectId), model.detail));
  const selected = await count(() => f.isolatedSelection(winner), model.select + 2);
  assert.equal(selected.kind, 'selected');
  assert.equal((await count(() => f.service.query(winner), model.selectQuery)).kind, 'replayed');
});

test('FR00-60 rejects invalid source and cross-environment requests on a reused local instance', async (t) => {
  const f = fixture(t, 'repair');
  const offset = f.calls.length;
  const hostile = new Proxy({}, { getOwnPropertyDescriptor() { throw Error('synthetic'); } });
  for (const context of [null, {}, { ...invocation, source: 'management' }, { ...invocation, environmentId: 'other-env' },
    { ...invocation, appId: 'other-app' }, { ...invocation, openId: ' bad ' }, Object.create(invocation), hostile]) {
    assert.deepEqual(await f.entrypoints.submit(command, context), { status: 'rejected', code: 'unverified-invocation' });
    assert.deepEqual(await f.entrypoints.query(command, context), { status: 'rejected', code: 'unverified-invocation' });
  }
  assert.equal(f.calls.length, offset);
  assert.equal((await f.entrypoints.query(command, invocation)).status, 'unknown');
  assert.deepEqual(await f.entrypoints.query(command, { ...invocation, openId: 'visitor' }),
    { status: 'rejected', requestId: command.requestId, code: 'forbidden' });
  assert.deepEqual(await f.entrypoints.query(command, null), { status: 'rejected', code: 'unverified-invocation' });
  assert.equal((await f.entrypoints.query(command, invocation)).status, 'unknown');
  assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
});

test('FR00-61 snapshots each own identity field once and rejects invalid or throwing facts', () => {
  const keys = ['source', 'appId', 'environmentId', 'openId'];
  const reads = Object.fromEntries(keys.map((key) => [key, 0]));
  const changing = {};
  for (const key of keys) Object.defineProperty(changing, key, {
    get() { return ++reads[key] === 1 ? invocation[key] : 'changed'; },
  });
  const identity = readVerifiedInvocationIdentity(changing, appId, environmentId);
  assert.deepEqual(identity, { appId, openId: invocation.openId });
  assert.equal(Object.isFrozen(identity), true);
  assert.deepEqual(reads, { source: 1, appId: 1, environmentId: 1, openId: 1 });
  for (const key of keys) {
    const inherited = { ...invocation };
    delete inherited[key];
    Object.setPrototypeOf(inherited, { [key]: invocation[key] });
    assert.equal(readVerifiedInvocationIdentity(inherited, appId, environmentId), null, key);
    const throwing = { ...invocation };
    Object.defineProperty(throwing, key, { get() { throw Error('synthetic'); } });
    assert.equal(readVerifiedInvocationIdentity(throwing, appId, environmentId), null, key);
    for (const value of [undefined, null, 1, '', ' invalid ']) {
      assert.equal(readVerifiedInvocationIdentity({ ...invocation, [key]: value }, appId, environmentId), null, key);
    }
  }
  const changingOwnership = Object.create({ openId: invocation.openId });
  Object.assign(changingOwnership, invocation);
  Object.defineProperty(changingOwnership, 'source', { get() {
    delete changingOwnership.openId;
    return invocation.source;
  } });
  assert.equal(readVerifiedInvocationIdentity(changingOwnership, appId, environmentId), null);
});

test('FR00-61 keeps consecutive callers separate for writes, original-key queries and private reads', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair', { privateAddress: '合成地址' });
  const publish = { protocolVersion: 1, requestId: 'publish', objectId: selection.objectId, operation: 'repair.publish', operationKey: 'publish',
    payload: { title: '社区服务', description: '请帮忙处理', business: 'repair', community: '幸福社区', repairCategory: '家电',
      imageAssetIds: [], privateDetailAddress: '合成地址', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const visitor = { ...invocation, openId: 'visitor' };
  assert.equal((await f.writeQuery(publish, invocation)).kind, 'replayed');
  assert.deepEqual(await f.writeQuery(publish, visitor), { kind: 'unknown' });
  assert.equal((await f.writeQuery(publish, invocation)).kind, 'replayed');
  const before = f.businessState();
  assert.equal((await f.writeEntrypoint(publish, visitor)).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
  const offset = f.calls.length;
  assert.deepEqual(await f.writeEntrypoint(publish, { ...invocation, environmentId: 'other' }),
    { status: 'rejected', code: 'unverified-invocation' });
  assert.deepEqual(await f.entrypoints.submit(selection, null), { status: 'rejected', code: 'unverified-invocation' });
  assert.equal(f.calls.length, offset);
  const result = await f.entrypoints.submit(selection, invocation);
  assert.equal(result.status, 'succeeded');
  assert.equal((await f.entrypoints.query(selection, visitor)).status, 'rejected');
  assert.equal((await f.entrypoints.query(selection, invocation)).status, 'succeeded');
  // The legacy private reader has a separate context port and grant checks.
  f.setContext({ APPID: appId, OPENID: 'publisher' });
  assert.equal(await f.service.readPrivate(result.transactionId, 'trade-contact'), 'verified-contact:applicant');
  f.setContext({ APPID: appId, OPENID: 'visitor' });
  assert.equal(await f.service.readPrivate(result.transactionId, 'trade-contact'), null);
});

test('FR00-62 bundled write and independent query enforce repair evidence and account scope', async (t) => {
  const { mkdtempSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    mkdtempSync(join(tmpdir(), 'o2o-fr00-62-')));
  const writeBinder = require(join(output, 'fr00Tx02Write29', 'index.js')).bindLocalRuntime;
  const queryBinder = require(join(output, 'fr00Tx02WriteQuery62', 'index.js')).bindLocalRuntime;
  const selectionBinders = {
    submit: require(join(output, 'fr00Tx02Submit25', 'index.js')).bindLocalRuntime,
    query: require(join(output, 'fr00Tx02Query25', 'index.js')).bindLocalRuntime,
  };
  let configured;
  let missingRepair;
  let reviewState = 'approved';
  const publishedAppId = 'wx2414399d423dfb65';
  const publishedEnv = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
  const context = { source: 'wechat-mini-program', appId: publishedAppId, environmentId: publishedEnv, openId: 'publisher' };
  const f = fixture(t, 'repair', {
    writeBinder(...args) {
      configured = writeBinder(...args);
      missingRepair = writeBinder(...args.slice(0, 5));
      assert.throws(() => writeBinder(...args.slice(0, 5), { collections: repair.collections, resolvePublicationFacts: undefined }),
        /REQUEST_WRITE_INVALID_REPAIR_CONFIGURATION/);
      return (...input) => (useRepair ? configured : missingRepair)(...input);
    },
    queryBinder,
    selectionBinder: (mode, database, options) => selectionBinders[mode](database, options),
    async resolvePublicationFacts(tx, accountId, plan) {
      if (accountId !== owner || plan.publicText.title !== '社区服务' || plan.publicText.description !== '请帮忙处理'
        || plan.imageAssetIds.join(',') !== 'asset-a' || reviewState === 'missing') return null;
      const facts = await repair.resolvePublicationFacts(tx, accountId, plan);
      return facts && { ...facts, reviewState };
    },
  });
  let useRepair = false;
  for (const [openId, accountId] of [['publisher', owner], ['visitor', 'other']]) {
    f.seed(tables.bindings, sp09BindingDocumentId({ appId: publishedAppId, openId }),
      { appId: publishedAppId, openId, active: true, accountId });
  }
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: 'bundle-publish', operationKey: 'bundle-publish',
    objectId: 'bundle-repair', operation: 'repair.publish', payload: {
      title: '社区服务', description: '请帮忙处理', business: 'repair', community: '幸福社区', repairCategory: '家电',
      imageAssetIds: ['asset-a'], privateDetailAddress: '合成地址',
      startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00',
    } };
  const initial = f.businessState();
  assert.equal((await f.writeEntrypoint(publish, context)).status, 'rejected');
  assert.deepEqual(f.businessState(), initial);
  useRepair = true;
  for (const [payload, caller] of [
    [{ title: '未审核' }, context], [{ description: '未审核说明' }, context], [{ imageAssetIds: ['unverified'] }, context],
    [{}, { ...context, openId: 'visitor' }],
  ]) {
    assert.equal((await f.writeEntrypoint({ ...publish, payload: { ...publish.payload, ...payload } }, caller)).status, 'rejected');
    assert.deepEqual(f.businessState(), initial);
  }
  for (const state of ['missing', 'pending']) {
    reviewState = state;
    assert.equal((await f.writeEntrypoint(publish, context)).status, 'rejected');
    assert.deepEqual(f.businessState(), initial);
  }
  reviewState = 'approved';
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.writeEntrypoint(publish, context), { status: 'unknown' });
  const offset = f.calls.length;
  const recovered = await f.writeQuery({ ...publish, requestId: 'different-request' }, context);
  assert.equal(f.calls.length - offset, 4);
  assert.deepEqual(f.calls.slice(offset).map(({ action }) => action),
    ['database.startTransaction', 'database.getDocument', 'database.getDocument', 'database.commitTransaction']);
  assert.deepEqual(recovered,
    { kind: 'replayed', result: { kind: 'publication', resultId: publish.objectId } });
  assert.deepEqual(await f.writeQuery(publish, { ...context, openId: 'visitor' }), { kind: 'unknown' });
  assert.deepEqual(await f.writeQuery({ ...publish, payload: { ...publish.payload, privateDetailAddress: '其他地址' } }, context),
    { kind: 'payload-mismatch' });
  assert.deepEqual(await f.writeQuery(publish, { ...context, environmentId: 'wrong' }), { kind: 'forbidden' });
  assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  assert.ok(f.read(demands, publish.objectId).activeRevisionId);
  const applicant = { ...context, openId: 'provider' };
  f.seed(tables.bindings, sp09BindingDocumentId({ appId: publishedAppId, openId: applicant.openId }),
    { appId: publishedAppId, openId: applicant.openId, active: true, accountId: 'applicant' });
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const apply = { protocolVersion: 1, requestId: 'bundle-apply', operationKey: 'bundle-apply',
    objectId: publish.objectId, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.writeEntrypoint(apply, applicant), { status: 'unknown' });
  const applyOffset = f.calls.length;
  const application = await f.writeQuery(apply, applicant);
  assert.equal(application.kind, 'replayed');
  assert.equal(application.result.kind, 'application');
  const main = f.read(applications, application.result.resultId);
  assert.equal(main.applicantAccountId, 'applicant');
  assert.equal(main._id, fixtureApplicationId(main.roundId, 'applicant'));
  assert.equal(f.read(repair.collections.applicationRevisions, main.activeRevisionId).action, 'submit');
  assert.deepEqual(await f.writeQuery(apply, context), { kind: 'unknown' });
  assert.equal(f.calls.slice(applyOffset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  const committed = f.businessState();
  assert.equal((await f.writeEntrypoint({ ...apply, requestId: 'duplicate', operationKey: 'duplicate' }, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), committed);
  const select = { protocolVersion: 1, requestId: 'bundle-select', operationKey: 'bundle-select', objectId: publish.objectId,
    operation: 'request.select', expectedVersion: 1,
    payload: { applicationId: application.result.resultId, acceptedTimeVersion: 1, applicationVersion: 1,
      applicationRevisionId: fixtureApplicationRevisionId(application.result.resultId, 1) } };
  const selected = await f.entrypoints.submit(select, context);
  assert.equal(selected.status, 'succeeded');
  const selectionOffset = f.calls.length;
  assert.equal((await f.entrypoints.query(select, context)).status, 'succeeded');
  assert.equal((await f.entrypoints.query(select, applicant)).status, 'rejected');
  assert.equal(f.calls.slice(selectionOffset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  const errand = { protocolVersion: 1, requestId: 'bundle-errand', operationKey: 'bundle-errand', objectId: 'bundle-errand',
    operation: 'errand.publish', payload: { title: '社区服务', description: '请帮忙处理', community: '幸福社区',
      taskType: '取送物品', serviceFeeYuan: '12.30', attachmentAssetIds: [], pickupAddress: '合成取件处',
      deliveryAddress: '合成送达处', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  assert.equal((await f.writeEntrypoint(errand, context)).status, 'succeeded');
  assert.equal((await f.writeQuery(errand, context)).kind, 'replayed');
  assert.equal(f.read(demands, errand.objectId).kind, 'errand');
});

test('FR00-64 rejects a second active application under a different operation key', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  const sameApplicant = () => f.all(applications).filter((row) =>
    row.objectId === selection.objectId && row.applicantAccountId === 'applicant');
  assert.equal(sameApplicant().length, 1);
  const command = { protocolVersion: 1, requestId: 'another-request', operationKey: 'another-key',
    objectId: selection.objectId, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const before = f.businessState();
  assert.equal((await f.writeEntrypoint(command, { ...invocation, openId: 'provider' })).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
  const rows = sameApplicant();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._id, fixtureApplicationId(rows[0].roundId, 'applicant'));
  assert.deepEqual(await f.writeQuery(command, { ...invocation, openId: 'provider' }), { kind: 'unknown' });
});

test('FR00-64 rejects legacy demands, operation-key mains and mismatched versions without writes', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  const demand = f.read(demands, selection.objectId);
  const main = f.read(applications, selection.payload.applicationId);
  const apply = { protocolVersion: 1, requestId: 'legacy-check', operationKey: 'legacy-check',
    objectId: demand._id, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const applicant = { ...invocation, openId: 'provider' };
  const { repairApplicationKeyVersion: ignored, ...legacyDemand } = demand;
  f.seed(demands, demand._id, { ...legacyDemand, applicationIds: ['legacy-operation-key-id'] });
  let before = f.businessState();
  assert.equal((await f.writeEntrypoint(apply, applicant)).status, 'rejected');
  assert.deepEqual(await f.isolatedSelection(selection), { kind: 'stale-or-invalid' });
  assert.deepEqual(f.businessState(), before);
  f.seed(demands, demand._id, { ...demand, applicationIds: ['legacy-operation-key-id'] });
  before = f.businessState();
  assert.equal((await f.writeEntrypoint(apply, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
  f.seed(demands, demand._id, demand);
  f.seed(applications, main._id, { ...main, version: 7 });
  before = f.businessState();
  assert.deepEqual(await f.isolatedSelection(selection), { kind: 'stale-or-invalid' });
  assert.deepEqual(f.businessState(), before);
  f.seed(applications, main._id, { ...main, status: 'withdrawn', version: 7 });
  before = f.businessState();
  assert.equal((await f.writeEntrypoint(apply, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
});

test('FR00-65 bundled candidate selects only the current reapplication revision and recovers by original key', async (t) => {
  const { mkdtempSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(mkdtempSync(join(tmpdir(), 'o2o-fr00-65-')));
  const load = (name) => require(join(output, name, 'index.js')).bindLocalRuntime;
  const selectionBinders = { submit: load('fr00Tx02Submit25'), query: load('fr00Tx02Query25') };
  const f = fixture(t, 'repair', { writeBinder: load('fr00Tx02Write29'), queryBinder: load('fr00Tx02WriteQuery62'),
    selectionBinder: (mode, database, options) => selectionBinders[mode](database, options) });
  const [first, other] = await persistLocalJourney(f, 'repair');
  const id = first.payload.applicationId;
  const main = f.read(applications, id);
  const revision1 = f.read(repair.collections.applicationRevisions, main.activeRevisionId);
  const privateCollection = 'sp08_fr00_26_application_private_candidate';
  const private1 = f.read(privateCollection, main.activeRevisionId);
  const revision2Id = fixtureApplicationRevisionId(id, 2);
  const original = { protocolVersion: 1, requestId: 'original', operationKey: 'apply-repair-application-1',
    objectId: first.objectId, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const applicant = { ...invocation, openId: 'provider' };
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.deepEqual(await f.writeEntrypoint(withdrawal, applicant),
    { status: 'succeeded', result: { kind: 'withdrawn', state: 'withdrawn', version: 2 } });
  assert.equal(f.read(repair.collections.applicationRevisions, revision2Id).action, 'withdraw');
  const withdrawn = f.businessState();
  assert.equal((await f.writeEntrypoint(original, applicant)).status, 'succeeded');
  assert.deepEqual(f.businessState(), withdrawn);
  assert.deepEqual(await f.isolatedSelection(first), { kind: 'stale-or-invalid' });
  const reapply = { ...original, requestId: 'reapply', operationKey: 'reapply' };
  f.setClock(main.rankAt + 1000);
  f.failInsert(repair.collections.applicationRevisions);
  assert.equal((await f.writeEntrypoint(reapply, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), withdrawn);
  assert.deepEqual(await f.writeQuery(reapply, applicant), { kind: 'unknown' });
  f.failInsert(undefined);
  const offset = f.calls.length;
  const result = await f.writeEntrypoint(reapply, applicant);
  assert.equal(result.status, 'succeeded');
  assert.equal(f.calls.length - offset, 17);
  assert.equal(result.result.resultId, id);
  const current = f.read(applications, id);
  const revision3Id = fixtureApplicationRevisionId(id, 3);
  assert.equal(current.activeRevisionId, revision3Id);
  assert.equal(current.version, 3);
  assert.equal(current.rankAt, main.rankAt + 1000);
  assert.equal(f.read(repair.collections.applicationRevisions, revision3Id).action, 'reapply');
  assert.deepEqual(f.read(repair.collections.applicationRevisions, revision1._id), revision1);
  assert.deepEqual(f.read(privateCollection, main.activeRevisionId), private1);
  assert.equal(f.read(privateCollection, revision3Id).applicationId, id);
  assert.equal(f.calls.slice(offset).some(({ action, name }) => action === 'database.modifyDocument' && name === demands), false);
  assert.deepEqual(f.read(demands, first.objectId).applicationIds, [first.payload.applicationId, other.payload.applicationId]);
  assert.equal((await f.writeQuery(original, applicant)).kind, 'replayed');
  assert.equal((await f.writeQuery(reapply, applicant)).kind, 'replayed');
  const withdrawalQueryOffset = f.calls.length;
  assert.deepEqual(await f.writeQuery(withdrawal, applicant), { kind: 'withdrawn', state: 'withdrawn', version: 2 });
  assert.deepEqual(await f.writeQuery({ ...withdrawal, payload: { roundId: 'wrong' } }, applicant), { kind: 'payload-mismatch' });
  assert.equal(f.calls.slice(withdrawalQueryOffset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  assert.equal((await f.entrypoints.submit(first, invocation)).code, 'stale-or-invalid');
  const currentSelection = { ...first, operationKey: 'fresh-selection', payload: selectionPayload('repair', id, 1, 3) };
  const before = f.businessState();
  for (const payload of [
    { applicationId: id, acceptedTimeVersion: 1 },
    selectionPayload('repair', id, 1, 1),
    { ...currentSelection.payload, applicationVersion: 2 },
    { ...currentSelection.payload, applicationRevisionId: main.activeRevisionId },
    { ...currentSelection.payload, applicationVersion: undefined },
    { ...currentSelection.payload, applicationRevisionId: undefined },
  ]) {
    assert.equal((await f.entrypoints.submit({ ...currentSelection, payload }, invocation)).status, 'rejected');
    assert.deepEqual(f.businessState(), before);
  }
  const revision = f.read(repair.collections.applicationRevisions, revision3Id);
  for (const changed of [{ ...revision, action: 'submit' }, { ...revision, priceVersion: 9 },
    { ...revision, applicationId: 'wrong' }, { ...revision, revision: 1 }]) {
    f.seed(repair.collections.applicationRevisions, revision3Id, changed);
    const corrupted = f.businessState();
    assert.equal((await f.entrypoints.submit(currentSelection, invocation)).code, 'stale-or-invalid');
    assert.deepEqual(f.businessState(), corrupted);
  }
  f.seed(repair.collections.applicationRevisions, revision3Id, revision);
  let revisionReads = 0;
  f.setReadOverride((name, key, row) => name === repair.collections.applicationRevisions && key === revision3Id
    && ++revisionReads === 2 ? { ...row, action: 'withdraw' } : undefined);
  assert.notEqual((await f.entrypoints.submit(currentSelection, invocation)).status, 'succeeded');
  assert.equal(revisionReads, 2);
  assert.deepEqual(f.businessState(), before);
  f.setReadOverride(undefined);
  f.failUpdate(repair.collections.rounds, 0);
  assert.notEqual((await f.entrypoints.submit(currentSelection, invocation)).status, 'succeeded');
  assert.deepEqual(f.businessState(), before);
  f.failUpdate(undefined);
  const paused = latch();
  const resume = latch();
  f.pauseBeforeFacts(async () => { f.pauseBeforeFacts(undefined); paused.release(); await resume.waiting; });
  const pending = f.entrypoints.submit(currentSelection, invocation);
  await Promise.race([paused.waiting, pending.then(() => assert.fail('selection did not pause'))]);
  let selected;
  try { selected = await f.entrypoints.submit(currentSelection, invocation); } finally { resume.release(); }
  assert.equal(selected.status, 'succeeded');
  assert.notEqual((await pending).status, 'succeeded');
  assert.equal(f.read('sp08_selection_trades', selected.transactionId).applicationRevisionId, revision3Id);
  assert.equal(f.read('sp08_selection_trades', selected.transactionId).applicationVersion, 3);
  const receipt = f.all('sp08_selection_receipts').find((row) => row.transactionId === selected.transactionId);
  assert.equal(receipt.applicationVersion, 3);
  assert.equal(receipt.applicationRevisionId, revision3Id);
  const queryOffset = f.calls.length;
  assert.equal((await f.entrypoints.query(currentSelection, invocation)).transactionId, selected.transactionId);
  for (const payload of [{ ...currentSelection.payload, applicationVersion: 4 },
    { ...currentSelection.payload, applicationRevisionId: main.activeRevisionId }]) {
    assert.equal((await f.entrypoints.query({ ...currentSelection, payload }, invocation)).code, 'payload-mismatch');
  }
  const { applicationRevisionId: omitted, ...incompleteReceipt } = receipt;
  f.seed('sp08_selection_receipts', receipt._id, incompleteReceipt);
  assert.equal((await f.entrypoints.query(currentSelection, invocation)).status, 'failed');
  f.seed('sp08_selection_receipts', receipt._id, receipt);
  assert.equal(f.calls.slice(queryOffset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  assert.equal((await f.entrypoints.submit({ ...currentSelection, operationKey: 'after-selected' }, invocation)).code, 'stale-or-invalid');
  assert.equal((await f.entrypoints.submit(other, invocation)).code, 'stale-or-invalid');
});

test('FR00-64 concurrent distinct keys cannot create two mains for the same account and round', async (t) => {
  const f = fixture(t, 'repair');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: 'publish', operationKey: 'publish', objectId: 'same-applicant-race',
    operation: 'repair.publish', payload: { title: '社区服务', description: '请帮忙处理', business: 'repair',
      community: '幸福社区', repairCategory: '家电', imageAssetIds: [],
      startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  assert.equal((await f.writeEntrypoint(publish, invocation)).status, 'succeeded');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const applicant = { ...invocation, openId: 'provider' };
  const apply = { protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: publish.objectId,
    operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const paused = latch();
  const resume = latch();
  f.pauseBeforeDemandRead(async () => { f.pauseBeforeDemandRead(undefined); paused.release(); await resume.waiting; });
  const pending = f.writeEntrypoint(apply, applicant);
  await Promise.race([paused.waiting, pending.then(() => assert.fail('application did not pause'))]);
  const winner = { ...apply, requestId: 'second', operationKey: 'second' };
  try { assert.equal((await f.writeEntrypoint(winner, applicant)).status, 'succeeded'); }
  finally { resume.release(); }
  assert.equal((await pending).status, 'rejected');
  const demand = f.read(demands, publish.objectId);
  assert.equal(demand.applicationIds.length, 1);
  assert.equal(f.all(applications).filter((row) => row.objectId === publish.objectId).length, 1);
  assert.equal((await f.writeQuery(winner, applicant)).kind, 'replayed');
  assert.deepEqual(await f.writeQuery(apply, applicant), { kind: 'unknown' });
});

test('FR00-65 reads a legacy receipt with its original digest and rejects legacy repair submissions', async (t) => {
  const f = fixture(t, 'repair');
  const legacy = legacyCommand;
  const hash = (value) => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const key = loaded.exports.createIdempotencyDocumentId({ trustedScope: JSON.stringify([owner, legacy.objectId]),
    operation: legacy.operation, operationKey: legacy.operationKey }, hash);
  assert.equal(key.ok, true);
  const digest = hash(JSON.stringify(['o2o.request.select', 1, legacy.expectedVersion,
    legacy.payload.applicationId, legacy.payload.acceptedTimeVersion]));
  f.seed('sp08_selection_receipts', key.documentId, { accountId: owner, objectId: legacy.objectId,
    requestId: 'historical-request', digest, round: 1, transactionId: 'historical-trade' });
  const before = f.businessState();
  const offset = f.calls.length;
  assert.deepEqual(await f.entrypoints.query(legacy, invocation),
    { status: 'succeeded', requestId: 'historical-request', round: 1, transactionId: 'historical-trade' });
  assert.equal((await f.entrypoints.submit(legacy, invocation)).code, 'stale-or-invalid');
  assert.equal((await f.entrypoints.query(command, invocation)).code, 'payload-mismatch');
  assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  assert.deepEqual(f.businessState(), before);
});

test('FR00-65 snapshots version fields once and rejects incomplete, invalid or throwing payloads', () => {
  const { parseRequestSelectionCommand } = loaded.exports;
  const reads = {};
  const payload = {};
  for (const [field, value] of Object.entries(command.payload)) Object.defineProperty(payload, field, {
    enumerable: true, get() { reads[field] = (reads[field] ?? 0) + 1; return reads[field] === 1 ? value : null; },
  });
  const parsed = parseRequestSelectionCommand({ ...command, payload });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value.payload, command.payload);
  assert.deepEqual(Object.values(reads), [1, 1, 1, 1]);
  for (const payload of [
    { ...legacyCommand.payload, applicationVersion: 1 }, { ...legacyCommand.payload, applicationRevisionId: 'rev' },
    { ...command.payload, applicationVersion: 0 }, { ...command.payload, applicationVersion: '1' },
    { ...command.payload, applicationVersion: NaN }, { ...command.payload, applicationRevisionId: ' bad ' },
    { ...command.payload, get applicationRevisionId() { throw Error('synthetic'); } },
  ]) assert.equal(parseRequestSelectionCommand({ ...command, payload }).ok, false);
});

test('FR00-66 withdraws only the owner current application, preserves history and recovers the original without writes', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  const id = selection.payload.applicationId;
  const main = f.read(applications, id);
  const originalRevision = f.read(repair.collections.applicationRevisions, main.activeRevisionId);
  const applicant = { ...invocation, openId: 'provider' };
  const withdraw = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: id,
    operation: 'application.withdraw', expectedVersion: main.version, payload: { roundId: main.roundId } };
  const before = f.businessState();
  const control = structuredClone(f.read(tables.controls, 'applicant'));
  for (const [command, caller] of [
    [withdraw, invocation], [withdraw, { ...invocation, openId: 'visitor' }],
    [{ ...withdraw, expectedVersion: 9 }, applicant], [{ ...withdraw, payload: { roundId: 'wrong-round' } }, applicant],
    [{ ...withdraw, payload: { roundId: main.roundId, accountId: 'applicant' } }, applicant],
    [{ ...withdraw, payload: {} }, applicant], [{ ...withdraw, expectedVersion: undefined }, applicant],
  ]) {
    assert.equal((await f.writeEntrypoint(command, caller)).status, 'rejected');
    assert.deepEqual(f.businessState(), before);
  }
  for (const [collection, changed] of [
    [applications, { ...main, demandId: 'wrong' }], [applications, { ...main, round: 2 }],
    [applications, { ...main, activeRevisionId: 'wrong' }],
  ]) {
    f.seed(collection, id, changed);
    const corrupted = f.businessState();
    assert.equal((await f.writeEntrypoint(withdraw, applicant)).status, 'rejected');
    assert.deepEqual(f.businessState(), corrupted);
    f.seed(collection, id, main);
  }
  for (const collection of [repair.collections.applicationRevisions, outbox, 'sp08_fr00_26_idempotency_candidate']) {
    f.failInsert(collection);
    assert.equal((await f.writeEntrypoint(withdraw, applicant)).status, 'rejected');
    assert.deepEqual(f.businessState(), before);
    assert.deepEqual(f.read(tables.controls, 'applicant'), control);
    assert.deepEqual(await f.writeQuery(withdraw, applicant), { kind: 'unknown' });
  }
  f.failInsert(undefined);
  // Withdrawal requires ownership, not current eligibility to accept new work.
  f.seed(tables.qualifications, 'applicant', { accountId: 'applicant', identityVersion: 2, phoneVerification: 'unverified' });
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const writeOffset = f.calls.length;
  assert.deepEqual(await f.writeEntrypoint(withdraw, applicant), { status: 'unknown' });
  assert.deepEqual(f.calls.slice(writeOffset).filter(({ action }) => action === 'database.getDocument').map(({ name }) => name),
    [tables.bindings, 'sp08_fr00_26_idempotency_candidate', applications, demands, repair.collections.revisions,
      repair.collections.rounds, repair.collections.applicationRevisions, tables.controls, tables.controls]);
  const counts = f.calls.slice(writeOffset).reduce((sum, { action }) => ({ ...sum, [action]: (sum[action] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { 'database.startTransaction': 1, 'database.getDocument': 9,
    'database.modifyDocument': 2, 'database.insertDocument': 3, 'database.commitTransaction': 1 });
  const offset = f.calls.length;
  assert.deepEqual(await f.writeQuery({ ...withdraw, requestId: 'lookup' }, applicant),
    { kind: 'withdrawn', state: 'withdrawn', version: 2 });
  assert.deepEqual(await f.writeQuery(withdraw, invocation), { kind: 'unknown' });
  assert.deepEqual(await f.writeQuery({ ...withdraw, payload: { roundId: 'wrong' } }, applicant), { kind: 'payload-mismatch' });
  assert.equal(f.calls.length - offset, 12);
  assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  const receipts = f.all('sp08_fr00_26_idempotency_candidate');
  const receipt = receipts.find((row) => row.operation === 'application.withdraw');
  assert.ok(receipt);
  f.seed('sp08_fr00_26_idempotency_candidate', receipt._id, { ...receipt, version: 99 });
  assert.deepEqual(await f.writeQuery(withdraw, applicant), { kind: 'forbidden' });
  f.seed('sp08_fr00_26_idempotency_candidate', receipt._id, receipt);
  const current = f.read(applications, id);
  assert.equal(current.status, 'withdrawn');
  assert.equal(current.version, 2);
  assert.deepEqual(f.read(repair.collections.applicationRevisions, main.activeRevisionId), originalRevision);
  const noticesForWithdraw = f.all(outbox).filter((row) => row.eventType === 'application-withdrawn');
  assert.equal(noticesForWithdraw.length, 1);
  assert.equal(noticesForWithdraw[0].recipientId, owner);
  assert.equal(noticesForWithdraw[0].state, 'pending');
  await assert.rejects(f.service.deliverNotice(noticesForWithdraw[0]._id), /SELECTION_INVALID_NOTICE_DELIVERY/);
  assert.equal(f.all(notices).length, 0);
  assert.equal((await f.writeEntrypoint(withdraw, applicant)).result.version, 2);
  assert.deepEqual(await f.writeQuery({ ...withdraw, expectedVersion: 2 }, applicant), { kind: 'payload-mismatch' });
});

test('FR00-66 rejects withdrawal without explicit outbox mapping or verified invocation', async (t) => {
  const f = fixture(t, 'repair', { disableWithdrawal: true });
  const [selection] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, selection.payload.applicationId);
  const withdraw = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  const before = f.businessState();
  const offset = f.calls.length;
  assert.deepEqual(await f.writeEntrypoint(withdraw, { ...invocation, openId: 'provider' }),
    { status: 'rejected', code: 'withdrawal-unavailable' });
  assert.deepEqual(await f.writeEntrypoint(withdraw, { ...invocation, source: 'management' }),
    { status: 'rejected', code: 'unverified-invocation' });
  assert.equal(f.calls.length, offset);
  assert.deepEqual(f.businessState(), before);
});

test('FR00-66 overlaps withdrawal and selection in both orders and rolls back the losing transaction', async (t) => {
  for (const first of ['withdraw', 'select']) await t.test(first, async (sub) => {
    const f = fixture(sub, 'repair');
    const [selection] = await persistLocalJourney(f, 'repair');
    const main = f.read(applications, selection.payload.applicationId);
    const withdraw = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
      operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
    const applicant = { ...invocation, openId: 'provider' };
    const paused = latch();
    const resume = latch();
    const traceOffset = f.calls.length;
    if (first === 'withdraw') f.pauseBeforeFacts(async () => { f.pauseBeforeFacts(undefined); paused.release(); await resume.waiting; });
    else f.pauseBeforeDemandRead(async () => { f.pauseBeforeDemandRead(undefined); paused.release(); await resume.waiting; });
    const pending = first === 'withdraw' ? f.entrypoints.submit(selection, invocation) : f.writeEntrypoint(withdraw, applicant);
    await Promise.race([paused.waiting, pending.then(() => assert.fail('loser did not overlap'))]);
    let winner;
    try { winner = first === 'withdraw' ? await f.writeEntrypoint(withdraw, applicant) : await f.entrypoints.submit(selection, invocation); }
    finally { resume.release(); }
    assert.equal(winner.status, 'succeeded');
    assert.notEqual((await pending).status, 'succeeded');
    const trace = f.calls.slice(traceOffset).reduce((counts, { action }) =>
      ({ ...counts, [action]: (counts[action] ?? 0) + 1 }), {});
    assert.deepEqual(trace, first === 'withdraw'
      ? { 'database.startTransaction': 2, 'database.getDocument': 28, 'database.modifyDocument': 6,
        'database.insertDocument': 3, 'database.commitTransaction': 1, 'database.abortTransaction': 1 }
      : { 'database.startTransaction': 2, 'database.getDocument': 31, 'database.modifyDocument': 6,
        'database.insertDocument': 8, 'database.commitTransaction': 1, 'database.abortTransaction': 1 });
    assert.equal(f.read(applications, main._id).status, first === 'withdraw' ? 'withdrawn' : 'selected');
    assert.equal(f.all('sp08_selection_trades').length, first === 'select' ? 1 : 0);
    assert.equal(f.all(outbox).filter((row) => row.eventType === 'application-withdrawn').length, first === 'withdraw' ? 1 : 0);
    assert.deepEqual(await f.writeQuery(withdraw, applicant), first === 'withdraw'
      ? { kind: 'withdrawn', state: 'withdrawn', version: 2 } : { kind: 'unknown' });
    assert.equal((await f.entrypoints.query(selection, invocation)).status, first === 'select' ? 'succeeded' : 'unknown');
  });
});

test('FR00-63 distinguishes candidate keys and logical uniqueness from deployed indexes', () => {
  const sha = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
  const key = (round) => createRequestSelectionRoundDocumentId('synthetic-demand', round, sha);
  assert.equal(key(1).ok, true);
  assert.deepEqual(key(1), key(1));
  assert.notEqual(key(1).documentId, key(2).documentId);
  assert.equal(localTx02SelectionCollections.demands, 'sp08_tx02_local_demands');
  assert.equal(localTx02SelectionCollections.applications, 'sp08_tx02_local_applications');
  assert.equal(localTx02EffectsCollections.grants, 'sp08_tx02_local_grants');
  assert.equal(localTx02EffectsCollections.outbox, 'sp08_tx02_local_outbox');
  // A deterministic local key does not establish a deployed PG unique index.
});

test('FR00-60 rejects unreviewed or mismatched exact content and subject before business inserts', async (t) => {
  let review = 'approved';
  const resolvePublicationFacts = async (tx, accountId, plan) => {
    const p = plan.command.payload;
    if (review === 'missing') return undefined;
    if (review !== 'approved' || accountId !== owner || p.title !== '社区服务' || p.description !== '请帮忙处理'
      || p.community !== '幸福社区' || p.repairCategory !== '家电' || p.landmark !== '东门'
      || p.startDateTime !== '2026-12-21T16:00' || p.endDateTime !== '2026-12-22T12:00'
      || JSON.stringify(p.imageAssetIds) !== JSON.stringify(['asset-a'])) return null;
    return repair.resolvePublicationFacts(tx, accountId, plan);
  };
  const f = fixture(t, 'repair', { resolvePublicationFacts });
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const pub = { protocolVersion: 1, requestId: 'review', operationKey: 'review', objectId: 'review-60', operation: 'repair.publish',
    payload: { title: '社区服务', description: '请帮忙处理', business: 'repair', community: '幸福社区', repairCategory: '家电',
      landmark: '东门', imageAssetIds: ['asset-a'], startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const assertRejectedTrace = (offset) => {
    assert.deepEqual(f.calls.slice(offset).map(({ action }) => action), [
      'database.startTransaction', 'database.getDocument', 'database.getDocument', 'database.getDocument',
      'database.getDocument', 'database.modifyDocument', 'database.getDocument', 'database.abortTransaction',
    ]);
  };
  for (const change of [{ title: '其他标题' }, { description: '其他说明' }, { landmark: '西门' }, { community: '其他社区' },
    { repairCategory: '其他分类' }, { imageAssetIds: ['other-asset'] }]) {
    const offset = f.calls.length;
    assert.equal((await f.writeEntrypoint({ ...pub, payload: { ...pub.payload, ...change } }, invocation)).status, 'rejected');
    assertRejectedTrace(offset);
    assert.equal(f.calls.slice(offset).some(({ action }) => action === 'database.insertDocument'), false);
  }
  review = 'pending';
  let offset = f.calls.length;
  assert.equal((await f.writeEntrypoint(pub, invocation)).status, 'rejected');
  assertRejectedTrace(offset);
  review = 'missing';
  offset = f.calls.length;
  assert.equal((await f.writeEntrypoint(pub, invocation)).status, 'rejected');
  assertRejectedTrace(offset);
  review = 'approved';
  f.qualify('applicant');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  offset = f.calls.length;
  assert.equal((await f.writeEntrypoint(pub, { ...invocation, openId: 'provider' })).status, 'rejected');
  assertRejectedTrace(offset);
  assert.equal((await f.writeEntrypoint(pub, invocation)).status, 'succeeded');
});

test('FR00-60 private access requires the current participant and active matching grant', async (t) => {
  const f = fixture(t, 'repair');
  const [winner] = await persistLocalJourney(f, 'repair');
  const selected = await f.isolatedSelection(winner);
  assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), 'verified-contact:applicant');
  f.setContext({ APPID: appId, OPENID: 'visitor' });
  assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), null);
  f.setContext({ APPID: appId, OPENID: 'provider' });
  assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), 'verified-contact:owner');
  const [grant] = f.all(grants).filter((row) => row.viewerId === 'applicant');
  f.seed(grants, grant._id, { ...grant, state: 'revoked' });
  assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), null);
});

test('FR00-59 synthetic confirmed cancellation opens a new round without reviving old permissions', async (t) => {
  const f = fixture(t, 'repair');
  const baseline = f.snapshotKeys();
  const [first] = await persistLocalJourney(f, 'repair', { privateAddress: '原合成地址' });
  const selectionOffset = f.calls.length;
  const selected = await f.isolatedSelection(first);
  assert.equal(selected.kind, 'selected');
  assert.equal(f.calls.length - selectionOffset, 36);
  assert.deepEqual(await f.isolatedSelection({ ...first, operationKey: 'same-round-again' }), { kind: 'stale-or-invalid' });
  assert.equal(f.all('sp08_selection_trades').length, 1);
  const demand = f.read(demands, first.objectId);
  const oldRound = f.read(repair.collections.rounds, demand.currentRoundId);
  const oldRevision = f.read(repair.collections.revisions, demand.activeRevisionId);
  const privateCollection = 'sp08_fr00_26_demand_private_candidate';
  const oldPrivate = f.read(privateCollection, oldRevision._id);
  assert.equal(oldPrivate.detailAddress, '原合成地址');
  const trade = f.read('sp08_selection_trades', selected.transactionId);
  const receipt = f.all('sp08_selection_receipts').find((row) => row.transactionId === trade._id);
  const oldGrants = f.all(grants).filter((row) => row.tradeId === trade._id);
  assert.equal(oldGrants.length, 2);
  let readOffset = f.calls.length;
  assert.equal(await f.service.readPrivate(trade._id, 'trade-contact'), 'verified-contact:applicant');
  assert.equal(f.calls.length - readOffset, 6);
  // Synthetic bilateral cancellation evidence only. No production reopen/cancel endpoint is exercised.
  const confirmations = { publisher: true, selectedApplicant: true, reviewedNewRevision: true, newPrivateAddress: '新合成地址' };
  assert.ok(confirmations.publisher && confirmations.selectedApplicant && confirmations.reviewedNewRevision && demand.status === 'selected');
  const revisionId = 'synthetic-revision-2';
  const roundId = 'synthetic-round-2';
  const startAt = oldRevision.startAt + 86400000;
  const dueAt = oldRevision.dueAt + 86400000;
  const newPrivateSnapshot = (address) => ({ _id: revisionId, revisionId, accountId: owner,
    detailAddress: address ?? null, version: 1 });
  assert.equal(newPrivateSnapshot(undefined).detailAddress, null);
  assert.ok(startAt > oldRound.openedAt);
  const reopenOffset = f.calls.length;
  await f.writeFixtures(async (tx) => {
    const update = async (name, id, patch) => assert.equal((await tx.collection(name).doc(id).update(patch)).updated, 1);
    const add = async (name, row) => assert.equal(requireSingleDocumentAddReceipt(await tx.collection(name).add(row), 'transaction').documentId, row._id);
    await update('sp08_selection_trades', trade._id, { state: 'cancelled' });
    await update(repair.collections.rounds, oldRound._id, { state: 'cancelled', version: oldRound.version + 1 });
    for (const grant of oldGrants) await update(grants, grant._id, { state: 'revoked' });
    await add(repair.collections.revisions, { ...oldRevision, _id: revisionId, revision: 2, timeVersion: 2, startAt, dueAt });
    await add(privateCollection, newPrivateSnapshot(confirmations.newPrivateAddress));
    await add(repair.collections.rounds, { _id: roundId, demandId: demand._id, revisionId, roundNo: 2, state: 'open', version: 1 });
    await update(demands, demand._id, { status: 'open', version: 3, round: 2, timeVersion: 2, activeRevisionId: revisionId,
      currentRoundId: roundId, serviceStartsAtEpochMs: startAt, serviceExpiresAtEpochMs: dueAt, applicationIds: [],
      firstPublishedAt: oldRound.openedAt, listedAt: oldRound.openedAt + 1 });
  });
  assert.equal(f.calls.length - reopenOffset, 10);
  assert.deepEqual(f.read(privateCollection, oldRevision._id), oldPrivate);
  assert.equal(f.read(privateCollection, revisionId).detailAddress, '新合成地址');
  assert.ok(startAt > oldRevision.startAt && dueAt > startAt);
  assert.deepEqual(f.read('sp08_selection_receipts', receipt._id), receipt);
  readOffset = f.calls.length;
  assert.equal(await f.service.readPrivate(trade._id, 'trade-contact'), null);
  assert.equal(f.calls.length - readOffset, 5);
  const apply = { protocolVersion: 1, requestId: 'round2-apply', operationKey: 'round2-apply', objectId: demand._id,
    operation: 'repair.apply', expectedVersion: 3, payload: { acceptedTimeVersion: 2 } };
  const applyOffset = f.calls.length;
  const submitted = await f.isolatedWrite(apply, { ...invocation, openId: 'provider' });
  assert.equal(submitted.status, 'succeeded', `${JSON.stringify(submitted)} ${f.isolatedWriteError()}`);
  assert.equal(f.calls.length - applyOffset, 17);
  const stale = { ...first, requestId: 'stale', operationKey: 'stale', expectedVersion: 3,
    payload: { ...first.payload, acceptedTimeVersion: 2 } };
  assert.deepEqual(await f.isolatedSelection(stale), { kind: 'stale-or-invalid' });
  const next = { ...stale, requestId: 'round2-select', operationKey: 'round2-select',
    payload: { applicationId: submitted.result.resultId, acceptedTimeVersion: 2, applicationVersion: 1,
      applicationRevisionId: fixtureApplicationRevisionId(submitted.result.resultId, 1) } };
  const selectOffset = f.calls.length;
  const selected2 = await f.isolatedSelection(next);
  assert.equal(selected2.kind, 'selected');
  assert.equal(f.calls.length - selectOffset, 34);
  assert.notEqual(selected2.transactionId, selected.transactionId);
  assert.equal(f.read('sp08_selection_trades', selected2.transactionId).roundId, roundId);
  assert.equal(f.read('sp08_selection_trades', trade._id).state, 'cancelled');
  assert.deepEqual(await f.service.query(first), { ...selected, kind: 'replayed' });
  assert.deepEqual(await f.service.query(next), { ...selected2, kind: 'replayed' });
  readOffset = f.calls.length;
  assert.equal(await f.service.readPrivate(selected2.transactionId, 'trade-contact'), 'verified-contact:applicant');
  assert.equal(f.calls.length - readOffset, 6);
  readOffset = f.calls.length;
  assert.equal(await f.service.readPrivate(trade._id, 'trade-contact'), null);
  assert.equal(f.calls.length - readOffset, 5);
  assert.equal(f.all('sp08_selection_trades').length, 2);
  for (const grant of oldGrants) assert.equal(f.read(grants, grant._id).state, 'revoked');
  const inserted = f.calls.filter(({ action }) => action === 'database.insertDocument');
  const byCollection = Object.fromEntries([...new Set(inserted.map(({ name }) => name))]
    .map((name) => [name, inserted.filter((call) => call.name === name).length]));
  assert.deepEqual(byCollection, { [demands]: 1, [repair.collections.revisions]: 2, [repair.collections.rounds]: 2,
    [privateCollection]: 2, sp08_fr00_26_idempotency_candidate: 4, [applications]: 3,
    [repair.collections.applicationRevisions]: 3, sp08_fr00_26_application_private_candidate: 3, sp08_selection_trades: 2, sp08_selection_receipts: 2,
    [grants]: 4, [outbox]: 5 });
  assert.equal(inserted.length, 33);
  const allowedCollections = new Set([demands, applications, repair.collections.revisions, repair.collections.rounds, repair.collections.applicationRevisions,
    privateCollection, 'sp08_fr00_26_application_private_candidate', 'sp08_fr00_26_idempotency_candidate',
    'sp08_selection_trades', 'sp08_selection_receipts', grants, outbox]);
  const receipts = inserted.map(({ name, params }) => {
    const [row] = params.data.map((value) => EJSON.parse(value));
    return { runId: 'synthetic-run', collection: name, id: row._id, confirmed: f.read(name, row._id)?._id === row._id };
  });
  const plan = require('../tools/fr00-59-cleanup-plan.cjs').planSyntheticCleanup({ runId: 'synthetic-run', terminal: 'confirmed',
    baseline, allowedCollections, receipts, maxDocuments: 33,
    verifyCurrent: (_key, receipt) => f.read(receipt.collection, receipt.id)?._id === receipt.id ? 'owned' : 'unknown' });
  assert.equal(plan.frozen, false);
  assert.equal(plan.eligible.length, 33);
  assert.equal(new Set(plan.eligible).size, 33);
});

test('FR00-22 verifies both TX02 submit orders against withdrawal and simulated rebind', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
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
        assert.equal(f.all('sp08_selection_trades').length, 1);
        assert.equal(f.all('sp08_selection_receipts').length, 1);
        assert.equal(f.read(demands, command.objectId).status, 'selected');
        assert.equal(f.read(applications, command.payload.applicationId).status, 'selected');
        assert.equal(f.read('sp08_selection_trades', selected.transactionId).publisherAccountId, owner);
        assert.equal(f.all(grants).length, kind === 'errand' ? 3 : 2);
        assert.equal(f.all(outbox).length, 2);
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
    const command = kind === 'repair' ? repairCommand : legacyCommand;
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
    const command = kind === 'repair' ? repairCommand : legacyCommand;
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
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    const second = { ...command, operationKey: 'second-operation', requestId: 'second-request',
      payload: selectionPayload(kind, kind === 'repair' ? fixtureApplicationId('round-1', 'another-applicant') : 'application-2') };
    for (const [winner, loser] of [[command, second], [second, command]]) {
      await context.test(`${kind}: ${winner.payload.applicationId} first`, async (t) => {
        const f = fixture(t, kind);
        const application = f.read(applications, command.payload.applicationId);
        f.qualify('another-applicant');
        const secondRevision = fixtureApplicationRevisionId(second.payload.applicationId, 1);
        f.seed(applications, second.payload.applicationId, { ...application, _id: second.payload.applicationId,
          applicantAccountId: 'another-applicant', ...(kind === 'repair' ? { activeRevisionId: secondRevision } : {}) });
        if (kind === 'repair') f.seed(repair.collections.applicationRevisions, secondRevision, {
          applicationId: second.payload.applicationId, revision: 1, version: 1, action: 'submit',
          demandRevisionId: 'revision-1', timeVersion: 1, priceVersion: 1 });
        f.seed(demands, command.objectId, { ...f.read(demands, command.objectId),
          applicationIds: [command.payload.applicationId, second.payload.applicationId] });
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
        assert.equal(f.all('sp08_selection_trades').length, 1);
        assert.equal(f.all('sp08_selection_receipts').length, 1);
        assert.equal(f.all(outbox).length, 3);
        assert.deepEqual(await f.service.query(loser), { kind: 'unknown', requestId: loser.requestId });
      });
    }
  }
});

test('FR00-24 grants current participants only directional fulfillment access', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      assert.equal(await f.service.readPrivate('uncommitted-trade', 'trade-contact'), null);
      const loserId = 'application-not-selected';
      f.seed(applications, loserId, { ...f.read(applications, command.payload.applicationId), _id: loserId,
        applicantAccountId: 'other' });
      f.seed(demands, command.objectId, { ...f.read(demands, command.objectId),
        applicationIds: [command.payload.applicationId, loserId] });
      const { transactionId } = await f.service.submit(command);
      const [publisherGrant] = f.all(grants).filter(({ viewerId }) => viewerId === owner);
      assert.equal(await f.service.readPrivate(transactionId, 'trade-contact'), 'verified-contact:applicant');
      assert.equal(await f.service.readPrivate(transactionId, 'fulfillment-address'), null);
      assert.equal(await f.service.readPrivate(transactionId, 'pickup-credential'), null);
      f.setContext({ APPID: appId, OPENID: 'provider' });
      assert.equal(await f.service.readPrivate(transactionId, 'trade-contact'), 'verified-contact:owner');
      assert.equal(await f.service.readPrivate(transactionId, 'fulfillment-address'), kind === 'errand' ? 'private-address' : null);
      const allowedReads = f.privateReads.length;
      f.setContext({ APPID: appId, OPENID: 'visitor' });
      assert.equal(await f.service.readPrivate(transactionId, 'trade-contact'), null);
      f.setContext({ APPID: appId, OPENID: 'publisher' });
      const selected = f.read(demands, command.objectId);
      for (const state of [{ status: 'closed' }, { status: 'cancelled' }, { status: 'ended' }, { round: 2 }]) {
        f.seed(demands, command.objectId, { ...selected, ...state });
        assert.equal(await f.service.readPrivate(transactionId, 'trade-contact'), null);
      }
      f.seed(demands, command.objectId, selected);
      f.seed(grants, publisherGrant._id, { ...publisherGrant, state: 'revoked' });
      assert.equal(await f.service.readPrivate(transactionId, 'trade-contact'), null);
      assert.equal(f.privateReads.length, allowedReads);
    });
  }
});

test('FR00-24 consumes only committed intents, uses current round recipients and deduplicates recovery', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const application = f.read(applications, command.payload.applicationId);
      for (const [id, accountId, status] of [['other-active', 'other', 'active'], ['other-duplicate', 'other', 'active'],
        ['withdrawn', 'withdrawn', 'withdrawn']]) {
        f.seed(applications, id, { ...application, _id: id, applicantAccountId: accountId, status });
      }
      const demand = f.read(demands, command.objectId);
      f.seed(demands, command.objectId, { ...demand, applicationIds: [application._id, 'other-active', 'other-duplicate', 'withdrawn'] });
      if (kind === 'errand') {
        assert.equal((await f.service.submit(command)).kind, 'stale-or-invalid');
        f.seed(demands, command.objectId, { ...demand, applicationIds: [application._id, 'other-active', 'withdrawn'] });
      }
      const staged = latch();
      const resume = latch();
      let intentId;
      f.onCommit(async ({ writes }) => {
        const intent = [...writes.keys()].find((id) => id.startsWith(`${outbox}/`));
        if (!intent) return false;
        intentId = intent.split('/')[1];
        f.onCommit(undefined);
        staged.release();
        await resume.waiting;
        return true;
      });
      const pending = f.service.submit(command);
      const rejected = assert.rejects(pending, /commit outcome is unknown/);
      await Promise.race([staged.waiting, rejected.then(() => assert.fail('selection did not pause before commit'))]);
      try {
        assert.equal(await f.service.deliverNotice(intentId), 'not-found');
        assert.equal(f.all(notices).length, 0);
      } finally { resume.release(); }
      await rejected;

      const trade = f.all('sp08_selection_trades')[0];
      assert.deepEqual(trade.commissionTerms, { rateBasisPoints: kind === 'errand' ? 300 : 500, capFen: null });
      const winnerState = f.businessState();
      assert.deepEqual(await f.service.query(command), { kind: 'replayed', requestId: command.requestId, round: 1, transactionId: trade._id });
      assert.equal((await f.service.submit(command)).kind, 'replayed');
      assert.deepEqual(f.businessState(), winnerState);
      assert.deepEqual(f.all(outbox).map(({ recipientId, result }) => [recipientId, result]),
        [[owner, 'selection-confirmed'], ['applicant', 'selected'], ['other', 'not-selected']]);

      f.failUpdate(outbox, 0);
      await assert.rejects(f.service.deliverNotice(intentId), /SELECTION_NOTICE_DELIVERY_UNCONFIRMED/);
      assert.equal(f.all(notices).length, 0);
      assert.equal(f.read(outbox, intentId).state, 'pending');
      f.failUpdate(undefined);
      for (const intent of f.all(outbox)) {
        assert.equal(await f.service.deliverNotice(intent._id), 'delivered');
        assert.equal(await f.service.deliverNotice(intent._id), 'replayed');
      }
      assert.equal(f.all(notices).length, 3);
      assert.equal(f.all(notices).find(({ result }) => result === 'not-selected').tradeId, undefined);
      assert.equal(/private-address|private-code|verified-contact/.test(JSON.stringify([...f.all(notices), ...f.all(outbox)])), false);

      const historicalTrade = { ...trade, commissionPolicyVersion: 'test-history', commissionTerms: { rateBasisPoints: 712, capFen: 1000 } };
      f.seed('sp08_selection_trades', trade._id, historicalTrade);
      const historicalReceipt = f.all('sp08_selection_receipts').find(({ transactionId }) => transactionId === trade._id);
      assert.ok(historicalReceipt);
      const newId = kind === 'repair' ? fixtureApplicationId('round-2', 'applicant') : 'new-round-application';
      const newRevision = fixtureApplicationRevisionId(newId, 1);
      const newApp = { ...application, _id: newId, round: 2, acceptedDemandVersion: 3,
        ...(kind === 'repair' ? { roundId: 'round-2', activeRevisionId: newRevision } : {}) };
      f.seed(applications, newApp._id, newApp);
      if (kind === 'repair') {
        f.seed(repair.collections.rounds, 'round-2', { _id: 'round-2', demandId: demand._id,
          revisionId: demand.activeRevisionId, roundNo: 2, version: 1, state: 'open' });
        f.seed(repair.collections.applicationRevisions, newRevision, { applicationId: newId, revision: 1, version: 1,
          action: 'submit', demandRevisionId: demand.activeRevisionId, timeVersion: 1, priceVersion: 1 });
      }
      f.seed(demands, command.objectId, { ...demand, round: 2, version: 3, applicationIds: [newApp._id],
        ...(kind === 'repair' ? { currentRoundId: 'round-2' } : {}) });
      assert.equal((await f.service.submit({ ...command, requestId: 'next-round', operationKey: 'next-round', expectedVersion: 3,
        payload: selectionPayload(kind, newApp._id) })).kind, 'selected');
      assert.equal(f.all(outbox).length, 5);
      assert.equal(f.all(outbox).filter(({ round, state }) => round === 2 && state === 'pending').length, 2);
      assert.deepEqual(f.read('sp08_selection_trades', trade._id), historicalTrade);
      assert.deepEqual(f.read('sp08_selection_receipts', historicalReceipt._id), historicalReceipt);
      assert.equal(f.all('sp08_selection_receipts').length, 2);
      assert.equal((await f.service.query(command)).transactionId, trade._id);
    });
  }
});

test('FR00-24 rolls back the entire selection on grant, outbox or receipt failure', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const baseline = f.businessState();
      for (const collection of [grants, outbox, 'sp08_selection_receipts']) {
        f.failInsert(collection);
        await assert.rejects(f.service.submit(command), /SELECTION_(EFFECT_INSERT|RECEIPT)_UNCONFIRMED/);
        assert.equal(f.calls.at(-1).action, 'database.abortTransaction');
        assert.equal(f.all(outbox).length, 0);
        assert.equal(f.all(grants).length, 0);
        assert.deepEqual(f.businessState(), baseline);
        assert.equal(f.read(tables.controls, owner).revision, 0);
      }
      f.failInsert(undefined);
      f.seed(demands, command.objectId, { ...f.read(demands, command.objectId), applicationIds: ['unrelated'] });
      if (kind === 'errand') assert.equal((await f.service.submit(command)).kind, 'stale-or-invalid');
      else await assert.rejects(f.service.submit(command), /SELECTION_ROSTER_UNCONFIRMED/);
      assert.equal(f.all('sp08_selection_trades').length, 0);
      assert.deepEqual(await f.service.query(command), { kind: 'unknown', requestId: command.requestId });
    });
  }
});

test('FR00-25 rejects unverified invocation facts before database access at both entrypoints', async (context) => {
  const f = fixture(context, 'repair');
  const inherited = Object.create(invocation);
  for (const runtime of [null, 'unavailable', inherited, { ...invocation, source: 'http' }, { ...invocation, source: 'timer' },
    { ...invocation, appId: 'wx0000000000000002' }, { ...invocation, environmentId: 'wrong-env' }, { ...invocation, openId: '' }]) {
    assert.deepEqual(await f.entrypoints.submit(command, runtime), { status: 'rejected', code: 'unverified-invocation' });
    assert.deepEqual(await f.entrypoints.query(command, runtime), { status: 'rejected', code: 'unverified-invocation' });
  }
  assert.deepEqual(await f.entrypoints.submit({ ...command, ...invocation }, null), { status: 'rejected', code: 'unverified-invocation' });
  assert.deepEqual(await f.entrypoints.submit({ ...command, accountId: owner }, invocation), { status: 'rejected', code: 'invalid-command' });
  assert.deepEqual(await f.entrypoints.query({ ...command, payload: { ...command.payload, publisherAccountId: owner } }, invocation),
    { status: 'rejected', code: 'invalid-command' });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await f.entrypoints.query(command, invocation), { status: 'unknown', requestId: command.requestId });
  const offset = f.calls.length;
  assert.deepEqual(await f.entrypoints.query(command, { ...invocation, openId: 'visitor' }),
    { status: 'rejected', requestId: command.requestId, code: 'forbidden' });
  assert.equal(receiptWasRead(f.calls.slice(offset)), false);
  assert.deepEqual(await f.entrypoints.query(command, invocation), { status: 'unknown', requestId: command.requestId });
});

async function persistLocalJourney(f, kind, options = {}) {
  const objectId = `${kind}-journey-demand`;
  const dates = { startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' };
  const publish = { protocolVersion: 1, requestId: 'publish', objectId, operation: `${kind}.publish`, operationKey: 'publish',
    payload: { title: '社区服务', description: '请帮忙处理', community: '幸福社区', ...dates } };
  if (kind === 'repair') Object.assign(publish.payload, { business: 'repair', repairCategory: '家电', imageAssetIds: [] });
  else Object.assign(publish.payload, { taskType: '取送物品', serviceFeeYuan: '12.30', attachmentAssetIds: [],
    pickupAddress: '测试取件处', deliveryAddress: '测试送达处' });
  if (kind === 'repair' && options.privateAddress) publish.payload.privateDetailAddress = options.privateAddress;
  const parsed = kind === 'repair' ? parseRepairRequestPublicationCommand(publish) : parseErrandRequestPublicationCommand(publish);
  assert.equal(parsed.ok, true, parsed.reason);
  const publication = parsed.value;
  const window = publication.serviceTime ?? publication.publicProjection;
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));

  const published = await f.writeEntrypoint(publish, invocation);
  assert.equal(published.status, 'succeeded', JSON.stringify(published));
  assert.equal(published.result.resultId, objectId);
  const candidates = ['applicant', 'other'];
  const selections = [];
  for (const [index, accountId] of candidates.entries()) {
    const id = `${kind}-application-${index + 1}`;
    const application = parseRequestApplicationCommand({ protocolVersion: 1, requestId: `apply-${id}`, objectId,
      operation: `${kind}.apply`, operationKey: `apply-${id}`, expectedVersion: publication.initialVersion,
      payload: kind === 'repair' ? { acceptedTimeVersion: 1 } : { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.3',
        advanceTerms: { willingToAdvance: false } } });
    assert.equal(application.ok, true, application.reason);
    f.qualify(accountId);
    f.seed(tables.controls, accountId, { accountId, revision: 0 });
    const openId = accountId === 'applicant' ? 'provider' : 'visitor';
    const submitted = await f.writeEntrypoint(application.value.command, { ...invocation, openId });
    assert.equal(submitted.status, 'succeeded', `${application.value.command.operation}: ${JSON.stringify(submitted)}`);
    const applicationId = submitted.result.resultId;
    assert.equal(typeof applicationId, 'string');
    selections.push({ ...command, objectId, requestId: `choose-${id}`, operationKey: `choose-${id}`, payload: { applicationId, acceptedTimeVersion: 1,
      applicationVersion: 1, applicationRevisionId: fixtureApplicationRevisionId(applicationId, 1) } });
  }
  return selections;
}

test('FR00-25 exercises both publication-to-selection journeys in both commit orders through the entrypoints', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    for (const winnerIndex of [0, 1]) {
      await context.test(`${kind}: candidate ${winnerIndex + 1} commits first`, async (t) => {
        const f = fixture(t, kind);
        const candidates = await persistLocalJourney(f, kind);
        const winner = candidates[winnerIndex];
        const loser = candidates[1 - winnerIndex];
        const staged = latch();
        const resume = latch();
        f.pauseBeforeFacts(async () => {
          f.pauseBeforeFacts(undefined);
          staged.release();
          await resume.waiting;
        });
        const pending = f.entrypoints.submit(loser, invocation);
        await Promise.race([staged.waiting, pending.then(() => assert.fail('selection did not pause'))]);
        let selected;
        try { selected = await f.entrypoints.submit(winner, invocation); } finally { resume.release(); }
        assert.equal(selected.status, 'succeeded');
        const lost = await pending;
        assert.equal(lost.status, 'failed');
        assert.equal(f.all('sp08_selection_trades').length, 1);
        assert.equal(f.read('sp08_selection_trades', selected.transactionId).applicationId, winner.payload.applicationId);
        assert.equal(f.all('sp08_selection_receipts').length, 1);
        assert.equal(f.all(grants).length, kind === 'repair' ? 2 : 3);
        assert.equal(f.all(outbox).length, 3);
        for (const intent of f.all(outbox)) assert.equal(await f.service.deliverNotice(intent._id), 'delivered');
        assert.equal(f.all(notices).length, 3);
        const winnerOpenId = winnerIndex === 0 ? 'provider' : 'visitor';
        const loserOpenId = winnerIndex === 0 ? 'visitor' : 'provider';
        f.setContext({ APPID: appId, OPENID: winnerOpenId });
        assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), 'verified-contact:owner');
        f.setContext({ APPID: appId, OPENID: loserOpenId });
        assert.equal(await f.service.readPrivate(selected.transactionId, 'trade-contact'), null);
        const offset = f.calls.length;
        assert.deepEqual(await f.entrypoints.query(winner, invocation), selected);
        assert.deepEqual(await f.entrypoints.query(loser, invocation), { status: 'unknown', requestId: loser.requestId });
        assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
      });
    }
  }
});

test('FR00-52 traces local repair SDK requests by phase', async (t) => {
  const f = fixture(t, 'repair');
  const summarize = (calls) => calls.reduce((counts, { action }) => {
    counts[action] = (counts[action] ?? 0) + 1;
    return counts;
  }, {});
  assert.deepEqual(await f.entrypoints.submit(command, { ...invocation, environmentId: 'wrong-env' }),
    { status: 'rejected', code: 'unverified-invocation' });
  assert.deepEqual(await f.writeEntrypoint({}, { ...invocation, source: 'unverified' }),
    { status: 'rejected', code: 'unverified-invocation' });
  assert.equal(f.calls.length, 0);
  const [winner] = await persistLocalJourney(f, 'repair');
  const writeCounts = summarize(f.calls);
  const grouped = [];
  for (const call of f.calls) {
    if (call.action === 'database.startTransaction') grouped.push([]);
    grouped.at(-1).push(call);
  }
  const groupCounts = grouped.map(summarize);
  assert.equal(groupCounts.length, 3);
  const model = require('../tools/fr00-53-request-model.cjs');
  // Historical FR00-53 plus demand versions and FR00-64 application identity/version operations.
  assert.deepEqual(groupCounts.map((counts) => Object.values(counts).reduce((sum, n) => sum + n, 0)),
    [model.sdkCalls.publish + 2, model.sdkCalls.apply + 4, model.sdkCalls.apply + 4]);
  const selectionOffset = f.calls.length;
  const selected = await f.entrypoints.submit(winner, invocation);
  assert.equal(selected.status, 'succeeded');
  const selectionCounts = summarize(f.calls.slice(selectionOffset));
  const queryOffset = f.calls.length;
  assert.deepEqual(await f.entrypoints.query(winner, invocation), selected);
  const queryCounts = summarize(f.calls.slice(queryOffset));
  assert.deepEqual(writeCounts, { 'database.startTransaction': 3, 'database.getDocument': 23,
    'database.modifyDocument': 5, 'database.insertDocument': 13, 'database.commitTransaction': 3 });
  assert.deepEqual(selectionCounts, { 'database.startTransaction': 1, 'database.getDocument': 22,
    'database.modifyDocument': 4, 'database.insertDocument': 7, 'database.commitTransaction': 1 });
  assert.deepEqual(queryCounts, { 'database.startTransaction': 1, 'database.getDocument': 3, 'database.commitTransaction': 1 });
  assert.equal(Object.values(selectionCounts).reduce((sum, n) => sum + n, 0), model.sdkCalls.select + 9);
  assert.equal(Object.values(queryCounts).reduce((sum, n) => sum + n, 0), model.sdkCalls.query);
});

test('FR00-48 repair journey selects once and recovers the original after a lost commit response', async (t) => {
  const f = fixture(t, 'repair');
  const [winner, loser] = await persistLocalJourney(f, 'repair');
  assert.equal(f.read(demands, winner.objectId).kind, 'repair');
  assert.equal(f.read(demands, winner.objectId).applicationIds.length, 2);
  const staged = latch();
  const resume = latch();
  f.pauseBeforeFacts(async () => {
    f.pauseBeforeFacts(undefined);
    staged.release();
    await resume.waiting;
  });
  const pending = f.entrypoints.submit(loser, invocation);
  await Promise.race([staged.waiting, pending.then(() => assert.fail('selection did not pause'))]);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const offset = f.calls.length;
  let uncertain;
  try { uncertain = await f.entrypoints.submit(winner, invocation); } finally { resume.release(); }
  assert.deepEqual(uncertain, { status: 'unknown', requestId: winner.requestId });
  const lost = await pending;
  assert.equal(lost.status, 'failed');
  assert.equal(f.all('sp08_selection_trades').length, 1);
  assert.equal(f.all('sp08_selection_receipts').length, 1);
  assert.equal(f.calls.slice(offset).filter(({ action }) => action === 'database.commitTransaction').length, 1);
  const beforeQuery = f.businessState();
  const queryOffset = f.calls.length;
  const recovered = await f.entrypoints.query(winner, invocation);
  assert.equal(recovered.status, 'succeeded');
  assert.equal(f.read('sp08_selection_trades', recovered.transactionId).applicationId, winner.payload.applicationId);
  assert.deepEqual(await f.entrypoints.query({ ...winner, payload: loser.payload }, invocation),
    { status: 'rejected', requestId: winner.requestId, code: 'payload-mismatch' });
  assert.deepEqual(await f.entrypoints.query(loser, invocation), { status: 'unknown', requestId: loser.requestId });
  assert.equal(f.calls.slice(queryOffset).some(({ action }) =>
    ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
  assert.deepEqual(f.businessState(), beforeQuery);
});

test('FR00-25 distinguishes rollback and unknown commit and recovers only the authorized original', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const [input, other] = await persistLocalJourney(f, kind);
      const baseline = f.businessState();
      f.failUpdate(applications, 0);
      assert.deepEqual(await f.entrypoints.submit(input, invocation), { status: 'rejected', requestId: input.requestId, code: 'write-conflict' });
      assert.equal(f.calls.at(-1).action, 'database.abortTransaction');
      assert.deepEqual(f.businessState(), baseline);
      f.failUpdate(undefined);
      f.failInsert(outbox);
      assert.deepEqual(await f.entrypoints.submit(input, invocation), { status: 'failed', requestId: input.requestId, code: 'selection-unavailable' });
      assert.deepEqual(f.businessState(), baseline);
      f.failInsert(undefined);
      assert.deepEqual(await f.entrypoints.query(input, invocation), { status: 'unknown', requestId: input.requestId });
      f.onCommit(() => { f.onCommit(undefined); return true; });
      const offset = f.calls.length;
      assert.deepEqual(await f.entrypoints.submit(input, invocation), { status: 'unknown', requestId: input.requestId });
      assert.equal(f.calls.slice(offset).filter(({ action }) => action === 'database.startTransaction').length, 1);
      assert.equal(f.calls.at(-1).action, 'database.commitTransaction');
      const selected = await f.entrypoints.query(input, invocation);
      assert.equal(selected.status, 'succeeded');
      const committed = f.businessState();
      assert.deepEqual(await f.entrypoints.query({ ...input, payload: other.payload }, invocation),
        { status: 'rejected', requestId: input.requestId, code: 'payload-mismatch' });
      const queryOffset = f.calls.length;
      assert.deepEqual(await f.entrypoints.query(input, { ...invocation, openId: 'provider' }),
        { status: 'rejected', requestId: input.requestId, code: 'forbidden' });
      assert.equal(receiptWasRead(f.calls.slice(queryOffset)), false);
      assert.deepEqual(f.businessState(), committed);
      const demand = f.read(demands, input.objectId);
      f.seed(demands, input.objectId, { ...demand, round: 2, status: 'open', version: demand.version + 1 });
      assert.deepEqual(await f.entrypoints.query(input, invocation), selected);
      await f.rebind();
      assert.deepEqual(await f.entrypoints.query(input, invocation), { status: 'rejected', requestId: input.requestId, code: 'forbidden' });
    });
  }
});

test('FR00-25 checks revocation before writing and leaves an unconfirmed rollback unknown', async (context) => {
  for (const kind of ['repair', 'errand']) {
    const command = kind === 'repair' ? repairCommand : legacyCommand;
    await context.test(`${kind}: withdrawal wins`, async (t) => {
      const f = fixture(t, kind);
      const [input] = await persistLocalJourney(f, kind);
      await f.withdraw();
      const offset = f.calls.length;
      assert.deepEqual(await f.entrypoints.submit(input, invocation), { status: 'rejected', requestId: input.requestId, code: 'forbidden' });
      assert.equal(f.calls.slice(offset).some(({ action }) => ['database.modifyDocument', 'database.insertDocument'].includes(action)), false);
      assert.deepEqual(await f.entrypoints.query(input, invocation), { status: 'unknown', requestId: input.requestId });
    });
    await context.test(`${kind}: rollback response lost`, async (t) => {
      const f = fixture(t, kind);
      const [input] = await persistLocalJourney(f, kind);
      f.failInsert(outbox);
      f.loseAbortResponse();
      const offset = f.calls.length;
      assert.deepEqual(await f.entrypoints.submit(input, invocation), { status: 'unknown', requestId: input.requestId });
      const calls = f.calls.slice(offset);
      assert.equal(calls.filter(({ action }) => action === 'database.startTransaction').length, 1);
      assert.equal(calls.at(-1).action, 'database.abortTransaction');
      assert.deepEqual(await f.entrypoints.query(input, invocation), { status: 'unknown', requestId: input.requestId });
    });
  }
});
test('FR00-67 bundled withdrawal notices verify historical events, ownership and read-only recovery', async (t) => {
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-67-')));
  const load = (name) => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, selection.payload.applicationId);
  const applicant = { ...invocation, openId: 'provider' };
  const withdraw = { protocolVersion: 1, requestId: 'withdraw-notice', operationKey: 'withdraw-notice',
    objectId: main._id, operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdraw, applicant)).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  assert.ok(event);
  const collections = { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices };
  const options = { collections, nowMilliseconds: () => Date.parse('2026-12-21T10:01:00+08:00'),
    readVerifiedInternalInvocation: value => { if (value === 'throw') throw Error('private'); return value; },
    readVerifiedInvocation: value => value, findBindingsForRead: f.readBinding };
  const consume = load('fr00Tx02WithdrawNotice67')(f.database, options);
  const query = load('fr00Tx02WithdrawNoticeQuery67')(f.database, options);
  const read = load('fr00Tx02WithdrawNoticeRead67')(f.database, options);
  const internal = { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume',
    eventId: event._id, requestId: 'internal-1' };
  const lookup = { ...internal, scope: 'tx02-withdrawal-notice-query' };
  const hash = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const noticeId = 'application_withdraw_message_v1_' + hash(JSON.stringify(['o2o.application.withdrawn.message', 1, event._id]));
  let offset = f.calls.length;
  for (const ctx of [null, 'throw', { ...internal, source: 'wechat-mini-program' },
    { ...internal, environmentId: 'other' }, { ...internal, scope: lookup.scope },
    { ...internal, eventId: 'wrong' }]) {
    assert.deepEqual(await consume(event._id, ctx), { status: 'rejected', code: 'unverified-invocation' });
  }
  assert.deepEqual(await read(noticeId, invocation), { status: 'rejected', code: 'forbidden' });
  assert.deepEqual(await query(event._id, lookup), { status: 'succeeded', state: 'pending' });
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  const reapply = { protocolVersion: 1, requestId: 'reapply-notice', operationKey: 'reapply-notice',
    objectId: withdraw.objectId === main._id ? selection.objectId : 'invalid', operation: 'repair.apply',
    expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  f.setClock(Date.parse('2026-12-21T10:00:30+08:00'));
  assert.equal((await f.writeEntrypoint(reapply, applicant)).status, 'succeeded');
  assert.equal(f.read(applications, main._id).status, 'active');
  for (const changed of [{ recipientId: 'other' }, { sourceVersion: 99 }, { roundId: 'wrong' },
    { applicationRevisionId: 'wrong' }, { eventType: 'selection' }]) {
    f.seed(outbox, event._id, { ...event, ...changed });
    assert.equal((await consume(event._id, internal)).status, 'failed');
    assert.equal(f.all(notices).length, 0);
  }
  f.seed(outbox, event._id, event);
  const before = f.businessState();
  f.failInsert(notices);
  assert.equal((await consume(event._id, internal)).status, 'failed');
  assert.deepEqual(f.businessState(), before);
  f.failInsert(undefined);
  f.failUpdate(outbox, 'throw');
  assert.equal((await consume(event._id, internal)).status, 'failed');
  assert.deepEqual(f.businessState(), before);
  f.failUpdate(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  offset = f.calls.length;
  assert.deepEqual(await consume(event._id, internal), { status: 'unknown' });
  assert.equal(f.calls.length - offset, 12);
  offset = f.calls.length;
  assert.deepEqual(await query(event._id, lookup), { status: 'succeeded', state: 'delivered' });
  assert.equal(f.calls.length - offset, 9);
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.deepEqual(await consume(event._id, internal), { status: 'succeeded', state: 'replayed' });
  offset = f.calls.length;
  const result = await read(noticeId, invocation);
  assert.deepEqual(result, { status: 'succeeded', notice: { noticeId, version: 1, template: 'application-withdrawn',
    summary: '有申请已撤回', generatedAtMs: options.nowMilliseconds(), readAtMs: null } });
  assert.equal(f.calls.length - offset, 11);
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.deepEqual(await read(noticeId, applicant), { status: 'rejected', code: 'forbidden' });
  assert.deepEqual(await f.writeQuery(withdraw, applicant), { kind: 'withdrawn', state: 'withdrawn', version: 2 });
  assert.equal(f.all(notices).filter(row => row.eventId === event._id).length, 1);
  const stored = f.read(notices, noticeId);
  f.seed(notices, noticeId, { ...stored, recipientId: 'other' });
  assert.equal((await read(noticeId, { ...invocation, openId: 'visitor' })).status, 'failed');
  f.seed(notices, noticeId, stored);
});

test('FR00-67 concurrent consumers commit at most one withdrawal notice', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, selection.payload.applicationId);
  const command = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(command, { ...invocation, openId: 'provider' })).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-67-race-')));
  const bind = require(require('node:path').join(output, 'fr00Tx02WithdrawNotice67', 'index.js')).bindLocalRuntime;
  const consume = bind(f.database, { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices },
    nowMilliseconds: () => Date.parse('2026-12-21T10:01:00+08:00'), readVerifiedInternalInvocation: v => v });
  const ctx = { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume', eventId: event._id, requestId: 'job' };
  const paused = latch(), resume = latch();
  f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
  const pending = consume(event._id, ctx);
  await paused.waiting;
  try { assert.deepEqual(await consume(event._id, ctx), { status: 'succeeded', state: 'delivered' }); }
  finally { resume.release(); }
  assert.equal((await pending).status, 'unknown');
  assert.equal(f.all(notices).filter(row => row.eventId === event._id).length, 1);
  assert.deepEqual(await consume(event._id, ctx), { status: 'succeeded', state: 'replayed' });
});
test('FR00-67 selection and withdrawal consumers reject each other while their own events deliver', async (t) => {
  const f = fixture(t, 'repair');
  const [selection, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw-other', operationKey: 'withdraw-other', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdrawal, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  assert.equal((await f.entrypoints.submit(selection, invocation)).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const selected = f.all(outbox).find(row => !row.eventType);
  assert.ok(event && selected);
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-67-cross-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const options = { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices },
    nowMilliseconds: () => Date.parse('2026-12-21T10:01:00+08:00'), readVerifiedInternalInvocation: v => v };
  const consume = load('fr00Tx02WithdrawNotice67')(f.database, options);
  const selectionConsumer = load('fr00Tx02Notice25')(f.database, options);
  const ctx = { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume',
    eventId: selected._id, requestId: 'cross' };
  const before = f.businessState();
  assert.equal((await consume(selected._id, ctx)).status, 'rejected');
  assert.equal((await selectionConsumer(event._id, { environmentId, scope: 'tx02-notice-consume' })).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
  assert.deepEqual(await consume(event._id, { ...ctx, eventId: event._id }), { status: 'succeeded', state: 'delivered' });
  assert.equal(await selectionConsumer(selected._id, { environmentId, scope: 'tx02-notice-consume' }), 'delivered');
});
test('FR00-68 bundled inbox lists mixed notices and marks only the owner with original-key recovery', async (t) => {
  const f = fixture(t, 'repair');
  const [selection, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdraw = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdraw, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  assert.equal((await f.entrypoints.submit(selection, invocation)).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const selected = f.all(outbox).find(row => !row.eventType && row.recipientId === owner);
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-68-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const now = Date.parse('2026-12-21T10:00:00+08:00');
  const collections = { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: 'sp08_fr00_26_idempotency_candidate' };
  const options = { collections, nowMilliseconds: () => now, cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, readVerifiedInternalInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control };
  const consume = load('fr00Tx02WithdrawNotice67')(f.database, options);
  const list = load('fr00InboxList68')(f.database, options);
  const mark = load('fr00InboxRead68')(f.database, options);
  const query = load('fr00InboxReadQuery68')(f.database, options);
  assert.deepEqual(await consume(event._id, { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume',
    eventId: event._id, requestId: 'job' }), { status: 'succeeded', state: 'delivered' });
  assert.equal(await f.service.deliverNotice(selected._id), 'delivered');
  const applicantNotice = f.all(outbox).find(row => !row.eventType && row.recipientId === 'applicant');
  assert.ok(applicantNotice);
  assert.equal(await f.service.deliverNotice(applicantNotice._id), 'delivered');
  const request = payload => ({ protocolVersion: 1, requestId: 'list', objectId: 'me', operation: 'list', payload });
  let traceOffset = f.calls.length;
  const first = await list(request({}), invocation);
  assert.equal(f.calls.length - traceOffset, 14);
  assert.equal(first.kind, 'listed');
  assert.equal(first.unreadCount, 2);
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = await list(request({ cursor: first.nextCursor }), invocation);
  assert.equal(second.kind, 'listed');
  assert.equal(second.unreadCount, 2);
  const entries = [...first.items, ...second.items];
  assert.equal(entries[0].generatedAt, entries[1].generatedAt);
  assert.ok(entries[0].noticeId > entries[1].noticeId);
  assert.deepEqual(new Set(entries.map(n => n.template)), new Set(['application-withdrawn', 'selection-confirmed']));
  assert.deepEqual(await list(request({ cursor: first.nextCursor }), { ...invocation, openId: 'provider' }), { kind: 'cursor-invalid' });
  assert.deepEqual(await list(request({ unreadOnly: true, cursor: first.nextCursor }), invocation), { kind: 'cursor-invalid' });
  assert.deepEqual(await list(request({ cursor: first.nextCursor + 'x' }), invocation), { kind: 'cursor-invalid' });
  assert.deepEqual(await list(request({ cursor: '' }), invocation), { kind: 'cursor-invalid' });
  assert.deepEqual(await list({ ...request({}), objectId: 'other' }, invocation), { kind: 'invalid-command' });
  assert.deepEqual(await list({ ...request({}), protocolVersion: 2 }, invocation), { kind: 'invalid-command' });
  assert.deepEqual(await list({ ...request({}), operation: 'notification.list' }, invocation), { kind: 'invalid-command' });
  assert.equal((await list(request({}), { ...invocation, openId: 'provider' })).unreadCount, 1);
  const withdrawal = entries.find(n => n.template === 'application-withdrawn');
  const command = { protocolVersion: 1, requestId: 'read', operationKey: 'read', objectId: withdrawal.noticeId,
    operation: 'read', expectedVersion: 1, payload: {} };
  assert.deepEqual(await mark({ ...command, operation: 'notification.read' }, invocation), { kind: 'invalid-command' });
  assert.deepEqual(await mark({ ...command, requestId: ' read ' }, invocation), { kind: 'invalid-command' });
  assert.deepEqual(await mark({ ...command, payload: { recipientId: owner } }, invocation), { kind: 'invalid-command' });
  assert.deepEqual(await mark(command, { ...invocation, openId: 'provider' }), { kind: 'notice-not-visible' });
  assert.deepEqual(await query(command, invocation), { kind: 'unknown' });
  const snapshot = f.businessState();
  f.failUpdate(notices, 'throw');
  assert.deepEqual(await mark(command, invocation), { kind: 'unavailable' });
  assert.deepEqual(f.businessState(), snapshot);
  f.failUpdate(undefined);
  f.failInsert(collections.idempotency);
  assert.deepEqual(await mark(command, invocation), { kind: 'unavailable' });
  assert.deepEqual(f.businessState(), snapshot);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  traceOffset = f.calls.length;
  assert.deepEqual(await mark(command, invocation), { kind: 'unknown' });
  assert.equal(f.calls.length - traceOffset, 17);
  const offset = f.calls.length;
  const recovered = await query({ ...command, requestId: 'lookup' }, invocation);
  assert.equal(f.calls.length - offset, 12);
  assert.deepEqual(recovered, { kind: 'read', requestId: 'read', readAt: now, version: 2 });
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.deepEqual(await mark(command, invocation), recovered);
  assert.deepEqual(await mark({ ...command, expectedVersion: 2 }, invocation), { kind: 'payload-mismatch' });
  assert.deepEqual(await query(command, { ...invocation, openId: 'provider' }), { kind: 'unknown' });
  assert.deepEqual(await mark({ ...command, operationKey: 'new', expectedVersion: 1 }, invocation), { kind: 'stale-or-invalid' });
  assert.deepEqual(await mark({ ...command, operationKey: 'new', expectedVersion: 2 }, invocation), recovered);
  const after = await list(request({ unreadOnly: true }), invocation);
  assert.equal(after.unreadCount, 1);
  assert.equal(after.items[0].template, 'selection-confirmed');
  const read67 = load('fr00Tx02WithdrawNoticeRead67')(f.database, options);
  assert.equal((await read67(withdrawal.noticeId, invocation)).notice.version, 2);
  const selectionNotice = entries.find(n => n.template === 'selection-confirmed');
  const selectRead = { ...command, requestId: 'read-selection', operationKey: 'read-selection', objectId: selectionNotice.noticeId };
  traceOffset = f.calls.length;
  const selectedRead = await mark(selectRead, invocation);
  assert.equal(f.calls.length - traceOffset, 11);
  assert.deepEqual(selectedRead, { kind: 'read', requestId: 'read-selection', readAt: now, version: 2 });
  assert.deepEqual(await mark(selectRead, invocation), selectedRead);
  assert.deepEqual(await query(selectRead, invocation), selectedRead);
  assert.equal((await list(request({ unreadOnly: true }), invocation)).unreadCount, 0);
  assert.equal((await list(request({}), invocation)).items[0].version, 2);
  assert.deepEqual(await consume(event._id, { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume',
    eventId: event._id, requestId: 'job' }), { status: 'succeeded', state: 'replayed' });
  assert.equal(await f.service.deliverNotice(selected._id), 'replayed');
  const stored = f.read(notices, withdrawal.noticeId);
  f.seed(notices, stored._id, { ...stored, recipientId: 'other' });
  assert.deepEqual(await mark({ ...command, operationKey: 'tamper', expectedVersion: 2 }, { ...invocation, openId: 'visitor' }),
    { kind: 'notice-not-visible' });
  f.seed(notices, stored._id, stored);
  const limited = load('fr00InboxList68')(f.database, { ...options, scanLimit: 1 });
  assert.deepEqual(await limited(request({}), invocation), { kind: 'unavailable' });
  assert.deepEqual(await list(request({}), { ...invocation, source: 'management' }), { kind: 'forbidden' });
});

test('FR00-68 concurrent read preserves first timestamp and one committed receipt', async (t) => {
  const f = fixture(t, 'repair');
  const [, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdrawal, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-68-race-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const options = { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: 'sp08_fr00_26_idempotency_candidate' }, nowMilliseconds: () => Date.parse('2026-12-21T10:00:00+08:00'),
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, readVerifiedInternalInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control };
  const consume = load('fr00Tx02WithdrawNotice67')(f.database, options);
  assert.equal((await consume(event._id, { source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume',
    eventId: event._id, requestId: 'job' })).state, 'delivered');
  const row = f.all(notices)[0];
  const mark = load('fr00InboxRead68')(f.database, options);
  const command = { protocolVersion: 1, requestId: 'read', operationKey: 'read', objectId: row._id,
    operation: 'read', expectedVersion: 1, payload: {} };
  const paused = latch(), resume = latch();
  f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
  const pending = mark(command, invocation);
  await paused.waiting;
  let winner;
  try { winner = await mark(command, invocation); } finally { resume.release(); }
  assert.equal(winner.kind, 'read');
  assert.equal((await pending).kind, 'unknown');
  assert.equal(f.read(notices, row._id).version, 2);
  assert.deepEqual(await mark(command, invocation), winner);
});
test('FR00-68 sorts mixed notices by generation time before the ID tie breaker', async (t) => {
  const f = fixture(t, 'repair');
  const [selection, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdrawal, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  assert.equal((await f.entrypoints.submit(selection, invocation)).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const selected = f.all(outbox).find(row => !row.eventType && row.recipientId === owner);
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-68-time-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const now = Date.parse('2026-12-21T10:00:00+08:00');
  const options = { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: 'sp08_fr00_26_idempotency_candidate' }, nowMilliseconds: () => now,
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, readVerifiedInternalInvocation: v => v, findBindingsForRead: f.readBinding };
  assert.equal((await load('fr00Tx02WithdrawNotice67')(f.database, options)(event._id, { source: 'internal-job', environmentId,
    scope: 'tx02-withdrawal-notice-consume', eventId: event._id, requestId: 'job' })).state, 'delivered');
  f.setClock(now + 1000);
  assert.equal(await f.service.deliverNotice(selected._id), 'delivered');
  const list = load('fr00InboxList68')(f.database, options);
  const request = { protocolVersion: 1, requestId: 'list', objectId: 'me', operation: 'list', payload: {} };
  const first = await list(request, invocation);
  assert.equal(first.items[0].template, 'selection-confirmed');
  assert.equal(first.items[0].generatedAt, now + 1000);
  const second = await list({ ...request, payload: { cursor: first.nextCursor } }, invocation);
  assert.equal(second.items[0].template, 'application-withdrawn');
  assert.equal(second.items[0].generatedAt, now);
  assert.equal(second.nextCursor, undefined);
});
test('FR00-68 scans multiple owner batches without losing unread counts or stable pages', async (t) => {
  const f = fixture(t, 'repair');
  const [selection] = await persistLocalJourney(f, 'repair');
  assert.equal((await f.entrypoints.submit(selection, invocation)).status, 'succeeded');
  const intent = f.all(outbox).find(row => !row.eventType && row.recipientId === owner);
  assert.equal(await f.service.deliverNotice(intent._id), 'delivered');
  const original = f.all(notices).find(row => row.intentId === intent._id);
  const hash = (...parts) => require('node:crypto').createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const key = (name, ...parts) => 'sel_' + name + '_' + hash(name, 1, ...parts);
  for (let i = 0; i < 50; i++) {
    const tradeId = 'synthetic-trade-' + i;
    const eventKey = key('selection-event', tradeId, intent.sourceVersion, intent.result);
    const id = key('outbox', eventKey, owner, 'in-app');
    const noticeId = key('notice', id);
    f.seed(outbox, id, { ...f.read(outbox, intent._id), _id: id, tradeId, eventKey });
    f.seed(notices, noticeId, { ...original, _id: noticeId, intentId: id, tradeId });
  }
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-68-batch-')));
  const list = require(require('node:path').join(output, 'fr00InboxList68', 'index.js')).bindLocalRuntime(f.database, {
    collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
      revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
      idempotency: 'sp08_fr00_26_idempotency_candidate' },
    nowMilliseconds: () => Date.parse('2026-12-21T10:00:00+08:00'), cursorKey: 'synthetic-test-key-32-bytes-or-more',
    pageSize: 3, scanLimit: 60, readVerifiedInvocation: v => v, findBindingsForRead: f.readBinding,
  });
  const req = { protocolVersion: 1, requestId: 'list', objectId: 'me', operation: 'list', payload: {} };
  const offset = f.calls.length;
  const page = await list(req, invocation);
  assert.equal(page.unreadCount, 51);
  assert.equal(f.calls.length - offset, 107);
  const scans = f.calls.slice(offset).filter(c => c.name === notices && c.params.query
    && EJSON.parse(c.params.query).recipientId === owner);
  assert.equal(scans.length, 2);
  assert.deepEqual(scans.map(c => c.params.offset ?? 0), [0, 50]);
  const next = await list({ ...req, payload: { cursor: page.nextCursor } }, invocation);
  assert.equal(next.unreadCount, 51);
  assert.ok(page.items[2].noticeId > next.items[0].noticeId);
});
test('FR00-69 routes PRD envelopes and recovers only the verified original notification result', async (t) => {
  const f = fixture(t, 'repair');
  const [selection, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdrawal, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-69-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const now = Date.parse('2026-12-21T10:00:00+08:00');
  const options = { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: 'sp08_fr00_26_idempotency_candidate' }, nowMilliseconds: () => now,
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, readVerifiedInternalInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control };
  assert.equal((await load('fr00Tx02WithdrawNotice67')(f.database, options)(event._id, {
    source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume', eventId: event._id, requestId: 'job'
  })).state, 'delivered');
  const notice = f.all(notices)[0];
  const router = load('fr00NotificationRouter69')(f.database, options);
  const list = { protocolVersion: 1, requestId: 'list-1', objectId: 'me', operation: 'list', payload: {} };
  const read = { protocolVersion: 1, requestId: 'original-read', objectId: notice._id, operation: 'read',
    operationKey: ' read key ', expectedVersion: 1, payload: {} };
  const lookup = { protocolVersion: 1, requestId: 'lookup-1', objectId: notice._id, operation: 'getResult',
    payload: { module: 'notification', originalOperation: 'read', originalOperationKey: ' read key ' } };
  const cloud = (module, request, ctx = invocation) => router.cloud({ module, request }, ctx);
  const rejection = (id, category, code) => ({ status: 'rejected', requestId: id, error: { category, code, requestId: id } });
  const before = f.calls.length;
  assert.equal(await router.cloud({ module: 'notification', request: { ...list, requestId: '' } }, invocation), null);
  assert.equal(await router.cloud({ module: 'notification', request: list, extra: true }, invocation), null);
  assert.deepEqual(await router.http('GET', '/api/v1/notification/list', list, invocation),
    rejection('list-1', 'invalid-input', 'INVALID_OBJECT'));
  assert.deepEqual(await router.http('POST', '/api/v1/notification/list', read, invocation),
    rejection('original-read', 'invalid-input', 'INVALID_OBJECT'));
  assert.deepEqual(await cloud('wrong', read), rejection('original-read', 'invalid-input', 'INVALID_OBJECT'));
  assert.deepEqual(await cloud('operation', { ...lookup, expectedVersion: 1 }), rejection('lookup-1', 'invalid-input', 'INVALID_FIELD'));
  assert.deepEqual(await cloud('notification', list, { ...invocation, source: 'management' }),
    rejection('list-1', 'forbidden', 'ACCESS_DENIED'));
  assert.equal(f.calls.length, before);
  const listed = await router.http('POST', '/api/v1/notification/list', list, invocation);
  assert.equal(listed.status, 'succeeded');
  assert.equal(listed.value.unreadCount, 1);
  assert.equal(listed.value.items[0].noticeId, notice._id);
  assert.equal(/recipientId|eventId|applicationId|private-address/.test(JSON.stringify(listed)), false);
  assert.deepEqual((await cloud('notification', list, { ...invocation, openId: 'provider' })).value.items, []);
  assert.deepEqual(await cloud('notification', read, { ...invocation, openId: 'provider' }),
    rejection('original-read', 'forbidden', 'NOTICE_NOT_VISIBLE'));
  assert.deepEqual(await cloud('operation', lookup, { ...invocation, openId: 'provider' }),
    rejection('lookup-1', 'forbidden', 'RESULT_NOT_VISIBLE'));
  assert.deepEqual(await cloud('operation', lookup), { status: 'unknown', requestId: 'lookup-1' });
  f.failInsert(options.collections.idempotency);
  const failed = await cloud('notification', read);
  assert.deepEqual(failed, { status: 'failed', requestId: 'original-read', error: {
    category: 'dependency-failure', code: 'DEPENDENCY_UNAVAILABLE', requestId: 'original-read' } });
  f.failInsert(undefined);
  assert.deepEqual(await cloud('operation', lookup), { status: 'unknown', requestId: 'lookup-1' });
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await cloud('notification', read), { status: 'unknown', requestId: 'original-read' });
  let offset = f.calls.length;
  const result = await router.http('POST', '/api/v1/operation/getResult', lookup, invocation);
  assert.deepEqual(result, { status: 'succeeded', requestId: 'lookup-1', value: {
    original: { status: 'succeeded', requestId: 'original-read', value: { readAt: now, version: 2 } } } });
  assert.equal(f.calls.length - offset, 12);
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.deepEqual(await cloud('notification', { ...read, requestId: 'retry-id' }), result.value.original);
  assert.deepEqual(await cloud('notification', { ...read, expectedVersion: 2 }),
    rejection('original-read', 'business-rejected', 'OPERATION_KEY_REUSED'));
  const receipt = f.all(options.collections.idempotency).find(row => row.operation === 'notification.read');
  assert.ok(receipt);
  const { expectedVersion: removed, ...legacy } = receipt;
  assert.equal(removed, 1);
  f.seed(options.collections.idempotency, receipt._id, legacy);
  assert.deepEqual(await cloud('operation', lookup), result);
  for (const changed of [{ digest: 'bad' }, { version: 9 }, { readAt: now + 1 }, { accountId: 'other' }]) {
    f.seed(options.collections.idempotency, receipt._id, { ...receipt, ...changed });
    assert.deepEqual(await cloud('operation', lookup), rejection('lookup-1', 'forbidden', 'RESULT_NOT_VISIBLE'));
  }
  f.seed(options.collections.idempotency, receipt._id, receipt);
  const storedNotice = f.read(notices, notice._id);
  f.removeFixture(notices, notice._id);
  assert.deepEqual(await cloud('operation', lookup), rejection('lookup-1', 'forbidden', 'RESULT_NOT_VISIBLE'));
  assert.deepEqual(await cloud('notification', read), rejection('original-read', 'forbidden', 'ACCESS_DENIED'));
  f.seed(notices, notice._id, { ...storedNotice, recipientId: 'other' });
  assert.deepEqual(await cloud('operation', lookup), rejection('lookup-1', 'forbidden', 'RESULT_NOT_VISIBLE'));
  assert.deepEqual(await cloud('notification', read), rejection('original-read', 'forbidden', 'ACCESS_DENIED'));
  assert.deepEqual(await cloud('operation', lookup, { ...invocation, openId: 'visitor' }),
    rejection('lookup-1', 'forbidden', 'RESULT_NOT_VISIBLE'));
  f.seed(notices, notice._id, storedNotice);
  assert.equal((await f.entrypoints.submit(selection, invocation)).status, 'succeeded');
  const selectionIntent = f.all(outbox).find(row => !row.eventType && row.recipientId === owner);
  assert.ok(selectionIntent);
  assert.equal(await f.service.deliverNotice(selectionIntent._id), 'delivered');
  const selectionNotice = f.all(notices).find(row => row.intentId === selectionIntent._id);
  const selectionRead = { ...read, objectId: selectionNotice._id, requestId: 'selection-read', operationKey: 'selection-read' };
  const selectionLookup = { ...lookup, objectId: selectionNotice._id, requestId: 'selection-lookup',
    payload: { ...lookup.payload, originalOperationKey: 'selection-read' } };
  const selectionResult = await cloud('notification', selectionRead);
  assert.equal(selectionResult.status, 'succeeded');
  offset = f.calls.length;
  assert.deepEqual(await cloud('operation', selectionLookup), { status: 'succeeded', requestId: 'selection-lookup',
    value: { original: selectionResult } });
  assert.equal(f.calls.length - offset, 6);
  const firstPage = await cloud('notification', list);
  assert.ok(firstPage.value.nextCursor);
  assert.deepEqual(await cloud('notification', { ...list, payload: { cursor: firstPage.value.nextCursor, unreadOnly: true } }),
    rejection('list-1', 'invalid-input', 'CURSOR_INVALID'));
  assert.deepEqual(await cloud('notification', { ...list, payload: { cursor: firstPage.value.nextCursor } },
    { ...invocation, openId: 'provider' }), rejection('list-1', 'invalid-input', 'CURSOR_INVALID'));
  const limited = load('fr00NotificationRouter69')(f.database, { ...options, scanLimit: 1 });
  const exceeded = await limited.cloud({ module: 'notification', request: list }, invocation);
  assert.deepEqual(exceeded, { status: 'failed', requestId: 'list-1', error: {
    category: 'dependency-failure', code: 'DEPENDENCY_UNAVAILABLE', requestId: 'list-1' } });
});

test('FR00-69 routes reject changing getters and never dispatch a different HTTP operation', async (t) => {
  const f = fixture(t, 'repair');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-69-getter-')));
  const bind = require(require('node:path').join(output, 'fr00NotificationRouter69', 'index.js')).bindLocalRuntime;
  const router = bind(f.database, { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices, idempotency: 'receipts' },
    nowMilliseconds: () => 100, cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control });
  let reads = 0;
  const request = { protocolVersion: 1, requestId: 'r', objectId: 'me', get operation() { return ++reads === 1 ? 'list' : 'read'; }, payload: {} };
  const result = await router.http('POST', '/api/v1/notification/read', request, invocation);
  assert.equal(result.status, 'rejected');
  assert.equal(reads, 1);
  assert.equal(f.calls.length, 0);
});
test('FR00-70 gateway registers notification routes without intercepting legacy or other result modules', async (t) => {
  const f = fixture(t, 'repair');
  const [, other] = await persistLocalJourney(f, 'repair');
  const main = f.read(applications, other.payload.applicationId);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: main._id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  assert.equal((await f.writeEntrypoint(withdrawal, { ...invocation, openId: 'visitor' })).status, 'succeeded');
  const event = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'o2o-fr00-70-')));
  const load = name => require(require('node:path').join(output, name, 'index.js')).bindLocalRuntime;
  const now = Date.parse('2026-12-21T10:00:00+08:00');
  const options = { collections: { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: 'sp08_fr00_26_idempotency_candidate' }, nowMilliseconds: () => now,
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, readVerifiedInternalInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control };
  assert.equal((await load('fr00Tx02WithdrawNotice67')(f.database, options)(event._id, {
    source: 'internal-job', environmentId, scope: 'tx02-withdrawal-notice-consume', eventId: event._id, requestId: 'job'
  })).state, 'delivered');
  const notice = f.all(notices)[0];
  const forwarded = [];
  const fallbackResponse = { statusCode: 207, headers: { 'Content-Type': 'application/json' }, body: '{"legacy":true}' };
  const gateway = load('fr00ApiGateway70')(f.database, options, {
    async http(...args) { forwarded.push(args); return fallbackResponse; },
    async cloud(...args) { forwarded.push(args); return { legacy: true }; },
  });
  const list = { protocolVersion: 1, requestId: 'list', objectId: 'me', operation: 'list', payload: {} };
  const read = { protocolVersion: 1, requestId: 'first-read', objectId: notice._id, operation: 'read',
    operationKey: 'key', expectedVersion: 1, payload: {} };
  const lookup = { protocolVersion: 1, requestId: 'lookup', objectId: notice._id, operation: 'getResult',
    payload: { module: 'notification', originalOperation: 'read', originalOperationKey: 'key' } };
  const post = (path, body, ctx = invocation) => gateway.http('POST', path, JSON.stringify(body), ctx);
  const start = f.calls.length;
  for (const requestId of [undefined, null, '', '  ', ' padded ', 7, {}, []]) {
    for (const [path, request] of [['/api/v1/notification/list', list], ['/api/v1/notification/read', read],
      ['/api/v1/operation/getResult', lookup]]) {
      const bad = await post(path, { ...request, requestId });
      assert.equal(bad.statusCode, 400);
      assert.deepEqual(JSON.parse(bad.body), { error: { code: 'INVALID_REQUEST_ENVELOPE' } });
    }
  }
  assert.equal((await gateway.http('POST', '/api/v1/notification/read', '{', invocation)).statusCode, 400);
  assert.equal((await gateway.http('GET', '/api/v1/notification/read', '{}', invocation)).statusCode, 405);
  assert.equal((await post('/api/v1/notification/list', read)).statusCode, 400);
  assert.equal((await post('/api/v1/operation/getResult', read)).statusCode, 400);
  assert.equal((await post('/api/v1/notification/read', { ...read, operation: 'delete' })).statusCode, 400);
  assert.equal((await post('/api/v1/operation/getResult', { ...lookup,
    payload: { ...lookup.payload, originalOperation: 'delete' } })).statusCode, 400);
  const missingModule = await post('/api/v1/operation/getResult', { ...lookup,
    payload: { originalOperation: 'read', originalOperationKey: 'key' } });
  assert.equal(missingModule.statusCode, 400);
  const mismatch = await post('/api/v1/operation/getResult', read);
  const mismatchBody = JSON.parse(mismatch.body);
  assert.equal(mismatchBody.requestId, mismatchBody.error.requestId);
  assert.equal(mismatchBody.error.code, 'INVALID_OBJECT');
  assert.deepEqual(await gateway.cloud({ module: 'notification', request: { ...list, operation: 'delete' } }, invocation),
    { status: 'rejected', requestId: 'list', error: { category: 'invalid-input', code: 'INVALID_OBJECT', requestId: 'list' } });
  assert.deepEqual(await gateway.cloud({ module: 'notification', request: { ...list, requestId: '' } }, invocation),
    { transportError: 'INVALID_REQUEST_ENVELOPE' });
  assert.equal((await gateway.cloud({ module: 'operation', request: { ...lookup,
    payload: { originalOperation: 'read', originalOperationKey: 'key' } } }, invocation)).status, 'rejected');
  assert.equal((await gateway.cloud({ module: 'operation', request: { ...read, payload: lookup.payload } }, invocation)).status, 'rejected');
  assert.equal((await gateway.cloud({ module: 'operation', request: { ...lookup,
    payload: { originalOperation: 'read', originalOperationKey: 'key' } } }, invocation)).status, 'rejected');
  const legacyEvent = { httpMethod: 'POST', path: '/legacy/f09', body: '{"old":true}' };
  assert.deepEqual(await gateway.cloud(legacyEvent, invocation), { legacy: true });
  assert.equal(forwarded[0][0], legacyEvent);
  const otherQuery = { ...lookup, payload: { module: 'addressBook', originalOperation: 'update', originalOperationKey: 'old' } };
  const raw = JSON.stringify(otherQuery);
  assert.equal(await gateway.http('POST', '/api/v1/operation/getResult', raw, invocation), fallbackResponse);
  assert.equal(forwarded[1][2], raw);
  const otherEvent = { module: 'operation', request: otherQuery };
  assert.deepEqual(await gateway.cloud(otherEvent, invocation), { legacy: true });
  assert.equal(forwarded[2][0], otherEvent);
  assert.equal(await gateway.http('POST', '/api/v1/addressBook/update', 'legacy-body', invocation), fallbackResponse);
  assert.equal(forwarded[3][2], 'legacy-body');
  for (const invalid of [{ ...otherQuery, protocolVersion: 2 }, { ...otherQuery, expectedVersion: 1 },
    { ...otherQuery, payload: { ...otherQuery.payload, originalOperationKey: '' } }]) {
    assert.equal((await post('/api/v1/operation/getResult', invalid)).statusCode, 400);
    const rejected = await gateway.cloud({ module: 'operation', request: invalid }, invocation);
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.requestId, rejected.error.requestId);
  }
  assert.equal(f.calls.length, start);
  const listed = await post('/api/v1/notification/list', list);
  assert.equal(listed.statusCode, 200);
  assert.equal(JSON.parse(listed.body).value.items[0].noticeId, notice._id);
  assert.equal((await gateway.cloud({ module: 'notification', request: list }, invocation)).status, 'succeeded');
  const denied = await post('/api/v1/notification/read', read, { ...invocation, openId: 'provider' });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.includes('recipientId'), false);
  f.failInsert(options.collections.idempotency);
  const failed = await post('/api/v1/notification/read', read);
  assert.equal(failed.statusCode, 502);
  const failedBody = JSON.parse(failed.body);
  assert.equal(failedBody.requestId, failedBody.error.requestId);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const lost = await post('/api/v1/notification/read', read);
  assert.equal(lost.statusCode, 200);
  assert.deepEqual(JSON.parse(lost.body), { status: 'unknown', requestId: 'first-read' });
  const offset = f.calls.length;
  const found = await post('/api/v1/operation/getResult', lookup);
  assert.deepEqual(JSON.parse(found.body), { status: 'succeeded', requestId: 'lookup', value: {
    original: { status: 'succeeded', requestId: 'first-read', value: { readAt: now, version: 2 } } } });
  assert.equal(f.calls.length - offset, 12);
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  const cross = await post('/api/v1/operation/getResult', lookup, { ...invocation, openId: 'provider' });
  assert.equal(cross.statusCode, 403);
  const stale = await post('/api/v1/notification/read', { ...read, operationKey: 'new-key' });
  assert.equal(stale.statusCode, 409);
  const staleBody = JSON.parse(stale.body);
  assert.equal(staleBody.requestId, staleBody.error.requestId);
  assert.equal(forwarded.length, 4);
  const replay = await gateway.cloud({ module: 'notification', request: { ...read, requestId: 'retry' } }, invocation);
  assert.deepEqual(replay, JSON.parse(found.body).value.original);
});

test('FR00-71 bundled gateway runs the local repair journey and public withdrawal recovery', async (t) => {
  const f = fixture(t, 'repair');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'o2o-fr00-71-')));
  const bundle = require(join(output, 'fr00RepairApiGateway71', 'index.js'));
  const load = name => require(join(output, name, 'index.js')).bindLocalRuntime;
  assert.deepEqual(bundle.main(), { status: 'rejected', code: 'runtime-verification-unavailable' });
  const collections = { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: f.gatewayConfig.collections.idempotency };
  const notifications = { collections, nowMilliseconds: f.gatewayConfig.time.nowMilliseconds,
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, findBindingsForRead: f.readBinding, control: f.control };
  const config = { ...f.gatewayConfig, readVerifiedInvocation: v => v };
  assert.throws(() => bundle.bindLocalRuntime(f.database, notifications, { ...config,
    repair: { ...config.repair, withdrawalOutbox: 'wrong' } }), /REPAIR_GATEWAY_INVALID_CONFIGURATION/);
  assert.throws(() => bundle.bindLocalRuntime(f.database, { ...notifications,
    collections: { ...collections, revisions: 'wrong' } }, config), /REPAIR_GATEWAY_INVALID_CONFIGURATION/);
  const forwarded = [];
  const gateway = bundle.bindLocalRuntime(f.database, notifications, config, {
    async http(...args) { forwarded.push(args); return { statusCode: 207, headers: { 'Content-Type': 'application/json' }, body: '{}' }; },
    async cloud(...args) { forwarded.push(args); return { legacy: true }; },
  });
  const local = (path, command, caller = invocation) => gateway.http('POST', '/__local/fr00-71/repair/' + path, JSON.stringify(command), caller);
  const cloud = (module, request, caller = invocation) => gateway.cloud({ module, request }, caller);
  const observed = {};
  const measure = async (name, run) => {
    const start = f.calls.length;
    const result = await run();
    observed[name] = f.calls.length - start;
    return result;
  };
  const publish = { protocolVersion: 1, requestId: 'publish-71', operationKey: 'publish-71', objectId: 'repair-71', operation: 'repair.publish',
    payload: { title: '社区服务', description: '请帮忙处理', business: 'repair', community: '幸福社区', repairCategory: '家电',
      imageAssetIds: [], privateDetailAddress: '合成地址', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const applicant = { ...invocation, openId: 'provider' };
  f.qualify('applicant'); f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const apply = { protocolVersion: 1, requestId: 'apply-71', operationKey: 'apply-71', objectId: publish.objectId,
    operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const body = response => JSON.parse(response.body);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal(body(await measure('publish', () => local('publish', publish))).status, 'unknown');
  const publishRecovery = await measure('publishQuery', () => cloud('repairCandidateQuery', { ...publish, requestId: 'publish-query' }));
  assert.deepEqual(publishRecovery.value, { kind: 'publication', resultId: publish.objectId });
  assert.equal(body(await local('publish', { ...publish, requestId: 'retry' }, applicant)).status, 'rejected');
  assert.equal(body(await local('apply', apply, { ...applicant, environmentId: 'wrong' })).status, 'rejected');
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal(body(await measure('apply', () => local('apply', apply, applicant))).status, 'unknown');
  const submitted = await measure('applyQuery', () => cloud('repairCandidateQuery', { ...apply, requestId: 'apply-query' }, applicant));
  assert.equal(submitted.status, 'succeeded');
  assert.equal((await cloud('repairCandidateQuery', apply, invocation)).status, 'unknown');
  const applicationId = submitted.value.resultId;
  const main = f.read(applications, applicationId);
  const withdraw = { protocolVersion: 1, requestId: 'original-withdraw', operationKey: 'withdraw-71', objectId: applicationId,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  const postWithdraw = (command, caller) => gateway.http('POST', '/api/v1/application/withdraw', JSON.stringify({ ...command, operation: 'withdraw' }), caller);
  assert.equal((await gateway.http('POST', '/api/v1/application/withdraw', JSON.stringify(withdraw), applicant)).statusCode, 400);
  assert.equal((await postWithdraw(withdraw, invocation)).statusCode, 403);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(body(await measure('withdraw', () => postWithdraw(withdraw, applicant))), { status: 'unknown', requestId: 'original-withdraw' });
  const lookup = { protocolVersion: 1, requestId: 'query-71', objectId: applicationId, operation: 'getResult',
    payload: { module: 'application', originalOperation: 'withdraw', originalOperationKey: 'withdraw-71' } };
  const offset = f.calls.length;
  const recovered = await measure('withdrawQuery', () => cloud('operation', lookup, applicant));
  assert.deepEqual(recovered, { status: 'succeeded', requestId: 'query-71', value: {
    original: { status: 'succeeded', requestId: 'original-withdraw', value: { state: 'withdrawn', version: 2 } } } });
  assert.deepEqual(f.calls.slice(offset).map(c => c.action), ['database.startTransaction', 'database.getDocument',
    'database.getDocument', 'database.getDocument', 'database.getDocument', 'database.commitTransaction']);
  assert.deepEqual(await cloud('operation', lookup, invocation), { status: 'unknown', requestId: 'query-71' });
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  const receipt = f.all(collections.idempotency).find(row => row.operation === 'application.withdraw');
  assert.ok(receipt);
  for (const changed of [{ ...receipt, requestId: undefined }, { ...receipt, roundId: 'wrong' }, { ...receipt, digest: 'wrong' }]) {
    f.seed(collections.idempotency, receipt._id, changed);
    assert.deepEqual(await cloud('operation', lookup, applicant), { status: 'unknown', requestId: 'query-71' });
  }
  f.seed(collections.idempotency, receipt._id, receipt);
  const withdrawalEvent = f.all(outbox).find(row => row.eventType === 'application-withdrawn');
  const workerOptions = { collections, nowMilliseconds: config.time.nowMilliseconds, readVerifiedInternalInvocation: v => v };
  const consumeWithdrawal = load('fr00Tx02WithdrawNotice67')(f.database, workerOptions);
  assert.equal((await consumeWithdrawal(withdrawalEvent._id, invocation)).status, 'rejected');
  assert.equal((await consumeWithdrawal(withdrawalEvent._id, { source: 'internal-job', environmentId,
    scope: 'tx02-withdrawal-notice-consume', eventId: withdrawalEvent._id, requestId: 'job' })).state, 'delivered');
  const list = { protocolVersion: 1, requestId: 'list-71', objectId: 'me', operation: 'list', payload: {} };
  const listed = await measure('list', () => cloud('notification', list));
  assert.equal(listed.status, 'succeeded');
  assert.equal(listed.value.items.length, 1);
  const noticeId = listed.value.items[0].noticeId;
  const read = { protocolVersion: 1, requestId: 'read-71', operationKey: 'read-key-71', objectId: noticeId,
    operation: 'read', expectedVersion: 1, payload: {} };
  assert.equal((await cloud('notification', read, applicant)).status, 'rejected');
  assert.equal((await measure('read', () => cloud('notification', read))).status, 'succeeded');
  const readLookup = { protocolVersion: 1, requestId: 'read-query-71', objectId: noticeId, operation: 'getResult',
    payload: { module: 'notification', originalOperation: 'read', originalOperationKey: 'read-key-71' } };
  assert.equal((await measure('readQuery', () => cloud('operation', readLookup))).value.original.requestId, 'read-71');
  assert.equal(body(await postWithdraw({ ...withdraw, requestId: 'retry-withdraw' }, applicant)).requestId, 'original-withdraw');
  assert.equal(body(await postWithdraw({ ...withdraw, payload: { roundId: 'wrong' } }, applicant)).status, 'rejected');
  const reapply = { ...apply, requestId: 'reapply-71', operationKey: 'reapply-71' };
  const again = await cloud('repairCandidate', reapply, applicant);
  assert.equal(again.status, 'succeeded');
  assert.equal(again.value.resultId, applicationId);
  const select = { protocolVersion: 1, requestId: 'select-71', operationKey: 'select-71', objectId: publish.objectId,
    operation: 'request.select', expectedVersion: 1, payload: selectionPayload('repair', applicationId, 1, 3) };
  assert.equal((await cloud('repairCandidate', { ...select, payload: selectionPayload('repair', applicationId, 1, 1) })).status, 'rejected');
  assert.equal((await cloud('repairCandidate', select, applicant)).status, 'rejected');
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const selected = await measure('select', () => cloud('repairCandidate', select));
  assert.equal(selected.status, 'unknown');
  const selectedRecovery = await measure('selectQuery', () => cloud('repairCandidateQuery', select));
  assert.equal(selectedRecovery.status, 'succeeded');
  assert.equal(f.all('sp08_selection_trades').length, 1);
  assert.equal((await cloud('repairCandidateQuery', select)).status, 'succeeded');
  assert.equal((await cloud('repairCandidateQuery', { ...select, expectedVersion: 2 })).status, 'rejected');
  const consumeSelection = load('fr00Tx02Notice25')(f.database, workerOptions);
  const selectionEvents = f.all(outbox).filter(row => !row.eventType);
  assert.ok(selectionEvents.length > 0);
  for (const event of selectionEvents) assert.equal(await consumeSelection(event._id, { environmentId, scope: 'tx02-notice-consume' }), 'delivered');
  const applicantInbox = await cloud('notification', list, applicant);
  assert.equal(applicantInbox.status, 'succeeded');
  assert.ok(applicantInbox.value.items.length > 0);
  assert.deepEqual(await cloud('operation', lookup, applicant), recovered);
  const before = f.businessState();
  assert.equal(body(await local('apply', publish)).status, 'rejected');
  assert.equal((await postWithdraw({ ...withdraw, requestId: '' }, applicant)).statusCode, 400);
  assert.deepEqual(f.businessState(), before);
  const legacy = { old: 'event' };
  assert.deepEqual(await gateway.cloud(legacy, invocation), { legacy: true });
  assert.equal(forwarded[0][0], legacy);
  assert.doesNotMatch(JSON.stringify(recovered), /合成地址|openId|accountId|digest/);
  assert.deepEqual(observed, { publish: 13, publishQuery: 4, apply: 17, applyQuery: 4, withdraw: 16,
    withdrawQuery: 6, list: 12, read: 17, readQuery: 12, select: 33, selectQuery: 5 });
});

function publicRepairFixture(t, settings = {}) {
  const f = fixture(t, 'repair', settings);
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const output = require('../tools/fr00-25-release/build.cjs').buildCandidatePackages(
    require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'o2o-fr00-72-')));
  const bundle = require(join(output, 'fr00RepairApiGateway71', 'index.js'));
  const termsCollection = 'synthetic_fr72_terms', profiles = 'synthetic_fr72_profiles', policies = 'synthetic_fr72_policies';
  const catalog = 'synthetic_fr72_catalog';
  const reviews = 'synthetic_fr72_reviews';
  const contactVersions = 'synthetic_contact_versions', contacts = 'synthetic_contacts', objections = 'synthetic_objections';
  for (const accountId of [owner, 'applicant']) {
    const publisher = accountId === owner;
    const contactVersion = publisher ? 5 : 8;
    f.seed(contactVersions, accountId, { accountId, contactVersion, active: true, phoneVerification: 'verified' });
    f.seed(contacts, accountId, { accountId, contactVersion, phone: publisher ? '00000000010' : '00000000020',
      phoneVerifiedAt: Date.parse('2026-12-01T00:00:00Z'), ...(publisher ? { wechatHandle: 'synthetic-wechat' } : {}) });
  }
  f.seed(catalog, 'community-1', { name: '幸福社区', unique: true }); f.seed(catalog, 'category-1', { name: '家电' });
  f.seed(reviews, 'review-1', { accountId: owner, title: '社区服务', description: '请帮忙处理', imageIds: [], state: 'approved' });
  f.seed(profiles, 'profile-1', { accountId: 'applicant', kind: 'repair', active: true });
  f.seed(policies, 'applicant:policy-1', { accountId: 'applicant', policyId: 'policy-1', kind: 'repair', active: true,
    configurationVersion: '2026-12-11', revision: 1, approvedBy: 'synthetic-operator', basis: '服务费',
    effectiveAt: Date.parse('2026-12-01T00:00:00Z'), expiresAt: null, rateBps: 500, capFen: null });
  const trusted = {
    async catalogLabels(tx, communityId, categoryId) {
      const community = await readCloudBaseTransactionDocument(tx, catalog, communityId);
      const category = await readCloudBaseTransactionDocument(tx, catalog, categoryId);
      return community && category ? { community: community.name, category: category.name } : null;
    },
    async catalog(tx, account, form) {
      if (account !== owner) return null;
      const community = await readCloudBaseTransactionDocument(tx, catalog, form.communityId);
      const category = await readCloudBaseTransactionDocument(tx, catalog, form.categoryId);
      return community && category ? { communityId: community._id, categoryId: category._id,
        communityName: community.name, communityNameUnique: community.unique, categoryName: category.name } : null;
    },
    profile: (tx, _account, id) => readCloudBaseTransactionDocument(tx, profiles, id),
    policy: (tx, account, id) => readCloudBaseTransactionDocument(tx, policies, account + ':' + id),
    async createTerms(tx, input) {
      const row = { _id: 'terms_' + input.tradeId, ...input, version: 1, revision: 1 };
      const added = requireSingleDocumentAddReceipt(await tx.collection(termsCollection).add(row), 'transaction');
      assert.equal(added.documentId, row._id);
      return row;
    },
    readTerms: (tx, id) => readCloudBaseTransactionDocument(tx, termsCollection, id),
    readContactVersion: (tx, id) => readCloudBaseTransactionDocument(tx, contactVersions, id),
    readVerifiedContact: (tx, id, fields) => readCloudBaseTransactionDocument(tx, contacts, id, {
      accountId: true, contactVersion: true, phoneVerifiedAt: true,
      ...(fields.phone ? { phone: true } : {}), ...(fields.wechatHandle ? { wechatHandle: true } : {}),
    }),
    readObjection: (tx, id) => readCloudBaseTransactionDocument(tx, objections, id),
  };
  const collections = { demands, applications, applicationRevisions: repair.collections.applicationRevisions,
    revisions: repair.collections.revisions, rounds: repair.collections.rounds, outbox, notices,
    idempotency: f.gatewayConfig.collections.idempotency };
  const notifications = { collections, nowMilliseconds: f.gatewayConfig.time.nowMilliseconds,
    cursorKey: 'synthetic-test-key-32-bytes-or-more', pageSize: 1, scanLimit: 10,
    readVerifiedInvocation: v => v, findBindingsForRead: f.readBinding };
  const config = { ...f.gatewayConfig,
    repair: { ...f.gatewayConfig.repair, async resolvePublicationFacts(tx, account, plan) {
      const review = await readCloudBaseTransactionDocument(tx, reviews, 'review-1');
      if (!review || review.accountId !== account || review.state !== 'approved' || review.title !== plan.publicText.title
        || review.description !== plan.publicText.description || JSON.stringify(review.imageIds) !== JSON.stringify(plan.imageAssetIds)) return null;
      return f.gatewayConfig.repair.resolvePublicationFacts(tx, account, plan);
    } },
    readVerifiedInvocation: v => v, publicRepair: trusted };
  const gateway = bundle.bindLocalRuntime(f.database, notifications, config, {
    async http() { return { statusCode: 207, headers: { 'Content-Type': 'application/json' }, body: '{}' }; },
    async cloud(event) { return { legacy: event }; },
  });
  const post = async (path, command, caller = invocation) => {
    const response = await gateway.http('POST', path, JSON.stringify(command), caller);
    return { code: response.statusCode, body: JSON.parse(response.body) };
  };
  const lookup = (objectId, module, originalOperation, originalOperationKey, caller = invocation) => gateway.cloud({ module: 'operation',
    request: { protocolVersion: 1, requestId: 'query-72', objectId, operation: 'getResult',
      payload: { module, originalOperation, originalOperationKey } } }, caller);
  const observed = {};
  const measure = async (name, run) => { const start = f.calls.length; const result = await run(); observed[name] = f.calls.length - start; return result; };
  const publish = { protocolVersion: 1, requestId: 'pub-72', operationKey: 'pub-key', objectId: 'me', operation: 'publish',
    payload: { form: { kind: '维修', title: '社区服务', description: '请帮忙处理', communityId: 'community-1', categoryId: 'category-1',
      imageIds: [], time: { startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } } } };
  return { f, output, catalog, termsCollection, profiles, policies, collections, gateway, post, lookup, observed, measure, publish,
    bundle, notifications, config, contactVersions, contacts, objections };
}

test('Repair application notes use trimmed Unicode length in submit, update, detail and mine', async t => {
  const { f, post, publish, lookup, gateway } = lifecycleFixture(t);
  f.seed(applications, command.payload.applicationId, { ...f.read(applications, command.payload.applicationId), applicantAccountId: 'legacy' });
  const { applicationPrivate, idempotency } = f.gatewayConfig.collections;
  const provider = { ...invocation, openId: 'provider' };
  const visitor = { ...invocation, openId: 'visitor' };
  const { demandId, revisionId, roundId, roundVersion } = (await post('demand/publish', publish)).value;
  const fields = { revisionId, timeVersion: 1, priceVersion: 1 };
  const submit = { protocolVersion: 1, requestId: 'first', operationKey: 'first', operation: 'submit',
    objectId: roundId, expectedVersion: roundVersion, payload: { ...fields, terms: { note: ' 说明 ' }, profileId: 'profile-1' } };
  const send = (command, caller = provider) => post('application/' + command.operation, command, caller);
  const withNote = (command, note) => ({ ...command, payload: { ...command.payload, terms: { note } } });
  const mine = caller => post('application/mine',
    { protocolVersion: 1, requestId: 'mine', objectId: 'me', operation: 'mine', payload: {} }, caller);
  const detail = (caller, action = 'detail') => gateway.readLocalDetail(demandId, action, caller);
  const limit = '🛠'.repeat(300);
  for (const note of [null, 0, {}, limit + '字']) {
    assert.equal((await send(withNote(submit, note))).status, 'rejected');
  }
  const initial = await send(submit);
  assert.equal(initial.status, 'succeeded');
  const { applicationId, applicationRevisionId } = initial.value;
  const firstPage = await mine(provider);
  assert.equal(firstPage.status, 'succeeded', JSON.stringify(firstPage));
  assert.equal(firstPage.value.items[0].note, '说明');
  const stored = f.read(applicationPrivate, applicationRevisionId);
  assert.equal(stored.explanation, '说明');
  assert.deepEqual(await send(withNote(submit, '说明')), initial);
  assert.equal((await send(withNote(submit, '另一条'))).error.code, 'OPERATION_KEY_CONFLICT');
  assert.deepEqual((await mine(visitor)).value.items, []);
  assert.deepEqual((await detail(visitor)).candidates, []);
  assert.equal(await detail(visitor, 'candidates'), null);
  assert.equal((await lookup(roundId, 'application', 'submit', 'first', visitor)).status, 'unknown');
  const receipt = f.all(idempotency).find(row => row.operation === 'application.submit');
  f.seed(idempotency, receipt._id, { ...receipt,
    digest: fixtureHash(['application.submit', roundId, roundVersion, submit.payload]) });
  assert.deepEqual(await send(submit), initial);
  assert.equal((await send(withNote(submit, '另一条'))).error.code, 'OPERATION_KEY_CONFLICT');
  assert.deepEqual((await lookup(roundId, 'application', 'submit', 'first', provider)).value.original, initial);
  for (const explanation of [' 说明 ', ' \n\t　', ' ' + limit]) {
    f.seed(applicationPrivate, applicationRevisionId, { ...stored, explanation });
    assert.equal((await mine(provider)).value.items[0].note, explanation.trim() || undefined);
    assert.equal((await detail(provider)).candidates[0].note, explanation.trim());
    assert.equal((await detail(invocation, 'candidates')).candidates[0].note, explanation.trim());
    assert.equal(f.read(applicationPrivate, applicationRevisionId).explanation, explanation);
  }
  const update = { protocolVersion: 1, requestId: 'edit', operationKey: 'edit', operation: 'update',
    objectId: applicationId, expectedVersion: 1, payload: { ...fields, terms: { note: ' ' + limit } } };
  assert.equal((await send(withNote(update, limit + '字'))).status, 'rejected');
  assert.equal((await send(update, visitor)).error.code, 'ACCESS_DENIED');
  const edited = await send(update);
  assert.equal(edited.status, 'succeeded');
  assert.equal(f.read(applicationPrivate, edited.value.applicationRevisionId).explanation, limit);
  assert.deepEqual(await send(withNote(update, limit)), edited);
  const cleared = await send(withNote({ ...update, requestId: 'clear', operationKey: 'clear', expectedVersion: 2 }, '　\t '));
  assert.equal(cleared.status, 'succeeded');
  assert.equal(f.read(applicationPrivate, cleared.value.applicationRevisionId).explanation, null);
  assert.equal((await mine(provider)).value.items[0].note, undefined);
  assert.equal((await detail(provider)).candidates[0].note, '');
  const omitted = withNote({ ...update, requestId: 'clear', operationKey: 'clear', expectedVersion: 2 }, undefined);
  assert.deepEqual(await send(omitted), cleared);
  const legacyBlankUpdate = { ...omitted, requestId: 'legacy-blank', operationKey: 'legacy-blank', expectedVersion: 3,
    payload: { ...fields, terms: { note: '　\t ', estimateYuan: '12' } } };
  const legacyBlankResult = await send(legacyBlankUpdate);
  assert.equal(legacyBlankResult.status, 'succeeded');
  const legacyBlankReceipt = f.all(idempotency).find(row => row.requestId === legacyBlankUpdate.requestId);
  f.seed(idempotency, legacyBlankReceipt._id, { ...legacyBlankReceipt,
    digest: fixtureHash(['application.update', applicationId, 3, legacyBlankUpdate.payload]) });
  assert.deepEqual(await send(legacyBlankUpdate), legacyBlankResult);
});

for (const firstCommit of ['update', 'select']) test('FR00-72 application update and selection overlap: ' + firstCommit + ' commits first', async t => {
  const { f, post, publish, lookup } = publicRepairFixture(t);
  const provider = { ...invocation, openId: 'provider' };
  const { revisionId, roundId, roundVersion } = (await post('/api/v1/demand/publish', publish)).body.value;
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const terms = { revisionId, timeVersion: 1, priceVersion: 1, terms: { note: '初次申请', estimateYuan: '30' } };
  const first = (await post('/api/v1/application/submit', {
    protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: roundId, expectedVersion: roundVersion,
    operation: 'submit', payload: { ...terms, profileId: 'profile-1', policyId: 'policy-1', acknowledged: true },
  }, provider)).body.value;
  const edit = { protocolVersion: 1, requestId: 'edit', operationKey: 'edit', objectId: first.applicationId,
    expectedVersion: first.version, operation: 'update', payload: { ...terms, terms: { note: '新说明' } } };
  const select = { protocolVersion: 1, requestId: 'select', operationKey: 'select', objectId: roundId, expectedVersion: roundVersion,
    operation: 'selectApplicant', payload: { applicationId: first.applicationId, applicationVersion: first.version,
      applicationRevisionId: first.applicationRevisionId, demandVersion: 1, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
  const actions = {
    update: () => post('/api/v1/application/update', edit, provider),
    select: () => post('/api/v1/trade/selectApplicant', select),
  };
  const second = firstCommit === 'update' ? 'select' : 'update';
  const paused = latch();
  const resume = latch();
  f.pauseBeforeFacts(async () => { f.pauseBeforeFacts(undefined); paused.release(); await resume.waiting; });
  const delayed = actions[second]();
  await Promise.race([paused.waiting, delayed.then(() => assert.fail('expected overlapping qualification read'))]);
  try { assert.equal((await actions[firstCommit]()).body.status, 'succeeded'); }
  finally { resume.release(); }
  assert.equal((await delayed).body.status, 'unknown');
  const main = f.read(applications, first.applicationId);
  const selected = firstCommit === 'select';
  assert.equal(main.status, selected ? 'selected' : 'active');
  assert.equal(main.version, selected ? 1 : 2);
  assert.equal(f.all('sp08_selection_trades').length, selected ? 1 : 0);
  assert.equal(f.read(repair.collections.applicationRevisions, fixtureApplicationRevisionId(first.applicationId, 2)) !== undefined, !selected);
  assert.equal((await lookup(first.applicationId, 'application', 'update', 'edit', provider)).status, selected ? 'unknown' : 'succeeded');
  assert.equal((await lookup(roundId, 'trade', 'selectApplicant', 'select')).status, selected ? 'succeeded' : 'unknown');
});

test('FR00-72 update preserves rank, guards ownership and versions, rolls back every write and recovers the original', async t => {
  const { f, post, publish, lookup, gateway } = publicRepairFixture(t);
  const { collections } = f.gatewayConfig;
  const provider = { ...invocation, openId: 'provider' };
  const { demandId, revisionId, roundId, roundVersion } = (await post('/api/v1/demand/publish', publish)).body.value;
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const terms = { revisionId, timeVersion: 1, priceVersion: 1, terms: { note: '初次申请', estimateYuan: '30' } };
  const first = (await post('/api/v1/application/submit', {
    protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: roundId, expectedVersion: roundVersion,
    operation: 'submit', payload: { ...terms, profileId: 'profile-1', policyId: 'policy-1', acknowledged: true },
  }, provider)).body.value;
  const original = f.read(repair.collections.applicationRevisions, first.applicationRevisionId);
  const request = { protocolVersion: 1, requestId: 'edit', operationKey: 'edit', objectId: first.applicationId,
    expectedVersion: first.version, operation: 'update', payload: { ...terms, terms: { note: '改为下午' } } };
  const edit = (input = request, caller = provider) => post('/api/v1/application/update', input, caller);
  f.setClock(first.rankAt + 500);
  const snapshot = () => [f.businessState(), f.all(collections.applicationPrivate), f.all(collections.idempotency), f.all(tables.controls)];
  const before = snapshot();
  assert.equal((await edit(request, invocation)).body.error.code, 'ACCESS_DENIED');
  assert.equal((await edit({ ...request, expectedVersion: 2 })).body.error.code, 'APPLICATION_LOCKED');
  for (const payload of [{ revisionId: 'other' }, { timeVersion: 2 }, { priceVersion: 2 }]) {
    assert.equal((await edit({ ...request, payload: { ...request.payload, ...payload } })).body.error.code, 'APPLICATION_STALE');
  }
  for (const payload of [{ policyId: 'fake' }, { profileId: 'other' }, { terms: { estimateYuan: '1.001' } }]) {
    assert.equal((await edit({ ...request, payload: { ...request.payload, ...payload } })).body.status, 'rejected');
  }
  assert.deepEqual(snapshot(), before);
  for (const name of [repair.collections.applicationRevisions, collections.applicationPrivate, collections.idempotency]) {
    f.failInsert(name);
    assert.equal((await edit()).body.status, 'unknown');
    assert.deepEqual(snapshot(), before);
  }
  f.failInsert(undefined);
  f.failUpdate(applications, 0);
  assert.equal((await edit()).body.status, 'unknown');
  assert.deepEqual(snapshot(), before);
  f.failUpdate(undefined);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  assert.equal((await edit()).body.status, 'unknown');
  const offset = f.calls.length;
  const reply = await lookup(first.applicationId, 'application', 'update', 'edit', provider);
  const result = reply.value.original;
  assert.deepEqual(result, { status: 'succeeded', requestId: 'edit', value: {
    version: 2, applicationRevisionId: fixtureApplicationRevisionId(first.applicationId, 2), rankAt: first.rankAt,
  } });
  assert.equal((await lookup(first.applicationId, 'application', 'update', 'edit')).status, 'unknown');
  assert.equal((await lookup(roundId, 'application', 'update', 'edit', provider)).status, 'unknown');
  assert.deepEqual((await edit({ ...request, requestId: 'repeat' })).body, result);
  assert.equal((await edit({ ...request, payload: terms })).body.error.code, 'OPERATION_KEY_CONFLICT');
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  const revision = f.read(repair.collections.applicationRevisions, result.value.applicationRevisionId);
  assert.equal(revision.createdAt, first.rankAt + 500);
  assert.equal(revision.policyAcknowledgedAt, original.policyAcknowledgedAt);
  assert.deepEqual(f.read(repair.collections.applicationRevisions, first.applicationRevisionId), original);
  assert.equal(f.read(collections.applicationPrivate, first.applicationRevisionId).estimatedServiceFeeFen, 3000);
  assert.equal(f.read(collections.applicationPrivate, revision._id).estimatedServiceFeeFen, null);
  assert.equal((await gateway.readLocalDetail(demandId, 'candidates', invocation)).candidates[0].note, '改为下午');
  const oldSelect = { protocolVersion: 1, requestId: 'stale', operationKey: 'stale', objectId: roundId, expectedVersion: roundVersion,
    operation: 'selectApplicant', payload: { applicationId: first.applicationId, applicationVersion: first.version,
      applicationRevisionId: first.applicationRevisionId, demandVersion: 1, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
  assert.equal((await post('/api/v1/trade/selectApplicant', oldSelect)).body.error.code, 'APPLICATION_STALE');
  assert.equal(f.all('sp08_selection_trades').length, 0);
  const withdraw = { ...request, operation: 'withdraw', requestId: 'withdraw', operationKey: 'withdraw',
    expectedVersion: 2, payload: { roundId } };
  assert.equal((await post('/api/v1/application/withdraw', withdraw, provider)).body.status, 'succeeded');
  assert.equal((await edit({ ...request, expectedVersion: 3, operationKey: 'after-withdraw' })).body.error.code, 'APPLICATION_LOCKED');
  assert.deepEqual(await lookup(first.applicationId, 'application', 'update', 'edit', provider), reply);
});

test('FR00-72 only the applicant can acknowledge a restored policy, preserving terms and recovering the original receipt', async t => {
  const { f, post, publish, lookup, gateway, policies, termsCollection } = publicRepairFixture(t);
  const { collections } = f.gatewayConfig;
  const provider = { ...invocation, openId: 'provider' };
  const { demandId, revisionId, roundId, roundVersion } = (await post('/api/v1/demand/publish', publish)).body.value;
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const first = (await post('/api/v1/application/submit', {
    protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: roundId, expectedVersion: roundVersion,
    operation: 'submit', payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-1',
      terms: { note: '原说明', estimateYuan: '12.30' } },
  }, provider)).body.value;
  const { applicationId, applicationRevisionId } = first;
  const request = { protocolVersion: 1, requestId: 'ack', operationKey: 'ack', objectId: applicationId,
    expectedVersion: 1, operation: 'ackPolicy', payload: { applicationRevisionId, policyId: 'policy-1', confirmed: true } };
  const ack = (input = request, caller = provider) => post('/api/v1/application/ackPolicy', input, caller);
  const candidates = async () => (await gateway.readLocalDetail(demandId, 'candidates', invocation)).candidates[0];
  const select = (row, key) => post('/api/v1/trade/selectApplicant', {
    protocolVersion: 1, requestId: key, operationKey: key, objectId: roundId, expectedVersion: roundVersion,
    operation: 'selectApplicant', payload: { applicationId, applicationVersion: row.applicationVersion,
      applicationRevisionId: row.applicationRevisionId, demandVersion: 1, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' },
  });
  const original = await candidates();
  assert.equal(original.policyId, undefined);
  const policy = f.read(policies, 'applicant:policy-1');
  f.setClock(first.rankAt + 500);
  f.seed(policies, 'applicant:policy-1', { ...policy, active: false });
  assert.equal((await ack()).body.error.code, 'POLICY_CHANGED');
  f.seed(policies, 'applicant:policy-1', policy);
  const snapshot = () => [f.businessState(), f.all(collections.applicationPrivate), f.all(collections.idempotency), f.all(tables.controls)];
  const before = snapshot();
  assert.equal((await ack(request, invocation)).body.error.code, 'ACCESS_DENIED');
  assert.equal((await ack({ ...request, expectedVersion: 2 })).body.error.code, 'APPLICATION_LOCKED');
  for (const payload of [{ confirmed: false }, { accountId: 'applicant' }, { terms: {} }, { applicationRevisionId: 'stale' }]) {
    assert.equal((await ack({ ...request, payload: { ...request.payload, ...payload } })).body.status, 'rejected');
  }
  assert.deepEqual(snapshot(), before);
  for (const name of [repair.collections.applicationRevisions, collections.applicationPrivate, collections.idempotency]) {
    f.failInsert(name);
    assert.equal((await ack()).body.status, 'unknown');
    assert.deepEqual(snapshot(), before);
  }
  f.failInsert(undefined);
  f.failUpdate(applications, 0);
  assert.equal((await ack()).body.status, 'unknown');
  assert.deepEqual(snapshot(), before);
  f.failUpdate(undefined);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  assert.equal((await ack()).body.status, 'unknown');
  const offset = f.calls.length;
  const recover = () => lookup(applicationId, 'application', 'ackPolicy', 'ack', provider);
  const reply = await recover();
  const result = reply.value.original;
  assert.deepEqual(result, { status: 'succeeded', requestId: 'ack', value: {
    version: 2, policyId: 'policy-1', acknowledgedAt: first.rankAt + 500,
  } });
  assert.equal((await lookup(applicationId, 'application', 'ackPolicy', 'ack')).status, 'unknown');
  assert.equal((await lookup(roundId, 'application', 'ackPolicy', 'ack', provider)).status, 'unknown');
  assert.deepEqual((await ack({ ...request, requestId: 'repeat' })).body, result);
  assert.equal((await ack({ ...request, payload: { ...request.payload, policyId: 'other' } })).body.error.code, 'OPERATION_KEY_CONFLICT');
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  const fresh = await candidates();
  assert.equal(fresh.applicationVersion, 2);
  assert.equal(fresh.policyId, 'policy-1');
  assert.equal(fresh.rankAt, original.rankAt);
  assert.equal(fresh.note, '原说明');
  assert.equal(fresh.estimate, '12.30');
  assert.equal(fresh.edited, false);
  const revision = f.read(repair.collections.applicationRevisions, fresh.applicationRevisionId);
  assert.equal(revision.previousRevisionId, applicationRevisionId);
  assert.equal(revision.policyRevision, policy.revision);
  assert.equal(revision.policyAcknowledgedBy, 'applicant');
  assert.equal(f.read(repair.collections.applicationRevisions, applicationRevisionId).acknowledgedPolicyId, undefined);
  assert.equal(f.read(collections.applicationPrivate, applicationRevisionId).estimatedServiceFeeFen, 1230);
  const again = { ...request, requestId: 'again', operationKey: 'again', expectedVersion: 2,
    payload: { ...request.payload, applicationRevisionId: fresh.applicationRevisionId } };
  assert.equal((await ack(again)).body.error.code, 'APPLICATION_LOCKED');
  assert.equal((await select(original, 'old')).body.error.code, 'APPLICATION_STALE');
  f.seed(policies, 'applicant:policy-1', { ...policy, revision: 2 });
  assert.equal((await candidates()).policyId, undefined);
  assert.equal((await select(fresh, 'changed')).body.error.code, 'POLICY_UNCONFIRMED');
  assert.equal(f.all('sp08_selection_trades').length, 0);
  f.setClock(first.rankAt + 1000);
  assert.equal((await ack(again)).body.status, 'succeeded');
  const current = await candidates();
  assert.equal(current.rankAt, first.rankAt);
  assert.equal((await select(current, 'selected')).body.status, 'succeeded');
  assert.equal(f.all(termsCollection)[0].policyAcknowledgedAt, first.rankAt + 1000);
  assert.deepEqual(await recover(), reply);
});

for (const winner of ['ackPolicy', 'withdraw']) test('FR00-72 concurrent acknowledgement and withdrawal: ' + winner + ' commits first', async t => {
  const { f, post, publish, lookup } = publicRepairFixture(t);
  const provider = { ...invocation, openId: 'provider' };
  const { revisionId, roundId, roundVersion } = (await post('/api/v1/demand/publish', publish)).body.value;
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const first = (await post('/api/v1/application/submit', {
    protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: roundId, expectedVersion: roundVersion,
    operation: 'submit', payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-1', terms: {} },
  }, provider)).body.value;
  const send = (operation, version = 1) => post('/api/v1/application/' + operation, {
    protocolVersion: 1, requestId: operation, operationKey: operation, objectId: first.applicationId, expectedVersion: version,
    operation, payload: operation === 'withdraw' ? { roundId }
      : { applicationRevisionId: first.applicationRevisionId, policyId: 'policy-1', confirmed: true },
  }, provider);
  const loser = winner === 'ackPolicy' ? 'withdraw' : 'ackPolicy';
  const paused = latch();
  const resume = latch();
  f.onCommit(async session => {
    if (!session.writes.size) return false;
    f.onCommit(undefined);
    paused.release();
    await resume.waiting;
    return false;
  });
  const delayed = send(loser);
  await Promise.race([paused.waiting, delayed.then(() => assert.fail('expected overlapping writes'))]);
  try { assert.equal((await send(winner)).body.status, 'succeeded'); }
  finally { resume.release(); }
  assert.equal((await delayed).body.status, 'unknown');
  const main = f.read(applications, first.applicationId);
  assert.equal(main.version, 2);
  assert.equal(main.status, winner === 'withdraw' ? 'withdrawn' : 'active');
  assert.equal(f.read(repair.collections.applicationRevisions, main.activeRevisionId).action, winner);
  assert.equal((await lookup(first.applicationId, 'application', loser, loser, provider)).status, 'unknown');
  if (winner === 'ackPolicy') assert.equal((await send('withdraw', 2)).body.status, 'succeeded');
  assert.equal((await lookup(first.applicationId, 'application', winner, winner, provider)).status, 'succeeded');
});

test('FR00-72 page flow requires consent, preserves the original command and restores the candidate choice', async t => {
  const { f, gateway, post, publish, policies } = publicRepairFixture(t);
  const { demandId } = (await post('/api/v1/demand/publish', publish)).body.value;
  const provider = { ...invocation, openId: 'provider' };
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  let sequence = 0;
  const calls = [];
  function screen(caller) {
    let saved = null;
    const send = module => request => {
      calls.push(module);
      return gateway.cloud({ module, request }, caller);
    };
    const ports = {
      read: action => gateway.readLocalDetail(demandId, action, caller, 'profile-1', 'policy-1'),
      client: loaded.exports.createRepairSelectionClient({
        createRequestId: () => 'screen-' + ++sequence,
        storage: { read: () => saved, save: value => { saved = value; }, clear: () => { saved = null; } },
        transport: { application: send('application'), selectApplicant: send('trade'), getResult: send('operation') },
      }),
    };
    const states = [];
    return () => {
      let index = 0;
      return loaded.exports.useRepairDetail(initial => {
        const key = index++;
        if (!(key in states)) states[key] = typeof initial === 'function' ? initial() : initial;
        return [states[key], value => { states[key] = typeof value === 'function' ? value(states[key]) : value; }];
      }, ports);
    };
  }
  const policy = f.read(policies, 'applicant:policy-1');
  f.seed(policies, 'applicant:policy-1', { ...policy, active: false });
  const applicant = screen(provider);
  await applicant().load('detail');
  applicant().openApplication();
  applicant().setNote('上门检查');
  assert.equal(applicant().back(), 'confirm-exit');
  assert.equal(applicant().note, '上门检查');
  await applicant().submit();
  assert.deepEqual(calls, []);
  applicant().setAccepted(true);
  applicant().setEstimate('12.333');
  await applicant().submit();
  assert.deepEqual(calls, []);
  applicant().setEstimate('');
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  await applicant().submit();
  assert.equal(applicant().pending, true);
  await applicant().submit();
  assert.equal(applicant().completed, '申请已提交');
  f.seed(policies, 'applicant:policy-1', policy);
  const confirmation = screen(provider);
  await confirmation().load('detail');
  assert.equal(confirmation().canAcknowledge, true);
  confirmation().openAcknowledgement();
  assert.equal(confirmation().heading, '确认计佣告知');
  assert.equal(confirmation().back(), 'back');
  assert.deepEqual(calls, ['application', 'operation']);
  confirmation().openAcknowledgement();
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  await confirmation().submit();
  assert.equal(confirmation().pending, true);
  await confirmation().submit();
  assert.equal(confirmation().completed, '已确认佣金标准');
  const editor = screen(provider);
  await editor().load('detail');
  assert.equal(editor().canAcknowledge, false);
  const original = editor().own;
  editor().openApplication();
  assert.equal(editor().heading, '修改申请');
  assert.equal(editor().note, '上门检查');
  assert.equal(editor().dirty, false);
  assert.equal(editor().canSave, false);
  editor().setEstimate('20.50');
  assert.equal(editor().canSave, true);
  editor().setEstimate('');
  assert.equal(editor().dirty, false);
  editor().setNote(' 上门检查 ');
  assert.equal(editor().dirty, false);
  editor().setNote(' ' + '🛠'.repeat(301));
  await editor().submit();
  assert.equal(editor().message, '请核对服务时间、申请说明和预估服务费。');
  editor().setNote(' ' + '🛠'.repeat(300));
  assert.equal(editor().back(), 'confirm-exit');
  f.setClock(original.rankAt + 1000);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  await editor().submit();
  assert.equal(editor().pending, true);
  await editor().submit();
  assert.equal(editor().completed, '申请已修改');
  const publisher = screen(invocation);
  await publisher().load('detail');
  await publisher().load('candidates');
  const row = publisher().roster.candidates[0];
  assert.equal(row.applicationId, original.applicationId);
  assert.equal(row.applicationVersion, 3);
  assert.equal(row.rankAt, original.rankAt);
  assert.equal(row.note, '🛠'.repeat(300));
  assert.equal(row.edited, true);
  publisher().choose(row);
  publisher().trackScroll(175);
  publisher().confirm();
  assert.equal(publisher().step, 'confirm');
  assert.equal(publisher().back(), 'back');
  assert.equal(publisher().choice.applicationId, row.applicationId);
  assert.equal(publisher().scrollTop, 175);
  assert.deepEqual(calls, ['application', 'operation', 'application', 'operation', 'application', 'operation']);
  publisher().confirm();
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  await publisher().submit();
  assert.equal(publisher().pending, true);
  await publisher().submit();
  assert.equal(publisher().completed, '已选定接单员');
  assert.deepEqual(calls, ['application', 'operation', 'application', 'operation', 'application', 'operation', 'trade', 'operation']);
});

test('FR00-72 detail and selection client scope candidates and recover both writes without resending', async t => {
  const { f, gateway, post, publish, profiles, policies, termsCollection } = publicRepairFixture(t);
  const provider = { ...invocation, openId: 'provider' };
  const visitor = { ...invocation, openId: 'visitor' };
  const { demandId } = (await post('/api/v1/demand/publish', publish)).body.value;
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  f.seed(profiles, 'profile-1', { accountId: 'applicant', kind: 'repair', displayName: '小林', active: true });
  const read = (caller, action = 'detail') => gateway.readLocalDetail(demandId, action, caller, 'profile-1', 'policy-1');
  assert.equal(await read(visitor, 'candidates'), null);
  assert.equal(await read({ ...provider, environmentId: 'wrong' }), null);
  const detail = await read(provider);
  assert.equal(detail.profileId, 'profile-1');
  assert.equal(detail.policyId, 'policy-1');
  assert.equal(detail.owner, false);
  assert.equal(detail.candidates.length, 0);
  assert.equal(detail.start, '2026-12-21 16:00');
  const slots = new Map();
  let seq = 0;
  const writes = [];
  const queries = [];
  function connect(caller) {
    const key = caller.openId;
    const send = module => request => {
      writes.push(request);
      return gateway.cloud({ module, request }, caller);
    };
    return loaded.exports.createRepairSelectionClient({
      createRequestId: () => 'selection-client-' + ++seq,
      storage: { read: () => slots.get(key) ?? null, save: request => slots.set(key, request), clear: () => slots.delete(key) },
      transport: { application: send('application'), selectApplicant: send('trade'), getResult: request => {
        queries.push(request);
        return gateway.cloud({ module: 'operation', request }, caller);
      } },
    });
  }
  const apply = { revisionId: detail.revisionId, timeVersion: detail.timeVersion, priceVersion: detail.priceVersion,
    profileId: detail.profileId, terms: { note: '仅本人和发布者可见', estimateYuan: '12.30' }, policyId: detail.policyId, acknowledged: true };
  const client = connect(provider);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  assert.equal((await client.submitApplication(detail.roundId, detail.roundVersion, apply)).status, 'unknown');
  assert.equal((await client.submitApplication(detail.roundId, detail.roundVersion, apply)).status, 'unknown');
  assert.equal(writes.length, 1);
  assert.equal(connect(visitor).readPending().status, 'none');
  const original = slots.get('provider');
  assert.deepEqual(original.payload, apply);
  const offset = f.calls.length;
  const applied = await connect(provider).getResult();
  assert.equal(applied.status, 'succeeded');
  assert.equal(applied.requestId, original.requestId);
  assert.equal(queries[0].payload.originalOperationKey, original.operationKey);
  assert.equal(queries[0].payload.module, 'application');
  assert.equal((await read(provider)).candidates[0].note, apply.terms.note);
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  const own = (await read(provider)).candidates[0];
  assert.equal((await client.withdraw(own.applicationId, own.applicationVersion, detail.roundId)).status, 'succeeded');
  assert.equal((await read(provider)).candidates.length, 0);
  assert.equal((await client.submitApplication(detail.roundId, detail.roundVersion, apply)).status, 'succeeded');
  const readOffset = f.calls.length;
  assert.equal((await read(visitor)).candidates.length, 0);
  assert.equal(await read(provider, 'candidates'), null);
  assert.equal((await read(invocation)).candidates.length, 0);
  const roster = await read(invocation, 'candidates');
  assert.equal(roster.candidates.length, 1);
  assert.equal(f.calls.slice(readOffset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  const candidate = roster.candidates[0];
  assert.equal(candidate.estimate, '12.30');
  assert.equal(candidate.policyId, 'policy-1');
  const policy = f.read(policies, 'applicant:policy-1');
  f.seed(policies, 'applicant:policy-1', { ...policy, active: false });
  assert.equal((await read(invocation, 'candidates')).candidates[0].policyId, undefined);
  f.seed(policies, 'applicant:policy-1', policy);
  assert.doesNotMatch(JSON.stringify(roster), /applicantAccountId|phone|wechatHandle|privateData/);
  const select = { demandVersion: roster.demandVersion, applicationId: candidate.applicationId,
    applicationVersion: candidate.applicationVersion, applicationRevisionId: candidate.applicationRevisionId,
    timeVersion: roster.timeVersion, priceVersion: roster.priceVersion, policyId: candidate.policyId };
  const publisher = connect(invocation);
  assert.equal((await publisher.selectApplicant(roster.roundId, roster.roundVersion, { ...select, applicationVersion: 1 })).status, 'rejected');
  const before = f.businessState();
  f.failInsert(name => name === termsCollection);
  assert.equal((await publisher.selectApplicant(roster.roundId, roster.roundVersion, select)).status, 'unknown');
  assert.deepEqual(f.businessState(), before);
  assert.equal((await publisher.getResult()).status, 'unknown');
  assert.equal(publisher.readPending().status, 'pending');
  f.failInsert(undefined);
  assert.equal(publisher.readPending().status, 'pending');
  assert.equal(writes.length, 5);
  assert.equal(f.all('sp08_selection_trades').length, 0);
  assert.equal(f.all(termsCollection).length, 0);
  assert.equal(queries[1].payload.module, 'trade');
  assert.equal(queries[1].payload.originalOperation, 'selectApplicant');
  assert.equal(queries[1].payload.originalOperationKey, writes[4].operationKey);
});

test('FR00-72 competing selection clients recover only the committed trade by original key', async t => {
  const { f, gateway, post, publish, profiles, policies, termsCollection } = publicRepairFixture(t);
  const { demandId, roundId, revisionId, roundVersion } = (await post('/api/v1/demand/publish', publish)).body.value;
  const providers = ['provider', 'visitor'];
  for (const [index, accountId] of ['applicant', 'other'].entries()) {
    const profileId = 'profile-' + (index + 1);
    f.qualify(accountId);
    f.seed(tables.controls, accountId, { accountId, revision: 0 });
    f.seed(profiles, profileId, { accountId, kind: 'repair', active: true, displayName: '小' + index });
    f.seed(policies, accountId + ':policy-1', { ...f.read(policies, 'applicant:policy-1'), accountId });
    f.seed('synthetic_contact_versions', accountId, { accountId, contactVersion: 8, active: true, phoneVerification: 'verified' });
    const result = await post('/api/v1/application/submit', { protocolVersion: 1, operation: 'submit',
      requestId: 'apply-' + index, operationKey: 'apply-' + index, objectId: roundId, expectedVersion: roundVersion,
      payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId, terms: { note: '申请' + index },
        acknowledged: true, policyId: 'policy-1' } }, { ...invocation, openId: providers[index] });
    assert.equal(result.body.status, 'succeeded');
  }
  const roster = await gateway.readLocalDetail(demandId, 'candidates', invocation);
  assert.equal(roster.candidates.length, 2);
  for (const [index, openId] of providers.entries()) {
    const own = await gateway.readLocalDetail(demandId, 'detail', { ...invocation, openId });
    assert.deepEqual(own.candidates.map(row => row.note), ['申请' + index]);
  }
  let sequence = 0;
  const clients = roster.candidates.map(() => {
    let pending = null;
    return loaded.exports.createRepairSelectionClient({
      createRequestId: () => 'compete-' + ++sequence,
      storage: { read: () => pending, save: request => { pending = request; }, clear: () => { pending = null; } },
      transport: { selectApplicant: request => gateway.cloud({ module: 'trade', request }, invocation),
        getResult: request => gateway.cloud({ module: 'operation', request }, invocation) },
    });
  });
  const select = index => {
    const { applicationId, applicationVersion, applicationRevisionId, policyId } = roster.candidates[index];
    return clients[index].selectApplicant(roundId, roundVersion, { applicationId, applicationVersion, applicationRevisionId,
      policyId, demandVersion: roster.demandVersion, timeVersion: roster.timeVersion, priceVersion: roster.priceVersion });
  };
  const pause = latch();
  const resume = latch();
  f.onCommit(async session => {
    if (!session.writes.size) return false;
    f.onCommit(undefined);
    pause.release();
    await resume.waiting;
    return false;
  });
  const first = select(0);
  await Promise.race([pause.waiting, first.then(() => assert.fail('expected first selection to pause before commit'))]);
  try {
    f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
    assert.equal((await select(1)).status, 'unknown');
  } finally { resume.release(); }
  assert.equal((await first).status, 'unknown');
  const offset = f.calls.length;
  assert.equal((await clients[0].getResult()).status, 'unknown');
  const winner = await clients[1].getResult();
  assert.equal(winner.status, 'succeeded');
  assert.equal(f.all('sp08_selection_trades').length, 1);
  assert.equal(f.all('sp08_selection_receipts').length, 1);
  assert.equal(f.all(termsCollection).length, 1);
  assert.equal(f.all('sp08_selection_trades')[0]._id, winner.value.tradeId);
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
});

test('FR00-72 repair publication client recovers a lost reply through the bundled gateway', async (t) => {
  const { f, gateway, publish } = publicRepairFixture(t);
  const { createRepairPublicationClient, reviewRepairPublicationDraft } = loaded.exports;
  const { form } = publish.payload;
  const reviewed = reviewRepairPublicationDraft({
    title: form.title, description: form.description, landmark: '', communityId: form.communityId,
    categoryId: form.categoryId, startDate: '2026-12-21', startTime: '16:00', endDate: '2026-12-22', endTime: '12:00',
  }, {
    communities: [{ id: form.communityId, label: '合成社区' }],
    categories: [{ id: form.categoryId, label: '合成分类' }],
  });
  assert.equal(reviewed.ok, true);
  let stored = null;
  let sequence = 0;
  let writes = 0;
  const client = createRepairPublicationClient({
    createRequestId: () => 'repair-screen-' + ++sequence,
    storage: { read: () => stored, save: request => { stored = request; }, clear: () => { stored = null; } },
    transport: {
      publish(request) {
        writes++;
        return gateway.cloud({ module: 'demand', request }, invocation);
      },
      getResult(request) { return gateway.cloud({ module: 'operation', request }, invocation); },
    },
  });
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await client.submit(reviewed.value.form)).status, 'unknown');
  assert.equal(stored.operationKey, 'repair-screen-1');
  const offset = f.calls.length;
  const recovered = await client.getResult();
  assert.equal(recovered.status, 'succeeded');
  assert.equal(recovered.requestId, 'repair-screen-1');
  assert.equal(recovered.value.state, 'open');
  assert.equal(writes, 1);
  assert.equal(stored, null);
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
});

test('FR00-72 bundled PRD repair commands verify facts, rollback terms and recover by original key', async (t) => {
  const { f, termsCollection, profiles, policies, collections, gateway, post, lookup, observed, measure, publish } = publicRepairFixture(t);
  const before = f.businessState();
  assert.equal((await post('/api/v1/demand/publish', { ...publish, payload: { ...publish.payload, privateData: {} } })).code, 400);
  assert.equal((await post('/api/v1/demand/publish', { ...publish, payload: {} })).code, 400);
  assert.equal((await post('/api/v1/demand/publish', { ...publish, payload: { form: { ...publish.payload.form, categoryId: 'wrong' } } })).body.status, 'rejected');
  assert.equal((await post('/api/v1/demand/publish', { ...publish, operationKey: 'unreviewed',
    payload: { form: { ...publish.payload.form, title: '未核验' } } })).body.status, 'unknown');
  assert.equal((await post('/api/v1/demand/publish', { ...publish, operationKey: 'unreviewed-image',
    payload: { form: { ...publish.payload.form, imageIds: ['unknown-asset'] } } })).body.status, 'unknown');
  assert.deepEqual(f.businessState(), before);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await measure('publish', () => post('/api/v1/demand/publish', publish))).body.status, 'unknown');
  const published = await measure('publishQuery', () => lookup('me', 'demand', 'publish', 'pub-key'));
  assert.equal(published.value.original.requestId, 'pub-72');
  assert.deepEqual(await lookup('me', 'demand', 'publish', 'pub-key', { ...invocation, openId: 'provider' }),
    { status: 'unknown', requestId: 'query-72' });
  assert.equal((await post('/api/v1/demand/publish', { ...publish, requestId: 'retry', payload: { form: { ...publish.payload.form, title: '不同' } } })).body.status, 'rejected');
  const result = published.value.original.value;
  const another = await post('/api/v1/demand/publish', { ...publish, requestId: 'another-publish', operationKey: 'another-key' });
  assert.equal(another.body.status, 'succeeded');
  const applicant = { ...invocation, openId: 'provider' };
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const apply = { protocolVersion: 1, requestId: 'apply-72', operationKey: 'apply-key', objectId: result.roundId,
    operation: 'submit', expectedVersion: result.roundVersion, payload: { revisionId: result.revisionId, timeVersion: 1,
      priceVersion: 1, profileId: 'profile-1', terms: { note: '合成备注', estimateYuan: '12.30' } } };
  assert.equal((await post('/api/v1/application/submit', apply, invocation)).body.status, 'rejected');
  const beforeWrongRound = f.businessState();
  assert.equal((await post('/api/v1/application/submit', { ...apply, objectId: another.body.value.roundId }, applicant)).body.status, 'rejected');
  assert.deepEqual(f.businessState(), beforeWrongRound);
  assert.equal((await post('/api/v1/application/submit', { ...apply, expectedVersion: 2 }, applicant)).body.status, 'rejected');
  assert.equal((await post('/api/v1/application/submit', { ...apply, objectId: 'wrong-round' }, applicant)).body.status, 'unknown');
  assert.equal((await post('/api/v1/application/submit', { ...apply, payload: { ...apply.payload, revisionId: 'wrong' } }, applicant)).body.status, 'rejected');
  assert.equal((await post('/api/v1/application/submit', { ...apply, payload: { ...apply.payload, priceVersion: 2 } }, applicant)).body.status, 'rejected');
  assert.equal((await post('/api/v1/application/submit', { ...apply, payload: { ...apply.payload, profileId: 'wrong' } }, applicant)).body.status, 'rejected');
  const originalPolicy = f.read(policies, 'applicant:policy-1');
  f.seed(policies, 'applicant:policy-1', { ...originalPolicy, active: false });
  const applicantView = () => gateway.readLocalDetail(result.demandId, 'detail', applicant, 'profile-1', 'policy-1');
  assert.equal((await applicantView()).policyId, undefined);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  assert.equal((await measure('submit', () => post('/api/v1/application/submit', apply, applicant))).body.status, 'unknown');
  f.seed(policies, 'applicant:policy-1', originalPolicy);
  const applyOffset = f.calls.length;
  const applied = await measure('submitQuery', () => lookup(result.roundId, 'application', 'submit', 'apply-key', applicant));
  assert.equal(applied.value.original.requestId, 'apply-72');
  assert.deepEqual(await lookup(result.roundId, 'application', 'submit', 'apply-key'), { status: 'unknown', requestId: 'query-72' });
  assert.equal(f.calls.slice(applyOffset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.equal((await post('/api/v1/application/submit', { ...apply, payload: { ...apply.payload, profileId: 'other-profile' } }, applicant)).body.status, 'rejected');
  const a = applied.value.original.value;
  const select = { protocolVersion: 1, requestId: 'select-72', operationKey: 'select-key', objectId: result.roundId,
    operation: 'selectApplicant', expectedVersion: result.roundVersion, payload: { demandVersion: result.version,
      applicationId: a.applicationId, applicationVersion: a.version, applicationRevisionId: a.applicationRevisionId,
      timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
  const snapshot = f.businessState();
  const restored = await applicantView();
  assert.equal(restored.policyId, 'policy-1');
  assert.equal(restored.candidates[0].policyId, undefined);
  assert.equal((await gateway.readLocalDetail(result.demandId, 'candidates', invocation)).candidates[0].policyId, undefined);
  assert.equal((await post('/api/v1/trade/selectApplicant', select)).body.error.code, 'APPLICATION_STALE');
  assert.deepEqual(f.businessState(), snapshot);
  const withdrawal = { protocolVersion: 1, requestId: 'withdraw-72', operationKey: 'withdraw-key', objectId: a.applicationId,
    operation: 'withdraw', expectedVersion: a.version, payload: { roundId: result.roundId } };
  assert.equal((await post('/api/v1/application/withdraw', withdrawal, applicant)).body.status, 'succeeded');
  const reapply = { ...apply, requestId: 'reapply-72', operationKey: 'reapply-key', payload: { ...apply.payload, policyId: 'policy-1', acknowledged: true } };
  assert.equal((await post('/api/v1/application/submit', { ...reapply, payload: { ...reapply.payload, policyId: 'wrong-policy' } }, applicant)).body.status, 'rejected');
  const reapplied = await measure('reapply', () => post('/api/v1/application/submit', reapply, applicant));
  assert.equal(reapplied.body.status, 'succeeded');
  const current = reapplied.body.value;
  assert.equal(current.applicationId, a.applicationId); assert.equal(current.version, 3);
  assert.deepEqual(await lookup(result.roundId, 'application', 'submit', 'apply-key', applicant), applied);
  assert.equal((await post('/api/v1/trade/selectApplicant', select)).body.status, 'rejected');
  const fresh = { ...select, payload: { ...select.payload, applicationVersion: current.version, applicationRevisionId: current.applicationRevisionId } };
  for (const change of [{ demandVersion: 2 }, { timeVersion: 2 }, { priceVersion: 2 }, { policyId: 'wrong-policy' }]) {
    assert.equal((await post('/api/v1/trade/selectApplicant', { ...fresh, payload: { ...fresh.payload, ...change } })).body.status, 'rejected');
  }
  const policy = f.read(policies, 'applicant:policy-1');
  for (const change of [{ active: false }, { expiresAt: Date.parse('2026-12-20T00:00:00Z') },
    { effectiveAt: Date.parse('2026-12-22T00:00:00Z') }, { rateBps: 501 }, { approvedBy: '' }]) {
    f.seed(policies, 'applicant:policy-1', { ...policy, ...change });
    assert.equal((await post('/api/v1/trade/selectApplicant', fresh)).body.status, 'rejected');
  }
  f.seed(policies, 'applicant:policy-1', policy);
  assert.equal((await post('/api/v1/trade/selectApplicant', fresh, applicant)).body.status, 'rejected');
  f.seed(profiles, 'profile-1', { accountId: 'applicant', kind: 'repair', active: false });
  assert.equal((await post('/api/v1/trade/selectApplicant', fresh)).body.status, 'rejected');
  f.seed(profiles, 'profile-1', { accountId: 'applicant', kind: 'repair', active: true });
  const beforeSelect = f.businessState();
  for (const failure of [name => name === termsCollection, (name, row) => name === collections.idempotency && row.operation === 'trade.selectApplicant']) {
    f.failInsert(failure);
    assert.equal((await post('/api/v1/trade/selectApplicant', fresh)).body.status, 'unknown');
    assert.deepEqual(f.businessState(), beforeSelect); assert.equal(f.all(termsCollection).length, 0);
  }
  f.failInsert(undefined);
  f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  assert.equal((await measure('select', () => post('/api/v1/trade/selectApplicant', fresh))).body.status, 'unknown');
  const offset = f.calls.length;
  const selected = await measure('selectQuery', () => lookup(result.roundId, 'trade', 'selectApplicant', 'select-key'));
  assert.equal(selected.value.original.requestId, 'select-72');
  assert.equal(selected.value.original.value.version, 1);
  assert.equal(f.read(termsCollection, selected.value.original.value.termsId).version, 1);
  assert.equal(Object.hasOwn(f.read(termsCollection, selected.value.original.value.termsId), 'initialSourceId'), false);
  assert.equal(f.all(grants).some(grant => grant.scope === 'fulfillment-address'), false);
  const addressQuery = { protocolVersion: 1, requestId: 'no-address', objectId: selected.value.original.value.tradeId,
    operation: 'getContact', payload: { scope: '履约地址' } };
  assert.equal((await post('/api/v1/trade/getContact', addressQuery, applicant)).body.error.code, 'GRANT_EXPIRED');
  assert.deepEqual(await lookup(result.roundId, 'trade', 'selectApplicant', 'select-key', applicant),
    { status: 'unknown', requestId: 'query-72' });
  assert.equal(f.calls.slice(offset).some(c => ['database.modifyDocument', 'database.insertDocument'].includes(c.action)), false);
  assert.equal((await post('/api/v1/trade/selectApplicant', { ...fresh, requestId: 'retry-select' })).body.requestId, 'select-72');
  assert.equal((await post('/api/v1/trade/selectApplicant', { ...fresh, payload: { ...fresh.payload, policyId: 'different' } })).body.status, 'rejected');
  const termsId = selected.value.original.value.termsId;
  const tradeId = selected.value.original.value.tradeId;
  f.seed('sp08_selection_trades', tradeId, { ...f.read('sp08_selection_trades', tradeId), version: 2 });
  assert.deepEqual(await lookup(result.roundId, 'trade', 'selectApplicant', 'select-key'), selected);
  f.seed(termsCollection, termsId, { ...f.read(termsCollection, termsId), demandRevisionId: 'wrong' });
  assert.deepEqual(await lookup(result.roundId, 'trade', 'selectApplicant', 'select-key'), { status: 'unknown', requestId: 'query-72' });
  assert.doesNotMatch(JSON.stringify(selected), /合成备注|profile-1|openId|accountId/);
  assert.equal((await gateway.cloud({ module: 'demand', request: { ...publish, payload: { form: { kind: '跑腿' } } } }, invocation)).status, 'rejected');
  assert.deepEqual(observed, { publish: 22, publishQuery: 7, submit: 31, submitQuery: 11, reapply: 32, select: 56, selectQuery: 12 });
  const detail = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-72-public-repair-gateway.md'), 'utf8');
  for (const row of [
    `| 发布 | ${observed.publish} | ${observed.publishQuery} |`,
    `| 首次申请 | ${observed.submit} | ${observed.submitQuery} |`,
    `| 重申 | ${observed.reapply} | 未单独计数 |`,
    `| 选人（无地址，FR00-74） | ${observed.select} | ${observed.selectQuery} |`,
  ]) {
    assert.ok(detail.includes(row), row);
  }
});

test('FR00-73 bundled repair publication stores a four-field snapshot without exposing it through legacy reads', async (t) => {
  const { f, output, catalog, termsCollection, collections, gateway, post, lookup, observed, measure, publish } = publicRepairFixture(t);
  const privateCollection = f.gatewayConfig.collections.demandPrivate;
  const address = { contact: '合成联系人', phone: '00000000001', community: '幸福社区', detailAddress: '合成详址', remark: '合成备注' };
  const snapshot = { contact: address.contact, phone: address.phone, community: address.community, detailAddress: address.detailAddress };
  const command = { ...publish, requestId: 'pub-73', operationKey: 'key-73',
    payload: { ...publish.payload, privateData: { serviceAddress: address } } };
  const path = '/api/v1/demand/publish';
  const submit = (serviceAddress, caller = invocation) => post(path, {
    ...command, payload: { ...publish.payload, privateData: { serviceAddress } },
  }, caller);
  const recover = (caller = invocation) => lookup('me', 'demand', 'publish', command.operationKey, caller);
  const applicant = { ...invocation, openId: 'provider' };
  const assertPublic = value => assert.doesNotMatch(JSON.stringify(value),
    /合成联系人|00000000001|合成详址|合成备注|serviceAddress|privateData|detailAddress|privateDetailAddress|"contact"|"phone"|"remark"/);
  const before = f.businessState();
  const keys = f.snapshotKeys();
  const control = f.read(tables.controls, owner);
  const assertRolledBack = () => {
    assert.deepEqual(f.businessState(), before);
    assert.deepEqual(f.snapshotKeys(), keys);
    assert.deepEqual(f.read(tables.controls, owner), control);
    assert.deepEqual(f.all(privateCollection), []);
    assert.deepEqual(f.all(collections.idempotency), []);
  };
  for (const change of [{ contact: '' }, { contact: '甲'.repeat(21) }, { phone: '123' }, { phone: '０'.repeat(11) },
    { detailAddress: '' }, { detailAddress: '甲'.repeat(201) }, { community: '' }, { remark: '甲'.repeat(101) },
    { ownerAccountId: owner }, { addressId: 'address-1' }, { isDefault: true }]) {
    assert.equal((await submit({ ...address, ...change })).code, 400);
  }
  for (const field of Object.keys(snapshot)) {
    const incomplete = { ...address };
    delete incomplete[field];
    assert.equal((await submit(incomplete)).code, 400);
  }
  for (const field of ['pickup', 'destination', 'purchaseDetail', 'estimatedGoodsYuan', 'attachmentIds', 'otherDetails']) {
    const privateData = { serviceAddress: address, [field]: address };
    assert.equal((await post(path, { ...command, payload: { ...publish.payload, privateData } })).code, 400);
  }
  assert.equal((await submit({ ...address, community: '其他社区' })).body.status, 'rejected');
  f.seed(catalog, 'community-2', { name: address.community, unique: false });
  for (const unique of [false, undefined]) {
    f.seed(catalog, 'community-1', { name: address.community, unique });
    assert.equal((await submit(address)).body.status, 'rejected');
  }
  f.removeFixture(catalog, 'community-2');
  f.seed(catalog, 'community-1', { name: address.community, unique: true });
  const unauthorizedOffset = f.calls.length;
  for (const caller of [applicant, { ...invocation, openId: 'visitor' }, { ...invocation, environmentId: 'wrong' }]) {
    const denied = await submit(address, caller);
    assert.equal(denied.body.status, 'rejected');
    assertPublic(denied);
  }
  assert.equal(f.calls.slice(unauthorizedOffset).some(c => ['database.insertDocument', 'database.modifyDocument'].includes(c.action)), false);
  assertRolledBack();
  for (const failure of [privateCollection, (name, row) => name === collections.idempotency && row.operation === 'demand.publish']) {
    f.failInsert(failure);
    const failed = await submit(address);
    assert.equal(failed.body.status, 'unknown');
    assertPublic(failed);
    assert.equal((await recover()).status, 'unknown');
    assertRolledBack();
  }
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const published = await measure('publish', () => submit(address));
  assert.equal(published.body.status, 'unknown');
  assertPublic(published);
  const queryOffset = f.calls.length;
  const recovered = await measure('publishQuery', () => recover());
  assert.equal(recovered.status, 'succeeded');
  assertPublic(recovered);
  const original = recovered.value.original;
  assert.equal(original.requestId, command.requestId);
  const { demandId, revisionId, roundId, roundVersion, version } = original.value;
  const privateRow = f.read(privateCollection, revisionId);
  assert.equal(privateRow._id, revisionId);
  assert.equal(privateRow.revisionId, revisionId);
  assert.equal(privateRow.accountId, owner);
  assert.deepEqual(privateRow.serviceAddress, snapshot);
  assert.equal(f.all(privateCollection).length, 1);
  assert.doesNotMatch(JSON.stringify(privateRow), /合成备注|remark/);
  assertPublic(f.read(demands, demandId));
  assertPublic(f.read(repair.collections.revisions, revisionId));
  assertPublic(f.read(repair.collections.rounds, roundId));
  for (const row of f.all(collections.idempotency)) assertPublic(row);
  const denied = await recover(applicant);
  assert.equal(denied.status, 'unknown');
  assertPublic(denied);
  assert.equal(f.calls.slice(queryOffset).some(c => c.name === privateCollection || c.action === 'database.insertDocument'
    || c.action === 'database.modifyDocument'), false);
  const replay = await submit({ ...address, remark: '新备注' });
  assert.deepEqual(replay.body, original);
  for (const change of [{ contact: '另一人' }, { phone: '00000000002' }, { community: '其他社区' }, { detailAddress: '另一处' }]) {
    const conflict = await submit({ ...address, ...change });
    assert.equal(conflict.body.error.code, 'OPERATION_KEY_CONFLICT');
    assertPublic(conflict);
  }
  assert.equal((await post(path, { ...command, payload: publish.payload })).body.error.code, 'OPERATION_KEY_CONFLICT');
  assert.deepEqual(f.all(privateCollection), [privateRow]);
  const direct = { ...command, requestId: 'direct-73', operationKey: 'direct-73',
    payload: { ...publish.payload, privateData: { serviceAddress: snapshot } } };
  const directResult = await measure('direct', () => gateway.cloud({ module: 'demand', request: direct }, invocation));
  assert.equal(directResult.status, 'succeeded');
  assertPublic(directResult);
  assert.deepEqual(f.read(privateCollection, directResult.value.revisionId).serviceAddress, snapshot);
  const errand = { ...direct, payload: { ...direct.payload, form: { ...publish.payload.form, kind: '跑腿' } } };
  const event = { module: 'demand', request: errand };
  assert.equal((await gateway.cloud(event, invocation)).status, 'rejected');
  assert.equal((await post(path, errand)).body.status, 'rejected');
  const detailOffset = f.calls.length;
  const detail = await measure('detail', () => f.detail(demandId));
  assert.equal(detail.title, publish.payload.form.title);
  assertPublic(detail);
  assert.deepEqual(f.calls.slice(detailOffset).filter(c => c.action === 'database.getDocument').map(c => c.name),
    [demands, repair.collections.revisions, repair.collections.rounds]);

  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const apply = { protocolVersion: 1, requestId: 'apply-73', operationKey: 'apply-73', objectId: roundId,
    operation: 'submit', expectedVersion: roundVersion, payload: { revisionId, timeVersion: 1, priceVersion: 1,
      profileId: 'profile-1', terms: {}, policyId: 'policy-1', acknowledged: true } };
  const applied = await post('/api/v1/application/submit', apply, applicant);
  assert.equal(applied.body.status, 'succeeded');
  assertPublic(applied);
  const application = applied.body.value;
  const select = { protocolVersion: 1, requestId: 'select-73', operationKey: 'select-73', objectId: roundId,
    operation: 'selectApplicant', expectedVersion: roundVersion, payload: { demandVersion: version,
      applicationId: application.applicationId, applicationVersion: application.version,
      applicationRevisionId: application.applicationRevisionId, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
  const selected = await post('/api/v1/trade/selectApplicant', select);
  assert.equal(selected.body.status, 'succeeded');
  assertPublic(selected);
  const { termsId, tradeId } = selected.body.value;
  const terms = f.read(termsCollection, termsId);
  assert.equal(terms.demandRevisionId, privateRow.revisionId);
  assert.equal(terms.initialSourceId, privateRow._id);
  assertPublic(terms);
  assertPublic(f.read('sp08_selection_trades', tradeId));
  assert.equal(f.all(grants).some(grant => grant.tradeId === tradeId && grant.scope === 'fulfillment-address'), true);
  for (const openId of ['publisher', 'provider', 'visitor']) {
    f.setContext({ APPID: appId, OPENID: openId });
    assert.equal(await f.service.readPrivate(tradeId, 'fulfillment-address'), null);
  }
  assert.deepEqual(f.privateReads, []);
  const consume = require(join(output, 'fr00Tx02Notice25', 'index.js')).bindLocalRuntime(f.database,
    { collections, nowMilliseconds: f.gatewayConfig.time.nowMilliseconds, readVerifiedInternalInvocation: value => value });
  const events = f.all(outbox);
  assert.ok(events.length > 0);
  for (const event of events) {
    assertPublic(event);
    assert.equal(await consume(event._id, { environmentId, scope: 'tx02-notice-consume' }), 'delivered');
  }
  for (const notice of f.all(notices)) assertPublic(notice);
  const list = { protocolVersion: 1, requestId: 'list-73', objectId: 'me', operation: 'list', payload: {} };
  const inbox = await gateway.cloud({ module: 'notification', request: list }, applicant);
  assert.equal(inbox.status, 'succeeded');
  assert.ok(inbox.value.items.length > 0);
  assertPublic(inbox);
  assert.deepEqual(await recover(), recovered);
  assert.deepEqual(observed, { publish: 22, publishQuery: 7, direct: 22, detail: 5 });
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-73-repair-private-address.md'), 'utf8');
  for (const [label, count] of [['直接发布', observed.direct], ['发布后丢失响应', observed.publish],
    ['原键查回', observed.publishQuery], ['公开详情适配器', observed.detail]]) {
    assert.ok(doc.includes(`| ${label} | ${count} |`), label);
  }
});

test('FR00-74 bundled contact queries recheck directional grants, current versions and delivery objections', async (t) => {
  const { f, bundle, config, notifications, post, gateway, publish, measure, observed, profiles,
    contactVersions, contacts, objections, termsCollection, collections } = publicRepairFixture(t);
  const applicant = { ...invocation, openId: 'provider' };
  const unselected = { ...invocation, openId: 'visitor' };
  const visitor = { ...invocation, openId: 'outsider' };
  f.seed(tables.bindings, bindingId('outsider'), { appId, openId: 'outsider', active: true, accountId: 'outsider' });
  const privateCollection = f.gatewayConfig.collections.demandPrivate;
  const tradeCollection = 'sp08_selection_trades';
  const address = { contact: '上门联系人', phone: '00000000001', community: '幸福社区', detailAddress: '合成详址' };
  const payload = { ...publish.payload, privateData: { serviceAddress: address } };
  const published = await post('/api/v1/demand/publish', { ...publish, payload });
  assert.equal(published.body.status, 'succeeded');
  const { demandId, roundId, roundVersion, revisionId, version } = published.body.value;
  const query = (scope, objectId) => ({ protocolVersion: 1, requestId: 'contact-74', objectId, operation: 'getContact', payload: { scope } });
  const get = (command, caller) => post('/api/v1/trade/getContact', command, caller);
  const deny = async (command, caller) => {
    const offset = f.calls.length;
    const response = await get(command, caller);
    assert.equal(response.body.status, 'rejected');
    assert.equal(Object.hasOwn(response.body, 'value'), false);
    assert.doesNotMatch(JSON.stringify(response.body), /000000000|synthetic-wechat|上门联系人|合成详址/);
    assert.equal(f.calls.slice(offset).some(c => c.name === privateCollection || c.name === contacts), false);
  };
  for (const field of ['readContactVersion', 'readVerifiedContact', 'readObjection']) {
    const publicRepair = { ...config.publicRepair, [field]: undefined };
    assert.throws(() => bundle.bindLocalRuntime(f.database, notifications, { ...config, publicRepair }), /REPAIR_PUBLIC_INVALID_CONFIGURATION/);
  }
  await deny(query('履约地址', demandId), applicant);
  await deny(query('交易联系', roundId), invocation);
  for (const accountId of ['applicant', 'other']) f.seed(tables.controls, accountId, { accountId, revision: 0 });
  f.qualify('other');
  f.seed(profiles, 'profile-2', { accountId: 'other', kind: 'repair', active: true });
  const apply = { protocolVersion: 1, requestId: 'apply-74', operationKey: 'apply-74', objectId: roundId,
    operation: 'submit', expectedVersion: roundVersion, payload: { revisionId, timeVersion: 1, priceVersion: 1,
      profileId: 'profile-1', terms: {}, policyId: 'policy-1', acknowledged: true } };
  const applied = await post('/api/v1/application/submit', apply, applicant);
  assert.equal(applied.body.status, 'succeeded');
  const other = await post('/api/v1/application/submit', { ...apply, requestId: 'other-74', operationKey: 'other-74',
    payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-2', terms: {} } }, unselected);
  assert.equal(other.body.status, 'succeeded');
  const application = applied.body.value;
  const selection = { protocolVersion: 1, requestId: 'select-74', operationKey: 'select-74', objectId: roundId,
    operation: 'selectApplicant', expectedVersion: roundVersion, payload: { demandVersion: version,
      applicationId: application.applicationId, applicationVersion: application.version,
      applicationRevisionId: application.applicationRevisionId, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
  const select = () => post('/api/v1/trade/selectApplicant', selection);
  const before = f.businessState();
  const keys = f.snapshotKeys();
  const receipts = f.all(collections.idempotency);
  const control = f.read(tables.controls, owner);
  const failedSelection = async () => {
    assert.equal((await select()).body.status, 'unknown');
    assert.deepEqual(f.businessState(), before);
    assert.deepEqual(f.snapshotKeys(), keys);
    assert.deepEqual(f.all(collections.idempotency), receipts);
    assert.deepEqual(f.read(tables.controls, owner), control);
    assert.deepEqual(f.all(termsCollection), []);
  };
  const privateRow = f.read(privateCollection, revisionId);
  for (const change of [{ accountId: 'other' }, { revisionId: 'wrong' }, { serviceAddress: { ...address, remark: 'hidden' } }]) {
    f.seed(privateCollection, revisionId, { ...privateRow, ...change });
    await failedSelection();
  }
  f.removeFixture(privateCollection, revisionId);
  assert.equal((await select()).body.status, 'unknown');
  assert.deepEqual(f.businessState(), before);
  f.seed(privateCollection, revisionId, privateRow);
  const publisherMetadata = f.read(contactVersions, owner);
  f.seed(contactVersions, owner, { ...publisherMetadata, phoneVerification: 'unverified' });
  await failedSelection();
  f.seed(contactVersions, owner, publisherMetadata);
  for (const scope of ['trade-contact', 'fulfillment-address']) {
    f.failInsert((name, row) => name === grants && row.scope === scope);
    await failedSelection();
  }
  f.failInsert(undefined);
  const selected = await measure('select', select);
  assert.equal(selected.body.status, 'succeeded');
  const { tradeId, termsId, dueAt } = selected.body.value;
  const trade = f.read(tradeCollection, tradeId);
  const terms = f.read(termsCollection, termsId);
  assert.equal(terms.initialSourceId, revisionId);
  assert.equal(terms.demandRevisionId, revisionId);
  assert.equal(terms.tradeId, tradeId);
  const allGrants = f.all(grants).filter(row => row.tradeId === tradeId);
  assert.equal(allGrants.length, 3);
  const addressGrant = allGrants.find(row => row.scope === 'fulfillment-address');
  const contactGrant = allGrants.find(row => row.viewerId === 'applicant' && row.scope === 'trade-contact');
  assert.equal(addressGrant.viewerId, 'applicant');
  assert.equal(addressGrant.subjectId, owner);
  assert.equal(addressGrant.initialSourceId, revisionId);
  assert.equal(addressGrant.contactVersion, 5);
  const contact = query('交易联系', tradeId);
  const location = query('履约地址', tradeId);
  const disabled = bundle.bindLocalRuntime(f.database, notifications, { ...config, publicRepair: undefined }, {
    async http() { assert.fail('unverified HTTP contact fallback'); },
    async cloud() { assert.fail('unverified cloud contact fallback'); },
  });
  assert.equal((await disabled.http('POST', '/api/v1/trade/getContact', JSON.stringify(contact), invocation)).statusCode, 403);
  assert.deepEqual(await disabled.cloud({ module: 'trade', request: contact }, invocation), { transportError: 'ACCESS_DENIED' });
  for (const caller of [unselected, visitor, null, {}, { ...applicant, environmentId: 'wrong' }]) {
    await deny(contact, caller);
    await deny(location, caller);
  }
  await deny(location, invocation);
  for (const change of [{ operationKey: 'key' }, { expectedVersion: 1 }, { payload: { scope: '打码联系' } },
    { payload: { scope: '履约地址', viewerId: 'applicant' } }]) await deny({ ...location, ...change }, applicant);
  const offset = f.calls.length;
  const ownerResult = await measure('owner', () => get(contact, invocation));
  assert.deepEqual(ownerResult.body.value, { phone: '00000000020' });
  const providerResult = await measure('provider', () => gateway.cloud({ module: 'trade', request: contact }, applicant));
  assert.deepEqual(providerResult.value, { phone: '00000000010', wechatHandle: 'synthetic-wechat' });
  assert.equal(f.calls.slice(offset).some(c => c.name === privateCollection), false);
  const addressOffset = f.calls.length;
  const addressResult = await measure('address', () => get(location, applicant));
  assert.deepEqual(addressResult.body.value, { serviceAddress: address });
  assert.equal(f.calls.slice(addressOffset).some(c => c.name === contacts), false);
  assert.equal(f.calls.slice(offset).some(c => c.action === 'database.modifyDocument' || c.action === 'database.insertDocument'), false);
  const checkLegacyDenied = async () => {
    for (const openId of ['publisher', 'provider']) {
      f.setContext({ APPID: appId, OPENID: openId });
      assert.equal(await f.service.readPrivate(tradeId, 'trade-contact'), null);
      assert.equal(await f.service.readPrivate(tradeId, 'fulfillment-address'), null);
    }
    assert.deepEqual(f.privateReads, []);
  };
  await checkLegacyDenied();
  for (const change of [{ initialSourceId: 'wrong' }, { initialSourceId: undefined }, { demandRevisionId: 'wrong' },
    { tradeId: 'wrong' }, { revision: 2 }, { address: { ...address, detailAddress: '新址' } }]) {
    f.seed(termsCollection, termsId, { ...terms, ...change });
    await deny(location, applicant);
  }
  f.seed(termsCollection, termsId, terms);
  for (const change of [{ accountId: 'other' }, { revisionId: 'wrong' }, { serviceAddress: { ...address, remark: 'hidden' } }]) {
    f.seed(privateCollection, revisionId, { ...privateRow, ...change });
    const result = await get(location, applicant);
    assert.equal(result.body.error.code, 'GRANT_EXPIRED');
    assert.equal(Object.hasOwn(result.body, 'value'), false);
  }
  f.seed(privateCollection, revisionId, privateRow);
  for (const change of [{ state: 'cancelled' }, { state: 'ended' }, { endedAt: dueAt }, { termsId: 'wrong' },
    { applicantAccountId: 'other' }, { demandRevisionId: 'wrong' }, { contactAccessVersion: undefined }]) {
    f.seed(tradeCollection, tradeId, { ...trade, ...change });
    await deny(contact, applicant);
    await deny(location, applicant);
  }
  f.seed(tradeCollection, tradeId, trade);
  const demand = f.read(demands, demandId);
  f.seed(demands, demandId, { ...demand, kind: 'errand' });
  await deny(location, applicant);
  f.seed(demands, demandId, demand);
  const originalContact = f.read(contacts, owner);
  for (const change of [{ accountId: 'other' }, { phoneVerifiedAt: dueAt }, { phone: 'invalid' }]) {
    f.seed(contacts, owner, { ...originalContact, ...change });
    const response = await get(contact, applicant);
    assert.equal(response.body.error.code, 'GRANT_EXPIRED');
    assert.equal(Object.hasOwn(response.body, 'value'), false);
  }
  f.seed(contacts, owner, originalContact);
  f.seed(contactVersions, owner, { ...publisherMetadata, contactVersion: 6 });
  await deny(contact, applicant);
  await deny(location, applicant);
  f.seed(grants, contactGrant._id, { ...contactGrant, contactVersion: 6 });
  const stale = await get(contact, applicant);
  assert.equal(stale.body.error.code, 'GRANT_EXPIRED');
  assert.equal(Object.hasOwn(stale.body, 'value'), false);
  f.seed(contacts, owner, { ...originalContact, contactVersion: 6, phone: '00000000030' });
  assert.deepEqual((await get(contact, applicant)).body.value, { phone: '00000000030', wechatHandle: 'synthetic-wechat' });
  f.seed(grants, contactGrant._id, contactGrant);
  f.seed(contactVersions, owner, publisherMetadata);
  f.seed(contacts, owner, originalContact);
  for (const change of [{ state: 'revoked' }, { state: 'expired' }, { revokedAt: dueAt }, { expiresAt: trade.confirmedAt },
    { initialSourceId: 'wrong' }, { subjectId: 'other' }]) {
    f.seed(grants, addressGrant._id, { ...addressGrant, ...change });
    await deny(location, applicant);
  }
  f.seed(grants, addressGrant._id, addressGrant);
  f.seed(tradeCollection, tradeId, { ...trade, feeObjectionId: 'fee-74' });
  f.setClock(dueAt);
  assert.deepEqual((await get(location, applicant)).body.value, { serviceAddress: address });
  f.setClock(dueAt + 1);
  await deny(contact, applicant);
  await deny(location, applicant);
  const objection = { tradeId, kind: 'delivery', state: 'active', openedBy: owner, receivedAt: dueAt,
    effectiveDeadline: dueAt, viewerId: 'applicant', neededFields: ['phone'] };
  f.seed(tradeCollection, tradeId, { ...trade, openObjectionId: 'delivery-74' });
  await deny(contact, applicant);
  f.seed(objections, 'delivery-74', objection);
  const disputedOffset = f.calls.length;
  const disputed = await measure('disputed', () => get(contact, applicant));
  assert.deepEqual(disputed.body.value, { phone: originalContact.phone });
  const contactRead = f.calls.slice(disputedOffset).find(c => c.name === contacts);
  assert.deepEqual(EJSON.parse(contactRead.params.projection), { accountId: 1, contactVersion: 1, phoneVerifiedAt: 1, phone: 1 });
  f.seed(objections, 'delivery-74', { ...objection, neededFields: ['wechatHandle'] });
  assert.deepEqual((await get(contact, applicant)).body.value, { wechatHandle: 'synthetic-wechat' });
  f.seed(objections, 'delivery-74', objection);
  await deny(location, applicant);
  await deny(contact, invocation);
  for (const change of [{ receivedAt: dueAt + 1 }, { state: 'resolved' }, { kind: 'fee' }, { tradeId: 'wrong' },
    { neededFields: [] }, { viewerId: 'other' }]) {
    f.seed(objections, 'delivery-74', { ...objection, ...change });
    await deny(contact, applicant);
  }
  f.seed(objections, 'delivery-74', { ...objection, neededFields: ['phone', 'serviceAddress'] });
  assert.deepEqual((await get(location, applicant)).body.value, { serviceAddress: address });
  for (const grant of [addressGrant, contactGrant]) f.seed(grants, grant._id, { ...grant, state: 'revoked' });
  await deny(contact, applicant);
  await deny(location, applicant);
  await checkLegacyDenied();
  const errand = { _id: 'errand-74', objectId: 'errand-demand', publisherAccountId: owner, applicantAccountId: 'applicant', round: 1 };
  f.seed(tradeCollection, errand._id, errand);
  f.seed(demands, errand.objectId, { kind: 'errand', ownerAccountId: owner, round: errand.round, status: 'selected' });
  assert.equal((await get(query('交易联系', errand._id), applicant)).code, 207);
  const errandEvent = { module: 'trade', request: query('交易联系', errand._id) };
  assert.deepEqual(await gateway.cloud(errandEvent, applicant), { legacy: errandEvent });
  assert.deepEqual(observed, { select: 59, owner: 12, provider: 12, address: 12, disputed: 13 });
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-74-repair-trade-contact.md'), 'utf8');
  for (const [label, count] of [['有地址选人（两名申请人）', observed.select], ['发布方查接单方联系', observed.owner],
    ['接单方查发布方联系', observed.provider], ['接单方查履约地址', observed.address], ['交付异议中查必要电话', observed.disputed]]) {
    assert.ok(doc.includes(`| ${label} | ${count} |`), label);
  }
});

function assertLifecycleTrace(observed, counts) {
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-75-repair-lifecycle.md'), 'utf8');
  for (const [key, [label, expected]] of Object.entries(counts)) {
    assert.equal(observed[key], expected, label);
    assert.ok(doc.includes(`| ${label} | ${observed[key]} |`), label);
  }
}

function lifecycleFixture(t) {
  const setup = publicRepairFixture(t);
  const { f, config, bundle, notifications, contacts, contactVersions, publish } = setup;
  const trades = 'sp08_selection_trades', changes = 'synthetic_changes', facts = 'synthetic_lifecycle', scopes = 'synthetic_account_scope';
  const fees = 'synthetic_cancellation_fees';
  const applicant = { ...invocation, openId: 'provider' };
  const now = config.time.nowMilliseconds;
  const proofs = [];
  const lifecycle = {
    readVerifiedInternalInvocation: context => context,
    readLifecycle: (tx, id) => readCloudBaseTransactionDocument(tx, facts, id),
    readChange: (tx, id) => readCloudBaseTransactionDocument(tx, changes, id),
    readAccountScope: (tx, id) => readCloudBaseTransactionDocument(tx, scopes, id),
    cancellationFee: {
      read: (tx, id) => readCloudBaseTransactionDocument(tx, fees, id),
      async close(tx, id, tradeId, version, at, changeId) {
        const fee = await lifecycle.cancellationFee.read(tx, id);
        if (fee?.version !== version || fee.tradeId !== tradeId || fee.state !== 'pending') return 0;
        return (await tx.collection(fees).doc(id).update({ state: 'closed', version: version + 1, closedAt: at,
          closeReason: 'trade-cancelled', closedByChangeId: changeId })).updated;
      },
    },
    async updateChange(tx, id, version, state, decidedAt) {
      const current = await lifecycle.readChange(tx, id);
      if (current?.version !== version || current.state !== 'pending') return 0;
      return (await tx.collection(changes).doc(id).update({ version: version + 1, state, decidedAt })).updated;
    },
    async verifyPhone(_tx, accountId, code) {
      proofs.push(code);
      if (code === 'invalid-proof') return null;
      return { accountId: code === 'wrong-owner' ? 'other' : accountId, authorized: code !== 'unconfirmed',
        verified: code !== 'unverified', verifiedAt: now(), expiresAt: code === 'expired' ? now() : now() + 1000,
        phone: accountId === owner ? '00000000030' : '00000000040' };
    },
    async updatePhone(tx, accountId, version, contactVersion, phone, phoneVerifiedAt) {
      const current = await config.publicRepair.readContactVersion(tx, accountId);
      if (current?.version !== version || current.contactVersion !== contactVersion) return 0;
      const meta = await tx.collection(contactVersions).doc(accountId).update({ version: version + 1, contactVersion: contactVersion + 1 });
      if (meta.updated !== 1) return 0;
      return (await tx.collection(contacts).doc(accountId).update({ contactVersion: contactVersion + 1, phone, phoneVerifiedAt })).updated;
    },
  };
  const protections = 'synthetic_protections';
  const runtime = { ...config, publicRepair: { ...config.publicRepair, lifecycle,
    readProtection: (tx, id) => readCloudBaseTransactionDocument(tx, protections, id) } };
  const gateway = bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 10 }, runtime);
  const post = async (path, request, caller = invocation) => {
    const reply = await gateway.http('POST', '/api/v1/' + path, JSON.stringify(request), caller);
    return JSON.parse(reply.body);
  };
  const cloud = (module, request, caller = invocation) => gateway.cloud({ module, request }, caller);
  const query = (module, command, caller = invocation) => cloud('operation', { protocolVersion: 1, requestId: 'query-75',
    objectId: command.objectId, operation: 'getResult', payload: { module, originalOperation: command.operation,
      originalOperationKey: command.operationKey } }, caller);
  const contact = (tradeId, scope, caller) => post('trade/getContact', { protocolVersion: 1, requestId: 'contact-75',
    objectId: tradeId, operation: 'getContact', payload: { scope } }, caller);
  const list = caller => cloud('notification', { protocolVersion: 1, requestId: 'list-75', objectId: 'me', operation: 'list', payload: {} }, caller);
  const consume = require(join(setup.output, 'fr00Tx02Notice25', 'index.js')).bindLocalRuntime(f.database,
    { nowMilliseconds: now, readVerifiedInternalInvocation: value => value });
  const deliver = id => consume(id, { environmentId, scope: 'tx02-notice-consume' });
  const seedTrade = (id, change) => {
    const trade = { ...f.read(trades, id), ...change };
    f.seed(trades, id, trade);
    f.seed(facts, id, { complete: true, tradeId: id, termsId: trade.termsId, tradeVersion: trade.version, protected: false,
      effectiveDeadline: trade.dueAt, feeState: 'none', openObjectionId: trade.openObjectionId, feeObjectionId: trade.feeObjectionId,
      pendingChangeId: null, pendingCancelId: trade.pendingCancelId, pendingExtensionId: trade.pendingExtensionId, pendingFeeId: trade.pendingFeeId });
  };
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  for (const accountId of [owner, 'applicant']) {
    f.seed(contactVersions, accountId, { ...f.read(contactVersions, accountId), version: 1 });
  }
  const journey = async (name, withAddress = true) => {
    const address = { contact: '上门联系人', phone: '00000000001', community: '幸福社区', detailAddress: '合成详址' };
    const payload = withAddress ? { ...publish.payload, privateData: { serviceAddress: address } } : publish.payload;
    const published = await post('demand/publish', { ...publish, requestId: name, operationKey: name, payload });
    assert.equal(published.status, 'succeeded');
    const { roundId, roundVersion, revisionId, version } = published.value;
    const apply = { protocolVersion: 1, requestId: 'apply-' + name, operationKey: 'apply-' + name, objectId: roundId,
      operation: 'submit', expectedVersion: roundVersion, payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-1',
        terms: {}, policyId: 'policy-1', acknowledged: true } };
    const applied = await post('application/submit', apply, applicant);
    assert.equal(applied.status, 'succeeded');
    const a = applied.value;
    const select = { protocolVersion: 1, requestId: 'select-' + name, operationKey: 'select-' + name, objectId: roundId,
      operation: 'selectApplicant', expectedVersion: roundVersion, payload: { demandVersion: version, applicationId: a.applicationId,
        applicationVersion: a.version, applicationRevisionId: a.applicationRevisionId, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } };
    const selected = await post('trade/selectApplicant', select);
    assert.equal(selected.status, 'succeeded');
    seedTrade(selected.value.tradeId, {});
    return { ...selected.value, roundId };
  };
  const pending = (tradeId, kind, authorId = owner) => {
    const trade = f.read(trades, tradeId);
    const id = kind + '-' + tradeId;
    f.seed(changes, id, { tradeId, kind, authorId, reviewerId: authorId === owner ? 'applicant' : owner,
      baseTermsId: trade.termsId, state: 'pending', receivedAt: now(), version: 1 });
    seedTrade(tradeId, { [kind === 'cancel' ? 'pendingCancelId' : 'pendingExtensionId']: id });
    return id;
  };
  const snapshot = () => [f.businessState(), f.all(changes), f.all(fees), f.all(setup.objections), f.all(contacts), f.all(contactVersions),
    f.all(setup.collections.idempotency), f.all(tables.controls)];
  const assertRollback = async run => {
    const before = snapshot();
    const result = await run();
    assert.ok(result.status === 'rejected' || result.status === 'unknown' || result.blocked);
    assert.deepEqual(snapshot(), before);
  };
  const terminal = async (tradeId, state) => {
    assert.equal(f.read(trades, tradeId).state, state);
    const affected = f.all(grants).filter(g => g.tradeId === tradeId);
    assert.ok(affected.length >= 2);
    assert.ok(affected.every(g => g.state === 'revoked' && g.revokedAt <= now()));
    for (const caller of [invocation, applicant]) {
      for (const scope of ['交易联系', '履约地址']) {
        const result = await contact(tradeId, scope, caller);
        assert.equal(result.error.code, 'GRANT_EXPIRED');
        assert.equal(Object.hasOwn(result, 'value'), false);
      }
    }
  };
  return { ...setup, gateway, runtime, post, cloud, query, contact, list, deliver, trades, changes, fees, facts, scopes, proofs, now, protections,
    applicant, journey, pending, seedTrade, snapshot, terminal, assertRollback };
}

for (const lost of [false, true]) test('FR00-72 trade.get page opens the selected trade after ' + (lost ? 'original-key recovery' : 'direct success'), async t => {
  const { f, gateway, post, publish, applicant, seedTrade, facts } = lifecycleFixture(t);
  const { demandId, revisionId, roundId, roundVersion } = (await post('demand/publish', publish)).value;
  const apply = { protocolVersion: 1, requestId: 'apply', operationKey: 'apply', objectId: roundId, expectedVersion: roundVersion,
    operation: 'submit', payload: { revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-1',
      terms: {}, policyId: 'policy-1', acknowledged: true } };
  assert.equal((await post('application/submit', apply, applicant)).status, 'succeeded');
  let sequence = 0;
  const calls = [];
  function screen(caller, initialTradeId) {
    let saved = null;
    const send = module => async request => {
      calls.push(request.operation);
      const result = await gateway.cloud({ module, request }, caller);
      if (request.operation === 'selectApplicant' && result.status === 'succeeded') {
        seedTrade(result.value.tradeId, {});
        if (lost) return { status: 'unknown', requestId: request.requestId };
      }
      return result;
    };
    const ports = {
      initialTradeId, read: action => gateway.readLocalDetail(demandId, action, caller, 'profile-1', 'policy-1'),
      client: loaded.exports.createRepairSelectionClient({
        createRequestId: () => 'view-' + ++sequence,
        storage: { read: () => saved, save: value => { saved = value; }, clear: () => { saved = null; } },
        transport: { application: send('application'), selectApplicant: send('trade'), getResult: send('operation'), getTrade: send('trade') },
      }),
    };
    const states = [];
    return () => {
      let index = 0;
      return loaded.exports.useRepairDetail(initial => {
        const key = index++;
        if (!(key in states)) states[key] = typeof initial === 'function' ? initial() : initial;
        return [states[key], value => { states[key] = typeof value === 'function' ? value(states[key]) : value; }];
      }, ports);
    };
  }
  const publisher = screen(invocation);
  await publisher().load('detail');
  await publisher().load('candidates');
  publisher().choose(publisher().roster.candidates[0]);
  publisher().confirm();
  await publisher().submit();
  if (lost) {
    assert.equal(publisher().pending, true);
    assert.deepEqual(calls, ['selectApplicant']);
    await publisher().submit();
  }
  const { trade, step } = publisher();
  assert.equal(step, 'trade');
  assert.equal(trade.role, '发布者');
  assert.equal(trade.id, f.all('sp08_selection_trades')[0]._id);
  assert.equal(trade.content, '请帮忙处理');
  assert.deepEqual(calls, lost ? ['selectApplicant', 'getResult', 'get'] : ['selectApplicant', 'get']);
  const provider = screen(applicant, trade.id);
  await provider().load('detail');
  assert.equal(provider().trade.role, '接单员');
  assert.equal(provider().trade.id, trade.id);
  assert.equal(provider().back(), 'exit');
  assert.equal(publisher().back(), 'back');
  assert.equal(publisher().completed, '已选定接单员');
  assert.equal(publisher().trade, null);
  const current = f.read(facts, trade.id);
  f.seed(facts, trade.id, { ...current, complete: false });
  await publisher().openTrade();
  assert.equal(publisher().trade, null);
  assert.match(publisher().message, /重新读取/);
  f.seed(facts, trade.id, current);
  await publisher().openTrade();
  assert.equal(publisher().trade.id, trade.id);
  assert.equal(calls.filter(op => op === 'selectApplicant').length, 1);
});

function wechatFixture(t) {
  const setup = lifecycleFixture(t);
  const { f, bundle, notifications, runtime } = setup;
  f.seed(applications, command.payload.applicationId, { ...f.read(applications, command.payload.applicationId), applicantAccountId: 'legacy' });
  let caller = invocation;
  let wx = {};
  let sequence = 0;
  const storage = new Map();
  const sent = [];
  const config = { ...runtime, getWXContext: () => wx, readVerifiedInvocation: context => context.verified,
    publicRepair: { ...runtime.publicRepair, readApplicantContext: async (_tx, accountId) => ({
      accountId, ...(accountId === 'applicant' ? { profileId: 'profile-1', policyId: 'policy-1' } : {}),
    }) } };
  const gateway = bundle.bindLocalRuntime(f.database, notifications, config);
  const platform = {
    getAccountInfoSync: () => ({ miniProgram: { appId } }),
    async getRandomValues({ length }) { return { randomValues: new Uint8Array(length).fill(++sequence).buffer }; },
    getStorageInfoSync: () => ({ keys: Array.from(storage.keys()) }),
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    cloud: {
      init: ({ env }) => assert.equal(env, environmentId),
      async callFunction({ name, data, config }) {
        assert.equal(name, 'local-repair');
        assert.equal(config.env, environmentId);
        sent.push(data);
        wx = { APPID: appId, OPENID: caller.openId, ENV: environmentId, SOURCE: 'wx_client' };
        return { result: await gateway.wechat(data, { verified: caller }) };
      },
    },
  };
  const open = () => loaded.exports.openWechatRepairRuntime(platform, { appId, environmentId, functionName: 'local-repair' });
  const switchTo = openId => { caller = { ...invocation, openId }; };
  return { ...setup, open, switchTo, platform, sent, storage, gateway, setContext: value => { wx = value; } };
}

test('FR00-72 WeChat runtime preserves scoped original keys and recovers publication, application and selection without replay', async t => {
  const { f, open, switchTo, sent, storage, publish, seedTrade, gateway, setContext } = wechatFixture(t);
  const lose = () => f.onCommit(session => { if (session.writes.size) { f.onCommit(undefined); return true; } return false; });
  const publisher = await open();
  lose();
  assert.equal((await publisher.publication.submit(publish.payload.form)).status, 'unknown');
  const original = publisher.publication.readPending().request;
  assert.equal(storage.size, 1);
  switchTo('provider');
  const applicant = await open();
  assert.equal(applicant.publication.readPending().status, 'none');
  assert.equal((await publisher.publication.getResult()).status, 'unknown');
  assert.equal(storage.size, 1);
  switchTo('publisher');
  const restored = await open();
  assert.deepEqual(restored.publication.readPending().request, original);
  assert.equal((await restored.publication.submit(publish.payload.form)).status, 'unknown');
  const published = await restored.publication.getResult();
  assert.equal(published.status, 'succeeded');
  assert.equal(storage.size, 0);
  const { demandId, revisionId, roundId, roundVersion } = published.value;
  switchTo('provider');
  const detail = applicant.detail(demandId);
  const visible = await detail.read('detail');
  assert.equal(visible.owner, false);
  assert.equal(visible.profileId, 'profile-1');
  assert.equal(visible.policyId, 'policy-1');
  assert.equal(await detail.read('candidates'), null);
  const fields = { revisionId, timeVersion: 1, priceVersion: 1, profileId: visible.profileId,
    terms: { note: '上门检查', estimateYuan: '12.30' }, policyId: visible.policyId, acknowledged: true };
  lose();
  assert.equal((await applicant.selection.submitApplication(roundId, roundVersion, fields)).status, 'unknown');
  const pending = applicant.selection.readPending().request;
  switchTo('publisher');
  assert.equal((await open()).selection.readPending().status, 'none');
  assert.equal((await applicant.selection.getResult()).status, 'unknown');
  switchTo('provider');
  const provider = await open();
  assert.deepEqual(provider.selection.readPending().request, pending);
  const applied = await provider.selection.getResult();
  assert.equal(applied.status, 'succeeded');
  assert.equal((await provider.detail(demandId).read('detail')).candidates[0].note, '上门检查');
  switchTo('publisher');
  const ownerDetail = restored.detail(demandId);
  assert.equal((await ownerDetail.read('detail')).owner, true);
  const roster = await ownerDetail.read('candidates');
  const row = roster.candidates[0];
  assert.equal(row.applicationId, applied.value.applicationId);
  lose();
  assert.equal((await restored.selection.selectApplicant(roundId, roundVersion, {
    applicationId: row.applicationId, applicationRevisionId: row.applicationRevisionId, applicationVersion: row.applicationVersion,
    demandVersion: roster.demandVersion, timeVersion: roster.timeVersion, priceVersion: roster.priceVersion, policyId: row.policyId,
  })).status, 'unknown');
  const selected = await (await open()).selection.getResult();
  assert.equal(selected.status, 'succeeded');
  assert.equal(storage.size, 0);
  const tradeId = selected.value.tradeId;
  seedTrade(tradeId, {});
  assert.equal((await restored.selection.getTrade(tradeId)).trade.side, '发布方');
  switchTo('provider');
  const orders = await provider.orders.query('trade', { protocolVersion: 1, requestId: 'orders', objectId: 'me',
    operation: 'list', payload: { kind: '维修', side: '相对方' } });
  assert.equal(orders.value.items[0].tradeId, tradeId);
  const order = provider.orders.detail(orders.value.items[0]);
  assert.equal((await order.client.getTrade(order.initialTradeId)).trade.side, '相对方');
  switchTo('visitor');
  assert.equal(await provider.selection.getTrade(tradeId), null);
  assert.equal(await (await open()).selection.getTrade(tradeId), null);
  assert.deepEqual(sent.filter(event => event.request.operationKey).map(event => event.request.operation), ['publish', 'submit', 'selectApplicant']);
  assert.equal(f.all('sp08_selection_trades').length, 1);
  const providerIdentity = { ...invocation, openId: 'provider' };
  const denied = { transportError: 'ACCESS_DENIED' };
  const before = f.businessState();
  const offset = f.calls.length;
  for (const operation of ['publish', 'submit', 'selectApplicant']) {
    const write = sent.find(event => event.request.operation === operation);
    const lookup = sent.find(event => event.request.operation === 'getResult'
      && event.request.payload.originalOperation === operation);
    assert.ok(write && lookup, operation);
    const caller = operation === 'submit' ? providerIdentity : invocation;
    const other = caller === invocation ? providerIdentity : invocation;
    setContext({ APPID: appId, OPENID: caller.openId, ENV: environmentId, SOURCE: 'wx_client' });
    const { source, ...identityOnly } = caller;
    for (const event of [write, lookup]) {
      for (const verified of [undefined, identityOnly, { ...caller, source: 'internal-job' }, other]) {
        assert.deepEqual(await gateway.wechat(event, { verified }), denied, event.request.operation);
      }
    }
  }
  assert.equal(f.calls.length, offset);
  assert.deepEqual(f.businessState(), before);
  assert.ok(sent.every(event => !Object.hasOwn(event, 'openId') && !Object.hasOwn(event, 'source')));
});

test('FR00-72 WeChat runtime retains a pending command while offline, on failed recovery and across a binding change', async t => {
  const { f, open, platform, sent, storage, publish } = wechatFixture(t);
  const session = await open();
  const send = platform.cloud.callFunction;
  platform.cloud.callFunction = async options => {
    const response = await send(options);
    if (options.data.request.operation === 'publish') throw Error('reply lost');
    return response;
  };
  assert.equal((await session.publication.submit(publish.payload.form)).status, 'unknown');
  const original = session.publication.readPending().request;
  const saved = [...storage.values()][0];
  assert.deepEqual(saved.request, original);
  platform.cloud.callFunction = async () => { throw Error('offline'); };
  assert.equal((await session.publication.getResult()).status, 'unknown');
  assert.deepEqual(session.publication.readPending().request, original);
  await assert.rejects(open(), /offline/);
  platform.cloud.callFunction = send;
  const binding = f.read(tables.bindings, bindingId('publisher'));
  f.seed(tables.bindings, binding._id, { ...binding, accountId: 'other' });
  assert.equal((await open()).publication.readPending().status, 'none');
  assert.equal((await session.publication.getResult()).status, 'unknown');
  assert.equal(storage.size, 1);
  f.seed(tables.bindings, binding._id, binding);
  const restored = await open();
  const clear = platform.removeStorageSync;
  platform.removeStorageSync = () => { throw Error('storage unavailable'); };
  assert.equal((await restored.publication.getResult()).status, 'storage-unavailable');
  assert.deepEqual(restored.publication.readPending().request, original);
  platform.removeStorageSync = clear;
  const recovered = await restored.publication.getResult();
  assert.equal(recovered.status, 'succeeded');
  assert.equal(recovered.requestId, original.requestId);
  assert.equal(storage.size, 0);
  assert.equal(sent.filter(event => event.request.operation === 'publish').length, 1);
  assert.ok(sent.filter(event => event.request.operation === 'getResult').every(event =>
    event.request.payload.originalOperationKey === original.operationKey && event.request.requestId !== original.requestId));
});

test('FR00-72 WeChat runtime recovers update, policy acknowledgement and withdrawal after account switching', async t => {
  const { f, open, switchTo, sent, storage, publish } = wechatFixture(t);
  const publisher = await open();
  const published = await publisher.publication.submit(publish.payload.form);
  assert.equal(published.status, 'succeeded');
  const { demandId, roundId, roundVersion, revisionId } = published.value;
  switchTo('provider');
  const provider = await open();
  const terms = { revisionId, timeVersion: 1, priceVersion: 1, terms: { note: '首次申请' } };
  const applied = await provider.selection.submitApplication(roundId, roundVersion, { ...terms, profileId: 'profile-1' });
  assert.equal(applied.status, 'succeeded');
  const { applicationId, rankAt } = applied.value;
  const recover = async (operation, submit) => {
    const offset = sent.length;
    f.onCommit(session => {
      if (!session.writes.size) return false;
      f.onCommit(undefined);
      return true;
    });
    const result = await submit();
    assert.equal(result.status, 'unknown', operation);
    const pending = provider.selection.readPending();
    assert.equal(pending.status, 'pending');
    assert.equal(pending.request.operation, operation);
    assert.equal(storage.size, 1);
    const before = f.businessState();
    const start = f.calls.length;
    switchTo('publisher');
    assert.equal((await open()).selection.readPending().status, 'none');
    assert.equal((await provider.selection.getResult()).status, 'unknown');
    assert.deepEqual(provider.selection.readPending(), pending);
    switchTo('provider');
    const reopened = (await open()).selection;
    assert.deepEqual(reopened.readPending(), pending);
    assert.deepEqual(await submit(), result);
    const recovered = await reopened.getResult();
    assert.equal(recovered.status, 'succeeded', operation);
    assert.equal(recovered.requestId, pending.request.requestId);
    assert.equal(storage.size, 0);
    assert.deepEqual(f.businessState(), before);
    assert.equal(f.calls.slice(start).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
    const events = sent.slice(offset);
    assert.deepEqual(events.filter(event => event.request.operationKey).map(event => event.request), [pending.request]);
    const queries = events.filter(event => event.request.operation === 'getResult');
    assert.equal(queries.length, 2);
    for (const { request } of queries) {
      assert.equal(request.objectId, applicationId);
      assert.deepEqual(request.payload, { module: 'application', originalOperation: operation,
        originalOperationKey: pending.request.operationKey });
    }
    return recovered.value;
  };
  f.setClock(rankAt + 500);
  const edited = await recover('update', () => provider.selection.updateApplication(applicationId, 1,
    { ...terms, terms: { note: '修改后的说明' } }));
  assert.equal(edited.version, 2);
  assert.equal(edited.rankAt, rankAt);
  const confirmed = await recover('ackPolicy', () => provider.selection.ackPolicy(
    applicationId, edited.version, edited.applicationRevisionId, 'policy-1'));
  assert.equal(confirmed.version, 3);
  const current = (await provider.detail(demandId).read('detail')).candidates[0];
  assert.equal(current.note, '修改后的说明');
  assert.equal(current.policyId, 'policy-1');
  assert.equal(current.rankAt, rankAt);
  const withdrawn = await recover('withdraw', () => provider.selection.withdraw(applicationId, confirmed.version, roundId));
  assert.deepEqual(withdrawn, { state: 'withdrawn', version: 4 });
  assert.deepEqual((await provider.detail(demandId).read('detail')).candidates, []);
});

test('FR00-72 WeChat runtime rejects stale source, wrong app, cross-account writes and damaged storage before dispatch', async t => {
  const { f, open, switchTo, platform, publish, storage, sent, gateway, setContext } = wechatFixture(t);
  const publisher = await open();
  const session = sent[0];
  const wx = { APPID: appId, OPENID: 'publisher', ENV: environmentId, SOURCE: 'wx_client' };
  const denied = { transportError: 'ACCESS_DENIED' };
  for (const patch of [{ APPID: 'wrong' }, { OPENID: 'visitor' }, { ENV: 'wrong' }, { SOURCE: 'other' }, { SOURCE: undefined }]) {
    setContext({ ...wx, ...patch });
    assert.deepEqual(await gateway.wechat(session, { verified: invocation }), denied);
  }
  setContext(wx);
  assert.deepEqual(await gateway.wechat(session, { verified: { ...invocation, source: 'internal-job' } }), denied);
  assert.deepEqual(await gateway.wechat({ ...session, openId: 'publisher' }, { verified: invocation }), denied);
  assert.deepEqual(await gateway.wechat(session, {}), denied);
  assert.deepEqual(await gateway.wechat({ ...session, module: 'job' }, { verified: invocation }), denied);
  assert.deepEqual(await gateway.wechat({ ...session, request: { ...session.request, payload: { accountId: owner } } }, { verified: invocation }), denied);
  const initial = f.businessState();
  switchTo('provider');
  assert.equal((await publisher.publication.submit(publish.payload.form)).status, 'rejected');
  assert.deepEqual(f.businessState(), initial);
  switchTo('publisher');
  platform.setStorageSync = () => { throw Error('storage quota'); };
  const count = sent.length;
  assert.equal((await publisher.publication.submit(publish.payload.form)).status, 'storage-unavailable');
  assert.equal(sent.length, count);
  platform.setStorageSync = (key, value) => storage.set(key, { ...value, scope: 'wrong' });
  assert.equal((await publisher.publication.submit(publish.payload.form)).status, 'storage-unavailable');
  assert.equal(publisher.publication.readPending().status, 'storage-unavailable');
  assert.equal(sent.length, count);
  assert.equal(storage.size, 1);
  platform.getAccountInfoSync = () => ({ miniProgram: { appId: 'other' } });
  await assert.rejects(open(), /INVALID_CONFIGURATION/);
  assert.equal(sent.length, count);
});

test('FR00-72 application.mine list keeps the tab and scroll on return and opens the current trade only once', async t => {
  const { f, bundle, runtime, notifications, journey, applicant, trades, seedTrade, publish, post } = lifecycleFixture(t);
  f.seed(applications, command.payload.applicationId, { ...f.read(applications, command.payload.applicationId), applicantAccountId: 'legacy' });
  const current = await journey('mine-active');
  const ended = await journey('mine-ended');
  seedTrade(ended.tradeId, { state: 'ended', version: 2, endedAt: f.read(trades, ended.tradeId).confirmedAt });
  const published = (await post('demand/publish', { ...publish, requestId: 'mine-apply', operationKey: 'mine-apply' })).value;
  const first = (await post('application/submit', { protocolVersion: 1, requestId: 'apply', operationKey: 'apply', operation: 'submit',
    objectId: published.roundId, expectedVersion: published.roundVersion, payload: { revisionId: published.revisionId,
      timeVersion: 1, priceVersion: 1, profileId: 'profile-1', terms: { note: '上门检查' } } }, applicant)).value;
  const gateway = bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 1 }, runtime);
  let sequence = 0;
  const operations = [];
  const query = (module, request) => {
    operations.push(request.operation);
    return gateway.cloud({ module, request }, applicant);
  };
  const createRequestId = () => 'mine-' + ++sequence;
  const ports = { query, createRequestId, detail: entry => ({
    read: action => gateway.readLocalDetail(entry.demandId, action, applicant, 'profile-1', 'policy-1'),
    client: loaded.exports.createRepairSelectionClient({ createRequestId, storage: { read: () => null },
      transport: { getTrade: request => query('trade', request) } }),
  }) };
  const states = [];
  const screen = () => {
    let index = 0;
    return loaded.exports.useRepairOrders(initial => {
      const key = index++;
      if (!(key in states)) states[key] = typeof initial === 'function' ? initial() : initial;
      return [states[key], value => { states[key] = typeof value === 'function' ? value(states[key]) : value; }];
    }, ports);
  };
  await screen().load();
  assert.deepEqual(operations, ['mine', 'list']);
  while (screen().more) await screen().load(true);
  assert.deepEqual(screen().rows.map(row => row.id), [first.applicationId]);
  screen().open(screen().rows[0].entry);
  assert.equal((await screen().selected.read('detail')).candidates[0].applicationId, first.applicationId);
  screen().close(false);
  screen().switchTab('trades');
  while (screen().more) await screen().load(true);
  assert.deepEqual(screen().rows.map(row => row.id), [current.tradeId]);
  screen().trackScroll(180);
  screen().open(screen().rows[0].entry);
  const detail = screen().selected;
  assert.equal(detail.initialTradeId, current.tradeId);
  assert.equal((await detail.client.getTrade(detail.initialTradeId)).trade.side, '相对方');
  screen().trackScroll(0);
  screen().close(false);
  assert.equal(screen().tab, 'trades');
  assert.equal(screen().scrollTop, 180);
  screen().switchTab('history');
  assert.equal(screen().scrollTop, 0);
  assert.deepEqual(screen().rows.map(row => row.id), [ended.tradeId]);
  assert.equal(operations.filter(op => op === 'get').length, 1);
  assert.ok(operations.every(op => ['get', 'mine', 'list'].includes(op)));
  await screen().load();
  const previous = ports.query;
  ports.query = async (module, request) => module === 'trade' ? { status: 'unknown', requestId: request.requestId } : previous(module, request);
  await screen().load(true);
  assert.equal(screen().ready, false);
  assert.deepEqual(screen().rows, []);
  assert.match(screen().message, /重新加载/);
});

test('FR00-72 application.mine and trade.list page by verified owner and role, reject swapped cursors and retain history', async t => {
  const { f, bundle, runtime, notifications, journey, gateway, applicant, seedTrade, trades, post, cloud } = lifecycleFixture(t);
  f.seed(applications, command.payload.applicationId, { ...f.read(applications, command.payload.applicationId), applicantAccountId: 'legacy' });
  const first = await journey('order-a');
  const second = await journey('order-b');
  const third = await journey('order-c');
  for (const [tradeId, state] of [[first.tradeId, 'cancelled'], [second.tradeId, 'ended']]) {
    seedTrade(tradeId, { state, version: 2, endedAt: f.read(trades, tradeId).confirmedAt });
  }
  const paging = bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 1 }, runtime);
  const query = (operation, payload = {}) => ({ protocolVersion: 1, requestId: 'orders', operation, objectId: 'me', payload });
  const list = (payload, caller = applicant) => paging.cloud({ module: 'trade', request: query('list', payload) }, caller);
  const mine = (payload, caller = applicant) => paging.cloud({ module: 'application', request: query('mine', payload) }, caller);
  const initial = f.calls.length;
  const page = await list({ side: '相对方' });
  assert.equal(page.status, 'succeeded');
  assert.equal(page.value.items.length, 1);
  const cursor = page.value.nextCursor;
  assert.ok(cursor);
  const secondPage = await list({ side: '相对方', cursor });
  const last = await list({ side: '相对方', cursor: secondPage.value.nextCursor });
  assert.equal(last.value.nextCursor, undefined);
  const items = [page, secondPage, last].flatMap(result => result.value.items);
  assert.deepEqual(new Set(items.map(item => item.tradeId)), new Set([first.tradeId, second.tradeId, third.tradeId]));
  assert.deepEqual(new Set(items.map(item => item.state)), new Set(['active', 'cancelled', 'ended']));
  assert.ok(items.every(item => item.side === '相对方'));
  assert.doesNotMatch(JSON.stringify(items), /accountId|serviceAddress|phone|proof|contact|合成详址/i);
  assert.equal((await list({ side: '发布方' }, invocation)).value.items[0].side, '发布方');
  assert.deepEqual((await list({ side: '发布方' })).value.items, []);
  assert.deepEqual((await list({}, { ...invocation, openId: 'visitor' })).value.items, []);
  assert.deepEqual((await mine({}, invocation)).value.items, []);
  assert.equal((await list({ state: 'ended' })).value.items[0].tradeId, second.tradeId);
  const applicationsPage = await mine();
  assert.equal(applicationsPage.value.items[0].state, '已选中');
  assert.ok(applicationsPage.value.nextCursor);
  assert.equal((await mine({ cursor: applicationsPage.value.nextCursor })).value.items.length, 1);
  for (const result of [await mine({ cursor }), await list({ side: '相对方', cursor }, invocation),
    await list({ side: '发布方', cursor }), await list({ side: '相对方', state: 'active', cursor }), await list({ side: '相对方', cursor: cursor + 'x' })]) {
    assert.equal(result.error.code, 'CURSOR_INVALID');
  }
  for (const payload of [{ accountId: 'applicant' }, { kind: '闲置' }, { side: 'fake' }, { state: 'wrong' }]) {
    assert.equal((await list(payload)).status, 'rejected');
  }
  const reply = await gateway.http('POST', '/api/v1/application/mine', JSON.stringify(query('mine')), applicant);
  assert.equal(reply.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(reply.body).value.items.length, 3);
  assert.equal((await post('trade/list', { ...query('list'), objectId: owner })).status, 'rejected');
  assert.equal((await cloud('application', { ...query('mine'), operationKey: 'fake' }, applicant)).status, 'rejected');
  assert.equal(f.calls.slice(initial).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  const trade = f.read(trades, third.tradeId);
  f.seed(trades, third.tradeId, { ...trade, applicationRevisionId: 'other' });
  assert.equal((await cloud('trade', query('list'), applicant)).status, 'unknown');
});

test('FR00-72 application.mine distinguishes active, withdrawn, invalidated and losing applications from selected trades', async t => {
  const { f, post, publish, applicant, profiles, policies, now, contactVersions } = lifecycleFixture(t);
  f.seed(applications, command.payload.applicationId, { ...f.read(applications, command.payload.applicationId), applicantAccountId: 'legacy' });
  const other = { ...invocation, openId: 'visitor' };
  f.seed(tables.controls, 'other', { accountId: 'other', revision: 0 });
  f.qualify('other');
  f.seed(contactVersions, 'other', { accountId: 'other', contactVersion: 8, active: true, phoneVerification: 'verified' });
  f.seed(profiles, 'other-profile', { accountId: 'other', kind: 'repair', active: true });
  f.seed(policies, 'other:policy-1', { ...f.read(policies, 'applicant:policy-1'), accountId: 'other' });
  const make = async name => {
    const published = (await post('demand/publish', { ...publish, requestId: name, operationKey: name,
      payload: { form: publish.payload.form } })).value;
    const apply = { protocolVersion: 1, requestId: 'apply-' + name, operationKey: 'apply-' + name,
      operation: 'submit', objectId: published.roundId, expectedVersion: published.roundVersion,
      payload: { revisionId: published.revisionId, timeVersion: 1, priceVersion: 1, profileId: 'profile-1',
        policyId: 'policy-1', acknowledged: true, terms: { note: '本人的说明', estimateYuan: '12.30' } } };
    const own = (await post('application/submit', apply, applicant)).value;
    return { published, apply, own };
  };
  const active = await make('active');
  const withdrawn = await make('withdrawn');
  const lost = await make('lost');
  const read = async (caller = applicant, payload = {}) => (await post('application/mine',
    { protocolVersion: 1, requestId: 'mine', objectId: 'me', operation: 'mine', payload }, caller)).value.items;
  assert.equal((await post('application/withdraw', { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw',
    objectId: withdrawn.own.applicationId, expectedVersion: 1, operation: 'withdraw', payload: { roundId: withdrawn.published.roundId } }, applicant)).status, 'succeeded');
  const competitor = (await post('application/submit', { ...lost.apply, requestId: 'competitor', operationKey: 'competitor',
    payload: { ...lost.apply.payload, profileId: 'other-profile', terms: { note: '对方说明' } } }, other)).value;
  assert.ok(competitor);
  assert.equal((await post('trade/selectApplicant', { protocolVersion: 1, requestId: 'selected', operationKey: 'selected',
    objectId: lost.published.roundId, expectedVersion: lost.published.roundVersion, operation: 'selectApplicant',
    payload: { applicationId: competitor.applicationId, applicationVersion: competitor.version,
      applicationRevisionId: competitor.applicationRevisionId, demandVersion: 1, timeVersion: 1, priceVersion: 1, policyId: 'policy-1' } })).status, 'succeeded');
  const results = await read();
  const states = Object.fromEntries(results.map(item => [item.applicationId, item.state]));
  assert.equal(states[active.own.applicationId], '申请中');
  assert.equal(states[withdrawn.own.applicationId], '已撤回');
  assert.equal(states[lost.own.applicationId], '未选中');
  assert.equal(f.read(applications, lost.own.applicationId).status, 'active');
  assert.ok(results.every(item => item.note === '本人的说明' && item.estimateFen === 1230));
  assert.equal((await read(other))[0].state, '已选中');
  assert.equal((await read(applicant, { state: '未选中' })).length, 1);
  assert.deepEqual((await post('trade/list', { protocolVersion: 1, requestId: 'list', objectId: 'me', operation: 'list', payload: {} }, applicant)).value.items, []);
  f.setClock(now() + 7 * 86400000);
  assert.equal((await read(applicant, { state: '已失效' }))[0].applicationId, active.own.applicationId);
});

test('FR00-72 trade.get serves the two parties only, rechecks the selected trade and never writes or discloses contact fields', async t => {
  const { f, gateway, post, cloud, journey, applicant, trades, facts, termsCollection, snapshot } = lifecycleFixture(t);
  const { tradeId, termsId, dueAt, roundId } = await journey('trade-view');
  const request = { protocolVersion: 1, requestId: 'trade-read', operation: 'get', objectId: tradeId, payload: {} };
  const initial = snapshot();
  const offset = f.calls.length;
  const response = await gateway.http('POST', '/api/v1/trade/get', JSON.stringify(request), invocation);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  const publisher = JSON.parse(response.body);
  assert.equal(publisher.status, 'succeeded');
  const { value } = publisher;
  assert.deepEqual(value.trade, { tradeId, termsId, dueAt, roundId, state: 'active', version: 1, kind: '维修', side: '发布方' });
  assert.equal(value.terms.content, '请帮忙处理');
  assert.equal(value.feeState, '待定');
  assert.deepEqual(value.changes, []);
  assert.deepEqual(value.objections, []);
  assert.deepEqual(value.actions, ['trade.get']);
  const receiver = await cloud('trade', request, applicant);
  assert.deepEqual(receiver.value, { ...value, trade: { ...value.trade, side: '相对方' } });
  assert.doesNotMatch(JSON.stringify(receiver), /合成详址|00000000001|synthetic-wechat|accountId|phone|serviceAddress|proofIds/i);
  assert.deepEqual(snapshot(), initial);
  assert.equal(f.calls.slice(offset).some(call => /database\.(modify|insert|delete)Document/.test(call.action)), false);
  for (const caller of [{ ...invocation, openId: 'unknown' }, { ...invocation, appId: 'other' }]) {
    assert.equal((await cloud('trade', request, caller)).status, 'rejected');
  }
  for (const extra of [{ expectedVersion: 1 }, { operationKey: 'x' }, { payload: { viewerId: owner } }, { objectId: roundId }]) {
    assert.equal((await post('trade/get', { ...request, ...extra })).status, 'rejected');
  }
  const current = f.read(facts, tradeId);
  for (const patch of [{ complete: false }, { pendingChangeId: undefined }, { tradeVersion: 2 }, { termsId: 'wrong' },
    { protected: true }, { feeState: 'pending' }, { openObjectionId: 'stale' }]) {
    f.seed(facts, tradeId, { ...current, ...patch });
    assert.equal((await post('trade/get', request)).error.code, 'TRADE_NOT_VISIBLE');
  }
  f.seed(facts, tradeId, current);
  const terms = f.read(termsCollection, termsId);
  f.seed(termsCollection, termsId, { ...terms, serviceAddress: 'private' });
  assert.equal((await post('trade/get', request)).status, 'rejected');
  f.seed(termsCollection, termsId, terms);
  const trade = f.read(trades, tradeId);
  f.seed(trades, tradeId, { ...trade, applicationRevisionId: 'wrong' });
  assert.equal((await post('trade/get', request)).status, 'rejected');
  for (const state of ['ended', 'cancelled']) {
    f.seed(trades, tradeId, { ...trade, version: 2, state, endedAt: trade.confirmedAt });
    f.seed(facts, tradeId, { ...current, tradeVersion: 2 });
    const result = await post('trade/get', request, applicant);
    assert.equal(result.value.trade.state, state);
    assert.equal(result.value.trade.endedAt, trade.confirmedAt);
  }
});

test('FR00-72 trade.get checks current change, objection and protection records and rejects cross-trade links', async t => {
  const { f, post, journey, applicant, trades, facts, changes, objections, protections, now, pending, seedTrade } = lifecycleFixture(t);
  const { tradeId, termsId, dueAt } = await journey('trade-links');
  const read = () => post('trade/get', { protocolVersion: 1, requestId: 'read', operation: 'get', objectId: tradeId, payload: {} }, applicant);
  const extension = pending(tradeId, 'extension');
  const change = { ...f.read(changes, extension), dueAt: dueAt + 1000, privateNote: 'secret' };
  f.seed(changes, extension, change);
  const protection = { tradeId, termsId, incidentId: 'incident', version: 1, state: '恢复保护', checkedAt: now(), protectUntil: dueAt + 500 };
  f.seed(protections, 'protection', protection);
  const objection = { tradeId, version: 1, kind: 'delivery', state: 'active', receivedAt: now(), lastNoteSeq: 0,
    effectiveDeadline: dueAt, openedBy: owner, neededFields: ['phone'], viewerId: 'applicant' };
  f.seed(objections, 'objection', objection);
  seedTrade(tradeId, { openObjectionId: 'objection', activeProtectionIds: ['protection'] });
  f.seed(facts, tradeId, { ...f.read(facts, tradeId), protected: true, effectiveDeadline: protection.protectUntil });
  const { value } = await read();
  assert.equal(value.protectionUntil, protection.protectUntil);
  assert.deepEqual(value.changes, [{ changeId: extension, kind: 'extension', dueAt: change.dueAt, version: 1,
    baseTermsId: termsId, decisionAllowed: false, state: 'pending' }]);
  assert.deepEqual(value.objections, [{ objectionId: 'objection', kind: 'delivery', receivedAt: now(), version: 1, state: 'active', lastNoteSeq: 0 }]);
  assert.doesNotMatch(JSON.stringify(value), /secret|neededFields|viewerId|openedBy|incidentId/);
  f.seed(protections, 'protection', { ...protection, state: '阻断中', protectUntil: undefined });
  f.seed(facts, tradeId, { ...f.read(facts, tradeId), effectiveDeadline: dueAt });
  const blocked = (await read()).value;
  assert.equal(blocked.trade.state, '故障暂停');
  assert.equal(blocked.protectionUntil, undefined);
  f.seed(protections, 'protection', protection);
  f.seed(facts, tradeId, { ...f.read(facts, tradeId), effectiveDeadline: protection.protectUntil });
  for (const [table, key, data] of [[changes, extension, change], [objections, 'objection', objection], [protections, 'protection', protection]]) {
    f.seed(table, key, { ...data, tradeId: 'other' });
    assert.equal((await read()).status, 'rejected');
    f.seed(table, key, data);
  }
  f.seed(trades, tradeId, { ...f.read(trades, tradeId), activeProtectionIds: ['missing'] });
  assert.equal((await read()).status, 'rejected');
});

test('FR00-75 internal expiry waits for the effective deadline, then revokes grants and delivers once', async t => {
  const { f, gateway, journey, pending, trades, changes, facts, termsCollection, seedTrade, snapshot, terminal, assertRollback,
    applicant, list, deliver, measure, observed, cloud } = lifecycleFixture(t);
  const { tradeId, dueAt, termsId } = await journey('expire-75');
  const cancel = pending(tradeId, 'cancel');
  const extension = pending(tradeId, 'extension');
  seedTrade(tradeId, { pendingFeeId: 'fee-75', feeObjectionId: 'fee-objection-75' });
  const job = { source: 'internal-job', environmentId, tradeId, scope: 'job.expireTrade', requestId: 'expire-75' };
  const expire = () => gateway.expireTrade(tradeId, job);
  const start = f.calls.length;
  for (const change of [{ source: undefined }, { source: 'client' }, { environmentId: 'other' },
    { scope: 'wrong' }, { tradeId: 'other' }, { requestId: undefined }]) {
    assert.equal((await gateway.expireTrade(tradeId, { ...job, ...change })).status, 'rejected');
  }
  assert.deepEqual(await cloud('job', { operation: 'expireTrade', objectId: tradeId }), { transportError: 'ACCESS_DENIED' });
  assert.equal(f.calls.length, start);
  const factsRow = { ...f.read(facts, tradeId), feeState: 'pending' };
  f.seed(facts, tradeId, factsRow);
  f.setClock(dueAt);
  await assertRollback(expire);
  f.setClock(dueAt + 1);
  for (const change of [{ complete: false }, { protected: true }, { effectiveDeadline: dueAt + 1 },
    { effectiveDeadline: dueAt - 1 }, { openObjectionId: 'other' }, { tradeVersion: 9 }, { feeState: undefined }]) {
    f.seed(facts, tradeId, { ...factsRow, ...change });
    await assertRollback(expire);
  }
  seedTrade(tradeId, { openObjectionId: 'delivery-75' });
  f.seed(facts, tradeId, { ...f.read(facts, tradeId), feeState: 'pending' });
  await assertRollback(expire);
  seedTrade(tradeId, { openObjectionId: undefined });
  f.seed(facts, tradeId, factsRow);
  const terms = f.read(termsCollection, termsId);
  f.seed(termsCollection, termsId, { ...terms, initialSourceId: undefined });
  await assertRollback(expire);
  f.seed(termsCollection, termsId, terms);
  for (const name of [changes, trades, grants, outbox]) {
    if (name === outbox) f.failInsert(name);
    else f.failUpdate(name, 0);
    await assertRollback(expire);
    f.failUpdate(undefined);
    f.failInsert(undefined);
  }
  const result = await measure('expire', expire);
  assert.deepEqual(result, { state: 'ended', endedAt: dueAt + 1, blocked: false });
  await terminal(tradeId, 'ended');
  assert.equal(f.read(trades, tradeId).pendingFeeId, 'fee-75');
  assert.equal(f.read(changes, cancel).state, 'closed');
  assert.equal(f.read(changes, extension).state, 'closed');
  const after = snapshot();
  assert.deepEqual(await measure('repeat', expire), result);
  assert.deepEqual(snapshot(), after);
  const events = f.all(outbox).filter(event => event.result === 'trade-ended');
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(await measure('delivery', () => deliver(event._id)), 'delivered');
    assert.equal(await measure('redelivery', () => deliver(event._id)), 'replayed');
  }
  for (const caller of [invocation, applicant]) {
    const inbox = await measure('list', () => list(caller));
    assert.deepEqual(inbox.value.items.map(row => row.template), ['trade-ended']);
  }
  assert.deepEqual((await list({ ...invocation, openId: 'visitor' })).value.items, []);
  assertLifecycleTrace(observed, { expire: ['正常结束，含待定取消和延期', 30], repeat: ['重复到期扫描', 3],
    delivery: ['结束通知投递', 6], redelivery: ['结束通知重复投递', 5], list: ['本人列表，单条通知', 7] });
});

test('FR00-76 cancels with the current pending fee version, preserving it only by mutual confirmation', async t => {
  const { f, journey, pending, seedTrade, facts, fees, changes, trades, post, applicant, query,
    terminal, assertRollback, snapshot, collections, deliver, list, measure, observed, bundle, notifications, runtime,
    objections, gateway } = lifecycleFixture(t);
  for (const scenario of [
    { key: 'keep', author: true, reviewer: true, incurrence: 'all-incurred' },
    { key: 'mixed', author: true, reviewer: true, incurrence: 'not-all-incurred' },
    { key: 'disagree', author: true, reviewer: false, incurrence: 'all-incurred' },
    { key: 'missing-opinion', reviewer: true, incurrence: 'all-incurred' },
    { key: 'missing-reply-opinion', author: true, incurrence: 'all-incurred' },
    { key: 'unconfirmed', author: true, reviewer: true, incurrence: 'unconfirmed' },
  ]) {
    const { tradeId } = await journey(scenario.key);
    const changeId = pending(tradeId, 'cancel');
    const feeId = 'fee-' + scenario.key;
    const author = f.read(changes, changeId);
    const proposal = { ...author, feeVersionId: feeId, expectedFeeVersion: 3, keepIncurredFee: scenario.author };
    f.seed(changes, changeId, proposal);
    const objectionId = 'fee-objection-' + scenario.key;
    const objection = { _id: objectionId, tradeId, kind: 'fee', state: 'active', feeVersionId: feeId + '-effective', version: 2 };
    f.seed(objections, objectionId, objection);
    seedTrade(tradeId, { pendingFeeId: feeId, feeObjectionId: objectionId });
    f.seed(facts, tradeId, { ...f.read(facts, tradeId), feeState: 'pending' });
    const fee = { _id: feeId, version: 3, tradeId, stageTradeId: tradeId, state: 'pending', incurrence: scenario.incurrence,
      stageId: 'service', approverId: 'applicant', serviceFen: 520, expenseFen: 100 };
    f.seed(fees, feeId, fee);
    const currentFee = { _id: feeId + '-effective', version: 2, tradeId, state: 'effective', serviceFen: 100 };
    f.seed(fees, currentFee._id, currentFee);
    // PRD 06.04 eligibility oracle for the synthetic rows. There is no fee.decide handler in this candidate.
    const eligibleForFeeDecision = (targetId, expectedVersion, actor) => {
      const trade = f.read(trades, tradeId);
      const feeVersion = f.read(fees, targetId);
      return trade.pendingFeeId === targetId && feeVersion?.tradeId === tradeId && feeVersion.state === 'pending'
        && feeVersion.version === expectedVersion && feeVersion.approverId === actor;
    };
    assert.equal(eligibleForFeeDecision(feeId, 3, 'applicant'), true);
    assert.equal(eligibleForFeeDecision(feeId, 3, owner), false);
    const command = { protocolVersion: 1, requestId: scenario.key, operationKey: scenario.key, objectId: changeId,
      operation: 'decideChange', expectedVersion: 1, payload: { decision: '同意', keepIncurredFee: scenario.reviewer } };
    const cancel = () => post('trade/decideChange', command, applicant);
    if (scenario.key === 'mixed') {
      const lifecycle = { ...runtime.publicRepair.lifecycle, cancellationFee: undefined };
      const alternative = { ...runtime, publicRepair: { ...runtime.publicRepair, lifecycle } };
      const unavailable = bundle.bindLocalRuntime(f.database, notifications, alternative);
      await assertRollback(() => unavailable.cloud({ module: 'trade', request: command }, applicant));
      assert.throws(() => bundle.bindLocalRuntime(f.database, notifications, { ...alternative, publicRepair: {
        ...alternative.publicRepair, lifecycle: { ...lifecycle, cancellationFee: { read: async () => null } },
      } }), /REPAIR_LIFECYCLE_INVALID_CONFIGURATION/);
      for (const edit of [{ version: 4 }, { tradeId: 'other-trade' }, { stageTradeId: 'other-trade' },
        { state: 'effective' }, { incurrence: undefined }]) {
        f.seed(fees, feeId, { ...fee, ...edit });
        await assertRollback(cancel);
      }
      f.seed(fees, feeId, fee);
      for (const edit of [{ feeVersionId: 'other-fee' }, { expectedFeeVersion: undefined }]) {
        f.seed(changes, changeId, { ...proposal, ...edit });
        await assertRollback(cancel);
      }
      f.seed(changes, changeId, proposal);
      f.failUpdate(fees, 0);
      await assertRollback(cancel);
      f.failUpdate(undefined);
      f.setReadOverride((name, id, stored) => name === fees && id === feeId && stored?.state === 'closed' ? { ...stored, version: 3 } : stored);
      await assertRollback(cancel);
      f.setReadOverride(undefined);
      for (const name of [outbox, collections.idempotency]) {
        f.failInsert(name);
        await assertRollback(cancel);
        f.failInsert(undefined);
      }
      f.onCommit(() => { f.onCommit(undefined); return true; });
    }
    const result = await measure(scenario.key, cancel);
    assert.equal(result.status, scenario.key === 'mixed' ? 'unknown' : 'succeeded');
    const original = await measure('lookup', () => query('trade', command, applicant));
    assert.equal(original.value.original.value.state, 'approved');
    const confirmed = snapshot();
    assert.deepEqual(await cancel(), original.value.original);
    assert.deepEqual(snapshot(), confirmed);
    await terminal(tradeId, 'cancelled');
    const keep = scenario.key === 'keep';
    const stored = f.read(fees, feeId);
    assert.equal(f.read(trades, tradeId).pendingFeeId, keep ? feeId : null);
    assert.equal(f.read(trades, tradeId).feeObjectionId, objectionId);
    assert.deepEqual(f.read(objections, objectionId), objection);
    assert.deepEqual(f.read(fees, currentFee._id), currentFee);
    assert.deepEqual(stored, keep ? fee : { ...fee, state: 'closed', version: 4, closedAt: f.read(trades, tradeId).endedAt,
      closeReason: 'trade-cancelled', closedByChangeId: changeId });
    assert.equal(eligibleForFeeDecision(feeId, 3, 'applicant'), keep);
    assert.equal(eligibleForFeeDecision(feeId, 4, 'applicant'), false);
    assert.equal(eligibleForFeeDecision(currentFee._id, 2, 'applicant'), false);
    if (scenario.key === 'mixed') {
      const before = f.calls.length;
      for (const expectedVersion of [3, 4]) {
        const request = { ...command, operation: 'decide', objectId: feeId, expectedVersion, payload: { decision: '同意' } };
        assert.equal((await gateway.http('POST', '/api/v1/fee/decide', JSON.stringify(request), applicant)).statusCode, 404);
        assert.deepEqual(await gateway.cloud({ module: 'fee', request }, applicant), { transportError: 'ROUTE_NOT_FOUND' });
      }
      assert.equal(f.calls.length, before);
      assert.deepEqual(snapshot(), confirmed);
    }
    const events = f.all(outbox).filter(event => event.tradeId === tradeId && event.result === 'trade-cancelled');
    assert.equal(events.length, 2);
    for (const event of events) {
      assert.equal(await deliver(event._id), 'delivered');
      assert.equal(await deliver(event._id), 'replayed');
    }
  }
  const inbox = await list(applicant);
  assert.equal(inbox.value.items.filter(item => item.template === 'trade-cancelled').length, 6);
  assert.deepEqual(observed, { keep: 33, lookup: 6, mixed: 36, disagree: 36, 'missing-opinion': 36,
    'missing-reply-opinion': 36, unconfirmed: 36 });
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-76-repair-cancellation-fee.md'), 'utf8');
  for (const [label, count] of [['双方同意保留，整份费用已发生', observed.keep],
    ['取消并关闭待定方案', observed.mixed], ['取消原键查回', observed.lookup]]) {
    assert.ok(doc.includes(`| ${label} | ${count} |`), label);
  }
});

test('FR00-78 and FR00-79 share fee decisions, historical permissions and notice delivery in the candidate', async t => {
  const { f, journey, pending, seedTrade, facts, fees, changes, trades, bundle, runtime, notifications, now, applicant,
    collections, output } = lifecycleFixture(t);
  const stages = 'synthetic_fee_stages', settlements = 'synthetic_fee_settlements', decisionFacts = 'synthetic_fee_decision_facts';
  const cursors = new Map();
  const { tradeId, termsId } = await journey('fee78', false);
  const stageId = 'stage78';
  const pendingId = 'pending78';
  const olderId = 'historic78';
  const blockedId = 'closed78';
  const stage = { _id: stageId, tradeId, activeVersionId: olderId };
  f.seed(stages, stageId, stage);
  const plan = { tradeId, stageId, stageTradeId: tradeId, authorId: owner, approverId: 'applicant', name: '服务费用',
    version: 1, willingToAdvance: false, serviceFen: 100, expenseFen: 60,
    items: [{ lineNo: 1, kind: '服务费', name: '工时', amountFen: 100 },
      { lineNo: 2, kind: '实际支出', name: '材料', amountFen: 60, proofIds: ['proof-78', 'denied-proof'] }] };
  f.seed(fees, olderId, { ...plan, revision: 1, state: 'effective' });
  f.seed(fees, blockedId, { ...plan, revision: 2, state: 'closed', version: 2, internalNote: 'internal-78' });
  f.seed(fees, pendingId, { ...plan, revision: 3, state: 'pending', incurrence: 'all-incurred' });
  f.seed(settlements, tradeId, { tradeId, termsId, state: '待确认' });
  const cancelId = pending(tradeId, 'cancel');
  f.seed(changes, cancelId, { ...f.read(changes, cancelId), feeVersionId: pendingId, expectedFeeVersion: 1, keepIncurredFee: true });
  seedTrade(tradeId, { pendingFeeId: pendingId });
  f.seed(facts, tradeId, { ...f.read(facts, tradeId), feeState: 'pending' });
  const fee = {
    readStage: (tx, id) => readCloudBaseTransactionDocument(tx, stages, id),
    readFee: (tx, id) => readCloudBaseTransactionDocument(tx, fees, id),
    readSettlement: (tx, id) => readCloudBaseTransactionDocument(tx, settlements, id),
    readDecisionFacts: (tx, _tradeId, id) => readCloudBaseTransactionDocument(tx, decisionFacts, id),
    async listFeeVersions(tx, id, before) {
      assert.equal(id, stageId);
      const rows = [];
      for (const feeId of [pendingId, blockedId, olderId]) {
        const feeRow = await fee.readFee(tx, feeId);
        if (feeRow.revision < (before ?? Infinity)) rows.push(feeRow);
      }
      return { rows: rows.slice(0, 1), more: rows.length > 1 };
    },
    encodeCursor(account, stage, before) {
      const token = 'cursor-' + cursors.size;
      cursors.set(token, { account, stage, before });
      return token;
    },
    decodeCursor(account, stage, cursor) {
      const value = cursors.get(cursor);
      return value?.account === account && value.stage === stage ? value.before : null;
    },
    async applyDecision(tx, input) {
      const { feeId, feeVersion, tradeId, tradeVersion, stageId } = input;
      const approve = input.decision === '同意';
      const [versionReply, tradeReply] = [await tx.collection(fees).doc(feeId).update({ state: approve ? 'effective' : 'rejected', version: feeVersion + 1 }),
        await tx.collection(trades).doc(tradeId).update({ pendingFeeId: null, version: tradeVersion + 1 })];
      if (versionReply.updated !== 1 || tradeReply.updated !== 1) return 0;
      if (approve) {
        if ((await tx.collection(stages).doc(stageId).update({ activeVersionId: feeId })).updated !== 1) return 0;
        if ((await tx.collection(fees).doc(olderId).update({ state: 'superseded', version: 2 })).updated !== 1) return 0;
        if ((await tx.collection(settlements).doc(tradeId).update({ state: '待定', serviceFen: 100, expenseFen: 60, proofIds: ['internal-proof'] })).updated !== 1) return 0;
      }
      return 1;
    },
  };
  const gateway = bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 10 }, { ...runtime, publicRepair: { ...runtime.publicRepair, fee } });
  const send = (module, request, actor = applicant) => gateway.cloud({ module, request }, actor);
  const view = () => send('trade', { protocolVersion: 1, requestId: 'trade78', objectId: tradeId, operation: 'get', payload: {} });
  const detail = await view();
  assert.equal(detail.value.feeState, '待确认');
  assert.equal(detail.value.changes[0].linkedFeeVersionId, pendingId);
  assert.doesNotMatch(JSON.stringify(detail), /proofIds|denied-proof|internal-proof/);
  const settlement = f.read(settlements, tradeId);
  f.seed(settlements, tradeId, { ...settlement, termsId: 'other' });
  assert.equal((await view()).status, 'rejected');
  f.seed(settlements, tradeId, settlement);
  const lookup = (actor = applicant) => send('operation', { protocolVersion: 1, requestId: 'lookup78', objectId: pendingId,
    operation: 'getResult', payload: { module: 'fee', originalOperation: 'decide', originalOperationKey: 'decide78' } }, actor);
  const history = { protocolVersion: 1, requestId: 'history78', objectId: stageId, operation: 'history', payload: {} };
  const decision = { protocolVersion: 1, requestId: 'decide78', objectId: pendingId, operation: 'decide', operationKey: 'decide78',
    expectedVersion: 1, payload: { decision: '同意' } };
  const cancel = { protocolVersion: 1, requestId: 'cancel78', objectId: cancelId, operation: 'decideChange',
    operationKey: 'cancel78', expectedVersion: 1, payload: { decision: '同意', keepIncurredFee: true } };
  assert.equal((await send('trade', cancel)).status, 'succeeded');
  assert.equal(f.read(trades, tradeId).pendingFeeId, pendingId);
  const before = f.calls.length;
  const first = await send('fee', history);
  const historyCount = f.calls.length - before;
  assert.equal(first.value.items[0].items[1].name, '材料');
  assert.equal(first.value.items[0].items[1].proofIds, undefined);
  assert.equal((await send('fee', history, invocation)).value.items[0].items[1].proofIds, undefined);
  assert.equal((await send('fee', history, { ...invocation, openId: 'visitor' })).error.code, 'STAGE_NOT_VISIBLE');
  const page = { ...history, payload: { cursor: first.value.nextCursor } };
  assert.equal((await send('fee', page, invocation)).error.code, 'INVALID_CURSOR');
  f.seed(stages, 'other-stage', { tradeId });
  assert.equal((await send('fee', { ...page, objectId: 'other-stage' })).error.code, 'INVALID_CURSOR');
  const past = await send('fee', page);
  assert.equal(past.value.items[0].state, '因交易取消关闭');
  assert.doesNotMatch(JSON.stringify(past), /proof-78|denied-proof|internal-78|approverId/);
  assert.equal((await send('fee', history)).value.items[0].items[1].proofIds, undefined);
  for (const [target, version] of [[blockedId, 1], [blockedId, 2], [olderId, 1]]) {
    assert.equal((await send('fee', { ...decision, objectId: target, expectedVersion: version })).error.code, 'FEE_VERSION_STALE');
  }
  assert.equal((await send('fee', decision, invocation)).error.code, 'FEE_NOT_VISIBLE');
  assert.equal((await send('fee', decision)).error.code, 'FEE_FACTS_UNCONFIRMED');
  const evidenceRow = { tradeId, tradeVersion: f.read(trades, tradeId).version, termsId, feeId: pendingId,
    feeVersion: 1, kind: 'independent-ordinary', complete: true, decideAllowed: true };
  f.seed(decisionFacts, pendingId, evidenceRow);
  for (const edit of [{ kind: 'first-supplement' }, { linkedChangeId: 'other' }, { feeVersion: 2 }, { termsId: 'wrong' }]) {
    f.seed(decisionFacts, pendingId, { ...evidenceRow, ...edit });
    assert.equal((await send('fee', decision)).error.code, 'FEE_FACTS_UNCONFIRMED');
  }
  f.seed(decisionFacts, pendingId, evidenceRow);
  const snapshot = () => [f.all(fees), f.all(trades), f.all(stages), f.all(settlements), f.all(collections.idempotency),
    f.all(outbox), f.all(tables.controls)];
  const original = snapshot();
  for (const name of [settlements, stages]) {
    f.failUpdate(name, 0);
    assert.equal((await send('fee', decision)).status, 'unknown');
    assert.deepEqual(snapshot(), original);
    f.failUpdate(undefined);
  }
  for (const name of [outbox, collections.idempotency]) {
    f.failInsert(name);
    assert.equal((await send('fee', decision)).status, 'unknown');
    assert.deepEqual(snapshot(), original);
    f.failInsert(undefined);
  }
  f.failInsert((name, row) => name === outbox && row.result === 'fee-approved' && row.recipientId === owner);
  assert.equal((await send('fee', decision)).status, 'unknown');
  assert.deepEqual(snapshot(), original);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  const offset = f.calls.length;
  const response = await gateway.http('POST', '/api/v1/fee/decide', JSON.stringify(decision), applicant);
  assert.equal(JSON.parse(response.body).status, 'unknown');
  const decideCount = f.calls.length - offset;
  const queryOffset = f.calls.length;
  const recovered = await lookup();
  const lookupCount = f.calls.length - queryOffset;
  assert.deepEqual(recovered.value.original.value, { state: '已生效', version: 2, settlement: { state: '待定', serviceFen: 100, expenseFen: 60 } });
  assert.equal(f.read(trades, tradeId).pendingFeeId, null);
  assert.equal(f.read(stages, stageId).activeVersionId, pendingId);
  f.seed(fees, pendingId, { ...f.read(fees, pendingId), state: 'superseded', version: 3 });
  f.seed(settlements, tradeId, { tradeId, termsId, state: '异议中' });
  assert.deepEqual(await lookup(), recovered);
  assert.deepEqual(await send('fee', decision), recovered.value.original);
  assert.equal((await send('fee', { ...decision, payload: { decision: '拒绝' } })).error.code, 'OPERATION_KEY_CONFLICT');
  assert.equal((await lookup(invocation)).error.code, 'FEE_NOT_VISIBLE');
  assert.equal(f.all(outbox).filter(event => event.result === 'fee-approved').length, 2);
  assert.doesNotMatch(JSON.stringify(f.all(collections.idempotency)), /proof-78|internal-proof|proofIds/);
  const rejectedId = 'reject78';
  f.seed(fees, rejectedId, { ...plan, revision: 4, state: 'pending', expiresAt: now() - 1 });
  f.seed(trades, tradeId, { ...f.read(trades, tradeId), pendingFeeId: rejectedId });
  const reject = { ...decision, objectId: rejectedId, requestId: rejectedId, operationKey: rejectedId,
    payload: { decision: '拒绝', reason: '金额待核对' } };
  f.seed(decisionFacts, rejectedId, { ...evidenceRow, tradeVersion: f.read(trades, tradeId).version, feeId: rejectedId });
  assert.equal((await send('fee', reject)).error.code, 'FEE_VERSION_STALE');
  f.seed(fees, rejectedId, { ...f.read(fees, rejectedId), expiresAt: now() });
  assert.deepEqual((await send('fee', reject)).value, { state: '拒绝', version: 2, settlement: { state: '异议中' } });
  assert.equal(f.read(stages, stageId).activeVersionId, pendingId);
  const { bindLocalRuntime: bindConsumer } = require(join(output, 'fr00Tx02Notice25', 'index.js'));
  const worker = bindConsumer(f.database, { collections, nowMilliseconds: now, readVerifiedInternalInvocation: value => value });
  const dispatch = intentId => ({ source: 'internal-job', environmentId, scope: 'tx02-notice-consume', intentId });
  const deliver = id => worker(id, dispatch(id));
  const intents = f.all(outbox).filter(event => ['fee-approved', 'fee-rejected', 'trade-cancelled'].includes(event.result));
  assert.equal(intents.length, 6);
  for (const result of ['fee-approved', 'fee-rejected', 'trade-cancelled']) {
    assert.deepEqual(intents.filter(row => row.result === result).map(row => row.recipientId).sort(), ['applicant', owner].sort());
  }
  const sample = intents.find(row => row.result === 'fee-approved');
  assert.notEqual(await worker(sample._id, applicant), 'delivered');
  for (const patch of [{ source: undefined }, { intentId: 'other' }, { environmentId: 'other' }]) {
    assert.notEqual(await worker(sample._id, { ...dispatch(sample._id), ...patch }), 'delivered');
  }
  const missingMap = bindConsumer(f.database, { nowMilliseconds: now, readVerifiedInternalInvocation: value => value });
  assert.notEqual(await missingMap(sample._id, dispatch(sample._id)), 'delivered');
  const receipt = f.read(collections.idempotency, sample.receiptId);
  for (const patch of [{ objectId: 'wrong-fee' }, { accountId: 'other' }, { value: { ...receipt.value, state: '拒绝' } }]) {
    f.seed(collections.idempotency, receipt._id, { ...receipt, ...patch });
    assert.notEqual(await deliver(sample._id), 'delivered');
    assert.equal(f.read(outbox, sample._id).state, 'pending');
  }
  f.seed(collections.idempotency, receipt._id, receipt);
  const oldTrade = f.read(trades, tradeId);
  const cancellation = intents.find(row => row.result === 'trade-cancelled');
  for (const patch of [{ terminalVersion: oldTrade.terminalVersion + 1 }, { endedAt: oldTrade.endedAt + 1 }, { state: 'active' }]) {
    f.seed(trades, tradeId, { ...oldTrade, ...patch });
    assert.notEqual(await deliver(cancellation._id), 'delivered');
  }
  f.seed(trades, tradeId, oldTrade);
  for (const failure of ['notice', 'intent']) {
    if (failure === 'notice') f.failInsert(notices);
    else f.failUpdate(outbox, 0);
    assert.notEqual(await deliver(sample._id), 'delivered');
    assert.equal(f.read(outbox, sample._id).state, 'pending');
    assert.equal(f.all(notices).length, 0);
    f.failInsert(undefined);
    f.failUpdate(undefined);
  }
  const deliveryOffset = f.calls.length;
  assert.equal(await deliver(sample._id), 'delivered');
  const deliveryCount = f.calls.length - deliveryOffset;
  const replayOffset = f.calls.length;
  assert.equal(await deliver(sample._id), 'replayed');
  const replayCount = f.calls.length - replayOffset;
  const competitor = intents.find(row => row.result === 'fee-rejected');
  const competing = await Promise.all([deliver(competitor._id), deliver(competitor._id)]);
  assert.ok(competing.includes('delivered'));
  assert.equal(f.all(notices).filter(row => row.intentId === competitor._id).length, 1);
  for (const row of intents.filter(row => row !== sample && row !== competitor)) assert.equal(await deliver(row._id), 'delivered');
  const inbox = { protocolVersion: 1, requestId: 'inbox-79', objectId: 'me', operation: 'list', payload: {} };
  const listOffset = f.calls.length;
  const own = await send('notification', inbox, invocation);
  const listCount = f.calls.length - listOffset;
  const other = await send('notification', inbox);
  for (const result of [own, other]) {
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(result.value.items.map(row => row.template).sort(), ['fee-approved', 'fee-rejected', 'trade-cancelled']);
  }
  const ownNoticeId = own.value.items.find(row => row.template === 'fee-approved').noticeId;
  assert.equal(other.value.items.some(row => row.noticeId === ownNoticeId), false);
  const foreignRead = { ...inbox, objectId: ownNoticeId, operation: 'read', operationKey: 'foreign-79', expectedVersion: 1 };
  assert.equal((await send('notification', foreignRead)).status, 'rejected');
  assert.deepEqual((await send('notification', inbox, { ...invocation, openId: 'visitor' })).value.items, []);
  assert.equal(f.calls.slice(deliveryOffset).some(c => [fees, settlements].includes(c.name)), false);
  assert.doesNotMatch(JSON.stringify([own, other, f.all(notices), intents]), /proof-78|internal-proof|金额待核对|proofIds|expenseFen|serviceFen/);
  assert.equal(f.all(notices).length, 6);
  const cancelledResult = await send('operation', { protocolVersion: 1, objectId: cancelId, requestId: 'cancel-79-lookup',
    operation: 'getResult', payload: { module: 'trade', originalOperation: 'decideChange', originalOperationKey: 'cancel78' } });
  assert.equal(cancelledResult.value.original.value.state, 'approved');
  const recoveryOffset = f.calls.length;
  assert.deepEqual(await lookup(), recovered);
  assert.equal(f.calls.slice(recoveryOffset).some(c => c.action === 'database.insertDocument' || c.action === 'database.modifyDocument'), false);
  assert.equal(f.all(outbox).filter(row => ['fee-approved', 'fee-rejected'].includes(row.result)).length, 4);
  assert.deepEqual({ deliveryCount, replayCount, listCount }, { deliveryCount: 7, replayCount: 6, listCount: 15 });
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-78-repair-fee.md'), 'utf8');
  assert.deepEqual({ historyCount, lookupCount }, { historyCount: 8, lookupCount: 7 });
  for (const [label, count] of [['费用历史，单条方案', historyCount], ['费用决定原键查回', lookupCount]]) {
    assert.ok(doc.includes(`| ${label} | ${count} |`), label);
  }
  const noticeDoc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-79-repair-fee-notices.md'), 'utf8');
  assert.equal(decideCount, 26);
  for (const [label, count] of [['同意当前待定费用并生成双方意图', decideCount], ['单条费用通知投递', deliveryCount],
    ['同一通知重复投递', replayCount], ['本人收件箱，三条通知', listCount]]) {
    assert.ok(noticeDoc.includes(`| ${label} | ${count} |`), label);
  }
});

function linkedProposalFixture(t, proofScope, enableUpload = false) {
  const setup = lifecycleFixture(t);
  const { f, fees, changes, trades, bundle, runtime, notifications, now, applicant, output, collections, termsCollection } = setup;
  const stages = 'synthetic_linked_stages', settlements = 'synthetic_linked_settlements', decisionFacts = 'synthetic_linked_facts';
  const proposalFacts = 'synthetic_proposal_facts';
  const revokeGrants = async (tx, revoke, at, reason = '费用撤回') => {
    for (const { id, version } of revoke) {
      const grant = await readCloudBaseTransactionDocument(tx, grants, id);
      if (grant?.version !== version || grant.state !== '生效') return false;
      const result = await tx.collection(grants).doc(id).update({ version: version + 1, state: '撤销', revokedAt: at, reason });
      if (result.updated !== 1) return false;
    }
    return true;
  };
  const add = async (tx, name, data) => requireSingleDocumentAddReceipt(await tx.collection(name).add(data), 'transaction').documentId === data._id;
  const feeFields = proposal => ({ serviceFen: proposal.serviceFen, expenseFen: proposal.expenseFen,
    items: proposal.items, name: proposal.name, willingToAdvance: proposal.willingToAdvance,
    ...(proposal.willingToAdvance ? { advanceLimitFen: proposal.advanceLimitFen } : {}) });
  const addFee = async (tx, row) => {
    const stage = enableUpload && await readCloudBaseTransactionDocument(tx, stages, row.stageId);
    if (enableUpload) row = { ...row, revision: 1 + (stage.historyIds?.length ?? 1) };
    if (!await add(tx, fees, row)) return false;
    if (!enableUpload) return true;
    const historyIds = [row._id, ...(stage.historyIds ?? [])];
    return (await tx.collection(stages).doc(row.stageId).update({ historyIds })).updated === 1;
  };
  const update = (table) => async (tx, id, patch) => (await tx.collection(table).doc(id).update(patch)).updated;
  const fee = {
    proposal: {
      ...(enableUpload ? { ordinary: {
        createStage: async (tx, row) => Number(await add(tx, stages, row)),
        createFacts: async (tx, row) => Number(await add(tx, decisionFacts, row)),
        updateFacts: update(decisionFacts), updateScope: update(proposalFacts), updateFee: update(fees), updateGrant: update(grants),
      } } : {}),
      readFacts: (tx, id) => readCloudBaseTransactionDocument(tx, proposalFacts, id),
      async createFirst(tx, { proposal, actor, reviewer, at, proposalId }) {
        const tradeId = proposal.objectId;
        const isChange = proposal.operation === 'trade.proposeChange';
        const row = { _id: proposalId, tradeId, version: 1, state: 'pending', authorId: actor };
        const created = isChange
          ? await add(tx, changes, { ...row, reviewerId: reviewer, kind: 'content', receivedAt: at,
            baseTermsId: proposal.baseTermsId, proposal: { content: proposal.content } })
          : await addFee(tx, { ...row, approverId: reviewer, stageId: proposal.stageId, ...feeFields(proposal) });
        if (!created) return 0;
        const pendingFeeId = isChange ? null : proposalId;
        const version = proposal.expectedVersion + 1;
        if ((await tx.collection(trades).doc(tradeId).update({ pendingFeeId, version })).updated !== 1) return 0;
        return (await tx.collection(proposalFacts).doc(tradeId).update({ tradeVersion: version, pendingFeeId,
          pendingChangeId: isChange ? proposalId : null, counterpartVersion: 1 })).updated;
      },
      async withdrawFirst(tx, { operation, proposalId, proposalVersion, tradeId, tradeVersion, actor, at, revoke = [] }) {
        const name = operation === 'trade.withdrawChange' ? changes : fees;
        const proposal = await readCloudBaseTransactionDocument(tx, name, proposalId);
        const trade = await readCloudBaseTransactionDocument(tx, trades, tradeId);
        if (proposal.version !== proposalVersion || proposal.state !== 'pending' || proposal.authorId !== actor
          || proposal.tradeId !== tradeId || trade.version !== tradeVersion) return 0;
        if ((await tx.collection(name).doc(proposalId).update({ version: proposalVersion + 1, state: 'withdrawn', withdrawnAt: at })).updated !== 1) return 0;
        if ((await tx.collection(trades).doc(tradeId).update({ pendingFeeId: null, version: tradeVersion + 1 })).updated !== 1) return 0;
        if (!await revokeGrants(tx, revoke, at)) return 0;
        return (await tx.collection(proposalFacts).doc(tradeId).update({ tradeVersion: tradeVersion + 1, pendingFeeId: null,
          pendingChangeId: null, counterpartVersion: null })).updated;
      },
      ...(proofScope ? { linkedWithdrawal: {
        readProofScope: (tx, id) => readCloudBaseTransactionDocument(tx, proofScope, id),
        readGrant: (tx, id) => readCloudBaseTransactionDocument(tx, grants, id),
        async withdraw(tx, { tradeId, tradeVersion, changeId, changeVersion, feeId, feeVersion, at, revoke }) {
          const update = async (name, id, patch) => (await tx.collection(name).doc(id).update(patch)).updated === 1;
          const closed = { state: 'withdrawn', withdrawnAt: at };
          if (!await update(changes, changeId, { ...closed, version: changeVersion + 1 })
            || !await update(fees, feeId, { ...closed, version: feeVersion + 1 })
            || !await update(trades, tradeId, { version: tradeVersion + 1, pendingFeeId: null })
            || !await update(proposalFacts, tradeId, { tradeVersion: tradeVersion + 1, pendingChangeId: null,
              pendingFeeId: null, counterpartVersion: null })
            || !await update(decisionFacts, feeId, { decideAllowed: false })) return 0;
          return Number(await revokeGrants(tx, revoke, at));
        },
      } } : {}),
      async bind(tx, binding) {
        const { proposal, actor, reviewer, at, baseTermsId, previousVersion, changeId, feeId, stageId } = binding;
        const tradeId = proposal.objectId;
        const contentFirst = proposal.operation === 'fee.propose';
        const changeVersion = contentFirst ? previousVersion + 1 : 1;
        const feeVersion = contentFirst ? 1 : previousVersion + 1;
        if (contentFirst) {
          if ((await tx.collection(changes).doc(changeId).update({ feeVersionId: feeId, expectedFeeVersion: feeVersion, version: changeVersion })).updated !== 1) return 0;
          if (!await addFee(tx, { _id: feeId, tradeId, stageId, version: feeVersion, authorId: actor, approverId: reviewer,
            state: 'pending', linkedChangeId: changeId, ...feeFields(proposal) })) return 0;
        } else {
          if ((await tx.collection(fees).doc(feeId).update({ linkedChangeId: changeId, version: feeVersion })).updated !== 1) return 0;
          if (!await add(tx, changes, { _id: changeId, tradeId, version: changeVersion, authorId: actor, reviewerId: reviewer,
            state: 'pending', kind: 'content', baseTermsId, feeVersionId: feeId, expectedFeeVersion: feeVersion,
            proposal: { content: proposal.content }, receivedAt: at })) return 0;
        }
        if ((await tx.collection(trades).doc(tradeId).update({ pendingFeeId: feeId, version: proposal.expectedVersion + 1 })).updated !== 1) return 0;
        if (proofScope && (await tx.collection(proposalFacts).doc(tradeId).update({ tradeVersion: proposal.expectedVersion + 1,
          pendingChangeId: changeId, pendingFeeId: feeId, counterpartVersion: null })).updated !== 1) return 0;
        if (enableUpload) return 1;
        return await add(tx, decisionFacts, { _id: feeId, tradeId, tradeVersion: proposal.expectedVersion + 1, termsId: baseTermsId,
          complete: true, decideAllowed: true, kind: 'linked-content', feeId, feeVersion, linkedChangeId: changeId,
          linkedChangeVersion: changeVersion }) ? 1 : 0;
      },
    },
    readStage: (tx, id) => readCloudBaseTransactionDocument(tx, stages, id),
    readFee: (tx, id) => readCloudBaseTransactionDocument(tx, fees, id),
    readSettlement: (tx, id) => readCloudBaseTransactionDocument(tx, settlements, id),
    readDecisionFacts: (tx, _tradeId, id) => readCloudBaseTransactionDocument(tx, decisionFacts, id),
    listFeeVersions: async (tx, stageId) => {
      if (!proofScope) return { rows: [], more: false };
      const stage = await readCloudBaseTransactionDocument(tx, stages, stageId);
      const rows = await Promise.all(stage.historyIds.map(id => readCloudBaseTransactionDocument(tx, fees, id)));
      return { rows, more: false };
    },
    encodeCursor: () => 'unused',
    decodeCursor: () => null,
    async applyDecision(tx, input) {
      const { linkedContent: link, tradeId, stageId, feeId, feeVersion, tradeVersion, amounts } = input;
      assert.ok(link || amounts);
      const approve = input.decision === '同意';
      const terms = link && await readCloudBaseTransactionDocument(tx, termsCollection, link.baseTermsId);
      const termsId = link ? 'linked-' + feeId : (await readCloudBaseTransactionDocument(tx, trades, tradeId)).termsId;
      if (approve && link) {
        const add = await tx.collection(termsCollection).add({ ...terms, _id: termsId, revision: link.termsRevision, version: 1,
          initialTermsId: link.initialTermsId, changeId: link.changeId, content: link.content, effectiveAt: input.at });
        if (requireSingleDocumentAddReceipt(add, 'transaction').documentId !== termsId) return 0;
      }
      if ((await tx.collection(fees).doc(feeId).update({ version: feeVersion + 1, state: approve ? 'effective' : 'rejected' })).updated !== 1) return 0;
      if (link && (await tx.collection(changes).doc(link.changeId).update({ version: link.changeVersion + 1,
        decidedAt: input.at, state: approve ? 'approved' : 'rejected' })).updated !== 1) return 0;
      if ((await tx.collection(trades).doc(tradeId).update({ pendingFeeId: null, version: tradeVersion + 1,
        ...(approve && link ? { termsId, initialTermsId: link.initialTermsId } : {}) })).updated !== 1) return 0;
      if (approve) {
        const stage = enableUpload && await readCloudBaseTransactionDocument(tx, stages, stageId);
        const patch = stage?.stageNo ? { version: stage.version + 1, updatedAt: input.at } : {};
        if ((await tx.collection(stages).doc(stageId).update({ activeVersionId: feeId, ...patch })).updated !== 1) return 0;
      }
      const patch = amounts ? (approve ? { termsId, ...amounts } : {})
        : (approve ? { termsId, state: '待定', serviceFen: 100 } : { state: '待定' });
      return (await tx.collection(settlements).doc(tradeId).update(patch)).updated;
    },
  };
  const files = 'synthetic_fr87_files';
  const jobs = 'synthetic_fr88_check_jobs';
  const objects = new Map();
  const upload = {
    createFile: async (tx, row) => Number(await add(tx, files, row)),
    async updateFile(tx, id, version, patch) {
      const current = await readCloudBaseTransactionDocument(tx, files, id);
      return current?.version === version ? (await tx.collection(files).doc(id).update(patch)).updated : 0;
    },
    createGrant: async (tx, row) => Number(await add(tx, grants, row)),
    createScope: async (tx, row) => Number(await add(tx, proofScope, row)),
    enqueueCheck: async (tx, row) => Number(await add(tx, jobs, row)),
    readCheck: (tx, id) => readCloudBaseTransactionDocument(tx, jobs, id),
    async putPrivate(ref, bytes) {
      if (objects.has(ref)) return 0;
      objects.set(ref, Buffer.from(bytes));
      return 1;
    },
    async inspect(bytes) {
      const mime = Buffer.from(bytes).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'image/png' : 'unknown';
      return { mime, contentDigest: require('node:crypto').createHash('sha256').update(bytes).digest('hex'), safetyState: '通过' };
    },
  };
  const proofFiles = {
    readFile: (tx, id) => readCloudBaseTransactionDocument(tx, files, id),
    openReadStream: async ref => objects.has(ref) ? require('node:stream').Readable.from([objects.get(ref)]) : null,
    ...(enableUpload ? { upload } : {}),
  };
  const bind = (ports = {}, trialLedger) => bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 20, scanLimit: 20 },
    { ...runtime, trialLedger, publicRepair: { ...runtime.publicRepair, fee, ...ports } });
  const gateway = bind(proofScope ? { proofFiles } : {});
  const send = (module, request, caller = applicant) => gateway.cloud({ module, request }, caller);
  const lookup = (module, objectId, operation, originalOperationKey, caller = applicant) => send('operation',
    { protocolVersion: 1, requestId: 'lookup80', objectId, operation: 'getResult',
      payload: { module, originalOperation: operation, originalOperationKey } }, caller);
  const { bindLocalRuntime: bindConsumer } = require(join(output, 'fr00Tx02Notice25', 'index.js'));
  const worker = bindConsumer(f.database, { collections, nowMilliseconds: now, readVerifiedInternalInvocation: value => value });
  const unmapped = bindConsumer(f.database, { nowMilliseconds: now, readVerifiedInternalInvocation: value => value });
  const dispatch = intentId => ({ source: 'internal-job', environmentId, scope: 'tx02-notice-consume', intentId });
  const deliver = id => worker(id, dispatch(id));
  const visitor = { ...invocation, openId: 'visitor' };
  const list = caller => send('notification', { protocolVersion: 1, requestId: 'inbox-83', objectId: 'me', operation: 'list', payload: {} }, caller);
  return { ...setup, stages, settlements, decisionFacts, proposalFacts, gateway, send, lookup, worker, unmapped, dispatch, deliver, visitor, list,
    bind, files, proofFiles, jobs, objects, fee, add, revokeGrants };
}

test('FR00-80, FR00-81, FR00-82 and FR00-83 bundled proposals create, bind and decide the same versions atomically', async t => {
  const { f, gateway, journey, pending, seedTrade, facts, fees, changes, trades, now, applicant, collections, termsCollection, stages,
    settlements, decisionFacts, proposalFacts, send, lookup, worker, unmapped, dispatch, deliver, visitor, list } = linkedProposalFixture(t);
  const observed = {};
  const firstCalls = {}, deliveryCalls = {};
  for (const scenario of ['approve-expire', 'approve-cancel', 'reject', 'fee-first', 'content-first',
    '82-fee-approve', '82-fee-reject', '82-content-approve', '82-content-reject']) {
    const independent = scenario.startsWith('82-');
    const approve = !scenario.endsWith('reject');
    const providerStarts = independent && !approve;
    const author = providerStarts ? applicant : invocation;
    const reviewer = providerStarts ? invocation : applicant;
    const recipient = providerStarts ? owner : 'applicant';
    const selected = await journey(scenario);
    const { tradeId, termsId, roundId } = selected;
    const trade = f.read(trades, tradeId);
    const base = f.read(termsCollection, termsId);
    const originalDemand = f.read(demands, trade.objectId);
    const originalRevision = f.read(repair.collections.revisions, trade.demandRevisionId);
    let feeId = 'fee-' + scenario, changeId = 'content-' + scenario;
    const stageId = 'stage-' + scenario;
    const change = { _id: changeId, tradeId, kind: 'content', state: 'pending', version: 4, baseTermsId: termsId,
      feeVersionId: feeId, expectedFeeVersion: 3, authorId: owner, reviewerId: 'applicant', receivedAt: now(),
      proposal: { content: '已协商履约文本' } };
    const activeVersionId = independent ? 'active-' + scenario : undefined;
    f.seed(stages, stageId, { tradeId, activeVersionId });
    if (independent) f.seed(fees, activeVersionId, { tradeId, stageId, version: 1, state: 'effective', serviceFen: 50, expenseFen: 0 });
    f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', ...(independent ? { serviceFen: 50 } : {}) });
    let proposalCommand, proposalResult, recoverFirst, firstIntent, secondIntent;
    const initialFee = { tradeId, stageId, state: 'pending', version: 3, authorId: owner, approverId: 'applicant',
      name: '工时', willingToAdvance: false, serviceFen: 100, expenseFen: 0,
      items: [{ lineNo: 1, kind: '服务费', name: '人工', amountFen: 100 }] };
    const snap = () => [f.businessState(), f.all(changes), f.all(fees), f.all(termsCollection), f.all(decisionFacts),
      f.all(settlements), f.all(stages), f.all(proposalFacts), f.all(collections.idempotency), f.all(tables.controls), f.all(outbox), f.all(notices)];
    if (independent) {
      const feeFirst = scenario.startsWith('82-fee');
      const firstModule = feeFirst ? 'fee' : 'trade';
      const secondModule = feeFirst ? 'trade' : 'fee';
      const changePayload = { baseTermsId: termsId, proposal: change.proposal };
      const feePayload = { stageId, baseFeeVersionId: activeVersionId, name: '工时', willingToAdvance: true, advanceLimitYuan: '0',
        items: [{ kind: '服务费', name: '人工', amountYuan: '1.00' }] };
      const evidence = { tradeId, tradeVersion: trade.version, termsId, actor: providerStarts ? 'applicant' : owner, reviewer: recipient,
        complete: true, allowed: true, kind: 'ordinary', counterpartVersion: null, pendingFeeId: null, pendingChangeId: null, otherStagesFen: 0 };
      f.seed(proposalFacts, tradeId, evidence);
      const first = { protocolVersion: 1, objectId: tradeId, operation: feeFirst ? 'propose' : 'proposeChange',
        requestId: scenario + '-first', operationKey: scenario + '-first', expectedVersion: trade.version,
        payload: feeFirst ? feePayload : changePayload };
      const submit = (command = first) => send(firstModule, command, author);
      const queryFirst = caller => lookup(firstModule, tradeId, first.operation, first.operationKey, caller);
      const before = snap();
      assert.equal(trade.pendingFeeId, undefined);
      assert.equal(f.all(changes).filter(row => row.tradeId === tradeId).length, 0);
      assert.equal(f.all(fees).filter(row => row.tradeId === tradeId && row.state === 'pending').length, 0);
      assert.equal((await send(firstModule, first, reviewer)).status, 'rejected');
      assert.equal((await send(firstModule, first, visitor)).status, 'rejected');
      assert.equal((await submit({ ...first, expectedVersion: trade.version + 1 })).status, 'rejected');
      for (const patch of [{ complete: false }, { allowed: false }, { kind: 'first-supplement' }, { actor: 'other' },
        { tradeId: 'other' }, { pendingChangeId: 'another' }, { pendingFeeId: 'another' }, { counterpartVersion: 1 }]) {
        f.seed(proposalFacts, tradeId, { ...evidence, ...patch });
        assert.equal((await submit()).status, 'rejected');
      }
      f.seed(proposalFacts, tradeId, evidence);
      const invalid = feeFirst ? [{ stageId: 'other' }, { stageId: undefined }, { baseFeeVersionId: 'other' },
        { items: [{ ...feePayload.items[0], amountYuan: '100000' }] }, { items: [{ ...feePayload.items[0], proofIds: ['proof'] }] }]
        : [{ baseTermsId: 'other' }, { proposal: { ...change.proposal, dueAt: now() } }, { proposal: { ...change.proposal, address: 'other' } }];
      for (const patch of invalid) assert.equal((await submit({ ...first, payload: { ...first.payload, ...patch } })).status, 'rejected');
      if (feeFirst) {
        f.seed(proposalFacts, tradeId, { ...evidence, otherStagesFen: 9999999 });
        assert.equal((await submit()).status, 'rejected');
        f.seed(proposalFacts, tradeId, evidence);
      }
      const originalFee = f.read(fees, activeVersionId);
      if (feeFirst) for (const patch of [{ tradeId: 'other' }, { stageId: 'other' }, { state: 'rejected' }]) {
        f.setReadOverride((name, id, stored) => name === fees && id === activeVersionId ? { ...stored, ...patch } : stored);
        assert.equal((await submit()).status, 'rejected');
        f.setReadOverride(undefined);
      }
      assert.deepEqual(snap(), before);
      for (const name of [feeFirst ? fees : changes, collections.idempotency, outbox]) {
        f.failInsert(name);
        assert.equal((await submit()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failInsert(undefined);
      }
      for (const name of [trades, proposalFacts]) {
        f.failUpdate(name, 0);
        assert.equal((await submit()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failUpdate(undefined);
      }
      for (const name of [trades, proposalFacts, feeFirst ? fees : changes, termsCollection, ...(feeFirst ? [stages] : [])]) {
        f.setReadOverride((collection, id, stored) => collection === name && stored && f.calls.some(call =>
          call.transactionId === f.calls.at(-1).transactionId && call.name === proposalFacts && call.action === 'database.modifyDocument')
          ? { ...stored, tradeId: 'other', termsId: 'other', content: 'other' } : stored);
        assert.equal((await submit()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.setReadOverride(undefined);
      }
      if (approve) {
        const paused = latch(), resume = latch();
        f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
        const contender = { ...first, operationKey: scenario + '-contender' };
        const competing = submit(contender);
        await paused.waiting;
        const winner = await submit();
        resume.release();
        assert.equal(winner.status, 'succeeded');
        assert.equal((await competing).status, 'unknown');
        assert.equal((await lookup(firstModule, tradeId, first.operation, contender.operationKey, author)).status, 'unknown');
        assert.equal(f.all(feeFirst ? fees : changes).filter(row => row.tradeId === tradeId && row.state === 'pending').length, 1);
      } else {
        f.onCommit(() => { f.onCommit(undefined); return true; });
        const offset = f.calls.length;
        assert.equal((await submit()).status, 'unknown');
        firstCalls[firstModule] = f.calls.length - offset;
      }
      const lookupOffset = f.calls.length;
      const firstResult = (await queryFirst(author)).value.original;
      assert.equal(f.calls.slice(lookupOffset).some(c => ['database.insertDocument', 'database.modifyDocument'].includes(c.action)), false);
      firstCalls.lookup = f.calls.length - lookupOffset;
      assert.equal(firstResult.value.version, 1);
      if (feeFirst) feeId = firstResult.value.feeVersionId;
      else changeId = firstResult.value.changeId;
      const firstRow = f.read(feeFirst ? fees : changes, feeFirst ? feeId : changeId);
      const intents = () => f.all(outbox).filter(row => row.tradeId === tradeId && ['change-proposed', 'fee-proposed'].includes(row.result));
      const checkIntent = (event, request, result) => {
        const receipt = f.read(collections.idempotency, event.receiptId);
        assert.equal(receipt.requestId, request.requestId);
        assert.equal(receipt.proposedAt, event.createdAtMs);
        assert.equal(event.proposalId, result.value.feeVersionId ?? result.value.changeId);
        assert.equal(event.result, request.operation === 'propose' ? 'fee-proposed' : 'change-proposed');
        assert.equal(event.sourceVersion, 1);
        assert.equal(event.recipientId, recipient);
        assert.equal(event.channel, 'in-app');
        assert.equal(event.eventKey, 'sel_repair-proposal_' + fixtureHash(['repair-proposal', 1, event.proposalId, 1, event.result]));
        assert.equal(event._id, 'sel_outbox_' + fixtureHash(['outbox', 1, event.eventKey, recipient, 'in-app']));
        assert.equal(event.state, 'pending');
      };
      assert.equal(intents().length, 1);
      firstIntent = intents()[0];
      checkIntent(firstIntent, first, firstResult);
      assert.notEqual(await unmapped(firstIntent._id, dispatch(firstIntent._id)), 'delivered');
      if (approve && feeFirst) {
        assert.equal(await deliver(firstIntent._id), 'delivered');
        assert.equal((await list(reviewer)).value.items.find(item => item.template === 'fee-proposed').version, 1);
      }
      assert.equal(firstRow.state, 'pending');
      assert.equal(firstRow.linkedChangeId ?? firstRow.feeVersionId, undefined);
      if (feeFirst) {
        assert.equal(firstRow.advanceLimitFen, 0);
        assert.equal((await send('fee', { ...first, operation: 'decide', objectId: feeId, operationKey: 'early',
          expectedVersion: firstRow.version, payload: { decision: '同意' } }, reviewer)).status, 'rejected');
      }
      const current = f.read(trades, tradeId);
      assert.equal(current.version, trade.version + 1);
      assert.equal(current.pendingFeeId, feeFirst ? feeId : null);
      const verifyOriginal = () => {
        assert.equal(f.read(trades, tradeId).termsId, termsId);
        assert.deepEqual(f.read(termsCollection, termsId), base);
        assert.equal(f.read(stages, stageId).activeVersionId, activeVersionId);
        assert.equal(f.read(settlements, tradeId).serviceFen, 50);
        assert.deepEqual(f.read(fees, activeVersionId), originalFee);
      };
      verifyOriginal();
      recoverFirst = async () => {
        const committed = snap();
        assert.deepEqual((await queryFirst(author)).value.original, firstResult);
        assert.deepEqual(await submit({ ...first, requestId: 'retry' }), firstResult);
        assert.equal((await submit({ ...first, expectedVersion: current.version })).error.code, 'OPERATION_KEY_CONFLICT');
        assert.equal((await queryFirst(reviewer)).status, 'unknown');
        assert.deepEqual(snap(), committed);
      };
      await recoverFirst();
      for (const patch of [{ tradeId: 'other' }, { authorId: 'other' }, { version: 0 }]) {
        f.setReadOverride((name, id, stored) => name === (feeFirst ? fees : changes) && id === firstRow._id ? { ...stored, ...patch } : stored);
        assert.equal((await queryFirst(author)).error.code, 'RESULT_NOT_VISIBLE');
        f.setReadOverride(undefined);
      }
      assert.equal((await submit({ ...first, operationKey: 'duplicate', expectedVersion: current.version })).status, 'rejected');
      const linkField = feeFirst ? 'linkedFeeVersionId' : 'linkedChangeId';
      proposalCommand = { ...first, operation: feeFirst ? 'proposeChange' : 'propose', requestId: scenario, operationKey: scenario,
        expectedVersion: current.version, payload: { ...(feeFirst ? changePayload : feePayload), [linkField]: feeFirst ? feeId : changeId } };
      const bind = (command = proposalCommand) => send(secondModule, command, author);
      const unbound = snap();
      assert.equal((await send(secondModule, proposalCommand, reviewer)).status, 'rejected');
      assert.equal((await send(secondModule, proposalCommand, visitor)).status, 'rejected');
      assert.equal((await bind({ ...proposalCommand, expectedVersion: trade.version })).status, 'rejected');
      assert.equal((await bind({ ...proposalCommand, payload: { ...proposalCommand.payload, [linkField]: 'other' } })).status, 'rejected');
      for (const patch of [{ tradeId: 'other' }, { authorId: 'other' }, { version: 2 }]) {
        f.setReadOverride((name, id, stored) => name === (feeFirst ? fees : changes) && id === firstRow._id ? { ...stored, ...patch } : stored);
        assert.equal((await bind()).status, 'rejected');
        f.setReadOverride(undefined);
      }
      f.setReadOverride((name, id, stored) => name === fees && id === activeVersionId ? { ...stored, tradeId: 'other' } : stored);
      assert.equal((await bind()).status, 'rejected');
      f.setReadOverride(undefined);
      const factsBefore = f.read(proposalFacts, tradeId);
      f.seed(proposalFacts, tradeId, { ...factsBefore, otherStagesFen: 9999999 });
      assert.equal((await bind()).status, 'rejected');
      f.seed(proposalFacts, tradeId, factsBefore);
      assert.deepEqual(snap(), unbound);
      for (const name of [feeFirst ? changes : fees, decisionFacts, collections.idempotency, outbox]) {
        f.failInsert(name);
        assert.equal((await bind()).status, 'unknown');
        assert.deepEqual(snap(), unbound);
        f.failInsert(undefined);
      }
      for (const name of [feeFirst ? fees : changes, trades]) {
        f.failUpdate(name, 0);
        assert.equal((await bind()).status, 'unknown');
        assert.deepEqual(snap(), unbound);
        f.failUpdate(undefined);
      }
      f.onCommit(() => { f.onCommit(undefined); return true; });
      assert.equal((await bind()).status, 'unknown');
      const bindLookupOffset = f.calls.length;
      proposalResult = (await lookup(secondModule, tradeId, proposalCommand.operation, scenario, author)).value.original;
      assert.equal(f.calls.slice(bindLookupOffset).some(c => ['database.insertDocument', 'database.modifyDocument'].includes(c.action)), false);
      assert.equal(intents().length, 2);
      assert.deepEqual(intents()[0], approve && feeFirst
        ? { ...firstIntent, state: 'delivered', deliveredAtMs: now() } : firstIntent);
      secondIntent = intents()[1];
      checkIntent(secondIntent, proposalCommand, proposalResult);
      assert.notEqual(firstIntent.eventKey, secondIntent.eventKey);
      if (approve && !feeFirst) {
        const start = f.calls.length;
        assert.equal(await deliver(firstIntent._id), 'delivered');
        deliveryCalls.delivery = f.calls.length - start;
        const replay = f.calls.length;
        assert.equal(await deliver(firstIntent._id), 'replayed');
        deliveryCalls.replay = f.calls.length - replay;
        const message = f.all(notices).find(row => row.intentId === firstIntent._id);
        assert.ok((await list(reviewer)).value.items.some(item => item.noticeId === message._id));
      }
      assert.deepEqual(await bind(), proposalResult);
      assert.equal((await bind({ ...proposalCommand, expectedVersion: trade.version })).error.code, 'OPERATION_KEY_CONFLICT');
      if (feeFirst) changeId = proposalResult.value.changeId;
      else feeId = proposalResult.value.feeVersionId;
      assert.equal(f.read(trades, tradeId).version, current.version + 1);
      assert.equal(f.read(trades, tradeId).pendingFeeId, feeId);
      assert.equal(f.read(changes, changeId).feeVersionId, feeId);
      assert.equal(f.read(fees, feeId).linkedChangeId, changeId);
      assert.equal(f.read(changes, changeId).version, feeFirst ? 1 : 2);
      assert.equal(f.read(fees, feeId).version, feeFirst ? 2 : 1);
      verifyOriginal();
      await recoverFirst();
      assert.equal((await bind({ ...proposalCommand, operationKey: 'duplicate-bind', expectedVersion: current.version + 1 })).status, 'rejected');
    } else if (scenario.endsWith('-first')) {
      const feeFirst = scenario === 'fee-first';
      const module = feeFirst ? 'trade' : 'fee';
      if (feeFirst) {
        f.seed(fees, feeId, initialFee);
        seedTrade(tradeId, { pendingFeeId: feeId });
      } else {
        f.seed(changes, changeId, { ...change, feeVersionId: undefined, expectedFeeVersion: undefined });
      }
      const proposalEvidence = { tradeId, tradeVersion: trade.version, termsId, actor: owner, reviewer: 'applicant',
        complete: true, allowed: true, kind: 'ordinary', counterpartVersion: feeFirst ? 3 : 4,
        pendingFeeId: feeFirst ? feeId : null, pendingChangeId: feeFirst ? null : changeId, otherStagesFen: 0 };
      f.seed(proposalFacts, tradeId, proposalEvidence);
      proposalCommand = { protocolVersion: 1, requestId: scenario, objectId: tradeId, operation: feeFirst ? 'proposeChange' : 'propose',
        operationKey: scenario, expectedVersion: trade.version, payload: feeFirst
          ? { baseTermsId: termsId, proposal: change.proposal, linkedFeeVersionId: feeId }
          : { linkedChangeId: changeId, stageId, name: '工时', items: [{ kind: '服务费', name: '人工', amountYuan: '1.00' }], willingToAdvance: false } };
      const propose = (input = proposalCommand) => send(module, input, invocation);
      const before = snap();
      assert.equal((await send(module, proposalCommand)).status, 'rejected');
      assert.equal((await propose({ ...proposalCommand, expectedVersion: trade.version + 1 })).status, 'rejected');
      for (const patch of [{ counterpartVersion: 9 }, { tradeId: 'other' }, { complete: false }, { otherStagesFen: 9999999 }]) {
        f.seed(proposalFacts, tradeId, { ...proposalEvidence, ...patch });
        assert.equal((await propose()).status, 'rejected');
      }
      f.seed(proposalFacts, tradeId, proposalEvidence);
      const oppositeCollection = feeFirst ? fees : changes;
      const oppositeId = feeFirst ? feeId : changeId;
      const opposite = f.read(oppositeCollection, oppositeId);
      for (const patch of [{ version: 9 }, { authorId: 'other' }, { tradeId: 'other' }, { state: 'rejected' },
        { expiresAt: now() }, feeFirst ? { linkedChangeId: 'another' } : { feeVersionId: 'another' }]) {
        f.seed(oppositeCollection, oppositeId, { ...opposite, ...patch });
        assert.equal((await propose()).status, 'rejected');
      }
      f.seed(oppositeCollection, oppositeId, opposite);
      assert.deepEqual(snap(), before);
      for (const name of [feeFirst ? changes : fees, decisionFacts, collections.idempotency]) {
        f.failInsert(name);
        assert.equal((await propose()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failInsert(undefined);
      }
      f.onCommit(() => { f.onCommit(undefined); return true; });
      const offset = f.calls.length;
      assert.equal((await propose()).status, 'unknown');
      observed[scenario] = f.calls.length - offset;
      const lookupOffset = f.calls.length;
      const recovered = await lookup(module, tradeId, proposalCommand.operation, scenario, author);
      observed.proposalLookup = f.calls.length - lookupOffset;
      proposalResult = recovered.value.original;
      assert.deepEqual(await propose(), proposalResult);
      assert.equal((await propose({ ...proposalCommand, expectedVersion: trade.version + 1 })).error.code, 'OPERATION_KEY_CONFLICT');
      if (feeFirst) changeId = proposalResult.value.changeId;
      else feeId = proposalResult.value.feeVersionId;
      assert.equal(f.read(trades, tradeId).termsId, termsId);
      assert.deepEqual(f.read(termsCollection, termsId), base);
      assert.equal(f.read(stages, stageId).activeVersionId, undefined);
      if (feeFirst) {
        const oldDecision = { protocolVersion: 1, requestId: 'stale', objectId: feeId, operation: 'decide',
          operationKey: 'stale', expectedVersion: 3, payload: { decision: '同意' } };
        assert.equal((await send('fee', oldDecision)).error.code, 'FEE_VERSION_STALE');
      }
      assert.equal((await send('fee', { protocolVersion: 1, requestId: 'old', objectId: feeId, operation: 'decide',
        operationKey: 'old', expectedVersion: f.read(fees, feeId).version, payload: { decision: '同意' } })).status, 'rejected');
    } else {
      f.seed(changes, changeId, change);
      f.seed(fees, feeId, { ...initialFee, linkedChangeId: changeId });
      seedTrade(tradeId, { pendingFeeId: feeId });
    }
    const nextTermsId = 'linked-' + feeId;
    const decisionEvidence = { tradeId, termsId, tradeVersion: trade.version, feeId, feeVersion: 3,
      complete: true, decideAllowed: true, kind: 'linked-content', linkedChangeId: changeId, linkedChangeVersion: 4 };
    if (!proposalCommand) f.seed(decisionFacts, feeId, decisionEvidence);
    const command = { protocolVersion: 1, requestId: scenario, objectId: feeId, operation: 'decide', operationKey: scenario,
      expectedVersion: f.read(fees, feeId).version, payload: { decision: approve ? '同意' : '拒绝', linkedChangeVersion: f.read(changes, changeId).version } };
    const contact = { protocolVersion: 1, requestId: 'contact80', objectId: tradeId, operation: 'getContact', payload: { scope: '履约地址' } };
    const initialContact = await send('trade', contact);
    assert.equal(initialContact.status, 'succeeded');
    const oldSelection = await lookup('trade', roundId, 'selectApplicant', 'select-' + scenario, invocation);
    assert.equal(oldSelection.value.original.value.termsId, termsId);
    const apply = () => send('fee', command, reviewer);
    const rejectWithdrawals = async () => {
      const before = snap();
      for (const [module, objectId, name] of [['trade', changeId, changes], ['fee', feeId, fees]]) {
        const request = { protocolVersion: 1, requestId: 'withdraw-84', operationKey: 'withdraw-84', objectId,
          operation: module === 'trade' ? 'withdrawChange' : 'withdraw', expectedVersion: f.read(name, objectId).version, payload: {} };
        assert.equal((await send(module, request, author)).status, 'rejected');
      }
      assert.deepEqual(snap(), before);
    };
    if (independent) await rejectWithdrawals();
    if (independent) {
      const before = snap();
      assert.equal((await send('fee', command, author)).status, 'rejected');
      for (const patch of [{ expectedVersion: command.expectedVersion + 1 }, { payload: { decision: command.payload.decision } },
        { payload: { ...command.payload, linkedChangeVersion: command.payload.linkedChangeVersion + 1 } }]) {
        assert.equal((await send('fee', { ...command, ...patch }, reviewer)).status, 'rejected');
      }
      assert.deepEqual(snap(), before);
      for (const name of [fees, changes, trades, settlements, ...(approve ? [stages] : [])]) {
        f.failUpdate(name, 0);
        assert.equal((await apply()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failUpdate(undefined);
      }
      for (const name of [outbox, collections.idempotency, ...(approve ? [termsCollection] : [])]) {
        f.failInsert(name);
        assert.equal((await apply()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failInsert(undefined);
      }
      f.onCommit(() => { f.onCommit(undefined); return true; });
    }
    if (scenario === 'approve-expire') {
      const before = snap();
      for (const versions of [{ expectedVersion: 2 }, { payload: { decision: '同意' } },
        { payload: { decision: '同意', linkedChangeVersion: 5 } }]) {
        assert.equal((await send('fee', { ...command, ...versions })).status, 'rejected');
      }
      assert.equal((await send('fee', command, invocation)).status, 'rejected');
      for (const patch of [{ tradeId: 'foreign' }, { expectedFeeVersion: 2 }, { baseTermsId: 'old' }, { authorId: 'other' },
        { expiresAt: now() }, { proposal: { content: 'not authorized', dueAt: 10 } }]) {
        f.seed(changes, changeId, { ...change, ...patch });
        assert.equal((await apply()).status, 'rejected');
      }
      f.seed(changes, changeId, change);
      assert.deepEqual(snap(), before);
      for (const name of [fees, changes, trades, stages, settlements]) {
        f.failUpdate(name, 0);
        assert.equal((await apply()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failUpdate(undefined);
      }
      for (const name of [outbox, collections.idempotency]) {
        f.failInsert(name);
        assert.equal((await apply()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.failInsert(undefined);
      }
      for (const field of ['initialSourceId', 'dueAt', 'changeId']) {
        f.setReadOverride((name, id, stored) => name === termsCollection && id === nextTermsId && stored ? { ...stored, [field]: 'wrong' } : stored);
        assert.equal((await apply()).status, 'unknown');
        assert.deepEqual(snap(), before);
        f.setReadOverride(undefined);
      }
      f.setReadOverride((name, id, stored) => name === termsCollection && id === termsId && stored && f.calls.some(call =>
        call.transactionId === f.calls.at(-1).transactionId && call.name === changes && call.action === 'database.modifyDocument')
        ? { ...stored, content: 'unexpected change' } : stored);
      assert.equal((await apply()).status, 'unknown');
      assert.deepEqual(snap(), before);
      f.setReadOverride(undefined);
      f.onCommit(() => { f.onCommit(undefined); return true; });
    }
    const start = f.calls.length;
    const result = await apply();
    if (!proposalCommand) observed[scenario] = f.calls.length - start;
    assert.equal(result.status, scenario === 'approve-expire' || independent ? 'unknown' : 'succeeded');
    const after = f.read(trades, tradeId);
    assert.equal(after.termsId, approve ? nextTermsId : termsId);
    assert.equal(f.read(fees, feeId).state, approve ? 'effective' : 'rejected');
    assert.equal(f.read(changes, changeId).state, approve ? 'approved' : 'rejected');
    assert.equal(f.read(stages, stageId).activeVersionId, approve ? feeId : activeVersionId);
    if (independent) {
      assert.equal(after.version, trade.version + 3);
      assert.equal(after.pendingFeeId, null);
      assert.equal(f.read(settlements, tradeId).serviceFen, approve ? 100 : 50);
      assert.equal(f.read(changes, changeId).version, command.payload.linkedChangeVersion + 1);
      assert.equal(f.read(fees, feeId).version, command.expectedVersion + 1);
      await recoverFirst();
    }
    assert.deepEqual(f.read(termsCollection, termsId), base);
    assert.deepEqual(f.read(demands, trade.objectId), originalDemand);
    assert.deepEqual(f.read(repair.collections.revisions, trade.demandRevisionId), originalRevision);
    if (approve) assert.deepEqual(f.read(termsCollection, nextTermsId), { ...base, _id: nextTermsId, revision: 2,
      changeId, initialTermsId: termsId, content: change.proposal.content, effectiveAt: now() });
    else assert.equal(f.read(termsCollection, nextTermsId), undefined);
    assert.deepEqual(await send('trade', contact), initialContact);
    assert.deepEqual(await lookup('trade', roundId, 'selectApplicant', 'select-' + scenario, invocation), oldSelection);
    const queryStart = f.calls.length;
    const recovered = await lookup('fee', feeId, 'decide', scenario, reviewer);
    observed.lookup = f.calls.length - queryStart;
    assert.equal(recovered.value.original.value.state, approve ? '已生效' : '拒绝');
    const committed = snap();
    assert.deepEqual(await apply(), recovered.value.original);
    if (proposalCommand) {
      const module = proposalCommand.operation === 'propose' ? 'fee' : 'trade';
      assert.deepEqual(await send(module, proposalCommand, author), proposalResult);
      assert.deepEqual((await lookup(module, tradeId, proposalCommand.operation, scenario, author)).value.original, proposalResult);
    }
    assert.deepEqual(snap(), committed);
    const results = f.all(outbox).filter(row => row.tradeId === tradeId && row.result === (approve ? 'fee-approved' : 'fee-rejected'));
    if (independent) await rejectWithdrawals();
    assert.deepEqual(results.map(row => row.recipientId).sort(), [owner, 'applicant'].sort());
    if (independent) {
      const id = secondIntent._id;
      const receipt = f.read(collections.idempotency, secondIntent.receiptId);
      const { proposedAt, ...legacy } = receipt;
      f.seed(collections.idempotency, receipt._id, legacy);
      assert.deepEqual((await lookup(proposalCommand.operation === 'propose' ? 'fee' : 'trade', tradeId,
        proposalCommand.operation, scenario, author)).value.original, proposalResult);
      const offset = f.calls.length;
      assert.notEqual(await deliver(id), 'delivered');
      f.seed(collections.idempotency, receipt._id, { ...legacy, proposedAt });
      const beforeDelivery = snap();
      assert.notEqual(await worker(id, author), 'delivered');
      for (const patch of [{ source: undefined }, { intentId: 'other' }, { environmentId: 'other' }]) {
        assert.notEqual(await worker(id, { ...dispatch(id), ...patch }), 'delivered');
      }
      const versionField = secondIntent.result === 'fee-proposed' ? 'feeVersion' : 'changeVersion';
      for (const patch of [{ accountId: recipient }, { accountId: 'other' }, { objectId: 'other' }, { operation: 'fee.decide' },
        { requestId: 'other' }, { proposedAt: now() + 1 }, { tradeVersion: after.version + 1 }, { [versionField]: 2 }]) {
        f.seed(collections.idempotency, receipt._id, { ...receipt, ...patch });
        assert.notEqual(await deliver(id), 'delivered');
      }
      f.seed(collections.idempotency, receipt._id, receipt);
      for (const patch of [{ recipientId: receipt.accountId }, { recipientId: 'other' }, { sourceVersion: 2 },
        { proposalId: 'other' }, { receiptId: firstIntent.receiptId }, { round: trade.round + 1 }]) {
        f.seed(outbox, id, { ...secondIntent, ...patch });
        assert.notEqual(await deliver(id), 'delivered');
      }
      f.seed(outbox, id, secondIntent);
      f.failInsert(notices);
      assert.notEqual(await deliver(id), 'delivered');
      f.failInsert(undefined);
      f.failUpdate(outbox, 0);
      assert.notEqual(await deliver(id), 'delivered');
      f.failUpdate(undefined);
      assert.deepEqual(snap(), beforeDelivery);
      assert.equal(await deliver(firstIntent._id), approve ? 'replayed' : 'delivered');
      const competing = await Promise.all([deliver(id), deliver(id)]);
      assert.ok(competing.includes('delivered'));
      for (const event of [firstIntent, secondIntent, ...results]) {
        if (results.includes(event)) assert.equal(await deliver(event._id), 'delivered');
        assert.equal(await deliver(event._id), 'replayed');
        assert.equal(f.all(notices).filter(row => row.intentId === event._id).length, 1);
      }
      const messages = f.all(notices).filter(row => row.tradeId === tradeId);
      f.seed(collections.idempotency, receipt._id, { ...receipt, accountId: 'other' });
      assert.notEqual((await list(reviewer)).status, 'succeeded');
      f.seed(collections.idempotency, receipt._id, receipt);
      const inbox = (await list(reviewer)).value;
      const own = (await list(author)).value;
      const visible = (box, event) => box.items.find(row => row.noticeId === messages.find(m => m.intentId === event._id)._id);
      assert.ok(visible(inbox, results.find(row => row.recipientId === recipient)));
      assert.ok(visible(own, results.find(row => row.recipientId !== recipient)));
      assert.deepEqual((await list(visitor)).value.items, []);
      for (const event of [firstIntent, secondIntent]) {
        const notice = visible(inbox, event);
        assert.equal(visible(own, event), undefined);
        assert.equal(notice.template, event.result);
        assert.equal(notice.summary, event.result === 'fee-proposed' ? '对方提出费用方案' : '对方提出履约内容变更');
        assert.equal(notice.version, 1);
        const read = { protocolVersion: 1, requestId: 'read-83', objectId: notice.noticeId, operation: 'read',
          operationKey: 'read-83', expectedVersion: 1, payload: {} };
        for (const caller of [author, visitor]) assert.equal((await send('notification', read, caller)).status, 'rejected');
        const marked = await send('notification', read, reviewer);
        assert.deepEqual(marked.value, { version: 2, readAt: now() });
        assert.deepEqual(await send('notification', read, reviewer), marked);
        assert.equal(await deliver(event._id), 'replayed');
        assert.equal(visible((await list(reviewer)).value, event).version, 2);
      }
      assert.equal((await list(reviewer)).value.unreadCount, inbox.unreadCount - 2);
      assert.equal(f.calls.slice(offset).some(c => [fees, changes, stages, settlements, termsCollection].includes(c.name)), false);
      assert.doesNotMatch(JSON.stringify([inbox, own, messages, firstIntent, secondIntent]),
        /已协商履约文本|人工|工时|合成详址|00000000001|serviceFen|expenseFen|proofIds|advanceLimitFen/);
    }
    if (scenario === 'approve-cancel') {
      const cancelId = pending(tradeId, 'cancel');
      const cancelled = await send('trade', { protocolVersion: 1, objectId: cancelId, requestId: 'cancel80', operation: 'decideChange',
        operationKey: 'cancel80', expectedVersion: 1, payload: { decision: '同意' } });
      assert.equal(cancelled.status, 'succeeded');
      assert.equal((await send('trade', contact)).error.code, 'GRANT_EXPIRED');
    } else if (scenario === 'approve-expire') {
      seedTrade(tradeId, {});
      f.setClock(selected.dueAt + 1);
      const expired = await gateway.expireTrade(tradeId, { source: 'internal-job', environmentId, scope: 'job.expireTrade', tradeId, requestId: 'expire80' });
      assert.equal(expired.state, 'ended');
      assert.equal((await send('trade', contact)).error.code, 'GRANT_EXPIRED');
      f.setClock(trade.confirmedAt);
    }
  }
  assert.deepEqual(firstCalls, { trade: 22, fee: 25, lookup: 6 });
  assert.deepEqual(deliveryCalls, { delivery: 7, replay: 6 });
  const noticeDoc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-83-repair-proposal-notices.md'), 'utf8');
  for (const [label, count] of [['独立创建内容提案', firstCalls.trade], ['独立创建费用提案', firstCalls.fee],
    ['首项原键查回', firstCalls.lookup], ['提案通知投递', deliveryCalls.delivery], ['提案通知重复投递', deliveryCalls.replay]]) {
    assert.ok(noticeDoc.includes(`| ${label} | ${count} |`), label);
  }
  assert.deepEqual(observed, { 'approve-expire': 33, lookup: 7, 'approve-cancel': 33, reject: 30,
    'fee-first': 26, 'content-first': 26, proposalLookup: 7 });
  for (const [label, count] of [['已有费用，发起内容提案', observed['fee-first']], ['已有内容，发起费用提案', observed['content-first']],
    ['提案原键查回', observed.proposalLookup]]) assert.ok(noticeDoc.includes(`| ${label} | ${count} |`), label);
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-80-repair-linked-content-fee.md'), 'utf8');
  for (const [label, count] of [['同意联动内容及费用', observed['approve-expire']], ['拒绝联动变更', observed.reject],
    ['费用决定原键查回', observed.lookup]]) assert.ok(doc.includes(`| ${label} | ${count} |`), label);
});

test('FR00-86 candidate gateway withdraws both linked proposals, revokes scoped grants and delivers one notice', async t => {
  const { verifyLinkedWithdrawal, proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  await verifyLinkedWithdrawal({ ...linkedProposalFixture(t, proofScope), invocation, owner, tables, grants, outbox, notices, fixtureHash, latch });
});

for (const author of ['publisher', 'provider']) test('FR00-92 candidate gateway switches proof access for ' + author, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyOrdinaryDecisions } = require('./helpers/fr00-91-ordinary-decision.cjs');
  const fixture = linkedProposalFixture(t, proofScope, true);
  await verifyOrdinaryDecisions({ ...fixture, invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch, fixtureHash },
  author === 'publisher' ? invocation : fixture.applicant);
});

test('FR00-92 content-first binding and the next revision use current terms and preserve other stages', async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyRevisionChain } = require('./helpers/fr00-91-ordinary-decision.cjs');
  const scene = { ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch };
  for (const author of [invocation, scene.applicant]) {
    for (const decision of ['同意', '拒绝']) await verifyRevisionChain(scene, author, decision);
  }
});

for (const mode of ['eligibility', 'deadlines', 'overlap', 'atomicity', 'races']) test('FR00-94 synthetic supplement: ' + mode, async t => {
  const { verifySupplement } = require('./helpers/fr00-94-supplement.cjs');
  await verifySupplement({ f: fixture(t, 'repair'), shared: loaded.exports, tables, latch }, mode);
});

for (const mode of ['eligibility', 'deadlines', 'races', 'atomicity']) test('FR00-95 repair candidate supplement: ' + mode, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyCandidateSupplement } = require('./helpers/fr00-95-supplement.cjs');
  await verifyCandidateSupplement({ ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch }, mode);
});

for (const sameKey of [true, false]) test('FR00-133 two clients, ' + (sameKey ? 'same key' : 'different keys') +
  ', lost response and revised fee', { timeout: 10000 }, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { candidateSupplementFixture, start, hour, until } = require('./helpers/fr00-95-supplement.cjs');
  const fixture = linkedProposalFixture(t, proofScope, true);
  const { f, applicant, fees, stages, collections } = fixture;
  const { gateway, bindSupplement, mapping, open, send, lookup, unchanged, scan } = candidateSupplementFixture({
    ...fixture, invocation, owner, tables, grants, outbox, environmentId, proofScope,
  });
  const other = bindSupplement();
  const data = await open('133');
  await data.end();
  f.setClock(start - 100);
  const base = await data.submit(data.propose('first', '10.10'));
  f.setClock(start);
  const left = { ...data.decide('confirm', base.feeVersionId), requestId: 'client-a' };
  const right = { ...data.decide(sameKey ? 'confirm' : 'other', base.feeVersionId), requestId: 'client-b' };
  const decide = (request, target) => send('fee', request, { ...applicant }, target);
  const readOnly = async work => {
    const { result, writes } = await unchanged(work);
    assert.deepEqual(writes, []);
    return result;
  };
  const query = request => readOnly(() => lookup('fee', request, applicant, other, 'query-' + request.requestId));
  const receipts = () => f.all(collections.idempotency).filter(row => row.operation === 'fee.decide');
  const notices = () => f.all(outbox).filter(row => row.result === 'fee-approved');
  const checkEffects = (request, count, serviceFen) => {
    assert.equal(receipts().length, count);
    const receipt = receipts().find(row => row.objectId === request.objectId);
    assert.equal(receipt.requestId, request.requestId);
    assert.equal(receipt.accountId, 'applicant');
    assert.equal(notices().length, count * 2);
    assert.deepEqual(notices().filter(row => row.receiptId === receipt._id).map(row => row.recipientId).sort(), ['applicant', owner].sort());
    const admissions = f.all(mapping.admissions);
    assert.equal(admissions.length, count);
    assert.ok(admissions.every(row => row.state === 'processed'));
    assert.equal(admissions.find(row => row.target === request.objectId).requestId, request.requestId);
    assert.equal(data.readTrade().pendingFeeId, null);
    assert.equal(data.readTrade().supplementDecisionAdmissionId, null);
    assert.equal(f.read(stages, base.stageId).activeVersionId, request.objectId);
    assert.equal(f.read(fees, request.objectId).state, 'effective');
    assert.equal(f.read(fees, request.objectId).version, 2);
    const { firstEffectiveAt, supplementUntil, expenseFen } = data.balance();
    assert.deepEqual([firstEffectiveAt, supplementUntil, data.balance().serviceFen, expenseFen], [start, until, serviceFen, 200]);
    assert.equal(f.all(mapping.commissions).length, 0);
  };

  // The publisher cannot decide or retrieve the applicant's operation.
  assert.equal((await readOnly(() => send('fee', left, invocation, other))).error.code, 'FEE_NOT_VISIBLE');
  assert.equal((await readOnly(() => lookup('fee', left, invocation, other))).error.code, 'FEE_NOT_VISIBLE');

  // Both transactions have staged admission against the same pending snapshot before either commits.
  const both = latch();
  const snapshots = [];
  f.onCommit(async session => {
    if (![...session.writes.values()].some(row => row.state === 'received' && row.operation === 'fee.decide')) return;
    snapshots.push(session.snapshot.get(fees + '/' + base.feeVersionId));
    if (snapshots.length === 2) both.release();
    await both.waiting;
  });
  const results = await Promise.all([decide(left, gateway), decide(right, other)]);
  f.onCommit(undefined);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[0], snapshots[1]);
  assert.deepEqual([snapshots[0].state, snapshots[0].version], ['pending', 1]);
  assert.deepEqual(results.map(result => result.status).sort(), ['succeeded', 'unknown']);
  const winner = results.find(result => result.status === 'succeeded');
  const accepted = winner.requestId === left.requestId ? left : right;
  const rival = accepted === left ? right : left;
  checkEffects(accepted, 1, 1010);
  const rivalQuery = await query(rival);
  if (sameKey) assert.deepEqual(rivalQuery.value.original, winner);
  else assert.equal(rivalQuery.status, 'unknown');
  assert.deepEqual(await readOnly(() => decide({ ...accepted, requestId: 'replay' }, other)), winner);
  const changed = { ...accepted, requestId: 'changed', payload: { decision: '拒绝' } };
  assert.equal((await readOnly(() => decide(changed, other))).error.code, 'OPERATION_KEY_CONFLICT');
  const repeat = { ...accepted, requestId: 'duplicate', operationKey: 'new-key' };
  assert.equal((await readOnly(() => decide(repeat, other))).error.code, 'FEE_VERSION_STALE');

  f.setClock(start + hour);
  const next = await data.submit(data.propose('revision', '20.10', base));
  assert.notEqual(next.feeVersionId, base.feeVersionId);
  assert.equal(f.read(fees, base.feeVersionId).state, 'effective');
  assert.equal(data.balance().serviceFen, 1010);
  const revision = data.decide('revised', next.feeVersionId);
  assert.equal((await query(revision)).status, 'unknown');
  assert.equal((await query({ ...revision, operationKey: accepted.operationKey })).status, 'unknown');
  assert.deepEqual((await query(accepted)).value.original, winner);
  // Drop only the response to the business commit, after the separate admission.
  f.onCommit(session => {
    if (session.writes.get(fees + '/' + next.feeVersionId)?.state !== 'effective') return;
    f.onCommit(undefined);
    return true;
  });
  assert.equal((await decide(revision, gateway)).status, 'unknown');
  checkEffects(revision, 2, 2010);
  assert.equal(f.read(fees, base.feeVersionId).state, 'superseded');
  const receiptId = receipts().find(row => row.objectId === revision.objectId)._id;
  // Hide only this receipt from the mock reader while the committed fee remains visible.
  f.setReadOverride((name, id, row) => name === collections.idempotency && id === receiptId ? false : row);
  try {
    assert.equal((await query(revision)).status, 'unknown');
  } finally {
    f.setReadOverride(undefined);
  }
  const recovered = (await query(revision)).value.original;
  assert.equal(recovered.requestId, revision.requestId);
  assert.equal(recovered.value.settlement.serviceFen, 2010);
  assert.deepEqual((await query(accepted)).value.original, winner);
  assert.equal(winner.value.settlement.serviceFen, 1010);
  assert.equal((await readOnly(() => lookup('fee', revision, invocation, other))).status, 'rejected');
  f.setClock(until + 1);
  const main = await scan(data.tradeId);
  assert.deepEqual([main.value.basisFen, main.value.commissionFen], [2010, 101]);
  assert.deepEqual(await readOnly(() => scan(data.tradeId, other)), main);
  assert.equal(f.all(mapping.commissions).length, 1);
});

test('Single-trade commission requires sealed ingress before any business write', { timeout: 10000 }, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { candidateSupplementFixture, until, expiresAt } = require('./helpers/fr00-95-supplement.cjs');
  const { batchPorts } = require('./helpers/fr00-97-batch-scan.cjs');
  const scene = linkedProposalFixture(t, proofScope, true);
  const { f, runtime, notifications } = scene;
  const ctx = { ...scene, invocation, owner, tables, grants, outbox, environmentId, proofScope,
    readDocument: readCloudBaseTransactionDocument };
  let host;
  const s = candidateSupplementFixture(ctx, mapping => (host = batchPorts(ctx, mapping)).batch);
  const bind = (request, tradeId, batch) => loaded.exports.createCloudBaseRepairPublicGateway(f.database, {
    ...runtime, orders: notifications, expectedWechatAppId: appId, expectedEnvironmentId: environmentId,
    trusted: { ...runtime.publicRepair, fee: scene.fee, supplement: { ...s.supplement, batch },
      singleTradeTrial: { tradeId, feeId: request.objectId, publisherId: owner, applicantId: 'applicant',
        requestId: request.requestId, operationKey: request.operationKey, decisionDigest: fixtureHash([1, '同意', null, null]) } },
  });
  const scan = (target, tradeId) => target.scanRepairSupplement(tradeId, { ...s.job(tradeId, 'job.formCommission'), requestId: 'B3' });
  const readOnly = async (target, id = tradeId) => {
    const { result, writes } = await s.unchanged(() => scan(target, id));
    assert.deepEqual(writes, []);
    return result;
  };
  const data = await s.first('trial-coverage');
  const { tradeId } = data;
  const request = data.decide('approve', data.base.feeVersionId);
  f.setClock(until + 1);
  const missing = bind(request, tradeId);
  const ordered = bind(request, tradeId, host.batch);
  const before = f.calls.length;
  const changed = await ordered.fee({ ...request, payload: { decision: '拒绝' } }, scene.applicant);
  assert.equal(changed.status, 'rejected');
  assert.equal(f.calls.length, before);
  assert.deepEqual(await readOnly(missing), { status: 'deferred' });
  assert.deepEqual(await readOnly(ordered), { status: 'deferred' });
  await host.seal(tradeId, until - 1);
  assert.deepEqual(await readOnly(ordered), { status: 'deferred' });
  await host.seal(tradeId, until, true);
  assert.deepEqual(await readOnly(ordered), { status: 'deferred' });
  await host.seal(tradeId, until);
  const table = 'synthetic_fr97_trade_order';
  const sealed = f.read(table, tradeId);
  assert.equal(sealed.sequence, f.all(s.mapping.admissions).length);
  for (const invalid of [{ tradeId: 'other' }, { through: until + 2 }, { sequence: -1 }, { pending: undefined }]) {
    f.seed(table, tradeId, { ...sealed, ...invalid });
    assert.deepEqual(await readOnly(ordered), { status: 'deferred' });
  }
  f.seed(table, tradeId, sealed);
  const both = latch();
  let attempts = 0;
  f.onCommit(async session => {
    if (!session.writes.has(s.mapping.commissions + '/' + tradeId)) return;
    if (++attempts === 2) both.release();
    await both.waiting;
  });
  const rival = bind(request, tradeId, host.batch);
  const results = await Promise.all([scan(ordered, tradeId), scan(rival, tradeId)]);
  f.onCommit(undefined);
  assert.deepEqual(results.map(result => result.status).sort(), ['succeeded', 'unknown']);
  const main = results.find(result => result.status === 'succeeded');
  assert.deepEqual([main.value.basisFen, main.value.commissionFen], [1010, 51]);
  assert.deepEqual(f.all(s.mapping.commissions).map(row => row._id), [tradeId]);
  assert.deepEqual(await readOnly(ordered), main);
  assert.deepEqual(await readOnly(missing), main);

  const revised = await s.revised('trial-revision');
  const revision = revised.decide('confirm', revised.next.feeVersionId);
  f.setClock(expiresAt + 1);
  assert.deepEqual(await readOnly(bind(revision, revised.tradeId), revised.tradeId), { status: 'deferred' });
  await host.seal(revised.tradeId, expiresAt - 1);
  const revisionScan = bind(revision, revised.tradeId, host.batch);
  assert.deepEqual(await readOnly(revisionScan, revised.tradeId), { status: 'deferred' });
  assert.equal(f.read(scene.fees, revision.objectId).state, 'pending');
  await host.seal(revised.tradeId, expiresAt);
  assert.equal((await scan(revisionScan, revised.tradeId)).status, 'succeeded');
  assert.equal(f.read(scene.fees, revision.objectId).state, 'expired');
});

test('FR00-134 B-1 replays the three FR00-111 business snapshots without a concurrent decision', async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { expiresAt } = require('./helpers/fr00-95-supplement.cjs');
  const { verifyCandidateBatch } = require('./helpers/fr00-97-batch-scan.cjs');
  const scene = linkedProposalFixture(t, proofScope, true);
  const { f, trades, settlements, fees } = scene;
  const admissions = 'synthetic_fr95_admissions';
  const commissions = 'synthetic_fr95_commissions';
  const ordering = 'synthetic_fr97_trade_order';
  const snapshots = [];
  let gateway;
  const stub = requester.request;
  const capture = {
    ...scene, invocation, owner, tables, grants, outbox, environmentId, proofScope, latch, demands,
    readDocument: readCloudBaseTransactionDocument,
    createIdempotencyDocumentId: loaded.exports.createIdempotencyDocumentId,
    bind(...args) {
      const target = scene.bind(...args);
      gateway ??= target;
      return target;
    },
    f: {
      ...f,
      onCommit(callback) {
        f.onCommit(session => {
          const keys = [...session.writes.keys()];
          if (keys.some(key => key.startsWith(admissions + '/') || key.startsWith(commissions + '/'))) {
            snapshots.push(structuredClone(session.snapshot));
          }
          return callback(session);
        });
      },
    },
  };
  await verifyCandidateBatch(capture, 'triple SDK guard');
  assert.equal(snapshots.length, 3);
  // Replay only the captured committed state after the original transactions have ended.
  requester.request = stub;
  f.onCommit(undefined);
  const [beforeAdmission, beforeDecision, beforeCommission] = snapshots;
  const restore = snapshot => {
    f.useFreshStore();
    for (const [key, row] of snapshot) f.seed(key.split('/')[0], row._id, structuredClone(row));
    const [trade] = f.all(trades);
    const tradeId = trade._id;
    const admission = f.all(admissions).find(row => row.sequence === 2);
    assert.equal(f.all(commissions).length, 0);
    f.setClock(expiresAt + 1);
    const scan = requestId => gateway.scanRepairSupplement(tradeId,
      { source: 'internal-job', environmentId, scope: 'job.formCommission', tradeId, requestId });
    return { trade, tradeId, admission, scan };
  };
  for (const [id, snapshot, expectedCalls] of [['B1', beforeAdmission, 10], ['B2', beforeDecision, 4]]) {
    const { trade, tradeId, admission, scan } = restore(snapshot);
    assert.equal(f.read(settlements, tradeId).serviceFen, 1010);
    assert.equal(f.read(fees, trade.pendingFeeId).state, 'pending');
    if (id === 'B1') {
      assert.equal(admission, undefined);
      assert.equal(trade.supplementDecisionAdmissionId, null);
      assert.equal(f.read(ordering, tradeId).through, expiresAt - 1);
    } else {
      assert.deepEqual([admission.state, admission.receivedAt], ['received', expiresAt]);
      assert.equal(trade.supplementDecisionAdmissionId, admission._id);
    }
    const offset = f.calls.length;
    assert.equal((await scan(id)).status, 'deferred');
    const calls = f.calls.slice(offset);
    assert.equal(calls.length, expectedCalls);
    assert.ok(calls.some(call => call.action === 'database.getDocument' && call.name === trades));
    assert.equal(calls.some(call => /insertDocument|modifyDocument/.test(call.action)), false);
    assert.deepEqual(f.snapshotKeys(), new Set(snapshot.keys()));
    for (const [key, row] of snapshot) assert.deepEqual(f.read(key.split('/')[0], row._id), row);
  }
  const { tradeId, admission, scan } = restore(beforeCommission);
  assert.equal(admission.state, 'processed');
  assert.equal(f.read(settlements, tradeId).serviceFen, 2010);
  const result = await scan('B3');
  assert.equal(result.status, 'succeeded');
  assert.deepEqual([result.value.basisFen, result.value.commissionFen], [2010, 101]);
  const offset = f.calls.length;
  assert.deepEqual(await scan('B3-replay'), result);
  assert.equal(f.calls.slice(offset).some(call => /insertDocument|modifyDocument/.test(call.action)), false);
  assert.deepEqual(f.all(commissions).map(row => row._id), [tradeId]);
});

for (const mode of ['pagination', 'resume', 'admission races', 'pre-commit boundary']) test('FR00-96 synthetic batch supplement: ' + mode, { timeout: 10000 }, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyBatchScan } = require('./helpers/fr00-96-batch-scan.cjs');
  await verifyBatchScan({ ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch, demands, shared: loaded.exports, readDocument: readCloudBaseTransactionDocument }, mode);
});

const batchCases = [
  ['FR00-97', ['pagination', 'resume', 'coverage', 'budget', 'takeover', 'park failure', 'admission recovery']],
  ['FR00-98', ['pagination counts', 'lookup counts']],
  ['FR00-109', ['host separation']],
  ['FR00-110', ['single trade SDK guard', 'committed admission SDK guard', 'unknown SDK guard']],
  ['FR00-111', ['triple SDK guard', 'triple unknown SDK guard', 'triple missing receipt SDK guard']],
  ['FR00-134', ['triple B-1 overlap SDK guard', 'trial native read-only overlap SDK guard',
    'triple single-request scan SDK guard', 'triple single-request scan lost reply SDK guard',
    ...['accepted', 'lost', 'mismatch', 'stop', 'revoke'].map(state => 'trial native bound scan ' + state + ' SDK guard'),
    'trial native late scan B1 SDK guard', 'trial native late scan B2 SDK guard']],
  ['FR00-112', ['trial SDK guard', 'trial unknown SDK guard', 'trial missing SDK guard', 'trial expired SDK guard',
    'trial mismatched SDK guard', 'trial unauthorized SDK guard', 'trial revoked SDK guard', 'existing trade SDK guard']],
  ['FR00-113', ['trial host SDK guard', 'trial contention SDK guard', 'trial restart SDK guard',
    'trial limit SDK guard', 'trial unknown read limit SDK guard', 'trial lost ledger SDK guard']],
  ['FR00-114', ['trial anchor SDK guard', 'trial replay SDK guard']],
  ['FR00-115', ['trial bounded SDK guard', 'trial bounded unknown SDK guard']],
  ['FR00-116', ['trial native SDK guard', 'trial native unknown SDK guard', 'trial native configuration SDK guard',
    ...['B1', 'B2', 'B3'].map(id => 'trial native ' + id + ' limit SDK guard'),
    ...['duplicate', 'foreign', 'batch', 'update', 'upsert', 'set', 'remove', 'B1', 'B2'].map(id => 'trial native ' + id + ' denied SDK guard')]],
  ['FR00-117', ['trial native capacity SDK guard', 'trial native capacity loss after start SDK guard']],
  ['FR00-119', ['trial native capacity controlled window SDK guard']],
  ['FR00-121', ['snapshot recovery', 'low balance', 'lost control', 'failed stop', 'version during send',
    'eleventh segment'].map(name => 'trial native capacity ' + name + ' SDK guard')],
  ['FR00-122', ['trial native capacity lost stop acknowledgement SDK guard']],
  ['FR00-123', ['trial native entry SDK guard', 'trial native entry unknown SDK guard',
    'trial native entry failed stop SDK guard', 'trial native entry lost stop acknowledgement SDK guard',
    'trial native entry stop during send SDK guard']],
  ['FR00-124', ['trial native entry authorized SDK guard', 'trial native entry authorized unknown SDK guard',
    'trial native entry authorized stop during send SDK guard']],
];
for (const [card, modes] of batchCases) for (const mode of modes) test(card + ' candidate batch supplement: ' + mode, { timeout: 20000 }, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyCandidateBatch } = require('./helpers/fr00-97-batch-scan.cjs');
  await verifyCandidateBatch({ ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch, demands, readDocument: readCloudBaseTransactionDocument,
    createIdempotencyDocumentId: loaded.exports.createIdempotencyDocumentId,
    createRepairFeeService: loaded.exports.createRepairFeeService }, mode);
});

for (const mode of ['sequence', 'race', 'linked']) test('FR00-93 candidate gateway creates new fee stages: ' + mode, async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyNewStages } = require('./helpers/fr00-93-new-stages.cjs');
  const scene = { ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch };
  await verifyNewStages(scene, mode);
});

test('FR00-90 candidate gateway authorizes standalone proofs, withdraws and reuses grants on binding', async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyStandaloneProof } = require('./helpers/fr00-89-standalone-proof.cjs');
  await verifyStandaloneProof({ ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox,
    environmentId, proofScope, latch });
});

test('FR00-88 candidate uploads and binds proof files through both proposal orders and revokes access', async t => {
  const { proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  const { verifyProofUpload } = require('./helpers/fr00-88-proof-upload.cjs');
  await verifyProofUpload({ ...linkedProposalFixture(t, proofScope, true), invocation, owner, tables, grants, outbox, environmentId, proofScope });
});

test('FR00-87 candidate issues and rechecks scoped proof tickets across linked withdrawals', async t => {
  const { verifyProofAccess, proofScope } = require('./helpers/fr00-85-linked-withdrawal.cjs');
  await verifyProofAccess({ ...linkedProposalFixture(t, proofScope), invocation, owner, tables, grants, bindingId });
});

test('FR00-84 independent proposal withdrawal keeps the active agreement and both historical receipts', async t => {
  const { f, gateway, journey, applicant, visitor, trades, changes, fees, stages, settlements, termsCollection,
    proposalFacts, collections, send, lookup, deliver, list, now } = linkedProposalFixture(t);
  const calls = {};
  for (const module of ['trade', 'fee']) {
    const isChange = module === 'trade';
    const name = isChange ? changes : fees;
    const operation = isChange ? 'withdrawChange' : 'withdraw';
    const propose = isChange ? 'proposeChange' : 'propose';
    for (const author of [invocation, applicant]) {
      const reviewer = author === invocation ? applicant : invocation;
      const actor = author === invocation ? owner : 'applicant';
      const recipient = author === invocation ? 'applicant' : owner;
      const { tradeId, termsId } = await journey('84-' + module + actor);
      const stageId = 'stage-' + tradeId;
      const activeVersionId = 'active-' + tradeId;
      f.seed(stages, stageId, { tradeId, activeVersionId });
      f.seed(fees, activeVersionId, { tradeId, stageId, version: 1, state: 'effective', serviceFen: 50, expenseFen: 0 });
      f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', serviceFen: 50 });
      const trade = f.read(trades, tradeId);
      const scope = { _id: tradeId, complete: true, allowed: true, withdrawalSafe: true, kind: 'ordinary', actor, reviewer: recipient,
        tradeId, tradeVersion: trade.version, termsId, counterpartVersion: null, pendingChangeId: null, pendingFeeId: null, otherStagesFen: 0 };
      f.seed(proposalFacts, tradeId, scope);
      const original = () => [f.read(termsCollection, termsId), f.read(fees, activeVersionId), f.read(stages, stageId),
        f.read(settlements, tradeId), f.all(grants).filter(grant => grant.tradeId === tradeId)];
      const initial = original();
      const snapshot = () => [f.businessState(), f.all(changes), f.all(fees), f.all(termsCollection), f.all(stages), f.all(settlements),
        f.all(proposalFacts), f.all(collections.idempotency), f.all(tables.controls), f.all(outbox), f.all(notices)];
      const history = [];
      for (const cycle of [1, 2]) {
        const key = '84-' + module + actor + cycle;
        const proposal = { protocolVersion: 1, objectId: tradeId, operation: propose, requestId: key, operationKey: key,
          expectedVersion: f.read(trades, tradeId).version, payload: isChange ? { baseTermsId: termsId, proposal: { content: '履约文本' + cycle } }
            : { stageId, baseFeeVersionId: activeVersionId, name: '工时', willingToAdvance: false,
              items: [{ kind: '服务费', name: '人工', amountYuan: cycle + '.00' }] } };
        const proposed = await send(module, proposal, author);
        assert.equal(proposed.status, 'succeeded');
        const objectId = proposed.value.changeId ?? proposed.value.feeVersionId;
        const request = { protocolVersion: 1, objectId, operation, requestId: key + '-withdraw', operationKey: key,
          expectedVersion: proposed.value.version, payload: {} };
        const withdraw = (input = request, caller = author) => send(module, input, caller);
        const recover = caller => lookup(module, objectId, operation, key, caller);
        const post = async (path, input) => JSON.parse((await gateway.http('POST', '/api/v1/' + path, JSON.stringify(input), author)).body);
        const pending = f.read(name, objectId);
        const facts = f.read(proposalFacts, tradeId);
        const pendingTrade = f.read(trades, tradeId);
        const before = snapshot();
        for (const caller of [reviewer, visitor]) {
          assert.equal((await withdraw(request, caller)).status, 'rejected');
          assert.equal((await recover(caller)).status, 'rejected');
        }
        for (const patch of [{ expectedVersion: 2 }, { expectedVersion: undefined }, { payload: { actor } },
          { payload: [] }, { objectId: tradeId }, { operationKey: '' }]) {
          assert.equal((await withdraw({ ...request, ...patch })).status, 'rejected');
        }
        assert.equal((await withdraw({ ...request, expectedVersion: 2 })).error.code, isChange ? 'CHANGE_CLOSED' : 'FEE_ALREADY_DECIDED');
        assert.equal((await recover(author)).status, 'unknown');
        assert.deepEqual(snapshot(), before);
        if (cycle === 1) {
          for (const patch of [{ allowed: false }, { complete: false }, { withdrawalSafe: false }, { withdrawalSafe: undefined },
            { kind: 'first-supplement' }, { tradeVersion: trade.version }, { actor: recipient }, { termsId: 'other' },
            { counterpartVersion: 2 }, { pendingFeeId: 'other' }, { pendingChangeId: 'other' }]) {
            f.seed(proposalFacts, tradeId, { ...facts, ...patch });
            assert.equal((await withdraw()).status, 'rejected');
          }
          f.seed(proposalFacts, tradeId, facts);
          for (const patch of [{ tradeId: 'other' }, { authorId: recipient }, { expiresAt: now() }, { state: 'rejected' },
            { linkedChangeId: 'other' }, { feeVersionId: 'other' }, ...(isChange ? [{ baseTermsId: 'other' }, { imageIds: ['proof'] }]
              : [{ stageId: 'other' }, { items: [{ ...pending.items[0], proofIds: ['proof'] }] }])]) {
            f.seed(name, objectId, { ...pending, ...patch });
            assert.equal((await withdraw()).status, 'rejected');
          }
          f.seed(name, objectId, pending);
          for (const patch of [{ contactAccessVersion: 2 }, { state: 'ended' }, { pendingFeeId: 'other' }, { termsId: 'other' }]) {
            f.seed(trades, tradeId, { ...pendingTrade, ...patch });
            assert.equal((await withdraw()).status, 'rejected');
          }
          f.seed(trades, tradeId, pendingTrade);
          assert.deepEqual(snapshot(), before);
          for (const collection of [tables.controls, name, trades, proposalFacts]) {
            f.failUpdate(collection, 0);
            assert.equal((await withdraw()).status, 'unknown');
            f.failUpdate(undefined);
            assert.deepEqual(snapshot(), before);
          }
          for (const collection of [collections.idempotency, outbox]) {
            f.failInsert(collection);
            assert.equal((await withdraw()).status, 'unknown');
            f.failInsert(undefined);
            assert.deepEqual(snapshot(), before);
          }
          for (const collection of [name, trades, proposalFacts, termsCollection, collections.idempotency, ...(isChange ? [] : [stages, settlements, fees])]) {
            f.setReadOverride((table, id, stored) => table === collection && stored && (collection !== fees || id === activeVersionId) && f.calls.some(call =>
              call.transactionId === f.calls.at(-1).transactionId && call.name === proposalFacts && call.action === 'database.modifyDocument')
              ? { ...stored, tradeId: 'other' } : stored);
            assert.equal((await withdraw()).status, 'unknown');
            f.setReadOverride(undefined);
            assert.deepEqual(snapshot(), before);
          }
          const paused = latch(), resume = latch();
          f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
          const losing = withdraw({ ...request, operationKey: key + '-competing' });
          await Promise.race([paused.waiting, losing.then(() => assert.fail('withdrawal did not reach commit'))]);
          const offset = f.calls.length;
          assert.equal((await post(module + '/' + operation, request)).status, 'succeeded');
          calls[module] = f.calls.length - offset;
          resume.release();
          assert.equal((await losing).status, 'unknown');
          assert.equal((await lookup(module, objectId, operation, key + '-competing', author)).status, 'unknown');
        } else {
          f.onCommit(() => { f.onCommit(undefined); return true; });
          assert.equal((await withdraw()).status, 'unknown');
        }
        const offset = f.calls.length;
        const result = (await recover(author)).value.original;
        calls.lookup = f.calls.length - offset;
        assert.equal(f.calls.slice(offset).some(call => ['database.insertDocument', 'database.modifyDocument'].includes(call.action)), false);
        const tradeVersion = pendingTrade.version + 1;
        assert.deepEqual(result, { status: 'succeeded', requestId: request.requestId,
          value: { state: '撤回', version: 2, ...(isChange ? { tradeVersion } : {}) } });
        assert.deepEqual(f.read(name, objectId), { ...pending, version: 2, state: 'withdrawn', withdrawnAt: now() });
        assert.deepEqual(f.read(trades, tradeId), { ...pendingTrade, pendingFeeId: null, version: tradeVersion });
        assert.deepEqual(f.read(proposalFacts, tradeId), { ...scope, tradeVersion });
        assert.deepEqual(original(), initial);
        const events = f.all(outbox).filter(event => event.proposalId === objectId);
        assert.deepEqual(events.map(event => [event.result, event.sourceVersion, event.recipientId]), [
          [isChange ? 'change-proposed' : 'fee-proposed', 1, recipient], [isChange ? 'change-withdrawn' : 'fee-withdrawn', 2, recipient]]);
        history.push({ proposal, proposed, request, result, events });
        const committed = snapshot();
        assert.deepEqual(await withdraw({ ...request, requestId: 'retry' }), result);
        assert.equal((await withdraw({ ...request, expectedVersion: 2 })).error.code, 'OPERATION_KEY_CONFLICT');
        assert.equal((await withdraw({ ...request, operationKey: 'new', expectedVersion: 2 })).status, 'rejected');
        assert.deepEqual((await post('operation/getResult', { protocolVersion: 1, requestId: 'query', operation: 'getResult', objectId,
          payload: { module, originalOperation: operation, originalOperationKey: key } })).value.original, result);
        assert.deepEqual(snapshot(), committed);
      }
      for (const entry of history) {
        assert.deepEqual((await lookup(module, tradeId, propose, entry.proposal.operationKey, author)).value.original, entry.proposed);
        assert.deepEqual((await lookup(module, entry.request.objectId, operation, entry.request.operationKey, author)).value.original, entry.result);
        assert.deepEqual(await send(module, entry.proposal, author), entry.proposed);
        const [first, withdrawn] = entry.events;
        const receipt = f.read(collections.idempotency, withdrawn.receiptId);
        for (const patch of [{ accountId: recipient }, { objectId: 'other' }, { tradeId: 'other' }, { operation: 'fee.decide' },
          { withdrawnAt: now() + 1 }, { value: { ...receipt.value, state: '拒绝' } }]) {
          f.seed(collections.idempotency, receipt._id, { ...receipt, ...patch });
          assert.notEqual(await deliver(withdrawn._id), 'delivered');
        }
        f.seed(collections.idempotency, receipt._id, receipt);
        for (const event of [withdrawn, first]) {
          assert.equal(await deliver(event._id), 'delivered');
          assert.equal(await deliver(event._id), 'replayed');
          const message = f.all(notices).find(row => row.intentId === event._id);
          const visible = box => box.value.items.find(item => item.noticeId === message._id);
          const notice = visible(await list(reviewer));
          assert.equal(notice.template, event.result);
          assert.equal(visible(await list(author)), undefined);
          assert.equal(visible(await list(visitor)), undefined);
          const read = { protocolVersion: 1, requestId: 'read-84', objectId: notice.noticeId, operation: 'read',
            operationKey: 'read-84', expectedVersion: 1, payload: {} };
          assert.equal((await send('notification', read, author)).status, 'rejected');
          assert.equal((await send('notification', read, reviewer)).status, 'succeeded');
          assert.equal(await deliver(event._id), 'replayed');
          assert.equal(visible(await list(reviewer)).version, 2);
        }
      }
    }
  }
  assert.deepEqual(calls, { trade: 27, fee: 33, lookup: 6 });
  const doc = require('node:fs').readFileSync(join(__dirname, '../docs/fr00-84-repair-proposal-withdrawal.md'), 'utf8');
  for (const [label, count] of [['内容撤回', calls.trade], ['费用撤回', calls.fee], ['撤回原键查回', calls.lookup]]) {
    assert.ok(doc.includes(`| ${label} | ${count} |`), label);
  }
});

test('FR00-75 cancellation requires the other party and the current proposal, then rolls back or revokes atomically', async t => {
  const { f, journey, pending, changes, facts, trades, seedTrade, snapshot, terminal, assertRollback, applicant, list, deliver,
    measure, observed, post, query, cloud, collections } = lifecycleFixture(t);
  const { tradeId, dueAt } = await journey('cancel-75');
  const changeId = pending(tradeId, 'cancel');
  const command = { protocolVersion: 1, requestId: 'cancel-75', operationKey: 'cancel-75', objectId: changeId,
    operation: 'decideChange', expectedVersion: 1, payload: { decision: '同意' } };
  const cancel = () => post('trade/decideChange', command, applicant);
  for (const caller of [invocation, { ...invocation, openId: 'visitor' }, null]) {
    await assertRollback(() => post('trade/decideChange', command, caller));
  }
  for (const change of [{ expectedVersion: 2 }, { payload: { decision: '拒绝' } }, { payload: { decision: '同意', actor: owner } }]) {
    await assertRollback(() => post('trade/decideChange', { ...command, ...change }, applicant));
  }
  const proposal = f.read(changes, changeId);
  for (const change of [{ expiresAt: proposal.receivedAt }, { state: 'withdrawn' }, { baseTermsId: 'wrong' },
    { reviewerId: owner }, { authorId: 'visitor' }, { kind: 'extension' }]) {
    f.seed(changes, changeId, { ...proposal, ...change });
    await assertRollback(cancel);
  }
  f.seed(changes, changeId, proposal);
  const factsRow = f.read(facts, tradeId);
  f.seed(facts, tradeId, { ...factsRow, feeState: 'pending' });
  await assertRollback(cancel);
  seedTrade(tradeId, { openObjectionId: 'missing' });
  await assertRollback(cancel);
  seedTrade(tradeId, { openObjectionId: undefined });
  f.setClock(dueAt + 1);
  await assertRollback(cancel);
  f.setClock(dueAt);
  for (const collection of [changes, trades, grants]) {
    f.failUpdate(collection, 0);
    await assertRollback(cancel);
    f.failUpdate(undefined);
  }
  for (const collection of [outbox, collections.idempotency]) {
    f.failInsert(collection);
    await assertRollback(cancel);
    f.failInsert(undefined);
  }
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await measure('cancel', cancel)).status, 'unknown');
  const recovered = await measure('query', () => query('trade', command, applicant));
  assert.equal(recovered.value.original.value.state, 'approved');
  assert.equal(f.read(changes, changeId).state, 'approved');
  await terminal(tradeId, 'cancelled');
  const after = snapshot();
  assert.deepEqual(await cloud('trade', { ...command, requestId: 'retry' }, applicant), recovered.value.original);
  assert.equal((await query('trade', command, invocation)).status, 'unknown');
  await assertRollback(() => post('trade/decideChange', { ...command, payload: { ...command.payload, keepIncurredFee: true } }, applicant));
  assert.deepEqual(snapshot(), after);
  const events = f.all(outbox).filter(event => event.result === 'trade-cancelled');
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(await deliver(event._id), 'delivered');
    assert.equal(await deliver(event._id), 'replayed');
  }
  for (const caller of [invocation, applicant]) assert.equal((await list(caller)).value.items[0].template, 'trade-cancelled');
  assertLifecycleTrace(observed, { cancel: ['对方确认取消', 32], query: ['取消原键查回', 6] });
});

test('FR00-75 verified phone changes cover the account scope, never revive grants and notify only the current counterparties', async t => {
  const { f, bundle, runtime, notifications, journey, pending, trades, facts, seedTrade, snapshot, assertRollback, applicant,
    contacts, contactVersions, scopes, proofs, objections, list, deliver, measure, observed, post, query, cloud, contact, collections, now } = lifecycleFixture(t);
  const active = await journey('active-75');
  const disputed = await journey('disputed-75', false);
  const cancelled = await journey('cancelled-75');
  const revoked = await journey('revoked-75');
  const changeId = pending(cancelled.tradeId, 'cancel', 'applicant');
  const decision = { protocolVersion: 1, requestId: 'cancel-before-phone', operationKey: 'cancel-before-phone', objectId: changeId,
    operation: 'decideChange', expectedVersion: 1, payload: { decision: '同意' } };
  assert.equal((await post('trade/decideChange', decision)).status, 'succeeded');
  seedTrade(disputed.tradeId, { openObjectionId: 'dispute-75' });
  const objection = { tradeId: disputed.tradeId, kind: 'delivery', state: 'active', openedBy: owner, receivedAt: now(),
    effectiveDeadline: disputed.dueAt, viewerId: 'applicant', neededFields: ['phone'] };
  f.seed(objections, 'dispute-75', objection);
  const revokedGrants = f.all(grants).filter(g => g.tradeId === revoked.tradeId && g.subjectId === owner);
  for (const grant of revokedGrants) {
    f.seed(grants, grant._id, { ...grant, state: grant.scope === 'trade-contact' ? 'revoked' : 'expired', revokedAt: now() });
  }
  const inactive = () => f.all(grants).filter(g => [revoked.tradeId, cancelled.tradeId].includes(g.tradeId) && g.subjectId === owner);
  const beforeInactive = inactive();
  const subjectGrantIds = account => f.all(grants).filter(grant => grant.subjectId === account && grant.state === 'active').map(grant => grant._id);
  const scope = { accountId: owner, complete: true, contactVersion: 5, otherAuthorizations: false,
    subjectGrantIds: subjectGrantIds(owner),
    tradeIds: [active.tradeId, disputed.tradeId, cancelled.tradeId, revoked.tradeId] };
  const command = { protocolVersion: 1, requestId: 'phone-75', operationKey: 'phone-75', objectId: owner,
    operation: 'bindPhone', expectedVersion: 1, payload: { phoneCode: 'proof-75' } };
  const bind = (request = command, caller = invocation) => post('account/bindPhone', request, caller);
  const bindCode = code => bind({ ...command, payload: { phoneCode: code } });
  for (const field of Object.keys(runtime.publicRepair.lifecycle).filter(field => field !== 'cancellationFee')) {
    const lifecycle = { ...runtime.publicRepair.lifecycle, [field]: undefined };
    assert.throws(() => bundle.bindLocalRuntime(f.database, notifications, { ...runtime,
      publicRepair: { ...runtime.publicRepair, lifecycle } }), /REPAIR_LIFECYCLE_INVALID_CONFIGURATION/);
  }
  for (const caller of [applicant, null, { ...invocation, openId: 'visitor' }]) await assertRollback(() => bind(command, caller));
  await assertRollback(() => bind({ ...command, expectedVersion: 2 }));
  await assertRollback(() => bind({ ...command, payload: { phone: '00000000030' } }));
  await assertRollback(bind);
  for (const change of [{ complete: false }, { accountId: 'other' }, { otherAuthorizations: true }, { contactVersion: 4 },
    { tradeIds: [active.tradeId, active.tradeId] }, { tradeIds: ['missing'] }, { tradeIds: [active.tradeId] },
    { subjectGrantIds: undefined }, { subjectGrantIds: [] }, { subjectGrantIds: subjectGrantIds('applicant') },
    { subjectGrantIds: [...scope.subjectGrantIds, 'unknown-grant'] }, { subjectGrantIds: [...scope.subjectGrantIds, scope.subjectGrantIds[0]] }]) {
    f.seed(scopes, owner, { ...scope, ...change });
    await assertRollback(bind);
  }
  f.seed(scopes, owner, scope);
  const viewerMeta = f.read(contactVersions, 'applicant');
  f.seed(contactVersions, 'applicant', { ...viewerMeta, active: false });
  await assertRollback(bind);
  f.seed(contactVersions, 'applicant', viewerMeta);
  f.seed(objections, 'dispute-75', { ...objection, tradeId: active.tradeId });
  await assertRollback(bind);
  f.seed(objections, 'dispute-75', objection);
  assert.deepEqual(proofs, []);
  for (const code of ['invalid-proof', 'wrong-owner', 'unconfirmed', 'unverified', 'expired', '00000000030']) {
    await assertRollback(() => bindCode(code));
  }
  for (const collection of [contacts, contactVersions, grants]) {
    f.failUpdate(collection, 0);
    await assertRollback(() => bindCode('failure-' + collection));
    f.failUpdate(undefined);
  }
  for (const collection of [outbox, collections.idempotency]) {
    f.failInsert(collection);
    await assertRollback(() => bindCode('failure-' + collection));
    f.failInsert(undefined);
  }
  const before = snapshot();
  assert.deepEqual((await contact(active.tradeId, '交易联系', applicant)).value, { phone: '00000000010', wechatHandle: 'synthetic-wechat' });
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await measure('phone', bind)).status, 'unknown');
  const recovered = await measure('phoneQuery', () => query('account', command));
  assert.deepEqual(recovered.value.original.value, { maskedPhone: '000****0030', contactVersion: 6, version: 2, verifiedAt: now() });
  assert.notDeepEqual(snapshot(), before);
  const after = snapshot();
  assert.deepEqual(await measure('phoneReplay', () => bind({ ...command, requestId: 'retry' })), recovered.value.original);
  await assertRollback(() => bindCode('different-proof'));
  assert.deepEqual(snapshot(), after);
  assert.equal(proofs.filter(code => code === 'proof-75').length, 1);
  assert.equal(proofs.includes('different-proof'), false);
  assert.equal((await query('account', command, applicant)).status, 'rejected');
  assert.deepEqual(inactive(), beforeInactive);
  assert.deepEqual((await contact(active.tradeId, '交易联系', applicant)).value, { phone: '00000000030', wechatHandle: 'synthetic-wechat' });
  assert.deepEqual((await contact(disputed.tradeId, '交易联系', applicant)).value, { phone: '00000000030' });
  assert.equal((await contact(active.tradeId, '履约地址', applicant)).value.serviceAddress.phone, '00000000001');
  for (const trade of [cancelled, revoked]) assert.equal((await contact(trade.tradeId, '交易联系', applicant)).error.code, 'GRANT_EXPIRED');
  assert.equal((await contact(active.tradeId, '交易联系', { ...invocation, openId: 'visitor' })).error.code, 'GRANT_EXPIRED');
  const ownerEvents = f.all(outbox).filter(event => event.result === 'phone-changed');
  assert.equal(ownerEvents.length, 2);
  assert.ok(ownerEvents.every(event => event.recipientId === 'applicant'));
  assert.deepEqual(new Set(ownerEvents.map(event => event.tradeId)), new Set([active.tradeId, disputed.tradeId]));
  f.seed(objections, 'dispute-75', { ...objection, viewerId: owner });
  f.seed(scopes, 'applicant', { ...scope, accountId: 'applicant', contactVersion: 8, subjectGrantIds: subjectGrantIds('applicant') });
  const provider = { ...command, requestId: 'provider-75', objectId: 'applicant', operationKey: 'provider-75', payload: { phoneCode: 'provider-proof' } };
  assert.equal((await cloud('account', provider, applicant)).status, 'succeeded');
  assert.deepEqual((await contact(active.tradeId, '交易联系', invocation)).value, { phone: '00000000040' });
  assert.deepEqual((await contact(disputed.tradeId, '交易联系', invocation)).value, { phone: '00000000040' });
  const activeCancel = pending(active.tradeId, 'cancel', 'applicant');
  assert.equal((await post('trade/decideChange', { ...decision, objectId: activeCancel, requestId: 'later-cancel', operationKey: 'later-cancel' })).status, 'succeeded');
  const delayed = ownerEvents.find(event => event.tradeId === active.tradeId);
  assert.equal(await measure('lateDelivery', () => deliver(delayed._id)), 'delivered');
  assert.equal(await deliver(delayed._id), 'replayed');
  assert.equal((await contact(active.tradeId, '交易联系', applicant)).error.code, 'GRANT_EXPIRED');
  const events = f.all(outbox).filter(event => event.result === 'phone-changed');
  for (const event of events.filter(event => event._id !== delayed._id)) assert.equal(await deliver(event._id), 'delivered');
  for (const caller of [invocation, applicant]) {
    const inbox = await list(caller);
    assert.ok(inbox.value.items.every(n => n.template === 'phone-changed' && n.summary === '对方已更新联系电话'));
    assert.equal(inbox.value.items.length, caller === invocation ? 3 : 2);
    assert.doesNotMatch(JSON.stringify(inbox), /000000000|proof-|上门联系人|合成详址/);
  }
  assert.deepEqual((await list({ ...invocation, openId: 'visitor' })).value.items, []);
  assert.doesNotMatch(JSON.stringify([f.all(notices), f.all(outbox), f.all(collections.idempotency)]), /000000000|proof-|上门联系人|合成详址/);
  assert.doesNotMatch(JSON.stringify(f.calls), /proof-75|provider-proof/);
  assertLifecycleTrace(observed, { phone: ['账号换号，四笔交易', 56], phoneQuery: ['换号原键查回', 6],
    phoneReplay: ['换号同键重放', 6], lateDelivery: ['取消后延迟投递换号通知', 7] });
});

test('FR00-136 compares original-key recovery and duplicate submission for repair and errand selection', async (context) => {
  for (const kind of ['repair', 'errand']) {
    await context.test(kind, async (t) => {
      const f = fixture(t, kind);
      const [original] = await persistLocalJourney(f, kind);
      const start = f.calls.length;
      f.onCommit(() => { f.onCommit(undefined); return true; });
      assert.deepEqual(await f.entrypoints.submit(original, invocation),
        { status: 'unknown', requestId: original.requestId });
      const submissionCalls = f.calls.slice(start);
      assert.equal(submissionCalls.filter(({ action }) => action === 'database.commitTransaction').length, 1);
      const committed = f.businessState();
      const queryStart = f.calls.length;
      const recovered = await f.entrypoints.query({ ...original, requestId: 'lookup-original' }, invocation);
      assert.equal(recovered.status, 'succeeded');
      assert.equal(recovered.requestId, original.requestId);
      assert.equal(f.read('sp08_selection_trades', recovered.transactionId).applicationId, original.payload.applicationId);
      assert.equal(f.all('sp08_selection_trades').length, 1);
      assert.equal(f.all('sp08_selection_receipts').length, 1);
      assert.equal(f.all(grants).length, kind === 'errand' ? 3 : 2);
      assert.equal(f.all(outbox).length, 3);
      const duplicate = { ...original, requestId: 'duplicate-request', operationKey: 'different-key' };
      assert.deepEqual(await f.entrypoints.query(duplicate, invocation),
        { status: 'unknown', requestId: duplicate.requestId });
      assert.deepEqual(await f.entrypoints.query(original, { ...invocation, openId: 'provider' }),
        { status: 'rejected', requestId: original.requestId, code: 'forbidden' });
      const queryCalls = f.calls.slice(queryStart);
      assert.equal(queryCalls.some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
      const deniedStart = f.calls.length;
      await f.entrypoints.query(original, { ...invocation, openId: 'provider' });
      assert.equal(receiptWasRead(f.calls.slice(deniedStart)), false);
      const duplicateResult = await f.entrypoints.submit(duplicate, invocation);
      assert.deepEqual(duplicateResult, { status: 'rejected', requestId: duplicate.requestId, code: 'stale-or-invalid' });
      assert.deepEqual(f.businessState(), committed);
      assert.deepEqual(await f.entrypoints.query(original, invocation), recovered);
      assert.deepEqual(f.businessState(), committed);
    });
  }
});

test('FR00-137 checks errand publisher fee, acceptance, advance and recovery through local entrypoints', async (t) => {
  const f = fixture(t, 'errand');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: '137-publish', objectId: '137-errand',
    operation: 'errand.publish', operationKey: '137-publish', payload: { title: '社区服务', description: '请帮忙取送',
      community: '幸福社区', taskType: '取送物品', serviceFeeYuan: '12.30', attachmentAssetIds: [],
      pickupAddress: '测试取件处', deliveryAddress: '测试送达处', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  const provider = { ...invocation, openId: 'provider' };
  f.qualify('applicant');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  async function lostWrite(command, caller) {
    f.onCommit(() => { f.onCommit(undefined); return true; });
    assert.deepEqual(await f.writeEntrypoint(command, caller), { status: 'unknown' });
    const before = f.businessState();
    const offset = f.calls.length;
    const recovered = await f.writeQuery(command, caller);
    assert.equal(recovered.kind, 'replayed');
    assert.equal(f.calls.slice(offset).some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
    assert.deepEqual(f.businessState(), before);
    const replay = await f.writeEntrypoint(command, caller);
    assert.equal(replay.status, 'succeeded');
    assert.equal(replay.result.resultId, recovered.result.resultId);
    assert.deepEqual(f.businessState(), before);
    return recovered.result.resultId;
  }
  await lostWrite(publish, invocation);
  assert.equal(f.read(demands, publish.objectId).serviceFeeFen, 1230);
  const apply = { protocolVersion: 1, requestId: '137-apply', objectId: publish.objectId, operation: 'errand.apply',
    operationKey: '137-apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30',
      advanceTerms: { willingToAdvance: true, advanceLimitYuan: '50.00' } } };
  const beforeInvalid = f.businessState();
  for (const [payload, code] of [
    [{ ...apply.payload, acceptedServiceFeeYuan: '12.31' }, 'write-failed'],
    [{ ...apply.payload, acceptedServiceFeeYuan: '50.00' }, 'write-failed'],
    [{ ...apply.payload, advanceTerms: { willingToAdvance: true, advanceLimitYuan: '0' } }, 'invalid-command'],
    [{ ...apply.payload, serviceFeeYuan: '50.00' }, 'invalid-command'],
  ]) {
    const offset = f.calls.length;
    assert.deepEqual(await f.writeEntrypoint({ ...apply, payload }, provider), { status: 'rejected', code });
    assert.deepEqual(f.businessState(), beforeInvalid);
    assert.equal(f.calls.slice(offset).some(({ name, action }) => name === applications && action === 'database.insertDocument'), false);
  }
  assert.equal((await f.writeEntrypoint(apply, invocation)).status, 'rejected');
  const applicationId = await lostWrite(apply, provider);
  assert.equal(f.read(applications, applicationId).acceptedServiceFeeFen, 1230);
  const privateApplication = f.read('sp08_fr00_26_application_private_candidate', f.read(applications, applicationId).activeRevisionId);
  assert.deepEqual(privateApplication.advanceTerms, { willingToAdvance: true, advanceLimitFen: 5000 });
  assert.equal(privateApplication.acceptedServiceFeeFen, 1230);
  const afterApply = f.businessState();
  assert.deepEqual(await f.writeQuery(apply, invocation), { kind: 'unknown' });
  assert.deepEqual(await f.writeQuery({ ...apply, payload: { ...apply.payload, acceptedServiceFeeYuan: '12.31' } }, provider),
    { kind: 'payload-mismatch' });
  assert.deepEqual(await f.writeEntrypoint({ ...apply, payload: { ...apply.payload, acceptedServiceFeeYuan: '12.31' } }, provider),
    { status: 'rejected', code: 'write-failed' });
  assert.deepEqual(f.businessState(), afterApply);
  const select = { protocolVersion: 1, requestId: '137-select', objectId: publish.objectId, operation: 'request.select',
    operationKey: '137-select', expectedVersion: 1, payload: { applicationId, acceptedTimeVersion: 1,
      applicationVersion: 1, applicationRevisionId: fixtureApplicationRevisionId(applicationId, 1) } };
  const savedApplication = f.read(applications, applicationId);
  const savedDemand = f.read(demands, publish.objectId);
  f.seed(applications, applicationId, { ...savedApplication, acceptedServiceFeeFen: 1231 });
  assert.equal((await f.entrypoints.submit(select, invocation)).code, 'stale-or-invalid');
  f.seed(applications, applicationId, savedApplication);
  f.seed(demands, publish.objectId, { ...savedDemand, serviceFeeFen: 1231 });
  assert.equal((await f.entrypoints.submit(select, invocation)).code, 'stale-or-invalid');
  f.seed(demands, publish.objectId, savedDemand);
  assert.equal(f.all('sp08_selection_trades').length, 0);
  assert.equal(f.all(grants).length, 0);
  assert.deepEqual(await f.entrypoints.submit(select, provider), { status: 'rejected', requestId: select.requestId, code: 'forbidden' });
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.entrypoints.submit(select, invocation), { status: 'unknown', requestId: select.requestId });
  const committed = f.businessState();
  const offset = f.calls.length;
  const selected = await f.entrypoints.query(select, invocation);
  assert.equal(selected.status, 'succeeded');
  assert.equal(f.read('sp08_selection_trades', selected.transactionId).applicationId, applicationId);
  assert.equal(f.all('sp08_selection_trades').length, 1);
  assert.equal(f.all('sp08_selection_receipts').length, 1);
  assert.equal(f.all(grants).length, 3);
  assert.equal(f.all(outbox).length, 2);
  assert.equal((await f.entrypoints.query(select, provider)).code, 'forbidden');
  assert.equal(f.calls.slice(offset).some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
  assert.deepEqual(await f.entrypoints.submit(select, invocation), selected);
  assert.equal((await f.entrypoints.submit({ ...select, operationKey: '137-new-key' }, invocation)).status, 'rejected');
  assert.deepEqual(f.businessState(), committed);
  const trade = f.read('sp08_selection_trades', selected.transactionId);
  assert.deepEqual(trade.commissionTerms, { rateBasisPoints: 300, capFen: null });
  assert.equal(loaded.exports.calculateCommissionFen(f.read(applications, applicationId).acceptedServiceFeeFen, trade.commissionTerms), 37);
  assert.equal(loaded.exports.calculateCommissionFen(1200, { rateBasisPoints: 1500, capFen: null }), 180);
});

test('FR00-138 rejects distinct-key active errand application through the write entrypoint', async (t) => {
  const f = fixture(t, 'errand');
  const [selection] = await persistLocalJourney(f, 'errand');
  const duplicate = { protocolVersion: 1, requestId: '137-second-apply', objectId: selection.objectId,
    operation: 'errand.apply', operationKey: '137-second-apply', expectedVersion: 1,
    payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30', advanceTerms: { willingToAdvance: false } } };
  const provider = { ...invocation, openId: 'provider' };
  const result = await f.writeEntrypoint(duplicate, provider);
  assert.equal(result.status, 'rejected');
  assert.equal(f.all(applications).filter(row => row.objectId === selection.objectId && row.applicantAccountId === 'applicant' && row.status === 'active').length, 1);
  assert.deepEqual(await f.writeQuery(duplicate, provider), { kind: 'unknown' });
});

test('FR00-138 covers errand withdrawal, reapplication, selection versions and original receipts', async (t) => {
  const f = fixture(t, 'errand');
  const [first, other] = await persistLocalJourney(f, 'errand');
  const applicant = { ...invocation, openId: 'provider' };
  const id = first.payload.applicationId;
  const main = f.read(applications, id);
  const original = { protocolVersion: 1, requestId: 'original', operationKey: 'apply-errand-application-1',
    objectId: first.objectId, operation: 'errand.apply', expectedVersion: 1,
    payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.3', advanceTerms: { willingToAdvance: false } } };
  const withdraw = { protocolVersion: 1, requestId: 'withdraw', operationKey: 'withdraw', objectId: id,
    operation: 'application.withdraw', expectedVersion: 1, payload: { roundId: main.roundId } };
  const initial = f.businessState();
  for (const [cmd, caller] of [[withdraw, invocation], [withdraw, { ...invocation, openId: 'visitor' }],
    [{ ...withdraw, payload: { roundId: 'wrong' } }, applicant], [{ ...withdraw, expectedVersion: 2 }, applicant]]) {
    assert.equal((await f.writeEntrypoint(cmd, caller)).status, 'rejected');
    assert.deepEqual(f.businessState(), initial);
  }
  for (const collection of [repair.collections.applicationRevisions, outbox, 'sp08_fr00_26_idempotency_candidate']) {
    f.failInsert(collection);
    assert.equal((await f.writeEntrypoint(withdraw, applicant)).status, 'rejected');
    assert.deepEqual(f.businessState(), initial);
  }
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.deepEqual(await f.writeEntrypoint(withdraw, applicant), { status: 'unknown' });
  assert.deepEqual(await f.writeQuery(withdraw, applicant), { kind: 'withdrawn', state: 'withdrawn', version: 2 });
  const withdrawn = f.businessState();
  assert.equal((await f.writeEntrypoint(original, applicant)).result.resultId, id);
  assert.deepEqual(f.businessState(), withdrawn);
  assert.equal((await f.entrypoints.submit(first, invocation)).code, 'stale-or-invalid');
  const reapply = { ...original, requestId: 'reapply', operationKey: 'reapply',
    payload: { ...original.payload, advanceTerms: { willingToAdvance: true, advanceLimitYuan: '50.00' } } };
  f.setClock(main.rankAt + 1000);
  f.failInsert(repair.collections.applicationRevisions);
  assert.equal((await f.writeEntrypoint(reapply, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), withdrawn);
  f.failInsert(undefined);
  const paused = latch(), resume = latch();
  f.pauseBeforeDemandRead(async () => { f.pauseBeforeDemandRead(undefined); paused.release(); await resume.waiting; });
  const pending = f.writeEntrypoint(reapply, applicant);
  await Promise.race([paused.waiting, pending.then(() => assert.fail('reapply did not pause'))]);
  const winner = { ...reapply, requestId: 'winner', operationKey: 'winner' };
  try { assert.equal((await f.writeEntrypoint(winner, applicant)).result.resultId, id); }
  finally { resume.release(); }
  assert.equal((await pending).status, 'rejected');
  assert.deepEqual(await f.writeQuery(reapply, applicant), { kind: 'unknown' });
  const current = f.read(applications, id);
  assert.equal(current.version, 3);
  assert.equal(current.rankAt, main.rankAt + 1000);
  assert.ok(current.rankAt > f.read(applications, other.payload.applicationId).rankAt);
  assert.equal(current.activeRevisionId, fixtureApplicationRevisionId(id, 3));
  assert.deepEqual(f.read('sp08_fr00_26_application_private_candidate', current.activeRevisionId).advanceTerms,
    { willingToAdvance: true, advanceLimitFen: 5000 });
  assert.deepEqual(f.read(demands, first.objectId).applicationIds, [id, other.payload.applicationId]);
  const offset = f.calls.length, beforeQuery = f.businessState();
  assert.equal((await f.writeQuery(original, applicant)).result.resultId, id);
  assert.equal((await f.writeQuery(winner, applicant)).result.resultId, id);
  assert.deepEqual(await f.writeQuery(winner, invocation), { kind: 'unknown' });
  assert.deepEqual(await f.writeQuery(withdraw, applicant), { kind: 'withdrawn', state: 'withdrawn', version: 2 });
  assert.deepEqual(f.businessState(), beforeQuery);
  assert.equal(f.calls.slice(offset).some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
  assert.equal((await f.entrypoints.submit(first, invocation)).code, 'stale-or-invalid');
  assert.equal((await f.entrypoints.submit({ ...first, payload: { applicationId: id, acceptedTimeVersion: 1 } }, invocation)).code, 'stale-or-invalid');
  const selected = await f.entrypoints.submit({ ...first, operationKey: 'current-select',
    payload: { ...first.payload, applicationVersion: 3, applicationRevisionId: current.activeRevisionId } }, invocation);
  assert.equal(selected.status, 'succeeded');
  assert.equal(f.read('sp08_selection_trades', selected.transactionId).applicationRevisionId, current.activeRevisionId);
  assert.equal((await f.writeEntrypoint({ ...withdraw, operationKey: 'late-withdraw', expectedVersion: 3 }, applicant)).status, 'rejected');
});

test('FR00-138 isolates rounds and refuses legacy or conflicting errand rosters without writes', async (t) => {
  const f = fixture(t, 'errand');
  const [first] = await persistLocalJourney(f, 'errand');
  const applicant = { ...invocation, openId: 'provider' };
  const demand = f.read(demands, first.objectId);
  const apply = { protocolVersion: 1, requestId: 'new-round', operationKey: 'new-round', objectId: first.objectId,
    operation: 'errand.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30',
      advanceTerms: { willingToAdvance: false } } };
  const { errandApplicationKeyVersion: omitted, ...legacy } = demand;
  for (const changed of [legacy, { ...demand, applicationIds: ['legacy-operation-key'] },
    { ...demand, applicationIds: [...demand.applicationIds, demand.applicationIds[0]] },
    { ...demand, applicationIds: demand.applicationIds.filter(id => id !== first.payload.applicationId) }]) {
    f.seed(demands, demand._id, changed);
    const before = f.businessState();
    assert.equal((await f.writeEntrypoint(apply, applicant)).status, 'rejected');
    assert.deepEqual(f.businessState(), before);
  }
  f.seed(demands, demand._id, { ...demand, round: 2, applicationIds: [] });
  const result = await f.writeEntrypoint(apply, applicant);
  assert.equal(result.status, 'succeeded');
  assert.notEqual(result.result.resultId, first.payload.applicationId);
  assert.notEqual(f.read(applications, result.result.resultId).roundId, f.read(applications, first.payload.applicationId).roundId);
  assert.equal((await f.entrypoints.submit(first, invocation)).code, 'stale-or-invalid');
});

test('FR00-138 overlaps first errand applications and preserves legacy receipt lookup', async (t) => {
  const f = fixture(t, 'errand');
  f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
  const publish = { protocolVersion: 1, requestId: 'publish', operationKey: 'publish', objectId: '138-race',
    operation: 'errand.publish', payload: { title: '社区服务', description: '请帮忙取送', community: '幸福社区',
      taskType: '取送物品', serviceFeeYuan: '12.30', attachmentAssetIds: [], pickupAddress: '测试取件处',
      deliveryAddress: '测试送达处', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  assert.equal((await f.writeEntrypoint(publish, invocation)).status, 'succeeded');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  const applicant = { ...invocation, openId: 'provider' };
  const apply = { protocolVersion: 1, requestId: 'first', operationKey: 'first', objectId: publish.objectId,
    operation: 'errand.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30',
      advanceTerms: { willingToAdvance: false } } };
  const paused = latch(), resume = latch();
  f.pauseBeforeDemandRead(async () => { f.pauseBeforeDemandRead(undefined); paused.release(); await resume.waiting; });
  const pending = f.writeEntrypoint(apply, applicant);
  await Promise.race([paused.waiting, pending.then(() => assert.fail('first application did not pause'))]);
  const winner = { ...apply, requestId: 'second', operationKey: 'second' };
  let result;
  try { result = await f.writeEntrypoint(winner, applicant); assert.equal(result.status, 'succeeded'); }
  finally { resume.release(); }
  assert.equal((await pending).status, 'rejected');
  assert.deepEqual(await f.writeQuery(apply, applicant), { kind: 'unknown' });
  assert.equal((await f.writeQuery(winner, applicant)).result.resultId, result.result.resultId);
  assert.equal(f.all(applications).filter(row => row.objectId === publish.objectId && row.status === 'active').length, 1);
  const demand = f.read(demands, publish.objectId);
  const main = f.read(applications, result.result.resultId);
  const receipt = f.all('sp08_fr00_26_idempotency_candidate').find(row => row.resultId === main._id);
  assert.match(receipt._id, /^idem_v1_[a-f0-9]{64}$/);
  // Historical operation-key application and receipt, as stored before the unique-key candidate.
  const legacyId = receipt._id;
  const { errandApplicationKeyVersion: marker, ...legacyDemand } = demand;
  f.seed(demands, demand._id, { ...legacyDemand, applicationIds: [legacyId] });
  f.seed(applications, legacyId, { objectId: demand._id, demandId: demand._id, round: 1, status: 'active',
    applicantAccountId: 'applicant', acceptedDemandVersion: 1, acceptedTimeVersion: 1, acceptedServiceFeeFen: 1230 });
  f.seed('sp08_fr00_26_idempotency_candidate', receipt._id, { ...receipt, resultId: legacyId });
  const before = f.businessState(), offset = f.calls.length;
  assert.deepEqual(await f.writeQuery(winner, applicant), { kind: 'replayed', result: { kind: 'application', resultId: legacyId } });
  assert.deepEqual(await f.writeQuery(winner, invocation), { kind: 'unknown' });
  assert.equal(f.calls.slice(offset).some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
  assert.deepEqual(f.businessState(), before);
  assert.equal((await f.writeEntrypoint(apply, applicant)).status, 'rejected');
  assert.deepEqual(f.businessState(), before);
  const select = { protocolVersion: 1, requestId: 'select', operationKey: 'select', objectId: demand._id,
    operation: 'request.select', expectedVersion: 1, payload: { applicationId: main._id, acceptedTimeVersion: 1 } };
  assert.equal((await f.entrypoints.submit(select, invocation)).status, 'rejected');
  f.seed(demands, demand._id, { ...demand, applicationIds: [...demand.applicationIds, legacyId] });
  assert.equal((await f.entrypoints.submit({ ...select, payload: { ...select.payload, applicationVersion: 1,
    applicationRevisionId: main.activeRevisionId } }, invocation)).status, 'rejected');
  f.seed(demands, demand._id, { ...legacyDemand, applicationIds: [main._id] });
  assert.equal((await f.entrypoints.submit(select, invocation)).status, 'rejected');
  const duplicateLegacyId = 'idem_v1_' + 'a'.repeat(64);
  f.seed(applications, duplicateLegacyId, { objectId: demand._id, round: 1, status: 'active',
    applicantAccountId: 'applicant', acceptedDemandVersion: 1, acceptedTimeVersion: 1, acceptedServiceFeeFen: 1230 });
  f.seed(demands, demand._id, { ...legacyDemand, applicationIds: [legacyId, duplicateLegacyId] });
  const legacySelection = { ...select, payload: { applicationId: legacyId, acceptedTimeVersion: 1 } };
  assert.equal((await f.entrypoints.submit(legacySelection, invocation)).status, 'rejected');
  f.seed(demands, demand._id, { ...legacyDemand, applicationIds: [legacyId] });
  assert.equal((await f.entrypoints.submit(legacySelection, invocation)).status, 'succeeded');
});

test('FR00-139 routes errand roster, acknowledgement and selection through the local gateway', async t => {
  const x = lifecycleFixture(t);
  const { f, bundle, config, notifications, profiles, policies, contactVersions, contacts } = x;
  const provider = { ...invocation, openId: 'provider' }, visitor = { ...invocation, openId: 'visitor' };
  f.seed(tables.bindings, bindingId('unrelated'), { appId, openId: 'unrelated', active: true, accountId: 'unrelated' });
  for (const accountId of ['applicant', 'other']) {
    f.qualify(accountId);
    f.seed(tables.controls, accountId, { accountId, revision: 0 });
    f.seed(profiles, 'errand-profile-' + accountId, { accountId, kind: 'errand', active: true, displayName: accountId });
    f.seed(policies, accountId + ':errand-policy', { accountId, policyId: 'errand-policy', kind: 'errand', active: true,
      configurationVersion: '2026-12-11', revision: 1, approvedBy: 'operator', basis: '服务费',
      effectiveAt: 1, expiresAt: null, rateBps: 300, capFen: null });
    f.seed(contactVersions, accountId, { accountId, contactVersion: 1, active: true, phoneVerification: 'verified' });
    f.seed(contacts, accountId, { accountId, contactVersion: 1, phone: '00000000020' });
  }
  let wx;
  const runtime = { ...config, getWXContext: () => wx, publicRepair: { ...config.publicRepair,
    readApplicantContext: async (_tx, accountId) => ({ accountId, profileId: 'errand-profile-' + accountId }) } };
  const gateway = bundle.bindLocalRuntime(f.database, { ...notifications, pageSize: 1 }, runtime);
  const cloud = (module, request, caller = invocation) => gateway.cloud({ module, request }, caller);
  const publish = { protocolVersion: 1, requestId: '139-pub', objectId: '139-demand', operation: 'errand.publish',
    operationKey: '139-pub', payload: { title: '社区服务', description: '请帮忙取送', community: '幸福社区',
      taskType: '取送物品', serviceFeeYuan: '12.30', attachmentAssetIds: [], pickupAddress: '私密取件',
      deliveryAddress: '私密送达', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } };
  assert.equal((await f.writeEntrypoint(publish, invocation)).status, 'succeeded');
  const roundId = f.read(demands, publish.objectId).currentRoundId;
  const apply = { protocolVersion: 1, requestId: '139-apply', objectId: publish.objectId, operation: 'errand.apply',
    operationKey: '139-apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30',
      advanceTerms: { willingToAdvance: true, advanceLimitYuan: '50.00' } } };
  const first = (await f.writeEntrypoint(apply, provider)).result.resultId;
  const second = (await f.writeEntrypoint({ ...apply, requestId: '139-other', operationKey: '139-other',
    payload: { ...apply.payload, advanceTerms: { willingToAdvance: false } } }, visitor)).result.resultId;
  const list = (caller, cursor) => cloud('application', { protocolVersion: 1, requestId: '139-list', objectId: roundId,
    operation: 'list', payload: cursor ? { cursor } : {} }, caller);
  const listWechat = caller => {
    wx = { APPID: appId, OPENID: caller.openId, ENV: environmentId, SOURCE: 'wx_client' };
    return gateway.wechat({ module: 'application', expectedAccountId: caller.openId === 'publisher' ? owner : caller.openId === 'provider' ? 'applicant' : 'other',
      request: { protocolVersion: 1, requestId: '139-wx-list', objectId: roundId, operation: 'list', payload: {} } }, caller);
  };
  const page = await list(invocation);
  assert.equal(page.status, 'succeeded', JSON.stringify(page));
  assert.ok(page.value.nextCursor);
  assert.equal((await list(invocation, page.value.nextCursor)).value.items.length, 1);
  assert.equal((await list(provider, page.value.nextCursor)).status, 'rejected');
  assert.deepEqual((await list(provider)).value.items.map(i => i.applicationId), [first]);
  assert.deepEqual((await list(visitor)).value.items.map(i => i.applicationId), [second]);
  assert.equal((await list({ ...invocation, openId: 'unbound' })).status, 'rejected');
  assert.equal((await list({ ...invocation, openId: 'unrelated' })).status, 'rejected');
  assert.doesNotMatch(JSON.stringify([page, await list(provider), await list(visitor)]),
    /私密取件|私密送达|00000000020|phone|pickupAddress|deliveryAddress/);
  assert.deepEqual((await listWechat(provider)).value.items.map(i => i.applicationId), [first]);
  const initial = f.read(applications, first);
  const withdraw = { protocolVersion: 1, requestId: '139-withdraw', objectId: first, operation: 'application.withdraw',
    operationKey: '139-withdraw', expectedVersion: 1, payload: { roundId } };
  assert.equal((await f.writeEntrypoint(withdraw, provider)).status, 'succeeded');
  assert.deepEqual((await list(invocation)).value.items.map(i => i.applicationId), [second]);
  assert.deepEqual((await list(provider)).value.items, []);
  f.setClock(initial.rankAt + 1000);
  assert.equal((await f.writeEntrypoint({ ...apply, requestId: '139-reapply', operationKey: '139-reapply',
    payload: { ...apply.payload, advanceTerms: { willingToAdvance: true, advanceLimitYuan: '70.00' } } }, provider)).status, 'succeeded');
  assert.equal((await list(invocation, page.value.nextCursor)).status, 'rejected');
  assert.equal((await list(invocation)).value.items[0].applicationId, second);
  const own = (await list(provider)).value.items[0];
  assert.equal(own.version, 3);
  assert.equal(own.advanceLimitFen, 7000);
  const publisherPages = [await list(invocation)];
  publisherPages.push(await list(invocation, publisherPages[0].value.nextCursor));
  assert.equal(publisherPages[1].value.items[0].advanceLimitFen, 7000);
  assert.deepEqual((await list(visitor)).value.items.map(i => i.applicationId), [second]);
  const select = { protocolVersion: 1, requestId: '139-select', objectId: roundId, operation: 'selectApplicant',
    operationKey: '139-select', expectedVersion: 1, payload: { demandVersion: 1, applicationId: first,
      applicationVersion: own.version, applicationRevisionId: own.applicationRevisionId, timeVersion: 1, priceVersion: 1, policyId: 'errand-policy' } };
  assert.equal((await cloud('trade', select)).status, 'rejected');
  const legacy = { protocolVersion: 1, requestId: '139-legacy', objectId: publish.objectId, operation: 'request.select',
    operationKey: '139-legacy', expectedVersion: 1, payload: { applicationId: first, acceptedTimeVersion: 1,
      applicationVersion: own.version, applicationRevisionId: own.applicationRevisionId } };
  assert.equal((await cloud('repairCandidate', legacy)).status, 'rejected');
  const ack = { protocolVersion: 1, requestId: '139-ack', objectId: first, operation: 'ackPolicy', operationKey: '139-ack',
    expectedVersion: 3, payload: { policyId: 'errand-policy', applicationRevisionId: own.applicationRevisionId, confirmed: true } };
  assert.equal((await cloud('application', ack, invocation)).status, 'rejected');
  const before = f.businessState();
  f.failInsert(repair.collections.applicationRevisions);
  assert.equal((await cloud('application', ack, provider)).status, 'unknown');
  assert.deepEqual(f.businessState(), before);
  f.failInsert(undefined);
  assert.equal((await cloud('application', ack, provider)).status, 'succeeded');
  const current = (await list(provider)).value.items[0];
  assert.equal(current.version, 4);
  assert.equal(current.rankAt, own.rankAt);
  assert.equal(current.advanceLimitFen, 7000);
  assert.equal((await cloud('trade', select)).status, 'rejected');
  const valid = { ...select, payload: { ...select.payload, applicationVersion: 4, applicationRevisionId: current.applicationRevisionId } };
  assert.equal((await cloud('trade', valid, provider)).status, 'rejected');
  const policy = f.read(policies, 'applicant:errand-policy');
  f.seed(policies, policy._id, { ...policy, revision: 2 });
  assert.equal((await cloud('trade', valid)).status, 'rejected');
  f.seed(policies, policy._id, policy);
  const round = f.read(repair.collections.rounds, roundId);
  f.seed(repair.collections.rounds, roundId, { ...round, roundNo: 2 });
  assert.equal((await cloud('trade', valid)).status, 'rejected');
  f.seed(repair.collections.rounds, roundId, round);
  f.failInsert(x.termsCollection);
  const beforeSelection = f.businessState();
  assert.equal((await cloud('trade', valid)).status, 'unknown');
  assert.deepEqual(f.businessState(), beforeSelection);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await cloud('trade', valid)).status, 'unknown');
  const offset = f.calls.length;
  const lookup = { protocolVersion: 1, requestId: '139-lookup', objectId: roundId, operation: 'getResult',
    payload: { module: 'trade', originalOperation: 'selectApplicant', originalOperationKey: valid.operationKey } };
  const recovered = await cloud('operation', lookup);
  assert.equal(recovered.status, 'succeeded', JSON.stringify(recovered));
  assert.equal((await cloud('operation', lookup, provider)).status, 'unknown');
  assert.equal(f.calls.slice(offset).some(({ action }) => /database\.(modify|insert|delete)Document/.test(action)), false);
  const selected = await cloud('trade', valid);
  assert.deepEqual(selected, recovered.value.original);
  const receipt = f.all(x.config.collections.idempotency).find(r => r.operation === 'trade.selectApplicant');
  f.seed(x.config.collections.idempotency, receipt._id, { ...receipt, value: { ...receipt.value, privatePhone: 'secret' } });
  assert.deepEqual(await cloud('trade', valid), selected);
  assert.deepEqual((await cloud('operation', lookup)).value.original, selected);
  assert.equal((await cloud('trade', { ...valid, operationKey: '139-duplicate' })).status, 'rejected');
  const terms = f.read(x.termsCollection, selected.value.termsId);
  assert.deepEqual([terms.serviceFeeFen, terms.advanceAllowed, terms.advanceLimitFen, terms.rateBps], [1230, true, 7000, 300]);
});

for (const accountingPath of ['form', 'scan']) test(`FR00-140/141/142/143/145/146/147/148 connects public errand selection, lifecycle, rating and ${accountingPath} accounting`, async t => {
  const { f, bundle, config, notifications, profiles, policies, termsCollection, catalog, output } = publicRepairFixture(t, { noInitialApplication: true });
  const provider = { ...invocation, openId: 'provider' };
  f.qualify('applicant');
  f.seed(tables.controls, 'applicant', { accountId: 'applicant', revision: 0 });
  f.seed(profiles, 'errand-profile', { accountId: 'applicant', kind: 'errand', active: true, displayName: '合成申请人' });
  f.seed(policies, 'applicant:errand-policy', { accountId: 'applicant', policyId: 'errand-policy', kind: 'errand', active: true,
    configurationVersion: '2026-12-11', revision: 1, approvedBy: 'operator', basis: '服务费', effectiveAt: 1, expiresAt: null, rateBps: 300, capFen: null });
  f.seed(catalog, 'errand-category', { taskType: '取送物品' });
  let clock = config.time.nowMilliseconds();
  const protectedTrades = new Set();
  const protectedDeadlines = new Map();
  let scanIds = [];
  const changeCollection = 'synthetic_errand_changes';
  const lifecycle = {
    readVerifiedInternalInvocation: context => context,
    async readLifecycle(tx, id) {
      const trade = await readCloudBaseTransactionDocument(tx, 'sp08_selection_trades', id);
      return trade && { complete: true, tradeId: id, tradeVersion: trade.version, termsId: trade.termsId,
        protected: protectedTrades.has(id), effectiveDeadline: protectedDeadlines.get(id) ?? trade.dueAt, feeState: 'none',
        openObjectionId: trade.openObjectionId, feeObjectionId: trade.feeObjectionId,
        pendingCancelId: trade.pendingCancelId, pendingExtensionId: trade.pendingExtensionId, pendingFeeId: trade.pendingFeeId };
    },
    readChange: (tx, id) => readCloudBaseTransactionDocument(tx, changeCollection, id),
    async createChange(tx, id, fields) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(changeCollection).add({ ...fields, _id: id }), 'transaction');
      assert.equal(receipt.documentId, id);
    },
    async updateChange(tx, id, version, state, at, declineReason) {
      const change = await lifecycle.readChange(tx, id);
      if (change?.version !== version || change.state !== 'pending') return 0;
      return (await tx.collection(changeCollection).doc(id).update({ version: version + 1, state, decidedAt: at,
        ...(declineReason ? { declineReason } : {}) })).updated;
    },
    readAccountScope: async () => null, verifyPhone: async () => null, updatePhone: async () => 0,
  };
  const commissions = 'synthetic_errand_commissions', reviews = 'synthetic_errand_reviews';
  const identityChecks = 'synthetic_errand_identity_checks', personKeys = 'synthetic_errand_person_keys';
  for (const [accountId, personId] of [[owner, 'person-publisher'], ['applicant', 'person-applicant']]) {
    f.seed(identityChecks, accountId, { _id: accountId, accountId, personId, state: 'verified' });
    f.seed(personKeys, personId, { _id: personId, state: 'active' });
  }
  const objectionCollection = 'synthetic_errand_objections', noteCollection = 'synthetic_errand_objection_notes';
  const ratings = 'synthetic_errand_ratings', scores = 'synthetic_errand_scores',
    summaries = 'synthetic_errand_summaries', ratingOutbox = 'synthetic_errand_rating_outbox';
  const reviewerContext = {};
  const replyReviewerContext = {};
  const replies = 'synthetic_errand_rating_replies';
  const safetyFacts = new Map();
  const ratingKey = eligibilityId => 'rating_' + require('node:crypto').createHash('sha256')
    .update(JSON.stringify(['o2o.errand.rating.v1', eligibilityId])).digest('hex');
  const trusted = { ...config.publicRepair, lifecycle, errandScan: async () => ({ tradeIds: scanIds }),
    ...(accountingPath === 'form' ? { errandBilling: {
      bills: 'synthetic_bill_bills', items: 'synthetic_bill_items', dues: 'synthetic_bill_dues',
      adjustments: 'synthetic_bill_adjustments', credits: 'synthetic_bill_credits',
      allocations: 'synthetic_bill_allocations', cases: 'synthetic_bill_cases',
      caseActions: 'synthetic_bill_case_actions', adminAccess: 'synthetic_bill_admin_access',
      settlements: 'synthetic_bill_settlements',
      pageSize: 2, scanLimit: 50, cursorKey: 'synthetic-billing-cursor-key-32-bytes-or-more',
    } } : {}),
    errandRatings: { ratings, versions: scores, summaries, outbox: ratingOutbox,
        replies: { collection: replies,
          latestReply: async (tx, ratingId) => {
            const found = f.all(replies).filter(r => r.ratingId === ratingId).sort((a,b) => b.revision - a.revision)[0];
            return found ? readCloudBaseTransactionDocument(tx, replies, found._id) : null;
          },
          mineReviews: async (tx, actor, side) => {
            const found = [];
            for (const r of f.all(reviews)) if ((side === '发出' ? r.authorId : r.subjectId) === actor)
              found.push(await readCloudBaseTransactionDocument(tx, reviews, r._id));
            return found;
          } },
        publication: {
          appendAudit: async (tx, value) => {
            const receipt = await tx.collection('synthetic_errand_rating_audit').add(value);
            assert.equal(requireSingleDocumentAddReceipt(receipt, 'transaction').documentId, value._id);
          },
          readReviewer: async (_tx, context) => context === reviewerContext ? { id: 'reviewer', permissions: ['review.rating.decide'] }
            : context === replyReviewerContext ? { id: 'reply-reviewer', permissions: ['review.reply.decide'] } : null,
          readSafety: async (_tx, id) => safetyFacts.get(id) ?? null,
          resolveProfile: async (_tx, ref, _context, role) => ref === 'controlled-provider' && role === '客户'
            ? { personId: 'person-publisher', emptyCutoffAt: clock }
            : ref === 'controlled-applicant' && role === '服务方' ? { personId: 'person-applicant', emptyCutoffAt: clock } : null,
          listRatings: async (tx, person, role) => {
            const found = [];
            for (const item of f.all(ratings)) {
              const current = await readCloudBaseTransactionDocument(tx, ratings, item._id);
              if (current?.subjectPersonId === person && current.subjectRole === role) found.push(current);
            }
            return found;
          },
          publicImage: async (_tx, _version, file) => file === 'verified-image' ? 'public-display-image' : null,
        },
      readForEligibility: (tx, key) => readCloudBaseTransactionDocument(tx, ratings, ratingKey(key)),
      verifyImages: async (_tx, author, ids) => author === 'applicant' && ids.length === 1 && ids[0] === 'verified-image' },
    errandObjections: { objections: objectionCollection, notes: noteCollection,
      readRatingForEligibility: (tx, key) => readCloudBaseTransactionDocument(tx, ratings, ratingKey(key)) },
    errandAccounting: { commissions, reviews, async readPerson(tx, accountId) {
      const check = await readCloudBaseTransactionDocument(tx, identityChecks, accountId);
      const person = check?.personId && await readCloudBaseTransactionDocument(tx, personKeys, check.personId);
      return check && person && { accountId: check.accountId, identityCheckId: check._id, personId: person._id,
        identityState: check.state, personState: person.state };
    } },
    readApplicantContext: async (_tx, accountId) => ({ accountId, profileId: accountId === 'other' ? 'errand-other-profile' : 'errand-profile' }),
    async errandCatalog(tx, account, publication) {
      const community = await readCloudBaseTransactionDocument(tx, catalog, publication.communityId);
      const category = await readCloudBaseTransactionDocument(tx, catalog, publication.categoryId);
      return account === owner && community?.unique === true && category ? {
        communityId: community._id, communityName: community.name, categoryId: category._id, taskType: category.taskType,
        contentApproved: publication.form.title === '社区服务' && publication.form.description === '请帮忙取送',
        addressesVerified: [publication.addresses.destination, ...(publication.addresses.pickup ? [publication.addresses.pickup] : [])]
          .every(a => a.community === community.name),
      } : null;
    } };
  if (trusted.errandBilling) {
    const { readReviewer, appendAudit } = trusted.errandRatings.publication;
    trusted.errandBillingAdmin = { readReviewer, appendAudit };
  }
  let wx;
  const gateway = bundle.bindLocalRuntime(f.database, notifications, { ...config, time: { ...config.time, nowMilliseconds: () => clock },
    publicRepair: trusted, getWXContext: () => wx });
  const post = async (path, request, caller = invocation) => {
    const response = await gateway.http('POST', '/api/v1/' + path, JSON.stringify(request), caller);
    return JSON.parse(response.body);
  };
  const cloud = (module, request, caller = invocation) => gateway.cloud({ module, request }, caller);
  const wechat = (module, request, caller) => {
    wx = { APPID: appId, OPENID: caller.openId, ENV: environmentId, SOURCE: 'wx_client' };
    return gateway.wechat({ module, request, expectedAccountId: caller === invocation ? owner : 'applicant' }, caller);
  };
  const lookup = (objectId, module, originalOperation, originalOperationKey, caller = invocation) => cloud('operation', {
    protocolVersion: 1, requestId: '140-query', objectId, operation: 'getResult', payload: { module, originalOperation, originalOperationKey },
  }, caller);
  const address = { contact: '合成联系人', phone: '00000000001', community: '幸福社区', detailAddress: '私密地址' };
  const publish = { protocolVersion: 1, requestId: '140-pub', operationKey: '140-pub', objectId: 'me', operation: 'publish',
    payload: { form: { kind: '跑腿', title: '社区服务', description: '请帮忙取送', communityId: 'community-1', categoryId: 'errand-category',
      imageIds: [], serviceFeeYuan: '12.30', time: { startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T12:00' } },
      privateData: { pickup: { ...address, detailAddress: '私密取件' }, destination: address, attachmentIds: [] } } };
  for (const change of [{ categoryId: 'missing' }, { communityId: 'missing' }, { description: '未审核' }, { serviceFeeYuan: '0' }]) {
    assert.equal((await post('demand/publish', { ...publish, payload: { ...publish.payload, form: { ...publish.payload.form, ...change } } })).status, 'rejected');
  }
  assert.equal((await post('demand/publish', { ...publish, payload: { ...publish.payload,
    privateData: { ...publish.payload.privateData, attachmentIds: ['file'] } } })).status, 'rejected');
  assert.equal((await post('demand/publish', publish, provider)).status, 'rejected');
  const before = f.businessState();
  f.failInsert(config.collections.demandPrivate);
  assert.equal((await post('demand/publish', publish)).status, 'unknown');
  assert.deepEqual(f.businessState(), before);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await wechat('demand', publish, invocation)).status, 'unknown');
  const offset = f.calls.length;
  const published = (await lookup('me', 'demand', 'publish', publish.operationKey)).value.original;
  assert.equal(published.status, 'succeeded');
  assert.equal((await lookup('me', 'demand', 'publish', publish.operationKey, provider)).status, 'unknown');
  assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.deepEqual(await post('demand/publish', { ...publish, requestId: 'retry' }), published);
  const { demandId, revisionId, roundId, roundVersion } = published.value;
  assert.equal(revisionId, demandId);
  assert.equal(f.read(demands, demandId).serviceFeeFen, 1230);
  assert.doesNotMatch(JSON.stringify([published, f.read(demands, demandId)]), /私密地址|私密取件|00000000001/);
  assert.equal(f.read(config.collections.demandPrivate, revisionId).destination.detailAddress, '私密地址');
  for (const taskType of ['代买日用品/菜/饭', '代打印送达', '洗护/维修物品取送']) {
    const categoryId = 'category-' + taskType;
    f.seed(catalog, categoryId, { taskType });
    const buy = taskType === '代买日用品/菜/饭';
    const privateData = buy ? { destination: address, purchaseDetail: '私密代买清单', estimatedGoodsYuan: '50.00', attachmentIds: [] }
      : publish.payload.privateData;
    const command = { ...publish, requestId: categoryId, operationKey: categoryId,
      payload: { form: { ...publish.payload.form, categoryId }, privateData } };
    const result = await post('demand/publish', command);
    assert.equal(result.status, 'succeeded', JSON.stringify(result));
    const stored = f.read(demands, result.value.demandId);
    assert.equal(stored.taskType, taskType);
    assert.doesNotMatch(JSON.stringify([stored, result, f.all(config.collections.idempotency)]), /私密代买清单|goodsEstimateFen|purchaseDescription|estimatedGoodsYuan/);
    if (buy) {
      const privateRow = f.read(config.collections.demandPrivate, result.value.revisionId);
      assert.equal(privateRow.purchaseDescription, '私密代买清单');
      assert.equal(privateRow.goodsEstimateFen, 5000);
      assert.equal(stored.serviceFeeFen, 1230);
      assert.equal((await post('demand/publish', { ...command, operationKey: 'bad-buy',
        payload: { ...command.payload, privateData: { ...privateData, pickup: address } } })).status, 'rejected');
    }
  }
  const apply = { protocolVersion: 1, requestId: '140-apply', operationKey: '140-apply', objectId: roundId,
    operation: 'submit', expectedVersion: roundVersion, payload: { revisionId, timeVersion: 1, priceVersion: 1,
      profileId: 'errand-profile', terms: { willingToAdvance: true, advanceLimitYuan: '50.00' } } };
  for (const payload of [{ ...apply.payload, revisionId: 'old' }, { ...apply.payload, timeVersion: 2 },
    { ...apply.payload, priceVersion: 2 }, { ...apply.payload, terms: { ...apply.payload.terms, estimateYuan: '50.00' } },
    { ...apply.payload, terms: { ...apply.payload.terms, estimateYuan: '12.30' } },
    { ...apply.payload, terms: { ...apply.payload.terms, advanceLimitYuan: '0' } }]) {
    assert.equal((await post('application/submit', { ...apply, payload }, provider)).status, 'rejected');
  }
  assert.equal((await post('application/submit', apply)).status, 'rejected');
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await wechat('application', apply, provider)).status, 'unknown');
  const appliedLookup = await lookup(roundId, 'application', 'submit', apply.operationKey, provider);
  assert.equal(appliedLookup.status, 'succeeded', JSON.stringify([appliedLookup, f.all(applications), f.all(config.collections.idempotency)]));
  const applied = appliedLookup.value.original;
  assert.equal(applied.status, 'succeeded');
  assert.deepEqual(await post('application/submit', apply, provider), applied);
  const beforeDuplicate = f.businessState();
  const duplicate = await post('application/submit', { ...apply, operationKey: 'duplicate' }, provider);
  assert.equal(duplicate.error.code, 'APPLICATION_EXISTS');
  assert.deepEqual(f.businessState(), beforeDuplicate);
  assert.equal((await lookup(roundId, 'application', 'submit', 'duplicate', provider)).status, 'unknown');
  const applicationId = applied.value.applicationId;
  const withdraw = { protocolVersion: 1, requestId: '140-withdraw', operationKey: '140-withdraw', objectId: applicationId,
    operation: 'withdraw', expectedVersion: 1, payload: { roundId } };
  assert.equal((await post('application/withdraw', withdraw)).status, 'rejected');
  assert.equal((await post('application/withdraw', withdraw, provider)).status, 'succeeded');
  const withdrawn = await lookup(applicationId, 'application', 'withdraw', withdraw.operationKey, provider);
  assert.equal(withdrawn.status, 'succeeded', JSON.stringify(withdrawn));
  const reapplied = await post('application/submit', { ...apply, requestId: '140-reapply', operationKey: '140-reapply' }, provider);
  assert.equal(reapplied.value.version, 3);
  assert.deepEqual((await lookup(roundId, 'application', 'submit', apply.operationKey, provider)).value.original, applied);
  const ack = { protocolVersion: 1, requestId: '140-ack', operationKey: '140-ack', objectId: applicationId, operation: 'ackPolicy',
    expectedVersion: 3, payload: { policyId: 'errand-policy', applicationRevisionId: reapplied.value.applicationRevisionId, confirmed: true } };
  assert.equal((await post('application/ackPolicy', ack, provider)).status, 'succeeded');
  const list = await cloud('application', { protocolVersion: 1, requestId: '140-list', objectId: roundId, operation: 'list', payload: {} });
  assert.equal(list.status, 'succeeded');
  assert.doesNotMatch(JSON.stringify(list), /私密地址|私密取件|00000000001/);
  const item = list.value.items[0];
  f.qualify('other');
  f.seed(tables.controls, 'other', { accountId: 'other', revision: 0 });
  f.seed(profiles, 'errand-other-profile', { accountId: 'other', kind: 'errand', active: true });
  f.seed(policies, 'other:errand-policy', { accountId: 'other', policyId: 'errand-policy', kind: 'errand', active: true,
    configurationVersion: '2026-12-11', revision: 1, approvedBy: 'operator', basis: '服务费', effectiveAt: 1, expiresAt: null, rateBps: 300, capFen: null });
  const other = { ...invocation, openId: 'visitor' };
  const otherApply = await post('application/submit', { ...apply, operationKey: '141-other-apply',
    payload: { ...apply.payload, profileId: 'errand-other-profile' } }, other);
  assert.equal(otherApply.status, 'succeeded', JSON.stringify(otherApply));
  const select = { protocolVersion: 1, requestId: '140-select', operationKey: '140-select', objectId: roundId, operation: 'selectApplicant',
    expectedVersion: roundVersion, payload: { demandVersion: 1, timeVersion: 1, priceVersion: 1, policyId: 'errand-policy',
      applicationId, applicationVersion: item.version, applicationRevisionId: item.applicationRevisionId } };
  assert.equal((await post('trade/selectApplicant', select, provider)).status, 'rejected');
  assert.equal((await post('trade/selectApplicant', { ...select, payload: { ...select.payload, applicationVersion: 1 } })).status, 'rejected');
  const demand = f.read(demands, demandId);
  f.seed(demands, demandId, { ...demand, serviceFeeFen: 1231 });
  assert.equal((await post('trade/selectApplicant', select)).status, 'rejected');
  f.seed(demands, demandId, demand);
  const privateRow = f.read(config.collections.demandPrivate, revisionId);
  f.seed(config.collections.demandPrivate, revisionId, { ...privateRow, destination: { ...privateRow.destination, phone: 'invalid' } });
  assert.equal((await post('trade/selectApplicant', select)).status, 'rejected');
  f.seed(config.collections.demandPrivate, revisionId, privateRow);
  const qualification = f.read(tables.qualifications, 'applicant');
  f.seed(tables.qualifications, 'applicant', { ...qualification, identity: { state: 'expired' } });
  assert.equal((await post('trade/selectApplicant', select)).status, 'rejected');
  f.seed(tables.qualifications, 'applicant', qualification);
  const snapshot = f.businessState();
  f.failInsert(termsCollection);
  assert.equal((await post('trade/selectApplicant', select)).status, 'unknown');
  assert.deepEqual(f.businessState(), snapshot);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await wechat('trade', select, invocation)).status, 'unknown');
  const selected = (await lookup(roundId, 'trade', 'selectApplicant', select.operationKey)).value.original;
  const terms = f.read(termsCollection, selected.value.termsId);
  assert.deepEqual([terms.serviceFeeFen, terms.advanceLimitFen, terms.rateBps, terms.capFen], [1230, 5000, 300, null]);
  assert.equal((await lookup(roundId, 'trade', 'selectApplicant', select.operationKey, provider)).status, 'unknown');
  assert.equal((await post('trade/selectApplicant', { ...select, operationKey: 'duplicate' })).status, 'rejected');
  const tradeId = selected.value.tradeId;
  const read = (operation, objectId, payload, caller = invocation) => cloud('trade', {
    protocolVersion: 1, requestId: '141-read', objectId, operation, payload,
  }, caller);
  const beforeReads = f.calls.length;
  const listQuery = { protocolVersion: 1, requestId: '141-list', objectId: 'me', operation: 'list',
    payload: { kind: '跑腿', side: '相对方', state: 'active' } };
  assert.deepEqual((await cloud('trade', listQuery, provider)).value.items.map(x => x.tradeId), [tradeId]);
  assert.deepEqual((await cloud('trade', listQuery)).value.items, []);
  const publisherList = await cloud('trade', { ...listQuery, payload: { kind: '跑腿', side: '发布方' } });
  assert.deepEqual(publisherList.value.items.map(x => x.tradeId), [tradeId]);
  assert.deepEqual((await cloud('trade', { ...listQuery, payload: { kind: '维修' } }, provider)).value.items, []);
  for (const caller of [invocation, provider]) {
    const detail = await read('get', tradeId, {}, caller);
    assert.equal(detail.status, 'succeeded', JSON.stringify(detail));
    assert.deepEqual([detail.value.terms.serviceFeeFen, detail.value.terms.advanceAllowed,
      detail.value.terms.advanceLimitFen], [1230, true, 5000]);
    assert.equal(detail.value.trade.dueAt, terms.dueAt);
    assert.doesNotMatch(JSON.stringify(detail), /私密地址|私密取件|00000000001/);
    const contact = await read('getContact', tradeId, { scope: '交易联系' }, caller);
    assert.equal(contact.status, 'succeeded');
    assert.equal(contact.value.phone, caller === invocation ? '00000000020' : '00000000010');
  }
  const fulfillment = await read('getContact', tradeId, { scope: '履约地址' }, provider);
  assert.equal(fulfillment.status, 'succeeded');
  assert.equal(fulfillment.value.destination.detailAddress, '私密地址');
  assert.equal(fulfillment.value.pickup.detailAddress, '私密取件');
  assert.equal((await read('getContact', tradeId, { scope: '履约地址' })).status, 'rejected');
  const visitor = { ...invocation, openId: 'visitor' };
  assert.equal((await read('get', tradeId, {}, visitor)).status, 'rejected');
  assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, visitor)).status, 'rejected');
  assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, visitor)).status, 'rejected');
  assert.equal(f.calls.slice(beforeReads).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  const grant = f.all(grants).find(g => g.viewerId === 'applicant' && g.scope === 'fulfillment-address');
  const phoneGrant = f.all(grants).find(g => g.viewerId === 'applicant' && g.scope === 'trade-contact');
  f.seed(grants, phoneGrant._id, { ...phoneGrant, state: 'revoked' });
  assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, provider)).status, 'rejected');
  f.seed(grants, phoneGrant._id, phoneGrant);
  const version = f.read('synthetic_contact_versions', owner);
  f.seed('synthetic_contact_versions', owner, { ...version, contactVersion: 99 });
  assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, provider)).status, 'rejected');
  assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
  f.seed('synthetic_contact_versions', owner, version);
  for (const change of [{ state: 'revoked' }, { revokedAt: 1 }, { contactVersion: 99 },
    { sourceVersion: 99 }, { subjectId: 'other' }, { grantedAtMs: 1 }]) {
    f.seed(grants, grant._id, { ...grant, ...change });
    assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
  }
  f.seed(grants, grant._id, grant);
  const trade = f.read('sp08_selection_trades', tradeId);
  for (const change of [{ state: 'cancelled' }, { termsId: 'wrong' }, { applicationRevisionId: 'wrong' },
    { contactAccessVersion: undefined }, { openObjectionId: 'unknown' }]) {
    f.seed('sp08_selection_trades', tradeId, { ...trade, ...change });
    assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
    assert.equal((await read('get', tradeId, {}, provider)).status, 'rejected');
  }
  f.seed('sp08_selection_trades', tradeId, trade);
  const applicationPrivate = f.read(config.collections.applicationPrivate, trade.applicationRevisionId);
  f.seed(config.collections.applicationPrivate, trade.applicationRevisionId, {
    ...applicationPrivate, advanceTerms: { ...applicationPrivate.advanceTerms, advanceLimitFen: 1 },
  });
  assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
  assert.equal((await read('get', tradeId, {}, provider)).status, 'rejected');
  f.seed(config.collections.applicationPrivate, trade.applicationRevisionId, applicationPrivate);
  const storedTerms = f.read(termsCollection, trade.termsId);
  f.seed(termsCollection, trade.termsId, { ...storedTerms, rateBps: 999 });
  assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, provider)).status, 'rejected');
  f.seed(termsCollection, trade.termsId, storedTerms);
  const contactResponse = await gateway.http('POST', '/api/v1/trade/getContact', JSON.stringify({
    protocolVersion: 1, requestId: '141-no-store', objectId: tradeId, operation: 'getContact', payload: { scope: '交易联系' },
  }), provider);
  assert.equal(contactResponse.headers['Cache-Control'], 'no-store');
  let requestSequence = 0;
  const runtime = await loaded.exports.openRepairRuntime({
    namespace: '141-local', createRequestId: () => '141-runtime-' + ++requestSequence,
    storage: { read: () => null, save() {}, clear() {} },
    invoke: async ({ module, request }) => module === 'session'
      ? { status: 'succeeded', requestId: request.requestId, value: { accountId: 'applicant' } }
      : cloud(module, request, provider),
  });
  const orderStates = [];
  const orders = () => {
    let index = 0;
    return loaded.exports.useRepairOrders(initial => {
      const key = index++;
      if (!(key in orderStates)) orderStates[key] = typeof initial === 'function' ? initial() : initial;
      return [orderStates[key], value => { orderStates[key] = typeof value === 'function' ? value(orderStates[key]) : value; }];
    }, runtime.orders);
  };
  orders().switchTab('trades');
  await orders().load();
  assert.equal(orders().message, '', JSON.stringify(orders().message));
  assert.equal(orders().rows.length, 1, JSON.stringify(orders().rows));
  const entry = orders().rows.find(row => row.id === tradeId).entry;
  orders().open(entry);
  assert.equal(orders().selected.initialTradeId, tradeId);
  assert.equal((await orders().selected.client.getTrade(tradeId)).trade.side, '相对方');
  assert.equal(f.calls.slice(beforeReads).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);

  const buyPublish = { ...publish, requestId: '141-buy', operationKey: '141-buy',
    payload: { form: { ...publish.payload.form, categoryId: 'category-代买日用品/菜/饭' },
      privateData: { destination: address, purchaseDetail: '私密代买清单', estimatedGoodsYuan: '50.00', attachmentIds: [] } } };
  const buy = await post('demand/publish', buyPublish);
  assert.equal(buy.status, 'succeeded');
  const buyApply = await post('application/submit', { ...apply, requestId: '141-buy-apply', operationKey: '141-buy-apply',
    objectId: buy.value.roundId, expectedVersion: buy.value.roundVersion,
    payload: { ...apply.payload, revisionId: buy.value.revisionId } }, provider);
  assert.equal(buyApply.status, 'succeeded');
  const buyAck = await post('application/ackPolicy', { ...ack, requestId: '141-buy-ack', operationKey: '141-buy-ack',
    objectId: buyApply.value.applicationId, expectedVersion: buyApply.value.version,
    payload: { ...ack.payload, applicationRevisionId: buyApply.value.applicationRevisionId } }, provider);
  assert.equal(buyAck.status, 'succeeded');
  const buySelect = { ...select, requestId: '141-buy-select', operationKey: '141-buy-select',
    objectId: buy.value.roundId, expectedVersion: buy.value.roundVersion,
    payload: { ...select.payload, applicationId: buyApply.value.applicationId, applicationVersion: buyAck.value.version,
      applicationRevisionId: fixtureApplicationRevisionId(buyApply.value.applicationId, buyAck.value.version) } };
  assert.equal(f.read(repair.collections.rounds, buy.value.roundId)?.demandId, buy.value.demandId,
    JSON.stringify([buy.value, f.read(repair.collections.rounds, buy.value.roundId)]));
  const buyResult = await cloud('trade', buySelect);
  const buyRecovered = buyResult.status === 'unknown'
    ? await lookup(buy.value.roundId, 'trade', 'selectApplicant', buySelect.operationKey) : null;
  assert.equal(buyResult.status, 'succeeded', JSON.stringify([buyResult, buyRecovered, f.read(demands, buy.value.demandId).status]));
  const buyTrade = buyResult.value.tradeId;
  const buyAddress = await read('getContact', buyTrade, { scope: '履约地址' }, provider);
  assert.equal(buyAddress.status, 'succeeded');
  assert.equal(buyAddress.value.destination.detailAddress, '私密地址');
  assert.equal(buyAddress.value.pickup, undefined);
  assert.doesNotMatch(JSON.stringify(buyAddress), /私密代买清单|goodsEstimateFen/);
  const page1 = await cloud('trade', listQuery, provider);
  assert.equal(page1.value.items.length, 1);
  assert.ok(page1.value.nextCursor);
  const pageQuery = { ...listQuery, payload: { ...listQuery.payload, cursor: page1.value.nextCursor } };
  const page2 = await cloud('trade', pageQuery, provider);
  assert.equal(page2.value.items.length, 1);
  assert.notEqual(page1.value.items[0].tradeId, page2.value.items[0].tradeId);
  assert.equal((await cloud('trade', pageQuery)).error.code, 'CURSOR_INVALID');
  assert.equal((await cloud('trade', { ...pageQuery, payload: { ...pageQuery.payload, state: 'ended' } }, provider)).error.code, 'CURSOR_INVALID');
  assert.equal((await lookup(buy.value.roundId, 'trade', 'selectApplicant', buySelect.operationKey)).value.original.value.tradeId, buyTrade);
  const states = [];
  let caller = provider, seq = 0;
  const send = module => request => cloud(module, request, caller);
  const client = loaded.exports.createRepairSelectionClient({
    createRequestId: () => '141-client-' + ++seq,
    storage: { read: () => null, save() {}, clear() {} },
    transport: { application: send('application'), selectApplicant: send('trade'), getResult: send('operation'),
      getTrade: send('trade'), getContact: send('trade') },
  });
  const ports = { initialTradeId: tradeId, client, read: async () => null };
  const screen = () => {
    let index = 0;
    return loaded.exports.useRepairDetail(initial => {
      const key = index++;
      if (!(key in states)) states[key] = typeof initial === 'function' ? initial() : initial;
      return [states[key], value => { states[key] = typeof value === 'function' ? value(states[key]) : value; }];
    }, ports);
  };
  await screen().load('detail');
  assert.equal(screen().trade.kind, '跑腿');
  await screen().loadContact('履约地址');
  assert.equal(screen().contact.destination.detailAddress, '私密地址');
  assert.equal(screen().back(), 'exit');
  assert.equal(screen().contact, null);
  await screen().openTrade();
  assert.equal(screen().contact, null);
  await screen().loadContact('履约地址');
  f.seed(grants, grant._id, { ...grant, state: 'revoked' });
  await screen().loadContact('履约地址');
  assert.equal(screen().contact, null);
  f.seed('sp08_selection_trades', tradeId, { ...trade, state: 'cancelled' });
  await screen().openTrade();
  assert.equal(screen().trade, null);
  assert.equal(screen().contact, null);
  caller = visitor;
  await screen().openTrade();
  assert.equal(screen().trade, null);
  f.seed('sp08_selection_trades', tradeId, trade);
  const cancelRequest = (id, key, version) => ({ protocolVersion: 1, requestId: key, operationKey: key, objectId: id,
    operation: 'requestCancel', expectedVersion: version, payload: { reason: '双方协商取消' } });
  const request = cancelRequest(tradeId, '142-request', trade.version);
  assert.equal((await post('trade/requestCancel', request, visitor)).status, 'rejected');
  f.failInsert(changeCollection);
  const beforeCancel = f.businessState();
  assert.equal((await post('trade/requestCancel', request)).status, 'unknown');
  assert.deepEqual(f.businessState(), beforeCancel);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await post('trade/requestCancel', request)).status, 'unknown');
  const proposed = (await lookup(tradeId, 'trade', 'requestCancel', request.operationKey)).value.original;
  assert.equal(proposed.status, 'succeeded', JSON.stringify(proposed));
  assert.deepEqual(await post('trade/requestCancel', request), proposed);
  for (const caller of [invocation, provider]) {
    const detail = await read('get', tradeId, {}, caller);
    assert.equal(detail.status, 'succeeded');
    assert.equal(detail.value.changes[0].changeId, proposed.value.changeId);
    assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, caller)).status, 'succeeded');
  }
  const decision = { protocolVersion: 1, requestId: '142-decide', operationKey: '142-decide', objectId: proposed.value.changeId,
    operation: 'decideChange', expectedVersion: 1, payload: { decision: '同意' } };
  assert.equal((await post('trade/decideChange', decision)).status, 'rejected');
  assert.equal((await post('trade/decideChange', { ...decision, payload: { decision: '拒绝', reason: '继续履约' } }, provider)).status, 'succeeded');
  const reverseVersion = f.read('sp08_selection_trades', tradeId).version;
  const proposals = await Promise.all(['142-reverse', '142-race'].map(key =>
    post('trade/requestCancel', cancelRequest(tradeId, key, reverseVersion), provider)));
  assert.equal(proposals.filter(x => x.status === 'succeeded').length, 1);
  const reverse = proposals.find(x => x.status === 'succeeded');
  assert.equal(reverse.status, 'succeeded', JSON.stringify(reverse));
  const agree = { ...decision, objectId: reverse.value.changeId, requestId: '142-agree', operationKey: '142-agree' };
  let failSecondGrant = false, grantWrites = 0;
  f.guardRequests((params, send) => {
    if (failSecondGrant && params.action === 'database.modifyDocument' && params.collectionName === grants && ++grantWrites === 2)
      throw Error('synthetic second grant failure');
    return send();
  });
  const beforeAgree = [f.businessState(), f.all(changeCollection), f.all(config.collections.idempotency)];
  failSecondGrant = true;
  assert.equal((await post('trade/decideChange', agree)).status, 'unknown');
  failSecondGrant = false;
  assert.deepEqual([f.businessState(), f.all(changeCollection), f.all(config.collections.idempotency)], beforeAgree);
  f.onCommit(({ writes }) => { if (!writes.size) return false; f.onCommit(undefined); return true; });
  assert.equal((await post('trade/decideChange', agree)).status, 'unknown');
  const cancelled = (await lookup(agree.objectId, 'trade', 'decideChange', agree.operationKey)).value.original;
  assert.equal(cancelled.status, 'succeeded', JSON.stringify(cancelled));
  assert.deepEqual(await post('trade/decideChange', agree), cancelled);
  assert.deepEqual((await lookup(agree.objectId, 'trade', 'decideChange', agree.operationKey)).value.original, cancelled);
  const consume = require(join(output, 'fr00Tx02Notice25', 'index.js')).bindLocalRuntime(f.database, {
    nowMilliseconds: () => clock, readVerifiedInternalInvocation: v => v, collections: notifications.collections,
  });
  const intents = f.all(outbox).filter(i => i.tradeId === tradeId && ['cancel-requested', 'cancel-declined', 'trade-cancelled'].includes(i.result));
  assert.equal(intents.length, 5);
  for (const intent of intents) {
    const job = { source: 'internal-job', environmentId, scope: 'tx02-notice-consume', intentId: intent._id };
    assert.equal(await consume(intent._id, job), 'delivered');
    assert.equal(await consume(intent._id, job), 'replayed');
  }
  assert.ok(f.all(grants).filter(g => g.tradeId === tradeId).every(g => g.state === 'revoked'));
  for (const caller of [invocation, provider]) {
    assert.equal((await read('get', tradeId, {}, caller)).value.trade.state, 'cancelled');
    for (const scope of ['交易联系', '履约地址']) assert.equal((await read('getContact', tradeId, { scope }, caller)).status, 'rejected');
    const history = await cloud('trade', { ...listQuery, payload: { kind: '跑腿', state: 'cancelled' } }, caller);
    assert.deepEqual(history.value.items.map(x => x.tradeId), [tradeId]);
  }
  assert.equal((await read('get', tradeId, {}, visitor)).status, 'rejected');
  const cancelledDemand = f.read(demands, demandId);
  const reopen = { protocolVersion: 1, requestId: '142-reopen', operationKey: '142-reopen', objectId: demandId,
    operation: 'reopen', expectedVersion: cancelledDemand.version, payload: { previousRoundId: roundId,
      form: { ...publish.payload.form, serviceFeeYuan: '15.00', time: { startDateTime: '2026-12-23T16:00', endDateTime: '2026-12-24T12:00' } },
      privateData: { ...publish.payload.privateData, destination: { ...address, detailAddress: '新私密地址' } } } };
  assert.equal((await post('demand/reopen', reopen, provider)).status, 'rejected');
  assert.equal((await post('demand/reopen', { ...reopen, payload: { ...reopen.payload, form: { ...reopen.payload.form, title: '变更标题' } } })).status, 'rejected');
  f.failInsert(config.collections.demandPrivate);
  const beforeReopen = f.businessState();
  const failedReopen = await post('demand/reopen', reopen);
  assert.equal(failedReopen.status, 'unknown', JSON.stringify(failedReopen));
  assert.deepEqual(f.businessState(), beforeReopen);
  f.failInsert(undefined);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await post('demand/reopen', reopen)).status, 'unknown');
  const reopened = (await lookup(demandId, 'demand', 'reopen', reopen.operationKey)).value.original;
  assert.equal(reopened.status, 'succeeded', JSON.stringify(reopened));
  assert.notEqual(reopened.value.roundId, roundId);
  assert.deepEqual(await post('demand/reopen', reopen), reopened);
  assert.deepEqual(f.read(demands, demandId).applicationIds, []);
  assert.equal(f.read(repair.collections.rounds, roundId).terminalTradeId, tradeId);
  assert.ok(f.read(repair.collections.rounds, roundId).historicalDemandJson);
  assert.equal(f.read(demands, demandId).serviceFeeFen, 1500);
  assert.equal((await lookup(roundId, 'trade', 'selectApplicant', select.operationKey)).value.original.value.tradeId, tradeId);
  assert.equal((await read('get', tradeId, {}, provider)).value.terms.serviceFeeFen, 1230);
  assert.equal((await read('getContact', tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
  const newRound = reopened.value.roundId;
  const newApply = { ...apply, objectId: newRound, operationKey: '142-apply-new', requestId: '142-apply-new',
    expectedVersion: reopened.value.roundVersion, payload: { ...apply.payload, timeVersion: cancelledDemand.timeVersion + 1,
      priceVersion: reopened.value.version } };
  const appliedNew = await post('application/submit', newApply, provider);
  assert.equal(appliedNew.status, 'succeeded', JSON.stringify(appliedNew));
  assert.notEqual(appliedNew.value.applicationId, applicationId);
  const ackNew = await post('application/ackPolicy', { ...ack, objectId: appliedNew.value.applicationId,
    operationKey: '142-ack-new', requestId: '142-ack-new', expectedVersion: appliedNew.value.version,
    payload: { ...ack.payload, applicationRevisionId: appliedNew.value.applicationRevisionId } }, provider);
  assert.equal(ackNew.status, 'succeeded', JSON.stringify(ackNew));
  const newSelect = { ...select, objectId: newRound, operationKey: '142-select-new', requestId: '142-select-new',
    expectedVersion: reopened.value.roundVersion, payload: { ...select.payload, demandVersion: reopened.value.version,
      priceVersion: reopened.value.version, timeVersion: cancelledDemand.timeVersion + 1,
      applicationId: appliedNew.value.applicationId, applicationVersion: ackNew.value.version,
      applicationRevisionId: f.read(applications, appliedNew.value.applicationId).activeRevisionId } };
  const newDemand = f.read(demands, demandId);
  for (const privateRevisionId of [undefined, demandId, roundId]) {
    f.seed(demands, demandId, { ...newDemand, privateRevisionId });
    assert.equal((await post('trade/selectApplicant', newSelect)).status, 'rejected');
  }
  f.seed(demands, demandId, newDemand);
  assert.equal((await post('trade/selectApplicant', { ...newSelect, payload: { ...newSelect.payload, applicationId } })).status, 'rejected');
  const selectedNew = await post('trade/selectApplicant', newSelect);
  assert.equal(selectedNew.status, 'succeeded', JSON.stringify(selectedNew));
  assert.notEqual(selectedNew.value.tradeId, tradeId);
  assert.equal(f.read('sp08_selection_trades', tradeId).state, 'cancelled');
  assert.equal(f.all(commissions).length, 0);
  assert.equal(f.all(reviews).length, 0);
  const form = id => gateway.formErrandCommission(id, { source: 'internal-job', scope: 'job.formCommission',
    environmentId, tradeId: id, requestId: '143-form' });
  assert.equal((await form(tradeId)).status, 'deferred');
  assert.equal((await gateway.formErrandCommission(selectedNew.value.tradeId, { source: 'public', scope: 'job.formCommission',
    environmentId, tradeId: selectedNew.value.tradeId, requestId: '143-denied' })).status, 'rejected');
  assert.equal((await read('getContact', selectedNew.value.tradeId, { scope: '履约地址' }, provider)).value.destination.detailAddress, '新私密地址');
  const selectedDemand = f.read(demands, demandId);
  for (const privateRevisionId of [undefined, demandId, roundId]) {
    f.seed(demands, demandId, { ...selectedDemand, privateRevisionId });
    assert.equal((await read('getContact', selectedNew.value.tradeId, { scope: '履约地址' }, provider)).status, 'rejected');
  }
  f.seed(demands, demandId, selectedDemand);
  assert.equal((await read('getContact', tradeId, { scope: '交易联系' }, provider)).status, 'rejected');
  assert.equal((await read('get', tradeId, {}, invocation)).value.trade.state, 'cancelled');
  assert.equal((await read('get', tradeId, {}, visitor)).status, 'rejected');
  for (const caller of [invocation, provider]) {
    const history = await cloud('trade', { ...listQuery, payload: { kind: '跑腿', state: 'cancelled' } }, caller);
    assert.deepEqual(history.value.items.map(x => x.tradeId), [tradeId]);
  }
  assert.ok(f.all(grants).filter(g => g.tradeId === tradeId).every(g => g.state === 'revoked'));
  let newTrade = f.read('sp08_selection_trades', selectedNew.value.tradeId);
  assert.equal(newTrade.publisherPersonId, 'person-publisher');
  assert.equal(newTrade.applicantPersonId, 'person-applicant');
  const objectionCommand = (kind, key, extra = {}) => ({
    protocolVersion: 1, requestId: key, operationKey: key, objectId: newTrade._id, operation: 'raiseObjection',
    expectedVersion: f.read('sp08_selection_trades', newTrade._id).version, payload: { kind, body: '核对本次事项', ...extra },
  });
  const firstObjection = objectionCommand('交付', '144-delivery');
  assert.equal((await post('trade/raiseObjection', firstObjection, visitor)).status, 'rejected');
  assert.equal((await post('trade/raiseObjection', objectionCommand('费用', '144-fake', { feeVersionId: newTrade.termsId }))).status, 'rejected');
  const beforeObjection = f.businessState();
  f.failInsert(noteCollection);
  assert.equal((await post('trade/raiseObjection', firstObjection)).status, 'unknown');
  f.failInsert(undefined);
  assert.deepEqual(f.businessState(), beforeObjection);
  f.onCommit(({ writes }) => { if (!writes.size) return false; f.onCommit(undefined); return true; });
  assert.equal((await post('trade/raiseObjection', firstObjection)).status, 'unknown');
  const readOffset = f.calls.length;
  const first = (await lookup(newTrade._id, 'trade', 'raiseObjection', firstObjection.operationKey)).value.original;
  assert.equal(first.status, 'succeeded', JSON.stringify(first));
  assert.equal(f.calls.slice(readOffset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.deepEqual(await post('trade/raiseObjection', firstObjection), first);
  const savedReceipt = f.all(config.collections.idempotency).find(r => r.requestId === firstObjection.requestId);
  assert.ok(savedReceipt);
  f.seed(config.collections.idempotency, savedReceipt._id, { ...savedReceipt, value: { ...savedReceipt.value, privateData: 'secret' } });
  assert.deepEqual((await lookup(newTrade._id, 'trade', 'raiseObjection', firstObjection.operationKey)).value.original, first);
  f.seed(config.collections.idempotency, savedReceipt._id, { ...savedReceipt, tradeId: 'wrong-trade' });
  assert.equal((await lookup(newTrade._id, 'trade', 'raiseObjection', firstObjection.operationKey)).status, 'rejected');
  f.seed(config.collections.idempotency, savedReceipt._id, savedReceipt);
  const release = { protocolVersion: 1, requestId: '144-release', operationKey: '144-release', objectId: first.value.objectionId,
    operation: 'requestRelease', expectedVersion: first.value.version, payload: { lastNoteSeq: 1 } };
  const proposal = await post('trade/requestRelease', release);
  assert.equal(proposal.status, 'succeeded', JSON.stringify(proposal));
  const decide = { protocolVersion: 1, requestId: '144-decide', operationKey: '144-decide', objectId: proposal.value.changeId,
    operation: 'decideChange', expectedVersion: 1, payload: { decision: '同意' } };
  assert.equal((await post('trade/decideChange', decide)).status, 'rejected');
  const supplement = await post('trade/raiseObjection', objectionCommand('交付', '144-supplement'), provider);
  assert.equal(supplement.value.objectionId, first.value.objectionId);
  assert.equal(supplement.value.version, 2);
  assert.equal((await post('trade/decideChange', decide, provider)).status, 'rejected');
  const secondRelease = await post('trade/requestRelease', { ...release, operationKey: '144-release-new',
    expectedVersion: 2, payload: { lastNoteSeq: 2 } });
  assert.equal(secondRelease.status, 'succeeded', JSON.stringify(secondRelease));
  const accepted = await post('trade/decideChange', { ...decide, operationKey: '144-decide-new',
    objectId: secondRelease.value.changeId }, provider);
  assert.equal(accepted.status, 'succeeded', JSON.stringify(accepted));
  const feeObjection = await post('trade/raiseObjection', objectionCommand('费用', '144-fee'));
  assert.equal(feeObjection.status, 'succeeded', JSON.stringify(feeObjection));
  assert.deepEqual(f.read(objectionCollection, feeObjection.value.objectionId).feeSource,
    { type: 'locked-service-terms', id: newTrade.termsId, serviceFeeFen: 1500 });
  const feeRelease = await post('trade/requestRelease', { ...release, operationKey: '144-fee-release',
    objectId: feeObjection.value.objectionId });
  assert.equal(feeRelease.status, 'succeeded');
  const declinedRelease = await post('trade/decideChange', { ...decide, operationKey: '144-fee-decline',
    objectId: feeRelease.value.changeId, payload: { decision: '拒绝', reason: '仍需核对' } }, provider);
  assert.equal(declinedRelease.value.state, 'declined');
  const renewedFeeRelease = await post('trade/requestRelease', { ...release, operationKey: '144-fee-renew',
    objectId: feeObjection.value.objectionId, expectedVersion: 2 });
  assert.equal(renewedFeeRelease.status, 'succeeded', JSON.stringify(renewedFeeRelease));
  assert.equal((await post('trade/decideChange', { ...decide, operationKey: '144-fee-decide',
    objectId: renewedFeeRelease.value.changeId }, provider)).status, 'succeeded');
  const objectionIntents = f.all(outbox).filter(i => i.tradeId === newTrade._id &&
    ['objection-raised', 'release-requested', 'objection-released', 'release-declined'].includes(i.result));
  assert.equal(objectionIntents.length, 10);
  for (const intent of objectionIntents) {
    const job = { source: 'internal-job', environmentId, scope: 'tx02-notice-consume', intentId: intent._id };
    assert.equal(await consume(intent._id, job), 'delivered');
    assert.equal(await consume(intent._id, job), 'replayed');
  }
  const priorClock = clock;
  clock = newTrade.dueAt + 1;
  for (const kind of ['交付', '费用']) {
    assert.equal((await post('trade/raiseObjection', objectionCommand(kind, '144-late-' + kind))).status, 'rejected');
  }
  clock = priorClock;
  newTrade = f.read('sp08_selection_trades', newTrade._id);
  let openAtCutoff = await post('trade/raiseObjection', objectionCommand(
    accountingPath === 'form' ? '交付' : '费用', '144-open-through-cutoff'));
  assert.equal(openAtCutoff.status, 'succeeded', JSON.stringify(openAtCutoff));
  newTrade = f.read('sp08_selection_trades', newTrade._id);
  const releaseOpen = async () => {
    const request = await post('trade/requestRelease', { ...release, operationKey: '144-cutoff-release',
      objectId: openAtCutoff.value.objectionId, expectedVersion: openAtCutoff.value.version,
      payload: { lastNoteSeq: openAtCutoff.value.version } });
    assert.equal(request.status, 'succeeded', JSON.stringify(request));
    const decision = { ...decide, operationKey: '144-cutoff-decision', objectId: request.value.changeId };
    f.onCommit(({ writes }) => { if (!writes.size) return false; f.onCommit(undefined); return true; });
    assert.equal((await post('trade/decideChange', decision, provider)).status, 'unknown');
    const offset = f.calls.length;
    const restored = (await lookup(decision.objectId, 'trade', 'decideChange', decision.operationKey, provider)).value.original;
    assert.equal(restored.status, 'succeeded');
    assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
    assert.deepEqual(await post('trade/decideChange', decision, provider), restored);
  };
  const expiry = () => gateway.expireTrade(newTrade._id, { source: 'internal-job', scope: 'job.expireTrade',
    environmentId, tradeId: newTrade._id, requestId: '142-expire' });
  clock = newTrade.dueAt;
  assert.equal((await expiry()).blocked, true);
  scanIds = [newTrade._id];
  const scan = () => gateway.scanDue('scan', { batchSize: 10 }, { source: 'internal-job', scope: 'job.scanDue',
    objectId: 'scan', kind: 'errand', environmentId, requestId: '142-scan', roundId: 'scan-round', roundSequence: 1 });
  assert.deepEqual(await scan(), { processed: 0, deferred: 1 });
  clock++;
  protectedTrades.add(newTrade._id);
  assert.equal((await expiry()).blocked, true);
  assert.deepEqual(await scan(), { processed: 0, deferred: 1 });
  protectedTrades.delete(newTrade._id);
  // A verified recovery extends the effective deadline without changing locked terms.
  protectedDeadlines.set(newTrade._id, newTrade.dueAt + 1000);
  const protectedSupplement = await post('trade/raiseObjection', objectionCommand(
    accountingPath === 'form' ? '交付' : '费用', '144-protected-supplement'), provider);
  assert.equal(protectedSupplement.status, 'succeeded', JSON.stringify(protectedSupplement));
  assert.equal(protectedSupplement.value.objectionId, openAtCutoff.value.objectionId);
  openAtCutoff = protectedSupplement;
  clock = newTrade.dueAt + 1001;
  for (const kind of ['交付', '费用']) {
    assert.equal((await post('trade/raiseObjection', objectionCommand(kind, '144-after-protection-' + kind))).status, 'rejected');
  }
  if (accountingPath === 'form') {
    assert.equal((await expiry()).blocked, true);
    assert.deepEqual(await scan(), { processed: 0, deferred: 1 });
    await releaseOpen();
  }
  const beforeExpiry = f.businessState();
  grantWrites = 0; failSecondGrant = true;
  assert.deepEqual(await scan(), { processed: 0, deferred: 0, error: 'SCAN_INCOMPLETE' });
  failSecondGrant = false;
  assert.deepEqual(f.businessState(), beforeExpiry);
  f.failInsert(reviews);
  assert.equal((await expiry()).status, 'unknown');
  f.failInsert(undefined);
  assert.deepEqual(f.businessState(), beforeExpiry);
  // The public fee objection in the scan path permits normal end and review eligibility.
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await expiry()).status, 'unknown');
  let ended = f.read('sp08_selection_trades', newTrade._id);
  const { createErrandReviewEligibility } = loaded.exports;
  for (const invalid of [{ ...ended, publisherPersonId: null }, { ...ended, publisherPersonId: ended.applicantPersonId }]) {
    await createErrandReviewEligibility({ insertReview: async () => assert.fail('invalid person must not create a review') }, {}, invalid, clock);
  }
  const eligibility = f.all(reviews);
  assert.equal(eligibility.length, 2);
  assert.deepEqual(eligibility.map(r => r.authorPersonId).sort(), ['person-applicant', 'person-publisher']);
  assert.deepEqual(eligibility.map(r => [r.direction, r.subjectRole]).sort(),
    [['发布方评对方', '服务方'], ['对方评发布方', '客户']].sort());
  assert.equal(new Set(eligibility.map(r => r._id)).size, 2);
  assert.ok(eligibility.every(r => r.source.id === newTrade._id && r.firstEligibleAt === clock && r.expiresAt === clock + 604800000));
  const eligibilityQuery = (trade, caller) => post('rating/eligibility', { protocolVersion: 1,
    requestId: '145-eligibility', objectId: trade, operation: 'eligibility', payload: {} }, caller);
  const submitRating = (cmd, caller) => post('rating/submit', cmd, caller);
  const publisherReview = eligibility.find(r => r.authorId === owner);
  const applicantReview = eligibility.find(r => r.authorId === 'applicant');
  const ratingCommand = { protocolVersion: 1, requestId: '145-first', operationKey: '145-first',
    objectId: publisherReview._id, operation: 'submit', expectedVersion: 1,
    payload: { rating: { attitude: 5, efficiency: 3, communication: 1 } } };
  assert.deepEqual((await eligibilityQuery(newTrade._id, invocation)).value,
    { eligibilityId: publisherReview._id, version: 1, allowed: true, firstEligibleAt: clock, expiresAt: clock + 604800000 });
  assert.equal((await eligibilityQuery(newTrade._id, provider)).value.eligibilityId, applicantReview._id);
  assert.equal((await eligibilityQuery(tradeId, invocation)).value.allowed, false);
  assert.equal((await eligibilityQuery(newTrade._id, other)).status, 'rejected');
  assert.equal((await submitRating(ratingCommand, provider)).status, 'rejected');
  for (const patch of [{ attitude: 0 }, { efficiency: 2.5 }, { communication: 6 }, { body: '字'.repeat(301) },
    { imageIds: ['a','b','c','d'] }, { imageIds: ['unverified'] }]) {
    assert.equal((await submitRating({ ...ratingCommand, payload: { rating: { ...ratingCommand.payload.rating, ...patch } } }, invocation)).status, 'rejected');
  }
  const check = f.read(identityChecks, owner);
  f.seed(identityChecks, owner, { ...check, personId: 'person-applicant' });
  assert.equal((await eligibilityQuery(newTrade._id, invocation)).value.allowed, false);
  assert.equal((await submitRating(ratingCommand, invocation)).status, 'rejected');
  f.seed(identityChecks, owner, check);
  const savedReview = f.read(reviews, publisherReview._id);
  f.seed(reviews, publisherReview._id, { ...savedReview, state: 'paused', version: 2 });
  assert.equal((await eligibilityQuery(newTrade._id, invocation)).value.allowed, false);
  assert.equal((await submitRating(ratingCommand, invocation)).status, 'rejected');
  f.seed(reviews, publisherReview._id, { ...savedReview, resumedAt: clock, expiresAt: clock + 604800000 });
  clock += 604800000;
  assert.equal((await eligibilityQuery(newTrade._id, invocation)).value.allowed, false);
  assert.equal((await submitRating(ratingCommand, invocation)).status, 'rejected');
  clock -= 604800000;
  f.seed(reviews, publisherReview._id, savedReview);
  const beforeRating = f.businessState();
  f.failInsert(scores);
  assert.equal((await submitRating(ratingCommand, invocation)).status, 'unknown');
  f.failInsert(undefined);
  assert.deepEqual(f.businessState(), beforeRating);
  assert.equal(f.all(ratings).length, 0);
  assert.equal(f.all(scores).length, 0);
  assert.equal(f.all(summaries).length, 0);
  assert.equal(f.all(ratingOutbox).length, 0);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await submitRating(ratingCommand, invocation)).status, 'unknown');
  const ratingLookup = (key, caller) => lookup(ratingCommand.objectId, 'rating', 'submit', key, caller);
  const offsetRating = f.calls.length;
  const originalRating = (await ratingLookup(ratingCommand.operationKey, invocation)).value.original;
  assert.equal(originalRating.status, 'succeeded');
  assert.equal(originalRating.value.reviewState, '无图文');
  assert.deepEqual(Object.keys(originalRating.value).sort(), ['ratingId','version','scoreVersionId','reviewState','editUntil'].sort());
  assert.equal((await ratingLookup(ratingCommand.operationKey, provider)).status, 'unknown');
  assert.equal((await ratingLookup('missing-key', invocation)).status, 'unknown');
  assert.equal(f.calls.slice(offsetRating).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.deepEqual(await submitRating({ ...ratingCommand, requestId: 'retry' }, invocation), originalRating);
  assert.equal((await submitRating({ ...ratingCommand, payload: { rating: { attitude: 4, efficiency: 3, communication: 1 } } }, invocation)).status, 'rejected');
  assert.equal((await submitRating({ ...ratingCommand, operationKey: 'different' }, invocation)).status, 'rejected');
  assert.equal((await eligibilityQuery(newTrade._id, invocation)).value.allowed, false);
  const second = { ...ratingCommand, requestId: '145-second', operationKey: '145-second',
    objectId: applicantReview._id, payload: { rating: { attitude: 1, efficiency: 2, communication: 4,
      body: '合成文字', imageIds: ['verified-image'] } } };
  for (const collection of [summaries, ratingOutbox]) {
    const before = f.businessState();
    f.failInsert(collection);
    assert.equal((await submitRating(second, provider)).status, 'unknown');
    f.failInsert(undefined);
    assert.deepEqual(f.businessState(), before);
    assert.equal(f.all(ratings).length, 1);
    assert.equal(f.all(scores).length, 1);
    assert.equal(f.all(summaries).length, 1);
    assert.equal(f.all(ratingOutbox).length, 1);
  }
  const parallel = await Promise.all([submitRating(second, provider), submitRating(second, provider),
    submitRating({ ...second, operationKey: '145-competing' }, provider)]);
  assert.equal(parallel.filter(r => r.status === 'succeeded').length, 1, JSON.stringify(parallel));
  assert.equal(f.all(ratings).length, 2);
  assert.equal(f.all(scores).length, 2);
  assert.equal(f.all(summaries).length, 2);
  assert.equal(f.all(ratingOutbox).length, 2);
  assert.equal(f.all(scores).find(s => s.body)?.reviewState, '待检');
  assert.ok(f.all(summaries).every(s => s.count === 1));
  assert.equal((await eligibilityQuery(newTrade._id, provider)).value.allowed, false);
  const secondIndex = parallel.findIndex(r => r.status === 'succeeded');
  const secondSuccess = parallel[secondIndex];
  const successfulKey = secondIndex === 2 ? '145-competing' : second.operationKey;
  // Synthetic trusted moderation evidence. No production review service is invoked.
  const providerRatingId = secondSuccess.value.ratingId;
  const providerRating = f.read(ratings, providerRatingId);
  const firstScore = f.read(scores, providerRating.activeScoreId);
  const verifyMine149 = accountingPath === 'form' ? require('./helpers/fr00-149-rating-mine.cjs')({
    f, config, repair, termsCollection, ratings, scores, reviews, replies, newTrade, eligibility,
    loaded: loaded.exports, mine: (side, caller, cursor) => post('rating/mine', {
      protocolVersion: 1, requestId: '149-mine', objectId: 'me', operation: 'mine',
      payload: { side, ...(cursor ? { cursor } : {}) },
    }, caller), invocation, provider, other, clock, getClock: () => clock, setClock: value => { clock = value; },
  }) : null;
  const { isCurrentErrandRatingContentCandidate } = loaded.exports;
  assert.equal(isCurrentErrandRatingContentCandidate(providerRating, firstScore), true);
  const reviewCommand = (id, decision = '通过') => ({ protocolVersion: 1, requestId: '147-' + id,
    operationKey: '147-' + id, objectId: id, operation: 'review', expectedVersion: 1,
    payload: { type: 'rating', decision, reason: '合成审核' } });
  const review = (command, context = reviewerContext) => gateway.reviewErrandRating(command, context);
  const publicList = (payload = {}, ref = 'controlled-provider') => post('rating/publicList', {
    protocolVersion: 1, requestId: '147-list', objectId: ref, operation: 'publicList',
    payload: { kind: '跑腿', role: '客户', ...payload } }, null);
  assert.equal((await review(reviewCommand(firstScore._id), {})).status, 'forbidden');
  assert.equal((await review(reviewCommand(firstScore._id))).status, 'safety-unconfirmed');
  const beforeReview = f.businessState();
  safetyFacts.set(firstScore._id, { versionId: firstScore._id, state: '通过' });
  f.failUpdate(summaries, 0);
  await assert.rejects(() => review(reviewCommand(firstScore._id)));
  f.failUpdate(undefined);
  assert.deepEqual(f.businessState(), beforeReview);
  const approved = await review(reviewCommand(firstScore._id));
  assert.equal(approved.status, 'succeeded');
  assert.deepEqual(await review(reviewCommand(firstScore._id)), approved);
  const publicReadOffset = f.calls.length;
  const publicBefore = await publicList();
  assert.equal(publicBefore.value.items[0].body, '合成文字');
  assert.deepEqual(publicBefore.value.items[0].imageIds, ['public-display-image']);
  assert.equal(JSON.stringify(publicBefore).includes('person-applicant'), false);
  assert.equal((await publicList({}, 'private-person')).status, 'rejected');
  assert.equal((await publicList({ role: '服务方' })).status, 'rejected');
  assert.equal(f.calls.slice(publicReadOffset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.deepEqual((await lookup(second.objectId, 'rating', 'submit', successfulKey, provider)).value.original, secondSuccess);
  const editRating = (cmd, caller) => post('rating/edit', cmd, caller);
  const edit = { ...second, requestId: '146-edit', operationKey: '146-edit', objectId: providerRatingId,
    expectedVersion: 1, operation: 'edit', payload: { rating: { attitude: 5, efficiency: 4, communication: 2,
      body: '合成修改', imageIds: ['verified-image'] } } };
  assert.equal((await editRating(edit, invocation)).status, 'rejected');
  assert.equal((await editRating({ ...edit, expectedVersion: 8 }, provider)).status, 'rejected');
  assert.equal((await editRating({ ...edit, objectId: second.objectId }, provider)).status, 'rejected');
  assert.equal((await post('rating/submit', edit, provider)).error.code, 'INVALID_REQUEST_ENVELOPE');
  assert.equal((await editRating({ ...edit, operation: 'submit' }, provider)).error.code, 'INVALID_REQUEST_ENVELOPE');
  assert.equal((await editRating({ ...edit, payload: { rating: { ...edit.payload.rating, imageIds: ['unverified'] } } }, provider)).status, 'rejected');
  const qBefore = f.read(tables.qualifications, 'applicant');
  f.seed(tables.qualifications, 'applicant', { ...qBefore, identity: { state: 'expired' } });
  assert.equal((await editRating(edit, provider)).status, 'rejected');
  f.seed(tables.qualifications, 'applicant', qBefore);
  clock += 604800000;
  assert.equal((await editRating(edit, provider)).error.code, 'EDIT_WINDOW_CLOSED');
  clock -= 604800000;
  const beforeEdit = f.businessState();
  for (const collection of [scores, ratingOutbox]) {
    f.failInsert(collection);
    assert.equal((await editRating(edit, provider)).status, 'unknown');
    f.failInsert(undefined);
    assert.deepEqual(f.businessState(), beforeEdit);
  }
  for (const collection of [ratings, summaries]) {
    f.failUpdate(collection, 0);
    assert.equal((await editRating(edit, provider)).status, 'unknown');
    f.failUpdate(undefined);
    assert.deepEqual(f.businessState(), beforeEdit);
  }
  clock += 604800000 - 1;
  f.onCommit(({ writes }) => { if (!writes.size) return false; f.onCommit(undefined); return true; });
  assert.equal((await editRating(edit, provider)).status, 'unknown');
  clock -= 604800000 - 1;
  assert.equal(f.read(ratings, providerRatingId).editCount, 1, JSON.stringify(f.read(ratings, providerRatingId)));
  const editReadOffset = f.calls.length;
  const editLookup = await lookup(providerRatingId, 'rating', 'edit', edit.operationKey, provider);
  assert.equal(editLookup.status, 'succeeded', JSON.stringify(editLookup));
  const editResult = editLookup.value.original;
  assert.equal(editResult.status, 'succeeded');
  assert.deepEqual(Object.keys(editResult.value).sort(), ['version','scoreVersionId','editCount','reviewState'].sort());
  assert.equal((await lookup(providerRatingId, 'rating', 'edit', edit.operationKey, invocation)).status, 'unknown');
  assert.equal((await lookup(providerRatingId, 'rating', 'edit', 'missing', provider)).status, 'unknown');
  assert.equal(f.calls.slice(editReadOffset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.deepEqual(await editRating(edit, provider), editResult);
  assert.equal((await editRating({ ...edit, payload: { rating: { ...edit.payload.rating, attitude: 3 } } }, provider)).status, 'rejected');
  const edited = f.read(ratings, providerRatingId);
  assert.equal(edited.publicContentId, firstScore._id);
  assert.equal(edited.pendingContentId, editResult.value.scoreVersionId);
  assert.equal(edited.activeScoreId, editResult.value.scoreVersionId);
  assert.equal(edited.editCount, 1);
  assert.equal(isCurrentErrandRatingContentCandidate(edited, f.read(scores, firstScore._id)), false);
  assert.equal(isCurrentErrandRatingContentCandidate(edited, f.read(scores, edited.pendingContentId)), true);
  const editedSummary = f.all(summaries).find(s => s.personId === 'person-publisher');
  assert.deepEqual([editedSummary.count, editedSummary.attitudeTotal, editedSummary.efficiencyTotal, editedSummary.communicationTotal], [1,5,4,2]);
  assert.deepEqual((await lookup(second.objectId, 'rating', 'submit', successfulKey, provider)).value.original, secondSuccess);
  assert.equal((await editRating({ ...edit, expectedVersion: 2, operationKey: '146-again' }, provider)).status, 'rejected');
  // A separately trusted synthetic result advances the review state without changing the receipt.
  const secondScore = f.read(scores, edited.activeScoreId);
  assert.equal((await review(reviewCommand(firstScore._id))).status, 'succeeded');
  assert.equal((await review(reviewCommand(secondScore._id, '拒绝'))).status, 'succeeded');
  assert.equal(f.read(ratings, providerRatingId).publicContentId, firstScore._id);
  const publicRejected = await publicList();
  assert.equal(publicRejected.value.items[0].body, '合成文字');
  assert.deepEqual([publicRejected.value.items[0].attitude, publicRejected.value.items[0].efficiency,
    publicRejected.value.items[0].communication], [5,4,2]);
  assert.equal((await publicList({ sourceVersion: publicBefore.value.summary.sourceVersion })).error.code, 'SUMMARY_VERSION_CHANGED');
  clock += 604800001;
  const afterReviewOffset = f.calls.length;
  assert.deepEqual((await lookup(providerRatingId, 'rating', 'edit', edit.operationKey, provider)).value.original, editResult);
  assert.equal(f.calls.slice(afterReviewOffset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  clock -= 604800001;
  // Explicit clearing withdraws previously approved content immediately.
  const publisherRatingId = originalRating.value.ratingId;
  const publisherRating = f.read(ratings, publisherRatingId);
  const publisherScore = f.read(scores, publisherRating.activeScoreId);
  f.seed(scores, publisherScore._id, { ...publisherScore, body: '合成旧稿', reviewState: '通过', reviewedAt: clock });
  f.seed(ratings, publisherRatingId, { ...publisherRating, publicContentId: publisherScore._id });
  const reply = { protocolVersion: 1, requestId: '148-reply', operationKey: '148-reply',
    objectId: publisherRatingId, operation: 'reply', expectedVersion: 1, payload: { body: '合成回应' } };
  const sendReply = (command, caller = provider) => post('rating/reply', command, caller);
  const mine = (side, caller, cursor) => post('rating/mine', { protocolVersion: 1, requestId: '148-mine',
    objectId: 'me', operation: 'mine', payload: { side, ...(cursor ? { cursor } : {}) } }, caller);
  const replyReview = (replyId, decision, context = replyReviewerContext, key = replyId) => review({
    protocolVersion: 1, requestId: '148-review', operationKey: key, objectId: replyId, operation: 'review',
    expectedVersion: 1, payload: { type: 'reply', decision, reason: '合成审核' } }, context);
  assert.equal((await sendReply(reply, invocation)).status, 'rejected');
  assert.equal((await sendReply({ ...reply, payload: { body: '字'.repeat(301) } })).status, 'rejected');
  const beforeReply = f.businessState();
  f.failInsert(replies);
  assert.equal((await sendReply(reply)).status, 'unknown');
  f.failInsert(undefined);
  assert.deepEqual(f.businessState(), beforeReply);
  f.onCommit(() => { f.onCommit(undefined); return true; });
  assert.equal((await sendReply(reply)).status, 'unknown');
  const readStart = f.calls.length;
  const replyResult = (await lookup(publisherRatingId, 'rating', 'reply', reply.operationKey, provider)).value.original;
  assert.equal(replyResult.status, 'succeeded');
  assert.equal((await lookup(publisherRatingId, 'rating', 'reply', reply.operationKey, invocation)).status, 'unknown');
  const mineSent = await mine('发出', invocation);
  const mineReceived = await mine('收到', provider);
  const mineCursor = loaded.exports.createAccountCursor(notifications.cursorKey)
    .encode(JSON.stringify(['rating.mine', owner, '发出']), [clock, publisherRatingId]);
  assert.equal((await mine('收到', invocation, mineCursor)).error.code, 'CURSOR_INVALID');
  assert.equal((await mine('发出', provider, mineCursor)).error.code, 'CURSOR_INVALID');
  assert.equal((await mine('发出', invocation, mineCursor + 'x')).error.code, 'CURSOR_INVALID');
  assert.equal(mineSent.value.items.find(x => x.ratingId === publisherRatingId).reviewState, '通过');
  assert.equal(mineReceived.value.items.find(x => x.ratingId === publisherRatingId).replyState, '待检');
  assert.equal(JSON.stringify(mineReceived).includes('person-publisher'), false);
  assert.equal((await mine('发出', other)).value.items.length, 0);
  assert.equal(f.calls.slice(readStart).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
  assert.equal((await replyReview(replyResult.value.replyId, '通过', reviewerContext)).status, 'forbidden');
  assert.equal((await replyReview(replyResult.value.replyId, '通过')).status, 'safety-unconfirmed');
  const rejected = await replyReview(replyResult.value.replyId, '拒绝');
  assert.equal(rejected.status, 'succeeded');
  assert.deepEqual(await replyReview(replyResult.value.replyId, '拒绝'), rejected);
  const rejectedMine = (await mine('收到', provider)).value.items.find(x => x.ratingId === publisherRatingId);
  assert.equal(rejectedMine.replyState, '拒绝');
  assert.equal(rejectedMine.reason, '合成审核');
  assert.equal((await mine('发出', invocation)).value.items.find(x => x.ratingId === publisherRatingId).reason, undefined);
  const retryReply = { ...reply, requestId: '148-retry', operationKey: '148-retry',
    expectedVersion: f.read(ratings, publisherRatingId).version, payload: { body: '修改后的回应' } };
  const competingReplies = await Promise.all([sendReply(retryReply), sendReply({ ...retryReply, operationKey: '148-race' })]);
  assert.equal(competingReplies.filter(x => x.status === 'succeeded').length, 1);
  const retryId = competingReplies.find(x => x.status === 'succeeded').value.replyId;
  assert.equal((await replyReview(replyResult.value.replyId, '通过', replyReviewerContext, 'late')).status, 'stale');
  safetyFacts.set(retryId, { versionId: retryId, state: '通过' });
  const beforeApprove = f.businessState();
  const scoreBeforeReply = f.read(scores, publisherScore._id);
  const summaryBeforeReply = f.all(summaries).find(x => x.personId === 'person-applicant');
  f.failUpdate(summaries, 0);
  await assert.rejects(() => replyReview(retryId, '通过'));
  f.failUpdate(undefined);
  assert.deepEqual(f.businessState(), beforeApprove);
  const approvedReply = await replyReview(retryId, '通过');
  assert.equal(approvedReply.status, 'succeeded');
  assert.deepEqual(await replyReview(retryId, '通过'), approvedReply);
  assert.deepEqual(f.read(scores, publisherScore._id), scoreBeforeReply);
  const summaryAfterReply = f.all(summaries).find(x => x.personId === 'person-applicant');
  for (const key of ['count','attitudeTotal','efficiencyTotal','communicationTotal'])
    assert.equal(summaryAfterReply[key], summaryBeforeReply[key]);
  assert.equal(summaryAfterReply.sourceVersion, summaryBeforeReply.sourceVersion + 1);
  assert.equal((await mine('收到', provider)).value.items.find(x => x.ratingId === publisherRatingId).replyState, '通过');
  assert.equal((await sendReply({ ...retryReply, operationKey: '148-after' })).error.code, 'REPLY_ALREADY_PUBLIC');
  assert.equal((await post('rating/publicList', { protocolVersion: 1, requestId: '148-public',
    objectId: 'controlled-applicant', operation: 'publicList', payload: { kind: '跑腿', role: '服务方' } })).value.items[0].reply, '修改后的回应');
  assert.deepEqual((await lookup(publisherRatingId, 'rating', 'reply', reply.operationKey, provider)).value.original, replyResult);
  const clear = { ...edit, objectId: publisherRatingId, operationKey: '146-clear', requestId: '146-clear',
    expectedVersion: f.read(ratings, publisherRatingId).version,
    payload: { rating: { attitude: 2, efficiency: 4, communication: 5, imageIds: [] } } };
  const cleared = await Promise.all([editRating(clear, invocation),
    editRating({ ...clear, operationKey: '146-clear-race' }, invocation)]);
  assert.equal(cleared.filter(r => r.status === 'succeeded').length, 1);
  assert.equal(cleared.find(r => r.status === 'succeeded').value.reviewState, '清空');
  const clearedRating = f.read(ratings, publisherRatingId);
  assert.equal(clearedRating.publicContentId, null);
  assert.equal(clearedRating.pendingContentId, null);
  assert.equal(isCurrentErrandRatingContentCandidate(clearedRating, f.read(scores, publisherScore._id)), false);
  assert.deepEqual((await lookup(ratingCommand.objectId, 'rating', 'submit', ratingCommand.operationKey, invocation)).value.original, originalRating);
  clock += 604800001;
  assert.deepEqual((await lookup(second.objectId, 'rating', 'submit', successfulKey, provider)).value.original, secondSuccess);
  assert.equal((await eligibilityQuery(newTrade._id, provider)).value.allowed, false);
  clock -= 604800001;
  assert.ok(f.all(scores).some(s => s.imageIds?.[0] === 'verified-image'));
  const qualificationBefore = f.read(tables.qualifications, owner);
  f.seed(tables.qualifications, owner, { ...qualificationBefore, identity: { state: 'expired' } });
  assert.equal((await eligibilityQuery(newTrade._id, invocation)).value.allowed, false);
  f.seed(tables.qualifications, owner, qualificationBefore);
  assert.equal(f.all(commissions).length, 0);
  const { canSubmitErrandReview } = loaded.exports;
  for (const r of eligibility) {
    const evidence = { accountId: r.authorId, identityCheckId: 'verified-check', personId: r.authorPersonId,
      identityState: 'verified', personState: 'active' };
    assert.equal(canSubmitErrandReview(r, r.authorId, evidence, clock), true);
    assert.equal(canSubmitErrandReview(r, r.authorId, evidence, r.expiresAt - 1), true);
    assert.equal(canSubmitErrandReview(r, r.authorId, evidence, r.expiresAt), false);
    assert.equal(canSubmitErrandReview(r, 'visitor', evidence, clock), false);
    assert.equal(canSubmitErrandReview(r, r.authorId, { ...evidence, personId: 'another-person' }, clock), false);
  }
  if (accountingPath === 'scan') {
    assert.equal((await form(newTrade._id)).status, 'deferred');
    await releaseOpen();
    ended = f.read('sp08_selection_trades', newTrade._id);
    assert.equal(ended.feeObjectionId, null);
  }
  assert.equal(f.all(reviews).length, 2);
  // A historical locked rate remains authoritative after the current policy changes.
  if (accountingPath === 'form') {
    const endedTerms = f.read(termsCollection, ended.termsId);
    f.seed(termsCollection, ended.termsId, { ...endedTerms, rateBps: 250 });
    f.seed('sp08_selection_trades', newTrade._id, { ...ended, feeObjectionId: null,
      commissionTerms: { rateBasisPoints: 250, capFen: null } });
  } else f.seed('sp08_selection_trades', newTrade._id, { ...ended, feeObjectionId: null });
  f.failInsert(commissions);
  assert.equal((await form(newTrade._id)).status, 'unknown');
  f.failInsert(undefined);
  assert.equal(f.all(commissions).length, 0);
  const secondGateway = bundle.bindLocalRuntime(f.database, notifications, { ...config, time: { ...config.time, nowMilliseconds: () => clock },
    publicRepair: trusted, getWXContext: () => wx });
  f.onCommit(({ writes }) => {
    if (![...writes.keys()].some(key => key.startsWith(commissions + '/'))) return false;
    f.onCommit(undefined);
    return true;
  });
  if (accountingPath === 'form') {
    const competing = await Promise.all([form(newTrade._id), secondGateway.formErrandCommission(newTrade._id, {
      source: 'internal-job', scope: 'job.formCommission', environmentId, tradeId: newTrade._id, requestId: '143-other-form' })]);
    assert.ok(competing.every(r => r.status === 'unknown'), JSON.stringify(competing));
  } else {
    // The scanner must form the first commission without a preceding form job.
    assert.equal((await scan()).error, 'SCAN_INCOMPLETE');
    assert.equal(f.all(commissions).length, 1);
    assert.equal(f.all(commissions)[0].commissionFen, 45);
  }
  const formed = await form(newTrade._id);
  assert.equal(formed.status, 'succeeded');
  assert.equal(formed.value.basisFen, 1500);
  assert.equal(formed.value.commissionFen, accountingPath === 'form' ? 38 : 45);
  assert.equal(formed.value.rateBps, accountingPath === 'form' ? 250 : 300);
  assert.equal(f.all(commissions).length, 1);
  assert.deepEqual(await scan(), { processed: 1, deferred: 0 });
  const beforeReplay = f.businessState();
  assert.deepEqual(await form(newTrade._id), formed);
  assert.deepEqual(f.businessState(), beforeReplay);
  assert.equal((await expiry()).state, 'ended');
  assert.equal((await read('get', newTrade._id, {}, provider)).value.trade.state, 'ended');
  const endedGrants = f.all(grants).filter(g => g.tradeId === newTrade._id);
  assert.equal(endedGrants.length, 3);
  assert.ok(endedGrants.every(g => g.state === 'revoked'));
  for (const caller of [invocation, provider]) {
    for (const scope of ['交易联系', '履约地址']) assert.equal((await read('getContact', newTrade._id, { scope }, caller)).status, 'rejected');
    const history = await cloud('trade', { ...listQuery, payload: { kind: '跑腿', state: 'ended' } }, caller);
    assert.deepEqual(history.value.items.map(x => x.tradeId), [newTrade._id]);
  }
  assert.equal((await post('demand/reopen', { ...reopen, operationKey: '142-ended', expectedVersion: f.read(demands, demandId).version,
    payload: { ...reopen.payload, previousRoundId: newRound } })).status, 'rejected');
  const buyTradeRow = f.read('sp08_selection_trades', buyTrade);
  clock = Math.max(clock, buyTradeRow.dueAt + 1);
  assert.equal((await gateway.expireTrade(buyTrade, { source: 'internal-job', scope: 'job.expireTrade',
    environmentId, tradeId: buyTrade, requestId: '143-buy-expire' })).state, 'ended');
  const buyFormed = await form(buyTrade);
  assert.equal(buyFormed.status, 'succeeded');
  assert.deepEqual([buyFormed.value.basisFen, buyFormed.value.commissionFen], [1230, 37]);
  assert.equal(f.read(config.collections.demandPrivate, buy.value.revisionId).goodsEstimateFen, 5000);
  assert.equal((await lookup(buy.value.roundId, 'trade', 'selectApplicant', buySelect.operationKey, provider)).status, 'unknown');
  if (accountingPath === 'form') {
    const month = formed.value.month;
    assert.equal(buyFormed.value.month, month);
    const [year, m] = month.split('-').map(Number);
    const scheduled = Date.UTC(year, m, 1, 0, 10) - 28800000;
    const job = { source: 'internal-job', scope: 'job.issueBill', environmentId, objectId: 'applicant',
      month, requestId: '150-issue' };
    const issue = (ctx = job, lookupOnly = false) => gateway.issueErrandBill('applicant', { month }, ctx, lookupOnly);
    for (const patch of [{ source: 'public' }, { environmentId: 'other' }, { objectId: owner }, { month: '2000-01' }])
      assert.equal((await issue({ ...job, ...patch })).status, 'rejected');
    assert.equal((await issue()).status, 'unknown');
    const originalCommission = f.read(commissions, newTrade._id);
    const originalTrade = f.read('sp08_selection_trades', newTrade._id);
    for (const [key, patch] of [['150-cancelled', { state: 'cancelled' }],
      ['150-objection', { feeObjectionId: 'unresolved' }]]) {
      f.seed(commissions, key, { ...originalCommission, _id: key, tradeId: key });
      f.seed('sp08_selection_trades', key, { ...originalTrade, _id: key, ...patch });
    }
    clock = scheduled + 60000;
    const before = [f.all(commissions), f.all('synthetic_bill_bills'), f.all('synthetic_bill_items'), f.all('synthetic_bill_dues')];
    for (const patch of [{ basisFen: 1 }, { commissionTerms: { rateBasisPoints: 300, capFen: null } },
      { termsId: 'unbound' }, { month: '2000-01' }]) {
      f.seed(commissions, newTrade._id, { ...originalCommission, ...patch });
      assert.equal((await issue()).status, 'unknown');
      assert.equal(f.all('synthetic_bill_bills').length, 0);
      f.seed(commissions, newTrade._id, originalCommission);
    }
    for (const [collection, record] of [
      ['synthetic_bill_adjustments', { commissionId: newTrade._id, state: 'approved', month }],
      ['synthetic_bill_credits', { ownerId: 'applicant', state: 'approved', amountFen: 10, usedFen: 0 }],
    ]) {
      f.seed(collection, '150-unmapped', record);
      assert.equal((await issue()).status, 'unknown');
      assert.equal(f.all('synthetic_bill_bills').length, 0);
      f.removeFixture(collection, '150-unmapped');
    }
    f.failInsert('synthetic_bill_dues');
    assert.equal((await issue()).status, 'unknown');
    f.failInsert(undefined);
    assert.deepEqual([f.all(commissions), f.all('synthetic_bill_bills'), f.all('synthetic_bill_items'), f.all('synthetic_bill_dues')], before);
    const entered = latch(), release = latch();
    f.onCommit(async ({ writes }) => {
      if (![...writes.keys()].some(k => k.startsWith('synthetic_bill_bills/'))) return false;
      f.onCommit(undefined); entered.release(); await release.waiting; return false;
    });
    const firstHost = issue();
    await entered.waiting;
    f.onCommit(({ writes }) => {
      if (![...writes.keys()].some(k => k.startsWith('synthetic_bill_bills/'))) return false;
      f.onCommit(undefined); return true;
    });
    const secondHost = await secondGateway.issueErrandBill('applicant', { month }, job);
    release.release();
    assert.equal(secondHost.status, 'unknown');
    assert.equal((await firstHost).status, 'unknown');
    let offset = f.calls.length;
    const recovered = await issue(job, true);
    assert.equal(recovered.status, 'succeeded', JSON.stringify(recovered));
    assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
    const bill = recovered.value;
    assert.deepEqual([bill.itemCount, bill.dueFen, bill.issuedAt], [2, formed.value.commissionFen + 37, clock]);
    const stored = f.read('synthetic_bill_bills', bill.billId);
    assert.equal(stored.dueAt, clock + 72 * 3600000);
    assert.equal(f.all('synthetic_bill_items').length, 2);
    assert.equal(f.all('synthetic_bill_dues').length, 2);
    assert.deepEqual(await issue(), recovered);
    const query = (operation, objectId, payload = {}) => ({ protocolVersion: 1, requestId: '150-query', operation, objectId, payload });
    offset = f.calls.length;
    const list = await cloud('bill', query('list', 'me'), provider);
    assert.equal(list.status, 'succeeded', JSON.stringify(list));
    assert.equal(list.value.items[0].billId, bill.billId);
    const detail = await post('bill/get', query('get', bill.billId), provider);
    assert.equal(detail.status, 'succeeded', JSON.stringify(detail));
    assert.equal(detail.value.bill.paidFen, 0);
    assert.equal(detail.value.items.length, 2);
    assert.equal((await cloud('bill', query('get', bill.billId), invocation)).status, 'rejected');
    assert.deepEqual((await cloud('bill', query('list', 'me'), invocation)).value.items, []);
    assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
    assert.deepEqual(f.read(commissions, newTrade._id), originalCommission);
    // Approved correction evidence is independently linked to the original commission.
    const nextDate = new Date(Date.UTC(year, m, 1));
    const nextMonth = nextDate.toISOString().slice(0, 7);
    const approvedAt = nextDate.getTime() - 28800000 + 1;
    const actionActor = 'synthetic-commission-reviewer';
    const baseAdjustment = { commissionId: newTrade._id, state: 'approved', month: nextMonth, approvedAt };
    const adjustments = [
      { ...baseAdjustment, _id: '151-down', seq: 1, caseId: '151-case-down',
        oldBasisFen: originalCommission.basisFen, newBasisFen: 0, oldFen: originalCommission.commissionFen,
        newFen: 0, deltaFen: -originalCommission.commissionFen },
      { ...baseAdjustment, _id: '151-up', seq: 2, caseId: '151-case-up',
        oldBasisFen: 0, newBasisFen: originalCommission.basisFen, oldFen: 0,
        newFen: originalCommission.commissionFen, deltaFen: originalCommission.commissionFen },
    ];
    for (const a of adjustments) {
      f.seed('synthetic_bill_adjustments', a._id, a);
      f.seed('synthetic_bill_cases', a.caseId, { _id: a.caseId, kind: 'correction', state: 'closed',
        target: { type: 'commission', id: newTrade._id }, closedAt: approvedAt, conclusion: 'approved' });
      f.seed('synthetic_bill_case_actions', a.caseId + '-action', { caseId: a.caseId, action: 'commission.approved',
        adjustmentId: a._id, oldBasisFen: a.oldBasisFen, newBasisFen: a.newBasisFen,
        afterState: 'closed', reason: 'verified', actorId: actionActor, createdAt: approvedAt });
    }
    f.seed('synthetic_bill_admin_access', actionActor, { accountId: actionActor, permissions: ['commission.adjust'],
      state: 'active', grantedAt: approvedAt - 1 });
    const nextJob = { ...job, month: nextMonth, requestId: '151-issue' };
    const nextIssue = (lookupOnly = false) => gateway.issueErrandBill('applicant', { month: nextMonth }, nextJob, lookupOnly);
    clock = Date.UTC(nextDate.getUTCFullYear(), nextDate.getUTCMonth() + 1, 1, 0, 10) - 28800000 + 1;
    const oldDues = f.all('synthetic_bill_dues');
    const oldSnapshot = f.read('synthetic_bill_bills', bill.billId);
    f.failInsert('synthetic_bill_allocations');
    assert.equal((await nextIssue()).status, 'unknown');
    f.failInsert(undefined);
    assert.deepEqual(f.all('synthetic_bill_dues'), oldDues);
    assert.deepEqual(f.read('synthetic_bill_bills', bill.billId), oldSnapshot);
    const nextBill = await nextIssue();
    assert.equal(nextBill.status, 'succeeded', JSON.stringify(nextBill));
    assert.deepEqual(await nextIssue(true), nextBill);
    const nextDetail = await cloud('bill', query('get', nextBill.value.billId), provider);
    assert.equal(nextDetail.status, 'succeeded', JSON.stringify(nextDetail));
    assert.equal(nextDetail.value.bill.grossFen, 0);
    assert.equal(nextDetail.value.bill.creditToEarlierFen, originalCommission.commissionFen);
    assert.equal(nextDetail.value.bill.dueFen, originalCommission.commissionFen);
    assert.equal(nextDetail.value.allocations.reduce((sum, a) => sum + a.amountFen, 0), originalCommission.commissionFen);
    assert.deepEqual(f.read('synthetic_bill_bills', bill.billId), oldSnapshot);
    await t.test('FR00-152 case approvals settle old debt in an empty month and recover without a bill', async t => {
      const { cases, caseActions, adminAccess, settlements, credits, allocations, bills, dues, adjustments } = trusted.errandBilling;
      const boundary = Date.UTC(year, m + 2, 1) - 28800000;
      const emptyMonth = new Date(boundary - 1 + 28800000).toISOString().slice(0, 7);
      const followingMonth = new Date(boundary + 28800000).toISOString().slice(0, 7);
      const issueMonth = (month, lookupOnly = false, account = 'applicant') => gateway.issueErrandBill(
        account, { month }, { ...job, objectId: account, month, requestId: '152-issue' }, lookupOnly);
      const target = { type: 'commission', id: newTrade._id };
      const closedAt = boundary - 86400000;
      const closedCase = { kind: 'investigation', target, reporterId: owner, state: 'closed', closedAt, conclusion: 'verified', version: 3 };
      const actorId = 'reply-reviewer';
      const grant = { accountId: actorId, permissions: ['credit.approve'], commissionIds: [target.id],
        state: 'active', grantedAt: closedAt, revokedAt: boundary };
      const caseId = '152-case';
      f.seed(cases, caseId, closedCase);
      await t.test('FR00-153 independently approves a closed case and recovers the original command', async () => {
        const command = { protocolVersion: 1, operation: 'credit.approved', objectId: caseId,
          requestId: '153-request', operationKey: '153-key', expectedVersion: 3,
          payload: { commissionId: target.id, amountFen: 38, reason: 'verified' } };
        const lookup = { protocolVersion: 1, operation: 'getResult', objectId: caseId, requestId: '153-query',
          payload: { module: 'admin', originalOperation: command.operation, originalOperationKey: command.operationKey } };
        const approve = (input = command, context = replyReviewerContext) => gateway.approveErrandCaseCredit(input, context);
        const receipts = config.collections.idempotency, audits = 'synthetic_errand_rating_audit';
        const snapshot = () => [cases, caseActions, receipts, audits, tables.controls, credits, allocations].map(name => f.all(name));
        clock = boundary - 1;
        assert.equal((await approve()).status, 'forbidden');
        f.seed(adminAccess, actorId, grant);
        const before = snapshot();
        assert.equal((await cloud('admin', command, provider)).transportError, 'ROUTE_NOT_FOUND');
        assert.equal((await cloud('operation', lookup, provider)).transportError, 'ROUTE_NOT_FOUND');
        assert.equal((await gateway.http('POST', '/api/v1/admin/credit.approved', JSON.stringify(command), provider)).statusCode, 404);
        assert.equal((await wechat('admin', command, provider)).transportError, 'ACCESS_DENIED');
        for (const context of [provider, invocation, { id: actorId, permissions: grant.permissions }, reviewerContext])
          assert.equal((await approve(command, context)).status, 'forbidden');
        for (const patch of [{ state: 'paused' }, { permissions: ['case.handle'] }, { commissionIds: [buyTrade] },
          { grantedAt: boundary }, { revokedAt: clock }]) {
          f.seed(adminAccess, actorId, { ...grant, ...patch });
          assert.equal((await approve()).status, 'forbidden');
        }
        f.seed(adminAccess, actorId, grant);
        for (const patch of [{ state: 'pending' }, { kind: 'correction' }, { closedAt: boundary }, { conclusion: '' }]) {
          f.seed(cases, caseId, { ...closedCase, ...patch });
          assert.equal((await approve()).status, 'invalid');
        }
        f.seed(cases, caseId, closedCase);
        assert.equal((await approve({ ...command, expectedVersion: 2 })).status, 'stale');
        for (const patch of [{ amountFen: 39 }, { amountFen: 0 }, { amountFen: 1.5 }, { reason: '' },
          { reason: 'a'.repeat(1001) }, { ownerId: owner }, { actorId }, { approvedAt: clock }, { permissions: grant.permissions }])
          assert.equal((await approve({ ...command, payload: { ...command.payload, ...patch } })).status, 'invalid');
        assert.equal((await approve({ ...command, payload: { ...command.payload, commissionId: buyTrade } })).status, 'conflict');
        f.seed(adjustments, '153-conflict', { caseId, commissionId: target.id, state: 'pending' });
        assert.equal((await approve()).status, 'conflict');
        f.removeFixture(adjustments, '153-conflict');
        // The verified correction chain temporarily reduces the ceiling from 38 fen to zero.
        const restored = f.read(adjustments, '151-up');
        f.seed(adjustments, restored._id, { ...restored, approvedAt: boundary,
          month: followingMonth });
        const restoredCase = f.read(cases, restored.caseId);
        const restoredAction = f.read(caseActions, restored.caseId + '-action');
        f.seed(cases, restored.caseId, { ...restoredCase, closedAt: boundary });
        f.seed(caseActions, restoredAction._id, { ...restoredAction, createdAt: boundary });
        assert.equal((await approve({ ...command, payload: { ...command.payload, amountFen: 1 } })).status, 'invalid');
        f.seed(adjustments, restored._id, restored);
        f.seed(cases, restored.caseId, restoredCase);
        f.seed(caseActions, restoredAction._id, restoredAction);
        f.seed(commissions, target.id, { ...originalCommission, debtorId: owner });
        assert.equal((await approve()).status, 'conflict');
        f.seed(commissions, target.id, originalCommission);
        assert.deepEqual(snapshot(), before);
        for (const name of [caseActions, receipts, audits]) {
          f.failInsert(name);
          assert.equal((await approve()).status, 'unknown');
          f.failInsert(undefined);
          assert.deepEqual(snapshot(), before);
          assert.equal((await approve(lookup)).status, 'unknown');
        }
        f.seed(adminAccess, 'reviewer', { ...grant, accountId: 'reviewer' });
        const paused = latch(), resume = latch();
        f.onCommit(async ({ writes }) => {
          if (![...writes.keys()].some(key => key.startsWith(caseActions + '/'))) return false;
          f.onCommit(() => { f.onCommit(undefined); return true; });
          paused.release();
          await resume.waiting;
          return true;
        });
        const first = approve(command, reviewerContext);
        await Promise.race([paused.waiting, first.then(value => assert.fail(JSON.stringify(value)))]);
        const winning = { ...command, operationKey: '153-other', requestId: '153-other-request' };
        const second = secondGateway.approveErrandCaseCredit(winning, replyReviewerContext);
        assert.equal((await second).status, 'unknown');
        resume.release();
        assert.equal((await first).status, 'unknown');
        const winningQuery = { ...lookup, payload: { ...lookup.payload, originalOperationKey: winning.operationKey } };
        const offset = f.calls.length;
        assert.equal((await approve(lookup, reviewerContext)).status, 'unknown');
        assert.equal((await approve(winningQuery, reviewerContext)).status, 'unknown');
        const queryResult = await approve(winningQuery, replyReviewerContext);
        assert.equal(queryResult.status, 'succeeded');
        assert.equal(queryResult.requestId, lookup.requestId);
        const recovered = queryResult.value.original;
        assert.equal(recovered.status, 'succeeded');
        assert.equal(recovered.requestId, winning.requestId);
        assert.deepEqual(recovered.value, { actionId: recovered.value.actionId, caseId, commissionId: target.id,
          ownerId: 'applicant', amountFen: 38, approvedAt: clock });
        assert.equal(f.all(caseActions).filter(a => a.caseId === caseId).length, 1);
        assert.equal(f.all(receipts).filter(r => r.operation === command.operation).length, 1);
        const audit = f.all(audits).filter(a => a.operation === command.operation);
        assert.equal(audit.length, 1);
        assert.equal(audit[0].actorId, actorId);
        assert.equal(audit[0].requestId, winning.requestId);
        assert.equal(audit[0].reason, undefined);
        assert.equal(f.read(tables.controls, 'applicant').revision, before[4].find(c => c.accountId === 'applicant').revision + 1);
        assert.deepEqual(f.all(cases), before[0]);
        assert.deepEqual([f.all(credits), f.all(allocations)], before.slice(5));
        assert.equal((await approve()).status, 'conflict');
        assert.deepEqual(await approve({ ...winning, requestId: '153-replay' }, replyReviewerContext), recovered);
        for (const patch of [{ amountFen: 37 }, { reason: 'changed' }, { commissionId: buyTrade }])
          assert.equal((await approve({ ...winning, payload: { ...winning.payload, ...patch } }, replyReviewerContext)).status, 'conflict');
        assert.equal((await approve({ ...winning, expectedVersion: 4 }, replyReviewerContext)).status, 'conflict');
        f.seed(commissions, target.id, { ...originalCommission, debtorId: owner, accountId: owner });
        assert.equal((await approve(winningQuery)).status, 'conflict');
        assert.equal((await approve(winning)).status, 'conflict');
        f.seed(commissions, target.id, originalCommission);
        f.seed(cases, caseId, { ...closedCase, version: 4 });
        assert.deepEqual(await approve(winning), recovered);
        f.seed(cases, caseId, closedCase);
        f.seed(adminAccess, actorId, { ...grant, commissionIds: [buyTrade] });
        assert.equal((await approve(winningQuery)).status, 'forbidden');
        f.seed(adminAccess, actorId, { ...grant, revokedAt: clock });
        assert.equal((await approve(winningQuery, replyReviewerContext)).status, 'forbidden');
        f.seed(adminAccess, actorId, grant);
        assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
      });
      const action = f.all(caseActions).find(a => a.caseId === caseId);
      f.removeFixture(adminAccess, actorId);
      clock = boundary + 600000;
      const run = () => issueMonth(emptyMonth);
      const snapshot = () => [bills, dues, allocations, credits, settlements, tables.controls].map(name => f.all(name));
      const before = snapshot();
      assert.equal((await run()).status, 'unknown');
      f.seed(adminAccess, actorId, grant);
      f.removeFixture(cases, action.caseId);
      assert.equal((await run()).status, 'unknown');
      for (const patch of [{ kind: 'correction' }, { state: 'pending' }, { closedAt: boundary }]) {
        f.seed(cases, action.caseId, { ...closedCase, ...patch });
        assert.equal((await run()).status, 'unknown');
      }
      f.seed(cases, action.caseId, closedCase);
      for (const patch of [{ amountFen: 39 }, { amountFen: 0 }, { amountFen: 1.5 }, { createdAt: closedAt - 1 },
        { target: { type: 'commission', id: buyTrade } }, { reason: '' }]) {
        f.seed(caseActions, action._id, { ...action, ...patch });
        assert.equal((await run()).status, 'unknown');
        assert.deepEqual(snapshot(), before);
      }
      f.seed(caseActions, action._id, action);
      for (const patch of [{ permissions: ['case.handle'] }, { commissionIds: [buyTrade] },
        { grantedAt: boundary }, { revokedAt: action.createdAt }]) {
        f.seed(adminAccess, actorId, { ...grant, ...patch });
        assert.equal((await run()).status, 'unknown');
      }
      f.seed(adminAccess, actorId, grant);
      f.seed(caseActions, '152-duplicate', { ...action, _id: '152-duplicate' });
      assert.equal((await run()).status, 'unknown');
      f.seed(caseActions, '152-duplicate', { ...action, _id: '152-duplicate', ownerId: owner });
      assert.equal((await run()).status, 'unknown');
      assert.equal((await issueMonth(emptyMonth, false, owner)).status, 'unknown');
      f.removeFixture(caseActions, '152-duplicate');
      f.seed(caseActions, action._id, { ...action, ownerId: owner });
      assert.equal((await issueMonth(emptyMonth, false, owner)).status, 'unknown');
      f.seed(caseActions, action._id, action);
      f.seed(adjustments, '152-conflict', { caseId: action.caseId, commissionId: target.id, state: 'pending' });
      assert.equal((await run()).status, 'unknown');
      f.removeFixture(adjustments, '152-conflict');
      f.seed(cases, '152-next', closedCase);
      f.seed(caseActions, '152-next-action', { ...action, _id: '152-next-action', caseId: '152-next', createdAt: boundary, amountFen: 37 });
      for (const name of [credits, allocations, settlements]) {
        f.failInsert(name);
        assert.equal((await run()).status, 'unknown');
        f.failInsert(undefined);
        assert.deepEqual(snapshot(), before);
        assert.equal((await issueMonth(emptyMonth, true)).status, 'unknown');
      }
      f.onCommit(({ writes }) => {
        if (![...writes.keys()].some(k => k.startsWith(settlements + '/'))) return false;
        f.onCommit(undefined);
        return true;
      });
      assert.equal((await run()).status, 'unknown');
      const offset = f.calls.length;
      const recovered = await issueMonth(emptyMonth, true);
      assert.equal(recovered.status, 'succeeded', JSON.stringify(recovered));
      assert.equal(recovered.value.state, 'credit-only');
      assert.equal(recovered.value.appliedFen, 38);
      assert.equal(recovered.value.billId, undefined);
      assert.equal(recovered.value.dueAt, undefined);
      assert.equal(recovered.value.creditIds.length, 1);
      assert.equal((await issueMonth(emptyMonth, true, owner)).status, 'unknown');
      assert.deepEqual(await run(), recovered);
      for (const patch of [{ amountFen: 37 }, { ownerId: owner }]) {
        f.seed(caseActions, action._id, { ...action, ...patch });
        assert.equal((await run()).status, 'unknown');
        assert.deepEqual(await issueMonth(emptyMonth, true), recovered);
      }
      f.seed(caseActions, action._id, action);
      f.removeFixture(caseActions, action._id);
      assert.equal((await run()).status, 'unknown');
      f.seed(caseActions, action._id, action);
      assert.equal(f.calls.slice(offset).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
      assert.deepEqual(f.all(bills), before[0]);
      assert.equal(f.all(dues).length, before[1].length);
      assert.equal(f.all(credits).filter(c => c.source.type === 'case').length, 1);
      const first = f.read(credits, recovered.value.creditIds[0]);
      assert.equal(first.source.id, action.caseId);
      assert.equal(first.ownerId, 'applicant');
      assert.equal(first.amountFen, action.amountFen);
      assert.equal(first.usedFen, action.amountFen);
      assert.equal(first.approvedAt, action.createdAt);
      const applied = recovered.value.allocationIds.map(id => f.read(allocations, id));
      assert.deepEqual(applied.map(a => [a.billId, a.amountFen]), [[bill.billId, 37], [nextBill.value.billId, 1]]);
      for (const id of [bill.billId, nextBill.value.billId]) {
        const details = await cloud('bill', query('get', id), provider);
        assert.ok(details.value.credits.some(c => c.creditId === first._id && c.source.id === action.caseId));
      }
      clock = Date.UTC(year, m + 3, 1, 0, 10) - 28800000;
      assert.equal((await issueMonth(followingMonth)).status, 'unknown');
      f.seed(adminAccess, actorId, { ...grant, revokedAt: boundary + 1 });
      const following = await issueMonth(followingMonth);
      assert.equal(following.status, 'succeeded', JSON.stringify(following));
      assert.equal(following.value.appliedFen, 37);
      assert.deepEqual(await issueMonth(emptyMonth, true), recovered);
      assert.deepEqual(await run(), recovered);
      assert.equal(f.all(settlements).length, 2);
      assert.deepEqual(f.all(bills), before[0]);
      await t.test('FR00-154 isolates web sessions and serializes approval against revocation', async () => {
        const sessions = 'synthetic_web_sessions', accounts = 'synthetic_admin_accounts';
        const web = {}, duty = {}, other = {};
        const verified = new WeakMap([[web, 'main'], [duty, 'duty'], [other, 'other']]);
        const session = { channel: 'admin-web', state: 'active', accountId: actorId, expiresAt: clock + 10000 };
        const account = { realm: '后台', state: '正常' };
        const access = { ...grant, revokedAt: null };
        f.seed(accounts, actorId, account);
        f.seed(accounts, 'reviewer', account);
        f.seed(sessions, 'main', session);
        f.seed(sessions, 'duty', { ...session, channel: 'mini-duty' });
        f.seed(sessions, 'other', { ...session, accountId: 'reviewer' });
        f.seed(adminAccess, actorId, access);
        f.seed(adminAccess, 'reviewer', { ...access, accountId: 'reviewer' });
        f.seed(tables.controls, actorId, { accountId: actorId, revision: 0 });
        const admin = { ...trusted.errandBillingAdmin, web: {
          readVerifiedSession: async (tx, context) => verified.has(context)
            ? readCloudBaseTransactionDocument(tx, sessions, verified.get(context)) : null,
          readAccount: (tx, id) => readCloudBaseTransactionDocument(tx, accounts, id),
        } };
        const bind = () => bundle.bindLocalRuntime(f.database, notifications, {
          ...config, time: { ...config.time, nowMilliseconds: () => clock },
          publicRepair: { ...trusted, errandBillingAdmin: admin }, getWXContext: () => wx,
        });
        const first = bind(), second = bind();
        const operation = 'approveErrandCaseCredit';
        const path = '/admin/v1/admin/' + operation, lookupPath = '/admin/v1/operation/getResult';
        const command = { protocolVersion: 1, requestId: '154-command', operation, objectId: '154-case',
          expectedVersion: 3, operationKey: '154-key', payload: { commissionId: target.id, amountFen: 1, reason: 'verified' } };
        const query = { protocolVersion: 1, requestId: '154-query', objectId: command.objectId, operation: 'getResult',
          payload: { module: 'admin', originalOperation: operation, originalOperationKey: command.operationKey } };
        const submit = (input = command, context = web, instance = first) =>
          instance.http('POST', input.operation === 'getResult' ? lookupPath : path, JSON.stringify(input), context);
        const body = async (...args) => JSON.parse((await submit(...args)).body);
        const state = () => [caseActions, config.collections.idempotency, 'synthetic_errand_rating_audit',
          tables.controls, credits, allocations].map(name => f.all(name));
        const noWrites = async (checks) => {
          const from = f.calls.length, prior = state();
          await checks();
          assert.deepEqual(state(), prior);
          assert.equal(f.calls.slice(from).some(c => /database\.(modify|insert|delete)Document/.test(c.action)), false);
        };
        f.seed(cases, command.objectId, closedCase);
        await noWrites(async () => {
          assert.equal((await gateway.http('POST', path, JSON.stringify(command), web)).statusCode, 404);
          assert.equal((await first.http('GET', path, '{}', web)).statusCode, 405);
          assert.equal((await first.http('POST', path, '{', web)).statusCode, 400);
          assert.equal((await first.http('POST', path, JSON.stringify(query), web)).statusCode, 400);
          assert.equal((await first.http('POST', lookupPath, JSON.stringify(command), web)).statusCode, 400);
          assert.equal((await first.http('POST', '/api/v1/admin/' + operation, JSON.stringify(command), web)).statusCode, 404);
          assert.equal((await first.http('POST', '/api/v1/operation/getResult', JSON.stringify(query), web)).statusCode, 404);
          assert.equal((await first.cloud({ module: 'admin', request: command }, web)).transportError, 'ROUTE_NOT_FOUND');
          assert.equal((await first.cloud({ module: 'operation', request: query }, web)).transportError, 'ROUTE_NOT_FOUND');
          assert.equal((await first.wechat({ module: 'admin', request: command, expectedAccountId: owner }, invocation)).transportError, 'ACCESS_DENIED');
          for (const context of [provider, duty, replyReviewerContext, { ...session }, null]) {
            assert.equal((await submit(command, context)).statusCode, 401);
            assert.equal((await submit(query, context)).statusCode, 401);
          }
          for (const input of [{ ...command, actorId }, { ...command, operation: 'credit.approved' },
            { ...command, payload: { ...command.payload, permissions: access.permissions } },
            { ...query, payload: { ...query.payload, originalOperation: 'credit.approved' } },
            { ...query, payload: { ...query.payload, module: 'operation' } }])
            assert.equal((await submit(input)).statusCode, 400);
          for (const change of [{ state: '已注销' }, { realm: '微信' }, { closedAt: clock }]) {
            f.seed(accounts, actorId, { ...account, ...change });
            assert.equal((await submit()).statusCode, 401);
          }
          f.seed(accounts, actorId, account);
          for (const change of [{ permissions: ['case.handle'] }, { permissions: ['review.rating.decide'] },
            { permissions: ['commission.adjust'] }, { grantedAt: clock + 1 }, { revokedAt: clock },
            { state: 'paused' }, { commissionIds: [buyTrade] }]) {
            f.seed(adminAccess, actorId, { ...access, ...change });
            assert.equal((await submit()).statusCode, 403);
            assert.equal((await submit(query)).statusCode, 403);
          }
          f.seed(adminAccess, actorId, access);
          const old = { ...command, objectId: caseId, operationKey: '153-other', payload: {
            commissionId: target.id, amountFen: 38, reason: 'verified' } };
          const oldQuery = { ...query, objectId: caseId, payload: { ...query.payload, originalOperationKey: old.operationKey } };
          const original = await body(old);
          assert.equal(original.requestId, '153-other-request');
          assert.deepEqual((await body(oldQuery)).value.original, original);
          assert.equal((await body(oldQuery, other)).status, 'unknown');
          assert.equal((await body(query)).status, 'unknown');
        });
        for (const name of [caseActions, config.collections.idempotency, 'synthetic_errand_rating_audit']) {
          const prior = state();
          f.failInsert(name);
          assert.equal((await body()).status, 'unknown');
          f.failInsert(undefined);
          assert.deepEqual(state(), prior);
        }
        // Revocation and logout use the same transactional account control as the web command.
        const change = (collection, id, patch) => f.writeFixtures(async tx => {
          await claimAccountWriteControl(tx, actorId, createCloudBaseSp09AccountAccess(tables).writeControl);
          assert.equal((await tx.collection(collection).doc(id).update(patch)).updated, 1);
        });
        const revoke = () => change(adminAccess, actorId, { state: 'paused', revokedAt: clock });
        const prior = state();
        f.onCommit(async ({ writes }) => {
          if (!writes.has(tables.controls + '/' + actorId) || ![...writes.keys()].some(k => k.startsWith(caseActions + '/'))) return false;
          f.onCommit(undefined);
          await revoke();
          return false;
        });
        assert.equal((await body()).status, 'unknown');
        assert.equal(f.read(tables.controls, actorId).revision, 1);
        assert.deepEqual(state().filter((_, i) => i !== 3), prior.filter((_, i) => i !== 3));
        assert.deepEqual(f.read(tables.controls, 'applicant'), prior[3].find(c => c.accountId === 'applicant'));
        await noWrites(async () => {
          assert.equal((await submit()).statusCode, 403);
          assert.equal((await submit(query)).statusCode, 403);
        });
        await change(adminAccess, actorId, { state: 'active', revokedAt: null });
        const pause = latch(), resume = latch();
        f.onCommit(async ({ writes }) => {
          if (!writes.has(adminAccess + '/' + actorId)) return false;
          f.onCommit(undefined);
          pause.release();
          await resume.waiting;
          return false;
        });
        const pending = revoke();
        await Promise.race([pause.waiting, pending.then(() => assert.fail('revocation did not pause'))]);
        const approved = await body(command, web, second);
        resume.release();
        await assert.rejects(pending, { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
        assert.equal(approved.status, 'succeeded');
        assert.equal(f.read(tables.controls, actorId).revision, 3);
        assert.equal(f.all(caseActions).filter(a => a.caseId === command.objectId).length, 1);
        assert.equal(f.all(config.collections.idempotency).filter(r => r.objectId === command.objectId).length, 1);
        assert.equal(f.all('synthetic_errand_rating_audit').filter(r => r.requestId === command.requestId).length, 1);
        await noWrites(async () => {
          assert.deepEqual(await body({ ...command, requestId: '154-replay' }), approved);
          assert.deepEqual(await body(query), { status: 'succeeded', requestId: query.requestId, value: { original: approved } });
          assert.equal((await body(query, other)).status, 'unknown');
          assert.equal((await submit({ ...command, operationKey: '154-duplicate' })).statusCode, 409);
        });
        await change(sessions, 'main', { state: 'closed' });
        await noWrites(async () => {
          assert.equal((await submit()).statusCode, 401);
          assert.equal((await submit(query)).statusCode, 401);
        });
        await change(sessions, 'main', { state: 'active', expiresAt: clock });
        await noWrites(async () => {
          assert.equal((await submit()).statusCode, 401);
          assert.equal((await submit(query)).statusCode, 401);
        });
        await change(sessions, 'main', { expiresAt: session.expiresAt });
        for (const changeSet of [{ permissions: ['case.handle'] }, { commissionIds: [buyTrade] }]) {
          await change(adminAccess, actorId, changeSet);
          await noWrites(async () => {
            assert.equal((await submit()).statusCode, 403);
            assert.equal((await submit(query)).statusCode, 403);
          });
          await change(adminAccess, actorId, access);
        }
        await revoke();
        await noWrites(async () => {
          assert.equal((await submit()).statusCode, 403);
          assert.equal((await submit(query)).statusCode, 403);
          assert.deepEqual(f.read(caseActions, approved.value.actionId).actorId, actorId);
        });
      });
    });
    // A later source cannot silently alter an already published account-month bill.
    f.seed(commissions, '150-late', { ...originalCommission, _id: '150-late', tradeId: '150-late' });
    assert.deepEqual(await issue(), recovered);
    assert.deepEqual(f.read('synthetic_bill_bills', bill.billId), stored);
    assert.equal((await cloud('bill', query('issueBill', 'applicant'), provider))?.status === 'succeeded', false);
  }
  if (verifyMine149) await t.test('FR00-149 rating.mine pages preserve bound facts and privacy', verifyMine149);
});

test('FR00-144 resumes only unsubmitted errand review eligibility without refreshing repeated releases', async () => {
  const { updateErrandReviewDisputeState, errandReviewId, canSubmitErrandReview } = loaded.exports;
  const sha256 = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
  const trade = { _id: 'review-trade' };
  const at = 1000000;
  const keys = ['publisher', 'applicant'].map(d => errandReviewId(trade._id, d, sha256));
  const rows = new Map(keys.map((key, i) => [key, { _id: key, source: { type: 'trade', id: trade._id },
    authorId: 'author-' + i, authorPersonId: 'person-' + i, subjectPersonId: 'other-' + i,
    state: 'active', version: 1, firstEligibleAt: at, expiresAt: at + 604800000 }]));
  const ratings = new Map([[keys[1], { _id: 'rating', eligibilityId: keys[1] }]]);
  const ports = { sha256, readReview: async (_, key) => rows.get(key) ?? null,
    readRatingForEligibility: async (_, key) => ratings.get(key) ?? null,
    updateReview: async (_, key, patch) => rows.set(key, { ...rows.get(key), ...patch }) };
  const submitted = { ...rows.get(keys[1]) };
  await updateErrandReviewDisputeState(ports, {}, trade, true, at + 10);
  assert.equal(rows.get(keys[0]).state, 'paused');
  assert.deepEqual(rows.get(keys[1]), submitted);
  await updateErrandReviewDisputeState(ports, {}, trade, false, at + 20);
  const resumed = { ...rows.get(keys[0]) };
  assert.equal(resumed.firstEligibleAt, at);
  assert.equal(resumed.resumedAt, at + 20);
  assert.equal(resumed.expiresAt, at + 20 + 604800000);
  await updateErrandReviewDisputeState(ports, {}, trade, false, at + 30);
  assert.deepEqual(rows.get(keys[0]), resumed);
  const person = { accountId: 'author-0', identityCheckId: 'check', personId: 'person-0', identityState: 'verified', personState: 'active' };
  assert.equal(canSubmitErrandReview(resumed, 'author-0', person, resumed.expiresAt - 1), true);
  assert.equal(canSubmitErrandReview(resumed, 'author-0', person, resumed.expiresAt), false);
  assert.deepEqual(rows.get(keys[1]), submitted);
});
