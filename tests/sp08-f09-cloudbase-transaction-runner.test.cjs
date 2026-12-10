'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const filePath = path.join(root, relativePath);
  if (cache.has(filePath)) return cache.get(filePath).exports;
  const source = require('node:fs').readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filePath,
  }).outputText;
  const loaded = { exports: {} };
  cache.set(filePath, loaded);
  new Function('exports', 'require', 'module', javascript)(loaded.exports, (specifier) => {
    if (specifier === 'node:crypto') return require(specifier);
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  }, loaded);
  return loaded.exports;
}

function createTransaction(calls, options = {}) {
  const transaction = {
    aborted: false,
    commited: false,
    getTransactionId() { return 'synthetic-f09-session'; },
    async commit() {
      calls.push('commit');
      if (options.commitError) throw options.commitError;
      if (options.commitResult) return options.commitResult;
      transaction.commited = true;
      return { requestId: 'synthetic-commit' };
    },
    async rollback() {
      calls.push('rollback');
      if (options.rollbackError) throw options.rollbackError;
      if (options.rollbackResult) return options.rollbackResult;
      transaction.aborted = true;
      return { requestId: 'synthetic-rollback' };
    },
  };
  return transaction;
}

function loadRunner() {
  return loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts',
  ).createCloudBasePrivateAddressBookTransactionRunner;
}

