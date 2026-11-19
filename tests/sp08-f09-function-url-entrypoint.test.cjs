'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(filePath, cache = new Map(), externalModules = new Map()) {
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
    if (externalModules.has(specifier)) return externalModules.get(specifier);
    if (specifier === 'node:crypto') return require('node:crypto');
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(resolvedPath), specifier)}.ts`;
    return loadTypeScriptModule(target, cache, externalModules);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createDependencies() {
  const documents = new Map();
  const calls = [];
  const key = (collection, id) => `${collection}/${id}`;
  const transaction = {};

  return {
    calls,
    documents,
    async runAtomic(work) {
      calls.push('transaction');
      return work(transaction);
    },
    async getDocument(activeTransaction, collection, id) {
      assert.equal(activeTransaction, transaction);
      calls.push(`get:${collection}`);
      return clone(documents.get(key(collection, id)) ?? null);
    },
    async readIdempotencyDocument(collection, id) {
      calls.push(`read:${collection}`);
      return clone(documents.get(key(collection, id)) ?? null);
    },
    async addDocument(activeTransaction, collection, record) {
      assert.equal(activeTransaction, transaction);
      calls.push(`add:${collection}`);
      const id = record._id;
      if (documents.has(key(collection, id))) throw new Error('DUPLICATE_DOCUMENT');
      documents.set(key(collection, id), clone(record));
    },
    async setDocument(activeTransaction, collection, id, record) {
      assert.equal(activeTransaction, transaction);
      calls.push(`set:${collection}`);
      documents.set(key(collection, id), clone(record));
    },
    async updateDocument(activeTransaction, collection, id, patch) {
      assert.equal(activeTransaction, transaction);
      calls.push(`update:${collection}`);
      const current = documents.get(key(collection, id));
      if (current === undefined) throw new Error('DOCUMENT_NOT_FOUND');
      documents.set(key(collection, id), { ...clone(current), ...clone(patch) });
    },
    async deleteDocument(activeTransaction, collection, id) {
      assert.equal(activeTransaction, transaction);
      calls.push(`delete:${collection}`);
      documents.delete(key(collection, id));
    },
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    createAddressId: () => 'f09_test_address_1',
    createAddressCreatedAtMs: () => 1_800_000_000_000,
    createWriteFenceId: () => 'f09_test_write_fence_1',
  };
}

function loadEntrypoint() {
  return loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/entrypoints/f09-test-function-url.ts'),
  );
}

function makeEvent(body, overrides = {}) {
  return {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    httpMethod: 'POST',
    path: '/',
    queryString: {},
    ...overrides,
  };
}

const createCommand = {
  operation: 'create',
  payload: {
    draft: {
      contact: 'F09 合成联系人',
      phone: '00000000000',
      community: 'F09 合成社区',
      detailAddress: '仅用于专项测试的合成地址',
      remark: '',
    },
    makeDefault: false,
  },
};

test('F09 Function URL entrypoint binds commands to the internal synthetic owner', async () => {
  const { createF09TestFunctionUrlHandler } = loadEntrypoint();
  const dependencies = createDependencies();
  const handler = createF09TestFunctionUrlHandler(dependencies);
  const response = await handler(makeEvent({
    requestId: 'f09_test_request_1',
    operationKey: 'f09_test_operation_1',
    command: createCommand,
  }));

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Content-Type'], 'application/json');
  const envelope = JSON.parse(response.body);
  assert.equal(envelope.kind, 'executed');
  assert.equal(envelope.result.status, 'succeeded');
  assert.equal(envelope.result.value.addressId, 'f09_test_address_1');
  assert.equal(dependencies.documents.get('f09_address_entries/f09_test_address_1').accountId, 'f09_test_owner_v1');
  const ownerControl = [...dependencies.documents.values()].find((record) => (
    record.accountId === 'f09_test_owner_v1' && Object.hasOwn(record, 'defaultPointerRevision')
  ));
  assert.ok(ownerControl);
  assert.ok(dependencies.calls.includes('transaction'));
});

test('F09 Function URL query returns the stored command result using one independent read and no transaction', async () => {
  const { createF09TestFunctionUrlHandler } = loadEntrypoint();
  const dependencies = createDependencies();
  const handler = createF09TestFunctionUrlHandler(dependencies);
  const request = {
    requestId: 'f09_test_request_query_1',
    operationKey: 'f09_test_operation_query_1',
    command: createCommand,
  };

  const mutationResponse = await handler(makeEvent(request));
  assert.equal(mutationResponse.statusCode, 200);
  dependencies.calls.length = 0;

  const queryResponse = await handler(makeEvent(request, { path: '/query' }));
  assert.equal(queryResponse.statusCode, 200);
  assert.deepEqual(JSON.parse(queryResponse.body), {
    kind: 'found',
    result: JSON.parse(mutationResponse.body).result,
  });
  assert.deepEqual(dependencies.calls, ['read:f09_command_idempotency']);
});

test('F09 Function URL query reports unknown when no original command record exists', async () => {
  const { createF09TestFunctionUrlHandler } = loadEntrypoint();
  const dependencies = createDependencies();
  const handler = createF09TestFunctionUrlHandler(dependencies);
  const response = await handler(makeEvent({
    requestId: 'f09_test_request_query_missing',
    operationKey: 'f09_test_operation_query_missing',
    command: createCommand,
  }, { path: '/query' }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    kind: 'unknown',
    result: { status: 'unknown', requestId: 'f09_test_request_query_missing' },
  });
  assert.deepEqual(dependencies.calls, ['read:f09_command_idempotency']);
});

test('F09 CloudBase Function URL composition wires the query route to one independent SDK read', async () => {
  const { createF09CloudBaseFunctionUrlHandler } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/entrypoints/f09-cloudbase-function-url.ts'),
  );
  const calls = [];
  const database = {
    collection(name) {
      return {
        doc(documentId) {
          return {
            async get() {
              calls.push(`get:${name}:${documentId}`);
              return { data: [] };
            },
          };
        },
      };
    },
    async startTransaction() {
      throw new Error('query must not start a transaction');
    },
  };
  const handler = createF09CloudBaseFunctionUrlHandler(database, () => 1_800_000_000_000);
  const response = await handler(makeEvent({
    requestId: 'f09_test_composed_query',
    operationKey: 'f09_test_composed_operation',
    command: createCommand,
  }, { path: '/query' }));

  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    kind: 'unknown',
    result: { status: 'unknown', requestId: 'f09_test_composed_query' },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^get:f09_command_idempotency:/);
});

test('F09 composition queries a committed command after its response is discarded and rejects changed payloads without writes', async () => {
  const { createF09CloudBaseFunctionUrlHandler } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/entrypoints/f09-cloudbase-function-url.ts'),
  );
  const committed = new Map();
  const sdkCalls = [];
  const writeCalls = [];
  const transactionCalls = [];
  let transactionCount = 0;
  const cloneMap = (source) => new Map([...source].map(([id, value]) => [id, structuredClone(value)]));
  const makeCollection = (records, collectionName, transactional) => ({
    doc(documentId) {
      return {
        async get() {
          sdkCalls.push(`get:${collectionName}:${transactional ? 'tx' : 'db'}`);
          const record = records.get(documentId);
          return transactional ? { data: structuredClone(record ?? null) } : { data: record ? [structuredClone(record)] : [] };
        },
        async set(data) {
          writeCalls.push(`set:${collectionName}:${transactional ? 'tx' : 'db'}`);
          const existed = records.has(documentId);
          records.set(documentId, { _id: documentId, ...structuredClone(data) });
          return existed ? { updated: 1 } : { updated: 0, upserted: [{ _id: documentId }] };
        },
        async update(patch) {
          writeCalls.push(`update:${collectionName}:${transactional ? 'tx' : 'db'}`);
          const current = records.get(documentId);
          if (!current) return { updated: 0 };
          records.set(documentId, { ...current, ...structuredClone(patch) });
          return { updated: 1 };
        },
        async remove() {
          writeCalls.push(`remove:${collectionName}:${transactional ? 'tx' : 'db'}`);
          return { deleted: records.delete(documentId) ? 1 : 0 };
        },
      };
    },
    async add(data) {
      writeCalls.push(`add:${collectionName}:${transactional ? 'tx' : 'db'}`);
      if (records.has(data._id)) return { code: 'DUPLICATE' };
      records.set(data._id, structuredClone(data));
      return { id: data._id, inserted: 1, ok: 1 };
    },
  });
  const database = {
    collection(name) {
      return makeCollection(committed.get(name) ?? new Map(), name, false);
    },
    async startTransaction() {
      transactionCount += 1;
      const staged = new Map([...committed].map(([name, records]) => [name, cloneMap(records)]));
      const transaction = {
        commited: false,
        aborted: false,
        getTransactionId: () => `synthetic-tx-${transactionCount}`,
        collection(name) {
          if (!staged.has(name)) staged.set(name, new Map());
          return makeCollection(staged.get(name), name, true);
        },
        async commit() {
          transactionCalls.push('commit');
          for (const [name, records] of staged) committed.set(name, cloneMap(records));
          transaction.commited = true;
          return { requestId: 'synthetic-commit' };
        },
        async rollback() {
          transactionCalls.push('rollback');
          transaction.aborted = true;
          return { requestId: 'synthetic-rollback' };
        },
      };
      transactionCalls.push('start');
      return transaction;
    },
  };
  const handler = createF09CloudBaseFunctionUrlHandler(database, () => 1_800_000_000_000);
  const request = {
    requestId: 'f09_test_roundtrip_request',
    operationKey: 'f09_test_roundtrip_operation',
    command: createCommand,
  };

  // The synthetic transaction commits, but this caller discards the returned response.
  // This models an unavailable response at the test boundary, not a real transport failure.
  await handler(makeEvent(request));
  assert.equal(transactionCount, 1);
  assert.deepEqual(transactionCalls, ['start', 'commit']);
  const committedSnapshot = structuredClone([...committed.entries()].map(([name, rows]) => [name, [...rows.entries()]]));
  const committedWriteCalls = [...writeCalls];

  sdkCalls.length = 0;
  const queryResponse = await handler(makeEvent(request, { path: '/query' }));
  assert.equal(queryResponse.statusCode, 200);
  const queryEnvelope = JSON.parse(queryResponse.body);
  assert.equal(queryEnvelope.kind, 'found');
  const storedClaims = [...committed.get('f09_command_idempotency').values()];
  assert.equal(storedClaims.length, 1);
  assert.equal(storedClaims[0].originalResult.status, 'succeeded');
  assert.deepEqual(queryEnvelope.result, storedClaims[0].originalResult);
  assert.equal(transactionCount, 1);
  assert.deepEqual(transactionCalls, ['start', 'commit']);
  assert.deepEqual(sdkCalls, ['get:f09_command_idempotency:db']);
  assert.deepEqual(writeCalls, committedWriteCalls);

  const changedPayloadResponse = await handler(makeEvent({
    ...request,
    command: {
      ...createCommand,
      payload: {
        ...createCommand.payload,
        draft: { ...createCommand.payload.draft, detailAddress: '9栋902室' },
      },
    },
  }, { path: '/query' }));
  assert.equal(changedPayloadResponse.statusCode, 200);
  assert.deepEqual(JSON.parse(changedPayloadResponse.body), {
    kind: 'rejected',
    reason: 'payload-mismatch',
  });
  assert.equal(transactionCount, 1);
  assert.deepEqual(transactionCalls, ['start', 'commit']);
  assert.deepEqual(sdkCalls, [
    'get:f09_command_idempotency:db',
    'get:f09_command_idempotency:db',
  ]);
  assert.deepEqual(writeCalls, committedWriteCalls);
  assert.deepEqual(
    structuredClone([...committed.entries()].map(([name, rows]) => [name, [...rows.entries()]])),
    committedSnapshot,
  );
});

test('F09 CloudBase main pins the supplied EnvID and can be exercised without initializing the real SDK', async () => {
  const initCalls = [];
  const sdkStub = {
    init(options) {
      initCalls.push(options);
      return {
        database() {
          return {
            collection() {
              throw new Error('invalid event must be rejected before database access');
            },
            async startTransaction() {
              throw new Error('invalid event must be rejected before database access');
            },
          };
        },
      };
    },
  };
  const { main } = loadTypeScriptModule(
    path.join(root, 'apps/cloud-functions/src/entrypoints/f09-test-function-url-main.ts'),
    new Map(),
    new Map([['@cloudbase/node-sdk', sdkStub]]),
  );

  assert.deepEqual(initCalls, [{ env: 'cloud1-d2gjahlq39bf141c7' }]);
  assert.equal(typeof main, 'function');
  const response = await main({ httpMethod: 'GET', path: '/', body: '' });
  assert.equal(response.statusCode, 405);
});

test('F09 Function URL entrypoint rejects caller-supplied owner identity before storage access', async () => {
  const { createF09TestFunctionUrlHandler } = loadEntrypoint();
  const dependencies = createDependencies();
  const handler = createF09TestFunctionUrlHandler(dependencies);
  const response = await handler(makeEvent({
    requestId: 'f09_test_request_2',
    operationKey: 'f09_test_operation_2',
    command: createCommand,
    accountId: 'caller-chosen-account',
  }));

  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error.code, 'INVALID_REQUEST_ENVELOPE');
  assert.deepEqual(dependencies.calls, []);
});

test('F09 Function URL entrypoint rejects wrong method and path before parsing or storage access', async (context) => {
  const cases = [
    ['wrong method', { httpMethod: 'GET' }, 405],
    ['wrong path', { path: '/other' }, 404],
  ];

  for (const [name, overrides, statusCode] of cases) {
    await context.test(name, async () => {
      const { createF09TestFunctionUrlHandler } = loadEntrypoint();
      const dependencies = createDependencies();
      const handler = createF09TestFunctionUrlHandler(dependencies);
      const response = await handler(makeEvent(null, { ...overrides, body: '{not-json' }));
      assert.equal(response.statusCode, statusCode);
      assert.deepEqual(dependencies.calls, []);
    });
  }
});

test('F09 Function URL entrypoint rejects malformed event bodies without database calls', async (context) => {
  const cases = [
    ['non-string event body', { body: { requestId: 'x' } }],
    ['malformed JSON', { body: '{not-json' }],
    ['missing operation key', { body: JSON.stringify({ requestId: 'x', command: createCommand }) }],
    ['extra envelope key', { body: JSON.stringify({ requestId: 'x', operationKey: 'y', command: createCommand, owner: 'z' }) }],
  ];

  for (const [name, overrides] of cases) {
    await context.test(name, async () => {
      const { createF09TestFunctionUrlHandler } = loadEntrypoint();
      const dependencies = createDependencies();
      const handler = createF09TestFunctionUrlHandler(dependencies);
      const response = await handler(makeEvent(null, overrides));
      assert.equal(response.statusCode, 400);
      assert.equal(JSON.parse(response.body).error.code, 'INVALID_REQUEST_ENVELOPE');
      assert.deepEqual(dependencies.calls, []);
    });
  }
});

test('F09 Function URL entrypoint hides storage exception details from HTTP responses', async () => {
  const { createF09TestFunctionUrlHandler } = loadEntrypoint();
  const dependencies = createDependencies();
  dependencies.getDocument = async () => {
    throw new Error('synthetic storage detail must not be returned');
  };
  const handler = createF09TestFunctionUrlHandler(dependencies);
  const response = await handler(makeEvent({
    requestId: 'f09_test_request_3',
    operationKey: 'f09_test_operation_3',
    command: createCommand,
  }));

  assert.equal(response.statusCode, 500);
  assert.equal(JSON.parse(response.body).error.code, 'F09_TEST_HANDLER_FAILED');
  assert.doesNotMatch(response.body, /synthetic storage detail/);
});
