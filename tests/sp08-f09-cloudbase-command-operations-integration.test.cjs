'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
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
    if (specifier === 'node:crypto') return require('node:crypto');
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(loaded.exports, localRequire, loaded);
  return loaded.exports;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createSyntheticCloudBaseTransactionStore(seed = {}) {
  const committed = new Map(Object.entries(seed).map(([collection, records]) => (
    [collection, new Map(Object.entries(records).map(([id, record]) => [id, clone(record)]))]
  )));
  const calls = [];
  const lifecycleCalls = [];
  let commitCount = 0;
  let rollbackCount = 0;

  return {
    calls,
    lifecycleCalls,
    get commitCount() { return commitCount; },
    get rollbackCount() { return rollbackCount; },
    snapshot() {
      return Object.fromEntries([...committed].map(([name, records]) => (
        [name, Object.fromEntries([...records].map(([id, record]) => [id, clone(record)]))]
      )));
    },
    _commit(records) {
      committed.clear();
      for (const [name, documents] of records) {
        committed.set(name, new Map([...documents].map(([id, record]) => [id, clone(record)])));
      }
      commitCount += 1;
    },
    _rollback() { rollbackCount += 1; },
  };
}

function createTransactionFacade(store, lifecycle = {}) {
  const transaction = {
    aborted: false,
    commited: false,
    getTransactionId() { return 'synthetic-tx-1'; },
    async commit() {
      lifecycle.commit?.();
      transaction.commited = true;
      return { requestId: 'synthetic-commit' };
    },
    async rollback() {
      lifecycle.rollback?.();
      transaction.aborted = true;
      return { requestId: 'synthetic-rollback' };
    },
    collection(name) {
      return {
        async add(data) {
          store.calls.push({ method: 'add', collection: name, documentId: data._id });
          const records = store.records.get(name) ?? new Map();
          if (records.has(data._id)) return { code: 'DATABASE_DUPLICATE_WRITE' };
          records.set(data._id, clone(data));
          store.records.set(name, records);
          return { id: data._id, inserted: 1, ok: 1, requestId: 'synthetic-add' };
        },
        doc(documentId) {
          return {
            async get() {
              store.calls.push({ method: 'get', collection: name, documentId });
              return { data: clone(store.records.get(name)?.get(documentId) ?? null), requestId: 'synthetic-get' };
            },
            async set(data) {
              store.calls.push({ method: 'set', collection: name, documentId });
              if (store.failSet) return { code: 'SYNTHETIC_SET_ERROR' };
              const records = store.records.get(name) ?? new Map();
              const existed = records.has(documentId);
              records.set(documentId, { _id: documentId, ...clone(data) });
              store.records.set(name, records);
              return existed
                ? { updated: 1, upserted: [{ _id: undefined }], requestId: 'synthetic-set' }
                : { updated: 0, upserted: [{ _id: documentId }], requestId: 'synthetic-set' };
            },
            async update(patch) {
              store.calls.push({ method: 'update', collection: name, documentId });
              const records = store.records.get(name) ?? new Map();
              const current = records.get(documentId);
              if (!current) return { updated: 0, requestId: 'synthetic-update' };
              records.set(documentId, { ...current, ...clone(patch) });
              return { updated: 1, requestId: 'synthetic-update' };
            },
            async remove() {
              store.calls.push({ method: 'remove', collection: name, documentId });
              const records = store.records.get(name) ?? new Map();
              const deleted = records.delete(documentId) ? 1 : 0;
              return { deleted, requestId: 'synthetic-remove' };
            },
          };
        },
      };
    },
  };
  return transaction;
}

function createManualSyntheticDatabase(store, options = {}) {
  return {
    async startTransaction() {
      store.lifecycleCalls.push('start');
      const records = new Map(Object.entries(store.snapshot()).map(([name, documents]) => (
        [name, new Map(Object.entries(documents))]
      )));
      const facadeStore = { records, calls: store.calls, failSet: options.failSet === true };
      return createTransactionFacade(facadeStore, {
        commit: () => {
          store.lifecycleCalls.push('commit');
          store._commit(records);
          if (options.commitOutcomeUnknown === true) throw new Error('synthetic commit response lost');
        },
        rollback: () => {
          store.lifecycleCalls.push('rollback');
          store._rollback();
        },
      });
    },
  };
}