test('F04 CloudBase publication checks write receipts, invocation identity and unknown outcomes', async () => {
  const { createCloudBaseErrandPublication } = loadTypeScriptModule('apps/cloud-functions/src/adapters/errand-cloudbase-publication.ts');
  const { createF04PublicationMain } = loadTypeScriptModule('apps/cloud-functions/src/entrypoints/f04-publication-main.ts');
  const { createWechatErrandPublicationTransport } = loadTypeScriptModule('packages/wechat-adapter/src/index.ts');
  const { prepareErrandPublicationAttempt } = loadTypeScriptModule('packages/shared/src/application/errand-publication-client.ts');
  const { EMPTY_ERRAND_PUBLICATION_DRAFT, reviewErrandPublicationDraft } = loadTypeScriptModule('packages/shared/src/application/errand-publication-form.ts');
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const collections = { publicRequests: 'test_public', privateRequests: 'test_private', originalResults: 'test_results', audit: 'test_audit' };
  const database = cloudbaseSdk.init({ env: 'offline-f04-publication' }).database();
  assert.throws(() => createCloudBaseErrandPublication(database, { ...collections, audit: collections.privateRequests }),
    /ERRAND_PUBLICATION_INVALID_COLLECTIONS/);
  const service = createCloudBaseErrandPublication(database, collections);
  const identity = { expectedWechatAppId: 'app', readVerifiedWechatIdentity: async () => ({ appId: 'app', openId: 'user' }) };
  let boundAccountId = 'account';
  const findBinding = async (principal) => boundAccountId === null ? [] : [{ ...principal, accountId: boundAccountId }];
  let qualificationUnavailable = false;
  let failedQualificationReads = 0;
  let controlUpdates = 0;
  const authorization = {
    ...identity,
    findWechatAccountBindingsForWrite: async (_transaction, principal) => findBinding(principal),
    readAccountQualificationForWrite: async () => {
      if (qualificationUnavailable) {
        failedQualificationReads++;
        throw new Error('synthetic qualification store unavailable');
      }
      return { accountId: 'account', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } };
    },
    readAccountControl: async () => ({ accountId: 'account', revision: 1 }),
    updateAccountControlIfCurrent: async () => {
      controlUpdates++;
      return 1;
    },
    canPublish: async () => true,
    nowMilliseconds: () => 1000,
  };
  const command = {
    protocolVersion: 1, requestId: 'request', objectId: 'demand', operationKey: 'publish', operation: 'errand.publish',
    payload: {
      title: '代取包裹', description: '帮忙取送包裹', community: '幸福社区', taskType: '取送物品',
      serviceFeeYuan: '12.30', startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00',
      pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', attachmentAssetIds: [],
    },
  };
  const calls = [];
  const records = new Map();
  let pending = new Map();
  let transactionActive = false;
  let wrongAuditId = false;
  let loseCommitReceipt = false;
  let wxContext = null;
  const testAppId = 'wx0000000000000001';
  const runtime = {
    expectedWechatAppId: testAppId,
    getWXContext: () => wxContext,
    publicationAuthorization: authorization,
    findWechatAccountBindings: findBinding,
  };
  assert.throws(() => createF04PublicationMain(database, collections, { ...runtime, expectedWechatAppId: '' }),
    /F04_PUBLICATION_INVALID_WECHAT_APP_ID/);
  assert.throws(() => createF04PublicationMain(database, { ...collections, audit: collections.privateRequests }, runtime),
    /ERRAND_PUBLICATION_INVALID_COLLECTIONS/);
  const handle = createF04PublicationMain(database, collections, runtime);
  const publishEvent = { mode: 'publish', command, userInfo: { APPID: testAppId, OPENID: 'spoof' } };
  requester.request = async ({ params }) => {
    calls.push(params.action);
    switch (params.action) {
      case 'database.startTransaction':
        pending = new Map();
        transactionActive = true;
        return { transactionId: 'offline-f04-transaction' };
      case 'database.getDocument': {
        assert.equal(params.collectionName, collections.originalResults);
        assert.equal(params.transactionId, transactionActive ? 'offline-f04-transaction' : undefined);
        const { _id } = JSON.parse(params.query);
        const record = records.get(collections.originalResults);
        return { data: { list: record?._id === _id ? [JSON.stringify(record)] : [] } };
      }
      case 'database.insertDocument': {
        assert.equal(params.transactionId, 'offline-f04-transaction');
        const [record] = params.data.map(JSON.parse);
        const collection = params.collectionName;
        pending.set(collection, record);
        const id = wrongAuditId && collection === collections.audit ? 'unexpected-id' : record._id;
        return { data: { insertedIds: [id] } };
      }
      case 'database.commitTransaction':
        transactionActive = false;
        for (const [collection, record] of pending) records.set(collection, record);
        if (loseCommitReceipt) throw new Error('synthetic lost commit receipt');
        return { requestId: 'committed' };
      case 'database.abortTransaction':
        transactionActive = false;
        pending.clear();
        return { requestId: 'rolled-back' };
      default:
        throw new Error(`unexpected SDK action: ${params.action}`);
    }
  };

  try {
    wrongAuditId = true;
    await assert.rejects(service.publish(command, authorization), { code: 'CLOUDBASE_ADD_UNCONFIRMED' });
    assert.equal(calls.at(-1), 'database.abortTransaction');
    assert.equal(calls.includes('database.commitTransaction'), false);
    assert.equal(records.size, 0);

    calls.length = 0;
    wrongAuditId = false;
    assert.deepEqual(await handle(publishEvent), {
      status: 'rejected', requestId: 'request', code: 'identity-denied',
    });
    assert.deepEqual(calls, ['database.startTransaction', 'database.commitTransaction']);
    assert.equal(records.size, 0);
    calls.length = 0;

    wxContext = { APPID: testAppId, OPENID: 'user' };
    loseCommitReceipt = true;
    const invocations = [];
    const offlineCloud = {
      async callFunction({ name, config, data }) {
        assert.equal(name, 'offlineErrandPublication');
        assert.deepEqual(config, { env: 'offline-f04-publication' });
        assert.deepEqual(data.command, command);
        const result = await handle(data);
        invocations.push({ mode: data.mode, result });
        return { result };
      },
    };
    const transport = createWechatErrandPublicationTransport(offlineCloud, 'offlineErrandPublication', 'offline-f04-publication');
    const { startDateTime, endDateTime, community, taskType, title, description, serviceFeeYuan, pickupAddress, deliveryAddress } = command.payload;
    const [startDate, startTime] = startDateTime.split('T');
    const [endDate, endTime] = endDateTime.split('T');
    const review = reviewErrandPublicationDraft({
      ...EMPTY_ERRAND_PUBLICATION_DRAFT, community, taskType, title, description, serviceFeeYuan,
      pickupAddress, deliveryAddress, startDate, startTime, endDate, endTime,
    }, [community]);
    assert.equal(review.ok, true);
    const attempt = prepareErrandPublicationAttempt({
      ...review.value.command, requestId: command.requestId, objectId: command.objectId, operationKey: command.operationKey,
    }, transport);
    assert.equal(attempt.ok, true);
    const success = { status: 'succeeded', objectId: 'demand', requestId: 'request' };
    assert.deepEqual(await attempt.submit(), success);
    assert.deepEqual(await attempt.submit(), success);
    assert.deepEqual(invocations, [
      { mode: 'publish', result: { status: 'unknown', requestId: 'request' } },
      { mode: 'query', result: success },
    ]);
    assert.deepEqual(calls, [
      'database.startTransaction', 'database.getDocument',
      ...Array(4).fill('database.insertDocument'), 'database.commitTransaction',
      'database.getDocument',
    ]);
    assert.deepEqual([...records.keys()], [collections.originalResults, collections.publicRequests, collections.privateRequests, collections.audit]);
    const publicRecord = records.get(collections.publicRequests);
    const privateRecord = records.get(collections.privateRequests);
    assert.equal(publicRecord.title, command.payload.title);
    assert.deepEqual(publicRecord.serviceFeeFen, { $numberInt: '1230' });
    for (const address of ['pickupAddress', 'deliveryAddress']) {
      assert.equal(Object.hasOwn(publicRecord, address), false);
      assert.equal(privateRecord[address], command.payload[address]);
    }
    assert.deepEqual(await handle({ mode: 'query', command }), success);
    assert.equal(calls.at(-1), 'database.getDocument');
    loseCommitReceipt = false;
    assert.deepEqual(await handle(publishEvent), success);
    assert.equal(calls.filter((action) => action === 'database.insertDocument').length, 4);
    assert.deepEqual(await handle({ ...publishEvent, command: { ...command, payload: { ...command.payload, attachmentAssetIds: ['asset-1'] } } }), {
      status: 'rejected', requestId: 'request', code: 'errand-attachments-disabled',
    });

    qualificationUnavailable = true;
    const controlUpdatesBeforeOutage = controlUpdates;
    calls.length = 0;
    const newCommand = { ...command, requestId: 'next-request', objectId: 'next-demand', operationKey: 'next-publish' };
    assert.deepEqual(await handle({ mode: 'publish', command: newCommand }), {
      status: 'failed', requestId: 'next-request', code: 'publication-unavailable',
    });
    assert.deepEqual(calls, ['database.startTransaction', 'database.commitTransaction']);
    assert.equal(records.size, 4);
    assert.deepEqual(await handle({ mode: 'query', command }), success);
    assert.equal(failedQualificationReads, 1);
    assert.equal(controlUpdates, controlUpdatesBeforeOutage);
    qualificationUnavailable = false;

    // Keep the WeChat identity and command identical while changing the trusted account binding.
    const queryEvent = { mode: 'query', command };
    const storedResult = records.get(collections.originalResults);
    calls.length = 0;
    boundAccountId = 'rebound-account';
    assert.deepEqual(await handle(queryEvent), { status: 'unknown', requestId: command.requestId });
    assert.deepEqual(calls, ['database.getDocument']);
    boundAccountId = null;
    assert.deepEqual(await handle(queryEvent), { status: 'rejected', requestId: command.requestId, code: 'binding-not-found' });
    assert.deepEqual(calls, ['database.getDocument']);
    assert.equal(records.get(collections.originalResults), storedResult);
  } finally {
    boundAccountId = 'account';
    requester.request = originalRequest;
  }

  const original = records.get(collections.originalResults);
  assert.ok(original);
  const gatewayCalls = [];
  let gatewayReceipt = { data: [] };
  let gatewayError;
  const gatewayCollection = (name) => {
    assert.equal(name, collections.originalResults);
    return {
      doc(id) {
        assert.equal(id, original._id);
        return { async get() {
          if (gatewayError) throw gatewayError;
          return gatewayReceipt;
        } };
      },
    };
  };
  const gatewayService = createCloudBaseErrandPublication({
    collection: gatewayCollection,
    startTransaction: async () => Object.assign(createTransaction(gatewayCalls), {
      collection: gatewayCollection,
    }),
  }, collections);
  const gatewayAuthorization = { ...authorization, canPublish: async () => false };
  assert.deepEqual(await gatewayService.publish(command, gatewayAuthorization), {
    kind: 'handled', result: { kind: 'publication-denied' },
  });
  gatewayReceipt = { data: [original] };
  assert.deepEqual(await gatewayService.publish(command, gatewayAuthorization), {
    kind: 'handled', result: { kind: 'replayed', objectId: command.objectId, requestId: command.requestId },
  });
  for (const invalidDocuments of [[original, original], [{ ...original, _id: 'wrong-id' }]]) {
    gatewayReceipt = { data: invalidDocuments };
    await assert.rejects(gatewayService.publish(command, gatewayAuthorization), /ERRAND_PUBLICATION_UNCONFIRMED_READ/);
  }
  const gatewayIdentity = { ...identity, findWechatAccountBindings: findBinding };
  gatewayReceipt = { code: 'DOCUMENT_NOT_FOUND' };
  assert.deepEqual(await gatewayService.query(command, gatewayIdentity), { kind: 'unknown', requestId: command.requestId });
  gatewayError = Object.assign(new Error('missing document'), { code: 'DOCUMENT_NOT_FOUND' });
  assert.deepEqual(await gatewayService.query(command, gatewayIdentity), { kind: 'unknown', requestId: command.requestId });
  assert.deepEqual(await gatewayService.publish(command, gatewayAuthorization), {
    kind: 'handled', result: { kind: 'publication-denied' },
  });
  for (const code of ['DATABASE_COLLECTION_NOT_EXIST', 'DATABASE_PERMISSION_DENIED']) {
    gatewayError = Object.assign(new Error('database read failed'), { code });
    await assert.rejects(gatewayService.query(command, gatewayIdentity), { code });
    await assert.rejects(gatewayService.publish(command, gatewayAuthorization), { code });
  }
  assert.deepEqual(gatewayCalls, ['commit', 'commit', 'rollback', 'rollback', 'commit', 'rollback', 'rollback']);
});

