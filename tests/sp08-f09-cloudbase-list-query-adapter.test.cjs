'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { Db } = require('@cloudbase/database');
const { QuerySerializer } = require('@cloudbase/database/dist/commonjs/serializer/query');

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

function createSyntheticDatabase(rows) {
  const calls = { collection: null, where: null, order: [], limit: null, get: 0 };
  const database = {
    command: new Db({}).command,
    collection(name) {
      calls.collection = name;
      const query = {
        where(condition) {
          calls.where = condition;
          return this;
        },
        orderBy(field, direction) {
          calls.order.push({ field, direction });
          return this;
        },
        limit(value) {
          calls.limit = value;
          return this;
        },
        async get() {
          calls.get += 1;
          return rows;
        },
      };
      return query;
    },
  };
  return { database, calls };
}

test('F09 CloudBase list-query adapter constructs the owner-scoped keyset query through a synthetic collection', async () => {
  const { createCloudBasePrivateAddressBookListQueryPort } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts',
  );
  const rows = {
    data: [{ _id: 'addr-a', accountId: 'acct-a', createdAt: 1_790_000_000_000 }],
  };
  const { database, calls } = createSyntheticDatabase(rows);
  const queryOwnerAddressPage = createCloudBasePrivateAddressBookListQueryPort(database);
  const result = await queryOwnerAddressPage({
    accountId: 'acct-a',
    excludeAddressId: 'addr-default',
    after: { createdAt: 1_790_000_000_000, addressId: 'addr-z' },
    limit: 21,
  });

  assert.deepEqual(result, rows.data);
  assert.equal(calls.collection, 'f09_address_entries');
  assert.equal(calls.get, 1);
  assert.deepEqual(calls.order, [
    { field: 'createdAt', direction: 'desc' },
    { field: '_id', direction: 'desc' },
  ]);
  assert.equal(calls.limit, 21);
  assert.deepEqual(JSON.parse(QuerySerializer.encodeEJSON(calls.where, false)), {
    $or: [
      {
        accountId: 'acct-a',
        _id: { $ne: 'addr-default' },
        createdAt: { $lt: { $numberLong: '1790000000000' } },
      },
      {
        accountId: 'acct-a',
        createdAt: { $numberLong: '1790000000000' },
        $and: [
          { _id: { $ne: 'addr-default' } },
          { _id: { $lt: 'addr-z' } },
        ],
      },
    ],
  });
});

test('F09 CloudBase list-query adapter rejects invalid or over-limit input before collection access', async () => {
  const { createCloudBasePrivateAddressBookListQueryPort } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts',
  );
  const { database, calls } = createSyntheticDatabase({ data: [] });
  const queryOwnerAddressPage = createCloudBasePrivateAddressBookListQueryPort(database);

  await assert.rejects(
    queryOwnerAddressPage({ accountId: 'acct-a', excludeAddressId: null, after: null, limit: 0 }),
    { message: 'INVALID_F09_ADDRESS_LIST_QUERY' },
  );
  await assert.rejects(
    queryOwnerAddressPage({ accountId: 'acct-a', excludeAddressId: null, after: null, limit: 1001 }),
    { message: 'INVALID_F09_ADDRESS_LIST_QUERY' },
  );
  assert.equal(calls.collection, null);
  assert.equal(calls.get, 0);
});

test('F09 CloudBase list-query adapter rejects malformed or oversized query responses', async (context) => {
  const { createCloudBasePrivateAddressBookListQueryPort } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts',
  );

  for (const response of [{ records: [] }, { data: 'not-an-array' }, { data: [{}, {}] }]) {
    await context.test(JSON.stringify(response), async () => {
      const { database } = createSyntheticDatabase(response);
      const queryOwnerAddressPage = createCloudBasePrivateAddressBookListQueryPort(database);
      await assert.rejects(
        queryOwnerAddressPage({ accountId: 'acct-a', excludeAddressId: null, after: null, limit: 1 }),
        { message: 'INVALID_F09_ADDRESS_LIST_QUERY_RESULT' },
      );
    });
  }
});