test('F09 CloudBase transaction operations compose with command adapter through an in-memory transaction facade', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-store.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionOperations } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionRunner } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts',
  );
  const store = createSyntheticCloudBaseTransactionStore();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(createManualSyntheticDatabase(store));
  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a',
    requestId: 'request-create-a',
    operationKey: 'create-a',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: {
        draft: {
          contact: '小林', phone: '13800138000', community: '莲花社区', detailAddress: '2栋301室', remark: '',
        },
        makeDefault: true,
      },
    },
  }, {
    ...createCloudBasePrivateAddressBookTransactionOperations(),
    runAtomic,
    sha256Utf8Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
    createAddressId: () => 'addr-a',
    createAddressCreatedAtMs: () => 1_800_000_000_000,
    createWriteFenceId: () => 'fence-a',
    resolveAccountId: (scope) => scope === 'trusted:acct-a' ? 'acct-a' : '',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
  });

  assert.equal(outcome.kind, 'executed');
  assert.deepEqual(outcome.result.value, {
    addressId: 'addr-a', version: 1, defaultPointerId: 'addr-a', defaultPointerRevision: 1,
  });
  assert.deepEqual(store.calls.map(({ method, collection }) => [method, collection]), [
    ['get', 'f09_command_idempotency'],
    ['add', 'f09_command_idempotency'],
    ['get', 'f09_owner_controls'],
    ['add', 'f09_address_entries'],
    ['set', 'f09_owner_controls'],
    ['update', 'f09_command_idempotency'],
  ]);
  assert.equal(store.commitCount, 1);
  assert.equal(store.rollbackCount, 0);
  assert.equal(store.snapshot().f09_address_entries['addr-a'].contact, '小林');
  assert.equal(store.snapshot().f09_owner_controls['owner_acct-a'].defaultAddressId, 'addr-a');
});

test('F09 transaction operation composition does not commit an error-shaped SDK result', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-store.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionOperations } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionRunner } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts',
  );
  const store = createSyntheticCloudBaseTransactionStore();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(
    createManualSyntheticDatabase(store, { failSet: true }),
  );
  await assert.rejects(executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', requestId: 'request-create-b', operationKey: 'create-b',
    command: {
      operation: 'create', expectedDefaultPointerRevision: 0,
      payload: { draft: { contact: '小林', phone: '13800138000', community: '莲花社区', detailAddress: '2栋301室', remark: '' }, makeDefault: true },
    },
  }, {
    ...createCloudBasePrivateAddressBookTransactionOperations(),
    runAtomic,
    sha256Utf8Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
    createAddressId: () => 'addr-b', createAddressCreatedAtMs: () => 1_800_000_000_001,
    createWriteFenceId: () => 'fence-b', resolveAccountId: () => 'acct-a',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
  }), { code: 'CLOUDBASE_F09_WRITE_UNCONFIRMED' });
  assert.equal(store.commitCount, 0);
  assert.equal(store.rollbackCount, 1);
  assert.deepEqual(store.snapshot(), {});
});

test('F09 command maps an ambiguous commit to unknown without querying, rolling back, or retrying', async () => {
  const { executePrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-store.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionOperations } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  const { createCloudBasePrivateAddressBookTransactionRunner } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts',
  );
  const store = createSyntheticCloudBaseTransactionStore();
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(
    createManualSyntheticDatabase(store, { commitOutcomeUnknown: true }),
  );

  const outcome = await executePrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', requestId: 'request-create-ambiguous', operationKey: 'create-ambiguous',
    command: {
      operation: 'create', expectedDefaultPointerRevision: 0,
      payload: { draft: { contact: '小林', phone: '13800138000', community: '莲花社区', detailAddress: '2栋301室', remark: '' }, makeDefault: true },
    },
  }, {
    ...createCloudBasePrivateAddressBookTransactionOperations(),
    runAtomic,
    sha256Utf8Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
    createAddressId: () => 'addr-ambiguous', createAddressCreatedAtMs: () => 1_800_000_000_002,
    createWriteFenceId: () => 'fence-ambiguous', resolveAccountId: () => 'acct-a',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
  });

  assert.deepEqual(outcome, {
    kind: 'unknown',
    result: { status: 'unknown', requestId: 'request-create-ambiguous' },
  });
  assert.deepEqual(store.lifecycleCalls, ['start', 'commit']);
  assert.equal(store.rollbackCount, 0);
  assert.equal(store.commitCount, 1);
  assert.equal(store.snapshot().f09_address_entries['addr-ambiguous'].contact, '小林');
  assert.equal(store.snapshot().f09_command_idempotency[
    store.calls.find(({ method, collection }) => method === 'add' && collection === 'f09_command_idempotency').documentId
  ].originalResult.status, 'succeeded');
  assert.equal(store.calls.at(-1).method, 'update');
});
