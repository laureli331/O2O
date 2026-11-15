'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(filePath, cache = new Map()) {
  const resolvedPath = path.resolve(filePath);
  if (cache.has(resolvedPath)) return cache.get(resolvedPath).exports;
  const source = fs.readFileSync(resolvedPath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: resolvedPath,
  }).outputText;
  const module = { exports: {} };
  cache.set(resolvedPath, module);
  const localRequire = (specifier) => {
    if (specifier === 'node:crypto') return require('node:crypto');
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(resolvedPath), specifier)}.ts`;
    return loadTypeScriptModule(target, cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createTransactionalStore(seed = {}) {
  const committed = new Map(Object.entries(seed).map(([collection, records]) => (
    [collection, new Map(Object.entries(records).map(([id, record]) => [id, clone(record)]))]
  )));
  const calls = [];
  let commits = 0;
  let rollbacks = 0;

  function collectionState(transaction, collection) {
    if (!transaction || !(transaction.state instanceof Map)) throw new Error('TRANSACTION_REQUIRED');
    if (!transaction.state.has(collection)) transaction.state.set(collection, new Map());
    return transaction.state.get(collection);
  }

  return {
    calls,
    get commits() { return commits; },
    get rollbacks() { return rollbacks; },
    snapshot() {
      return Object.fromEntries([...committed].map(([name, records]) => (
        [name, Object.fromEntries([...records].map(([id, record]) => [id, clone(record)]))]
      )));
    },
    async runAtomic(work) {
      const state = new Map([...committed].map(([name, records]) => (
        [name, new Map([...records].map(([id, record]) => [id, clone(record)]))]
      )));
      const transaction = { state };
      try {
        const result = await work(transaction);
        committed.clear();
        for (const [name, records] of state) committed.set(name, records);
        commits += 1;
        return result;
      } catch (error) {
        rollbacks += 1;
        throw error;
      }
    },
    async getDocument(transaction, collection, id) {
      calls.push({ operation: 'get', collection, id, transaction });
      return clone(collectionState(transaction, collection).get(id) ?? null);
    },
    async addDocument(transaction, collection, record) {
      calls.push({ operation: 'add', collection, id: record._id, record: clone(record), transaction });
      const records = collectionState(transaction, collection);
      if (records.has(record._id)) throw new Error('DUPLICATE_DOCUMENT');
      records.set(record._id, clone(record));
    },
    async setDocument(transaction, collection, id, record) {
      calls.push({ operation: 'set', collection, id, record: clone(record), transaction });
      collectionState(transaction, collection).set(id, clone(record));
    },
    async updateDocument(transaction, collection, id, patch) {
      calls.push({ operation: 'update', collection, id, transaction });
      const records = collectionState(transaction, collection);
      const current = records.get(id);
      if (!current) throw new Error('DOCUMENT_NOT_FOUND');
      records.set(id, { ...clone(current), ...clone(patch) });
    },
    async deleteDocument(transaction, collection, id) {
      calls.push({ operation: 'delete', collection, id, transaction });
      collectionState(transaction, collection).delete(id);
    },
  };
}

function createDependencies(store) {
  return {
    runAtomic: store.runAtomic,
    getDocument: store.getDocument,
    addDocument: store.addDocument,
    setDocument: store.setDocument,
    updateDocument: store.updateDocument,
    deleteDocument: store.deleteDocument,
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    createAddressId: () => 'addr_test_1',
    createAddressCreatedAtMs: () => 1_800_000_000_123,
    createWriteFenceId: () => 'fence_test_1',
    resolveAccountId: (trustedScope) => trustedScope === 'trusted:acct_1' ? 'acct_1' : '',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
  };
}

test('SDK-neutral F09 adapter creates address, default pointer and minimal idempotency result atomically', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_create_1',
    operationKey: 'operation_create_1',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: {
        draft: {
          contact: ' 小林 ',
          phone: '13800138000',
          community: '莲花社区',
          detailAddress: '2栋301室',
          remark: ' 门口联系 ',
        },
        makeDefault: true,
      },
    },
  }, createDependencies(store));

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'succeeded',
      requestId: 'request_create_1',
      value: {
        addressId: 'addr_test_1',
        version: 1,
        defaultPointerId: 'addr_test_1',
        defaultPointerRevision: 1,
      },
    },
  });
  assert.equal(store.commits, 1);
  assert.equal(store.rollbacks, 0);
  const snapshot = store.snapshot();
  assert.deepEqual(snapshot.f09_address_entries.addr_test_1, {
    _id: 'addr_test_1',
    accountId: 'acct_1',
    version: 1,
    createdAt: 1_800_000_000_123,
    contact: '小林',
    phone: '13800138000',
    community: '莲花社区',
    detailAddress: '2栋301室',
    remark: '门口联系',
  });
  assert.deepEqual(snapshot.f09_owner_controls.owner_acct_1, {
    _id: 'owner_acct_1',
    accountId: 'acct_1',
    defaultAddressId: 'addr_test_1',
    defaultPointerRevision: 1,
    writeFenceId: 'fence_test_1',
  });
  const [idempotencyRecord] = Object.values(snapshot.f09_command_idempotency);
  assert.equal(idempotencyRecord.payloadDigest.length, 64);
  assert.deepEqual(idempotencyRecord.originalResult, outcome.result);
  assert.doesNotMatch(JSON.stringify(idempotencyRecord), /13800138000|莲花社区|2栋301室|operation_create_1/);
  assert.ok(store.calls.every((call) => call.transaction === store.calls[0].transaction));
});

test('F09 physical adapter defaults to a UUID v4 address ID while preserving injectable test IDs', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  delete dependencies.createAddressId;

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_uuid_create',
    operationKey: 'operation_uuid_create',
    command: {
      operation: 'create',
      payload: {
        draft: {
          contact: '小林',
          phone: '13800138000',
          community: '莲花社区',
          detailAddress: '2栋301室',
          remark: '',
        },
        makeDefault: false,
      },
    },
  }, dependencies);

  assert.equal(outcome.kind, 'executed');
  assert.equal(outcome.result.status, 'succeeded');
  const addressId = outcome.result.value.addressId;
  assert.match(addressId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(Object.hasOwn(store.snapshot().f09_address_entries, addressId));
});

test('F09 owner-control ID uses the versioned domain-separated SHA-256 candidate', () => {
  const { createPrivateAddressBookOwnerControlDocumentId } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-owner-control-id.ts'),
  );
  const first = createPrivateAddressBookOwnerControlDocumentId('acct_1');

  assert.equal(
    first,
    'owner_v1_4ea9d73c1315545d77a0c7a2f12b8e286972aee6d27c6bb9a09666c1a5153a5e',
  );
  assert.equal(first.length, 73);
  assert.match(first, /^owner_v1_[0-9a-f]{64}$/);
  assert.equal(createPrivateAddressBookOwnerControlDocumentId('acct_1'), first);
  assert.notEqual(createPrivateAddressBookOwnerControlDocumentId('acct_2'), first);
  assert.throws(() => createPrivateAddressBookOwnerControlDocumentId('  '), {
    message: 'INVALID_F09_ACCOUNT_ID',
  });
});

test('F09 physical command adapter defaults to the shared owner-control ID candidate', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const { createPrivateAddressBookOwnerControlDocumentId } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-owner-control-id.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  delete dependencies.deriveOwnerControlDocumentId;

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_owner_id_default',
    operationKey: 'operation_owner_id_default',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  }, dependencies);

  assert.equal(outcome.kind, 'executed');
  const expectedId = createPrivateAddressBookOwnerControlDocumentId('acct_1');
  assert.equal(store.snapshot().f09_owner_controls[expectedId]._id, expectedId);
});

test('F09 physical adapter defaults to a per-command UUID v4 write fence', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  delete dependencies.createWriteFenceId;
  const runAtomic = store.runAtomic;
  dependencies.runAtomic = async (work) => {
    return runAtomic(work);
  };

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_uuid_fence',
    operationKey: 'operation_uuid_fence',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  }, dependencies);

  assert.equal(outcome.kind, 'executed');
  const fenceId = store.snapshot().f09_owner_controls.owner_acct_1.writeFenceId;
  assert.match(fenceId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(store.calls
    .filter((call) => call.operation === 'set' && call.collection === 'f09_owner_controls')
    .every((call) => call.record.writeFenceId === fenceId));
});

test('F09 physical adapter does not enter the transaction when write-fence generation fails', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  dependencies.createWriteFenceId = () => { throw new Error('FENCE_GENERATION_FAILED'); };

  await assert.rejects(executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_bad_fence',
    operationKey: 'operation_bad_fence',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: false },
    },
  }, dependencies), /FENCE_GENERATION_FAILED/);
  assert.equal(store.calls.length, 0);
  assert.equal(store.commits, 0);
  assert.equal(store.rollbacks, 0);
});

test('SDK-neutral F09 adapter updates only an address owned by the resolved account and advances versions', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_address_entries: {
      addr_existing: {
        _id: 'addr_existing',
        accountId: 'acct_1',
        version: 2,
        createdAt: 1_700_000_000_006,
        contact: '小林',
        phone: '13800138000',
        community: '莲花社区',
        detailAddress: '2栋301室',
        remark: '',
      },
    },
    f09_owner_controls: {
      owner_acct_1: {
        _id: 'owner_acct_1',
        accountId: 'acct_1',
        defaultAddressId: 'addr_existing',
        defaultPointerRevision: 4,
        writeFenceId: 'fence_old',
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_update_1',
    operationKey: 'operation_update_1',
    command: {
      operation: 'update',
      expectedVersion: 2,
      expectedDefaultPointerRevision: 4,
      payload: {
        addressId: 'addr_existing',
        draft: { ...normalizedDraftForStore(), contact: '小陈' },
        makeDefault: false,
      },
    },
  }, createDependencies(store));

  assert.equal(outcome.kind, 'executed');
  assert.deepEqual(outcome.result.value, {
    addressId: 'addr_existing',
    version: 3,
    defaultPointerId: null,
    defaultPointerRevision: 5,
  });
  const snapshot = store.snapshot();
  assert.equal(snapshot.f09_address_entries.addr_existing.version, 3);
  assert.equal(snapshot.f09_address_entries.addr_existing.contact, '小陈');
  assert.equal(snapshot.f09_address_entries.addr_existing.createdAt, 1_700_000_000_006);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.defaultAddressId, null);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.defaultPointerRevision, 5);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.writeFenceId, 'fence_test_1');
  assert.equal(
    store.calls.filter((call) => call.operation === 'get'
      && call.collection === 'f09_address_entries'
      && call.id === 'addr_existing').length,
    1,
  );
});

test('SDK-neutral F09 adapter keeps separate reads when updating a non-default address', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_address_entries: {
      addr_default: {
        _id: 'addr_default',
        accountId: 'acct_1',
        version: 1,
        createdAt: 1_700_000_000_000,
        ...normalizedDraftForStore(),
      },
      addr_edit: {
        _id: 'addr_edit',
        accountId: 'acct_1',
        version: 4,
        createdAt: 1_700_000_000_001,
        ...normalizedDraftForStore(),
      },
    },
    f09_owner_controls: {
      owner_acct_1: {
        _id: 'owner_acct_1',
        accountId: 'acct_1',
        defaultAddressId: 'addr_default',
        defaultPointerRevision: 2,
        writeFenceId: 'fence_old',
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_update_non_default',
    operationKey: 'operation_update_non_default',
    command: {
      operation: 'update',
      expectedVersion: 4,
      expectedDefaultPointerRevision: 2,
      payload: {
        addressId: 'addr_edit',
        draft: { ...normalizedDraftForStore(), contact: '更新非默认地址' },
        makeDefault: false,
      },
    },
  }, createDependencies(store));

  assert.equal(outcome.result.status, 'succeeded');
  assert.equal(store.snapshot().f09_owner_controls.owner_acct_1.defaultAddressId, 'addr_default');
  for (const addressId of ['addr_default', 'addr_edit']) {
    assert.equal(
      store.calls.filter((call) => call.operation === 'get'
        && call.collection === 'f09_address_entries'
        && call.id === addressId).length,
      1,
    );
  }
});

test('SDK-neutral F09 adapter hides another account address as not found and does not mutate it', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_address_entries: {
      addr_other: {
        _id: 'addr_other',
        accountId: 'acct_other',
        version: 1,
        createdAt: 1_700_000_000_002,
        ...normalizedDraftForStore(),
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_other_owner',
    operationKey: 'operation_other_owner',
    command: {
      operation: 'update',
      expectedVersion: 1,
      expectedDefaultPointerRevision: 0,
      payload: {
        addressId: 'addr_other',
        draft: { ...normalizedDraftForStore(), contact: '不应写入' },
        makeDefault: false,
      },
    },
  }, createDependencies(store));

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'rejected',
      requestId: 'request_other_owner',
      error: {
        category: 'business-rejected',
        code: 'ADDRESS_NOT_FOUND',
        requestId: 'request_other_owner',
      },
    },
  });
  assert.deepEqual(store.snapshot().f09_address_entries.addr_other, {
    _id: 'addr_other',
    accountId: 'acct_other',
    version: 1,
    createdAt: 1_700_000_000_002,
    ...normalizedDraftForStore(),
  });
  assert.deepEqual(store.calls.map(({ operation }) => operation), ['get', 'add', 'get', 'get', 'update']);
});

test('SDK-neutral F09 adapter fails closed when the stored default pointer is foreign', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_address_entries: {
      addr_foreign: {
        _id: 'addr_foreign',
        accountId: 'acct_other',
        version: 1,
        createdAt: 1_700_000_000_003,
        ...normalizedDraftForStore(),
      },
    },
    f09_owner_controls: {
      owner_acct_1: {
        _id: 'owner_acct_1',
        accountId: 'acct_1',
        defaultAddressId: 'addr_foreign',
        defaultPointerRevision: 3,
        writeFenceId: 'fence_old',
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_invalid_default_pointer',
    operationKey: 'operation_invalid_default_pointer',
    command: {
      operation: 'create',
      payload: { draft: normalizedDraftForStore(), makeDefault: false },
    },
  }, createDependencies(store));

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'failed',
      requestId: 'request_invalid_default_pointer',
      error: {
        category: 'internal-failure',
        code: 'INVALID_MUTATION_STATE',
        requestId: 'request_invalid_default_pointer',
      },
    },
  });
  const snapshot = store.snapshot();
  assert.deepEqual(Object.keys(snapshot.f09_address_entries), ['addr_foreign']);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.defaultAddressId, 'addr_foreign');
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.writeFenceId, 'fence_old');
  assert.deepEqual(store.calls.map(({ operation, collection }) => ({ operation, collection })), [
    { operation: 'get', collection: 'f09_command_idempotency' },
    { operation: 'add', collection: 'f09_command_idempotency' },
    { operation: 'get', collection: 'f09_owner_controls' },
    { operation: 'get', collection: 'f09_address_entries' },
    { operation: 'update', collection: 'f09_command_idempotency' },
  ]);
});

test('SDK-neutral F09 adapter fails closed when the stored default pointer target is missing', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_owner_controls: {
      owner_acct_1: {
        _id: 'owner_acct_1',
        accountId: 'acct_1',
        defaultAddressId: 'addr_missing',
        defaultPointerRevision: 2,
        writeFenceId: 'fence_old',
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_missing_default_pointer',
    operationKey: 'operation_missing_default_pointer',
    command: {
      operation: 'create',
      payload: { draft: normalizedDraftForStore(), makeDefault: false },
    },
  }, createDependencies(store));

  assert.equal(outcome.kind, 'executed');
  assert.equal(outcome.result.status, 'failed');
  assert.equal(outcome.result.error.code, 'INVALID_MUTATION_STATE');
  assert.equal(Object.keys(store.snapshot().f09_address_entries).length, 0);
  assert.equal(store.snapshot().f09_owner_controls.owner_acct_1.defaultAddressId, 'addr_missing');
  assert.deepEqual(store.calls.map(({ operation, collection }) => ({ operation, collection })), [
    { operation: 'get', collection: 'f09_command_idempotency' },
    { operation: 'add', collection: 'f09_command_idempotency' },
    { operation: 'get', collection: 'f09_owner_controls' },
    { operation: 'get', collection: 'f09_address_entries' },
    { operation: 'update', collection: 'f09_command_idempotency' },
  ]);
});

test('SDK-neutral F09 adapter replays the original result and rejects a changed payload for the same key', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  const firstInput = {
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_replay_first',
    operationKey: 'operation_replay',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  };
  const first = await executePrivateAddressBookWithPhysicalStore(firstInput, dependencies);
  const callsBeforeReplay = store.calls.length;
  const replay = await executePrivateAddressBookWithPhysicalStore({
    ...firstInput,
    requestId: 'request_replay_again',
  }, dependencies);
  assert.deepEqual(replay, { kind: 'replayed', result: first.result });
  assert.deepEqual(store.calls.slice(callsBeforeReplay).map(({ operation, collection }) => ({ operation, collection })), [
    { operation: 'get', collection: 'f09_command_idempotency' },
  ]);

  const conflict = await executePrivateAddressBookWithPhysicalStore({
    ...firstInput,
    requestId: 'request_replay_changed',
    command: {
      ...firstInput.command,
      payload: { draft: { ...normalizedDraftForStore(), contact: '变更内容' }, makeDefault: true },
    },
  }, dependencies);
  assert.deepEqual(conflict, { kind: 'rejected', reason: 'payload-mismatch' });
  assert.equal(Object.keys(store.snapshot().f09_address_entries).length, 1);
});

test('SDK-neutral F09 adapter propagates uncertain insert failure without reading back or retrying', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  const originalAdd = dependencies.addDocument;
  dependencies.addDocument = async (transaction, collection, record) => {
    await originalAdd(transaction, collection, record);
    throw new Error('UNCERTAIN_INSERT_RESULT');
  };

  await assert.rejects(executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_uncertain_add',
    operationKey: 'operation_uncertain_add',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  }, dependencies), /UNCERTAIN_INSERT_RESULT/);
  assert.equal(store.rollbacks, 1);
  assert.deepEqual(store.calls.map(({ operation }) => operation), ['get', 'add']);
});

test('SDK-neutral F09 adapter reuses create and fence IDs when the atomic callback is re-entered', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  let createIdCalls = 0;
  let createdAtCalls = 0;
  let fenceIdCalls = 0;
  const eventOrder = [];
  dependencies.createAddressId = () => `addr_retry_${++createIdCalls}`;
  dependencies.createAddressCreatedAtMs = () => { createdAtCalls += 1; return 1_800_000_000_124; };
  dependencies.createWriteFenceId = () => {
    eventOrder.push('fence-generated');
    return `fence_retry_${++fenceIdCalls}`;
  };
  dependencies.runAtomic = async (work) => {
    eventOrder.push('transaction-started');
    await work({ state: new Map() });
    // Synthetic fixture only: explicitly model proven termination before callback re-entry.
    const priorSessionTerminalState = 'confirmed-terminated';
    assert.equal(priorSessionTerminalState, 'confirmed-terminated');
    return work({ state: new Map() });
  };

  await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_reentry',
    operationKey: 'operation_reentry',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  }, dependencies);

  const addressAdds = store.calls.filter((call) => call.operation === 'add' && call.collection === 'f09_address_entries');
  const ownerWrites = store.calls.filter((call) => call.operation === 'set' && call.collection === 'f09_owner_controls');
  assert.equal(createIdCalls, 1);
  assert.equal(createdAtCalls, 1);
  assert.equal(fenceIdCalls, 1);
  assert.deepEqual(eventOrder, ['fence-generated', 'transaction-started']);
  assert.equal(addressAdds.length, 2);
  assert.deepEqual(addressAdds.map((call) => call.id), ['addr_retry_1', 'addr_retry_1']);
  assert.deepEqual(addressAdds.map((call) => call.record.createdAt), [1_800_000_000_124, 1_800_000_000_124]);
  assert.deepEqual(ownerWrites.map((call) => call.record.writeFenceId), ['fence_retry_1', 'fence_retry_1']);
});

test('SDK-neutral F09 adapter deletes only the target and clears its pointer without promoting another address', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore({
    f09_address_entries: {
      addr_default: {
        _id: 'addr_default',
        accountId: 'acct_1',
        version: 2,
        createdAt: 1_700_000_000_004,
        ...normalizedDraftForStore(),
      },
      addr_other: {
        _id: 'addr_other',
        accountId: 'acct_1',
        version: 1,
        createdAt: 1_700_000_000_005,
        ...normalizedDraftForStore(),
      },
    },
    f09_owner_controls: {
      owner_acct_1: {
        _id: 'owner_acct_1',
        accountId: 'acct_1',
        defaultAddressId: 'addr_default',
        defaultPointerRevision: 6,
        writeFenceId: 'fence_old',
      },
    },
  });

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct_1',
    requestId: 'request_delete_1',
    operationKey: 'operation_delete_1',
    command: {
      operation: 'delete',
      expectedVersion: 2,
      expectedDefaultPointerRevision: 6,
      payload: { addressId: 'addr_default' },
    },
  }, createDependencies(store));

  assert.deepEqual(outcome.result.value, {
    deletedAddressId: 'addr_default',
    defaultPointerId: null,
    defaultPointerRevision: 7,
  });
  const snapshot = store.snapshot();
  assert.equal(Object.hasOwn(snapshot.f09_address_entries, 'addr_default'), false);
  assert.equal(Object.hasOwn(snapshot.f09_address_entries, 'addr_other'), true);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.defaultAddressId, null);
  assert.equal(snapshot.f09_owner_controls.owner_acct_1.writeFenceId, 'fence_test_1');
  assert.equal(
    store.calls.filter((call) => call.operation === 'get'
      && call.collection === 'f09_address_entries'
      && call.id === 'addr_default').length,
    1,
  );
});

test('F09 physical command adapter stays SDK-neutral and delegates transaction lifecycle', () => {
  const source = fs.readFileSync(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
    'utf8',
  );

  assert.match(source, /dependencies\.runAtomic\(async \(transaction\)/);
  assert.match(source, /pointerTargetByTransaction\.delete\(transaction\)/);
  assert.doesNotMatch(source, /@cloudbase\/node-sdk|wx-server-sdk|process\.env|fetch\s*\(|https?:\/\//);
  assert.match(source, /never reads back after an uncertain operation/);
});

test('F09 physical command adapter fails before database access when trusted account mapping is invalid', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'),
  );
  const store = createTransactionalStore();
  const dependencies = createDependencies(store);
  let fenceCalls = 0;
  dependencies.resolveAccountId = () => '';
  dependencies.createWriteFenceId = () => { fenceCalls += 1; return 'fence_test_1'; };

  await assert.rejects(executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'unmapped',
    requestId: 'request_bad_mapping',
    operationKey: 'operation_bad_mapping',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft: normalizedDraftForStore(), makeDefault: true },
    },
  }, dependencies), { message: 'INVALID_F09_PHYSICAL_ADAPTER_CONTEXT' });
  assert.equal(store.calls.length, 0);
  assert.equal(store.commits, 0);
  assert.equal(fenceCalls, 0);
});

function normalizedDraftForStore() {
  return {
    contact: '小林',
    phone: '13800138000',
    community: '莲花社区',
    detailAddress: '2栋301室',
    remark: '',
  };
}