test('F09 transaction runner commits one successful callback and returns its value', async () => {
  const calls = [];
  const transaction = createTransaction(calls);
  const runAtomic = loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } });
  const result = await runAtomic(async (active) => {
    calls.push(`work:${active.getTransactionId()}`);
    return { saved: true };
  });

  assert.deepEqual(result, { saved: true });
  assert.deepEqual(calls, ['start', 'work:synthetic-f09-session', 'commit']);
  assert.equal(transaction.commited, true);
  assert.equal(transaction.aborted, false);
});

test('F09 transaction runner awaits rollback on callback rejection and never replays work', async () => {
  const calls = [];
  const transaction = createTransaction(calls);
  const failure = new Error('synthetic write conflict');
  const runAtomic = loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } });

  await assert.rejects(runAtomic(async () => {
    calls.push('work');
    throw failure;
  }), (error) => error === failure);

  assert.deepEqual(calls, ['start', 'work', 'rollback']);
  assert.equal(transaction.aborted, true);
  assert.equal(transaction.commited, false);
});

test('F09 transaction runner treats rejected commit as unknown and does not rollback or read back', async () => {
  const calls = [];
  const transaction = createTransaction(calls, { commitError: new Error('commit response lost') });
  const runAtomic = loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } });

  await assert.rejects(runAtomic(async () => {
    calls.push('work');
    return 'candidate';
  }), { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });

  assert.deepEqual(calls, ['start', 'work', 'commit']);
  assert.equal(transaction.aborted, false);
  assert.equal(transaction.commited, false);
});

test('SP09 can use the existing transaction runner without returning success for an unknown commit', async (context) => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule(
    'packages/shared/src/application/run-new-qualified-request-command.ts',
  );
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  const command = { protocolVersion: 1, requestId: 'request', objectId: 'demand', operationKey: 'apply-once',
    operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };

  for (const scenario of ['confirmed-commit', 'unknown-commit', 'write-conflict']) {
    await context.test(scenario, async () => {
      const calls = [];
      const transaction = createTransaction(calls, scenario === 'unknown-commit'
        ? { commitError: new Error('commit receipt not received') }
        : {});
      const ports = {
        expectedWechatAppId: principal.appId,
        readVerifiedWechatIdentity: async () => { calls.push('identity'); return principal; },
        runAtomic: loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } }),
        findWechatAccountBindingsForWrite: async (active, identity) => {
          assert.equal(active, transaction);
          assert.deepEqual(identity, principal);
          calls.push('binding');
          return [{ ...principal, accountId }];
        },
        readAccountQualificationForWrite: async (active, id) => {
          assert.equal(active, transaction);
          assert.equal(id, accountId);
          calls.push('qualification');
          return { accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } };
        },
        readAccountControl: async (active, id) => {
          assert.equal(active, transaction);
          assert.equal(id, accountId);
          calls.push('control-read');
          return { accountId, revision: 1 };
        },
        updateAccountControlIfCurrent: async (...args) => {
          assert.deepEqual(args, [transaction, accountId, 1, 2]);
          calls.push('control-update');
          return 1;
        },
      };
      const attempt = runNewQualifiedRequestCommand(command, ports, async (active, id) => {
        assert.equal(active, transaction);
        assert.equal(id, accountId);
        calls.push('handle');
        if (scenario === 'write-conflict') throw new Error('authorization changed');
        return 'prepared-application';
      });
      if (scenario === 'confirmed-commit') {
        assert.deepEqual(await attempt, { kind: 'handled', result: 'prepared-application' });
      } else if (scenario === 'unknown-commit') {
        await assert.rejects(attempt, { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
      } else {
        await assert.rejects(attempt, /authorization changed/);
      }
      assert.deepEqual(calls, ['start', 'identity', 'binding', 'qualification', 'control-read', 'control-update', 'handle',
        scenario === 'write-conflict' ? 'rollback' : 'commit']);
    });
  }
});

test('SP09 keeps a committed application and denies a new application after qualification changes', async () => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule(
    'packages/shared/src/application/run-new-qualified-request-command.ts',
  );
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  const first = { protocolVersion: 1, requestId: 'first-request', objectId: 'first-demand',
    operationKey: 'first-application', operation: 'repair.apply', expectedVersion: 1,
    payload: { acceptedTimeVersion: 1 } };
  const second = { ...first, requestId: 'second-request', objectId: 'second-demand',
    operationKey: 'second-application' };
  const calls = [];
  const committed = [];
  const drafts = new Map();
  let qualificationActive = true;
  let revision = 1;
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId }],
    readAccountQualificationForWrite: async () => ({
      accountId,
      phoneVerification: qualificationActive ? 'verified' : 'unverified',
      identity: { state: 'verified', completedYears: 18 },
    }),
    readAccountControl: async () => ({ accountId, revision }),
    updateAccountControlIfCurrent: async (transaction, id, expected, next) => {
      assert.equal(id, accountId);
      assert.equal(expected, revision);
      drafts.get(transaction).revision = next;
      return 1;
    },
    runAtomic: loadRunner()({
      async startTransaction() {
        const transaction = createTransaction(calls);
        const commit = transaction.commit;
        const draft = {};
        drafts.set(transaction, draft);
        transaction.commit = async () => {
          const receipt = await commit();
          if (draft.revision !== undefined) revision = draft.revision;
          if (draft.application) committed.push(draft.application);
          drafts.delete(transaction);
          return receipt;
        };
        return transaction;
      },
    }),
  };
  const handle = async (transaction, id, command) => {
    assert.equal(id, accountId);
    assert.equal(command.kind, 'application');
    calls.push('handle');
    drafts.get(transaction).application = command.value.command;
    return 'application-accepted';
  };

  assert.deepEqual(await runNewQualifiedRequestCommand(first, ports, handle),
    { kind: 'handled', result: 'application-accepted' });
  assert.equal(committed.length, 1);
  assert.deepEqual(committed, [first]);
  assert.equal(revision, 2);

  // Model the committed qualification change and its update to the same control record.
  qualificationActive = false;
  revision += 1;
  const rejected = await runNewQualifiedRequestCommand(second, ports, handle);
  assert.equal(rejected.kind, 'qualification-denied');
  assert.deepEqual(calls, ['handle', 'commit', 'commit']);
  assert.deepEqual(committed, [first]);
  assert.equal(revision, 3);
  assert.equal(drafts.size, 0);
});

test('F04 first release commits only attachment-free publication through the transaction runner', async () => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule(
    'packages/shared/src/application/run-new-qualified-request-command.ts',
  );
  const { ERRAND_TASK_TYPES } = loadTypeScriptModule('packages/shared/src/contracts/errand-request-publication.ts');
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  const command = {
    protocolVersion: 1, requestId: 'request', objectId: 'demand', operationKey: 'publish', operation: 'errand.publish',
    payload: {
      title: '代取包裹', description: '帮忙取送包裹', community: '幸福社区', taskType: ERRAND_TASK_TYPES[0],
      serviceFeeYuan: '12.30', startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00',
      pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', attachmentAssetIds: [],
    },
  };
  const calls = [];
  const transaction = createTransaction(calls);
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId }],
    readAccountQualificationForWrite: async () => ({
      accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 },
    }),
    readAccountControl: async () => ({ accountId, revision: 1 }),
    updateAccountControlIfCurrent: async (active, id, expected, next) => {
      assert.deepEqual([active, id, expected, next], [transaction, accountId, 1, 2]);
      calls.push('claim');
      return 1;
    },
    runAtomic: loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } }),
  };
  const publish = async (active, id, publication) => {
    assert.equal(active, transaction);
    assert.equal(id, accountId);
    assert.equal(publication.kind, 'errand-publication');
    assert.deepEqual(publication.value.privateProjection, {
      pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', attachmentAssetIds: [],
    });
    for (const field of ['pickupAddress', 'deliveryAddress', 'attachmentAssetIds']) {
      assert.equal(Object.hasOwn(publication.value.publicProjection, field), false);
    }
    calls.push('publish');
    return 'published-fixture';
  };

  const withAttachment = { ...command, payload: { ...command.payload, attachmentAssetIds: ['asset-1'] } };
  assert.deepEqual(await runNewQualifiedRequestCommand(withAttachment, ports, publish), {
    kind: 'invalid-command', reason: 'errand-attachments-disabled',
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(await runNewQualifiedRequestCommand(command, ports, publish), {
    kind: 'handled', result: 'published-fixture',
  });
  assert.deepEqual(calls, ['start', 'claim', 'publish', 'commit']);
});

test('F09 transaction runner stops after rollback outcome is unknown and does not retry or read back', async () => {
  const calls = [];
  const transaction = createTransaction(calls, { rollbackError: new Error('rollback response lost') });
  const runAtomic = loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } });

  await assert.rejects(runAtomic(async () => {
    calls.push('work');
    throw new Error('business callback failed');
  }), { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });

  assert.deepEqual(calls, ['start', 'work', 'rollback']);
  assert.equal(transaction.aborted, false);
});

test('F09 transaction runner rejects fulfilled but error-shaped or unconfirmed terminal results', async (context) => {
  const cases = [
    ['commit error-shaped result', { commitResult: { code: 'DATABASE_COMMIT_FAILED' } }, async () => 'value'],
    ['commit without terminal state flag', { commitResult: { requestId: 'commit' } }, async (tx) => {
      // The synthetic SDK resolves without setting its session terminal marker.
      return tx;
    }],
    ['rollback error-shaped result', { rollbackResult: { code: 'DATABASE_ABORT_FAILED' } }, async () => {
      throw new Error('callback failed');
    }],
  ];

  for (const [name, options, work] of cases) {
    await context.test(name, async () => {
      const calls = [];
      const transaction = createTransaction(calls, options);
      const runAtomic = loadRunner()({ async startTransaction() { calls.push('start'); return transaction; } });
      await assert.rejects(runAtomic(work), { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
      assert.equal(calls.filter((call) => call === 'work').length, 0);
      assert.equal(calls.includes('start'), true);
    });
  }
});

test('F09 transaction runner uses the locked SDK manual start and commit APIs with a local request stub', async () => {
  const manifest = JSON.parse(require('node:fs').readFileSync(path.join(root, 'apps/cloud-functions/package.json'), 'utf8'));
  assert.equal(manifest.dependencies['@cloudbase/node-sdk'], '3.18.7');
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const calls = [];
  requester.request = async ({ params }) => {
    calls.push(params.action);
    if (params.action === 'database.startTransaction') return { transactionId: 'offline-f09-runner' };
    if (params.action === 'database.commitTransaction') return { requestId: 'offline-f09-commit' };
    throw new Error(`unexpected SDK action: ${params.action}`);
  };

  try {
    const database = cloudbaseSdk.init({ env: 'offline-f09-runner' }).database();
    const runAtomic = loadRunner()(database);
    const result = await runAtomic(async (transaction) => {
      assert.equal(transaction.getTransactionId(), 'offline-f09-runner');
      return 'committed';
    });
    assert.equal(result, 'committed');
    assert.deepEqual(calls, ['database.startTransaction', 'database.commitTransaction']);
  } finally {
    requester.request = originalRequest;
  }
});

test('F09 transaction runner awaits the locked SDK manual rollback API after callback failure', async () => {
  const cloudbaseSdk = require('@cloudbase/node-sdk');
  const requester = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const originalRequest = requester.request;
  const calls = [];
  requester.request = async ({ params }) => {
    calls.push(params.action);
    if (params.action === 'database.startTransaction') return { transactionId: 'offline-f09-rollback' };
    if (params.action === 'database.abortTransaction') return { requestId: 'offline-f09-rollback-result' };
    throw new Error(`unexpected SDK action: ${params.action}`);
  };

  try {
    const database = cloudbaseSdk.init({ env: 'offline-f09-rollback' }).database();
    const runAtomic = loadRunner()(database);
    await assert.rejects(runAtomic(async () => {
      throw new Error('synthetic callback error');
    }), { message: 'synthetic callback error' });
    assert.deepEqual(calls, ['database.startTransaction', 'database.abortTransaction']);
  } finally {
    requester.request = originalRequest;
  }
});
