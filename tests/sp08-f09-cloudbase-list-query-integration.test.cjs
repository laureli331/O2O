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
    if (specifier === 'node:crypto') return require(specifier);
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(loaded.exports, localRequire, loaded);
  return loaded.exports;
}

function address(addressId, createdAt, accountId = 'acct-a') {
  return {
    _id: addressId,
    accountId,
    version: 1,
    createdAt,
    contact: '小林',
    phone: '13800138000',
    community: '莲花社区',
    detailAddress: '2栋301室',
    remark: '',
  };
}

function createSyntheticDatabase(pages) {
  const calls = { collection: [], where: [], order: [], limit: [], get: 0 };
  const database = {
    command: new Db({}).command,
    collection(name) {
      calls.collection.push(name);
      const query = {
        where(condition) {
          calls.where.push(condition);
          return this;
        },
        orderBy(field, direction) {
          calls.order.push({ field, direction });
          return this;
        },
        limit(value) {
          calls.limit.push(value);
          return this;
        },
        async get() {
          const page = pages[calls.get];
          calls.get += 1;
          return page;
        },
      };
      return query;
    },
  };
  return { database, calls };
}

function createSyntheticDatabaseWithDocuments(pages, documentResponses) {
  const calls = { documents: [], queryCount: 0 };
  let queryIndex = 0;
  const database = {
    command: new Db({}).command,
    collection(name) {
      return {
        where() { return this; },
        orderBy() { return this; },
        limit() { return this; },
        async get() {
          const page = pages[queryIndex];
          queryIndex += 1;
          calls.queryCount += 1;
          return page;
        },
        doc(documentId) {
          return {
            async get() {
              calls.documents.push({ collection: name, documentId });
              const responses = documentResponses[`${name}/${documentId}`] || [];
              const response = responses.shift();
              if (response === undefined) throw new Error('UNEXPECTED_SYNTHETIC_DOCUMENT_READ');
              return response;
            },
          };
        },
      };
    },
  };
  return { database, calls };
}

test('F09 CloudBase query port composes with physical list orchestration for first and continuation pages', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const {
    createCloudBasePrivateAddressBookListQueryPort,
    CLOUDBASE_PRIVATE_ADDRESS_BOOK_MAX_PAGE_SIZE,
  } = loadTypeScriptModule('apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts');
  const defaultAddressId = 'addr-default';
  const { database, calls } = createSyntheticDatabase([
    { data: [address('addr-c', 1_790_000_000_003), address('addr-b', 1_790_000_000_002), address('addr-a', 1_790_000_000_001)] },
    { data: [address('addr-a', 1_790_000_000_001)] },
  ]);
  const queryOwnerAddressPage = createCloudBasePrivateAddressBookListQueryPort(database);
  const dependencies = {
    maxPageSize: CLOUDBASE_PRIVATE_ADDRESS_BOOK_MAX_PAGE_SIZE,
    resolveAccountId: (trustedScope) => trustedScope === 'trusted:acct-a' ? 'acct-a' : '',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
    getDocument: async (collection, documentId) => {
      if (collection === 'f09_owner_controls') {
        return {
          _id: documentId,
          accountId: 'acct-a',
          defaultAddressId,
          defaultPointerRevision: 7,
          writeFenceId: 'fence-7',
        };
      }
      return documentId === defaultAddressId ? address(defaultAddressId, 50) : null;
    },
    queryOwnerAddressPage,
  };

  const first = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', cursor: null, pageSize: 2,
  }, dependencies);
  assert.deepEqual(first, {
    kind: 'listed',
    pinnedDefault: {
      addressId: defaultAddressId,
      createdAt: 50,
      contact: '小林',
      phone: '13800138000',
      community: '莲花社区',
      detailAddress: '2栋301室',
      remark: '',
    },
    entries: [
      {
        addressId: 'addr-c', createdAt: 1_790_000_000_003, contact: '小林', phone: '13800138000',
        community: '莲花社区', detailAddress: '2栋301室', remark: '',
      },
      {
        addressId: 'addr-b', createdAt: 1_790_000_000_002, contact: '小林', phone: '13800138000',
        community: '莲花社区', detailAddress: '2栋301室', remark: '',
      },
    ],
    nextCursor: { createdAt: 1_790_000_000_002, addressId: 'addr-b', defaultPointerRevision: 7 },
  });

  const second = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a',
    cursor: first.nextCursor,
    pageSize: 2,
  }, dependencies);
  assert.deepEqual(second, {
    kind: 'listed',
    pinnedDefault: null,
    entries: [{
      addressId: 'addr-a',
      createdAt: 1_790_000_000_001,
      contact: '小林',
      phone: '13800138000',
      community: '莲花社区',
      detailAddress: '2栋301室',
      remark: '',
    }],
    nextCursor: null,
  });

  assert.deepEqual(calls.collection, ['f09_address_entries', 'f09_address_entries']);
  assert.deepEqual(calls.limit, [3, 3]);
  assert.deepEqual(calls.order, [
    { field: 'createdAt', direction: 'desc' },
    { field: '_id', direction: 'desc' },
    { field: 'createdAt', direction: 'desc' },
    { field: '_id', direction: 'desc' },
  ]);
  assert.equal(calls.get, 2);
  assert.deepEqual(JSON.parse(QuerySerializer.encodeEJSON(calls.where[0], false)), {
    accountId: 'acct-a',
    _id: { $ne: defaultAddressId },
  });
  assert.deepEqual(JSON.parse(QuerySerializer.encodeEJSON(calls.where[1], false)), {
    $or: [
      {
        accountId: 'acct-a',
        _id: { $ne: defaultAddressId },
        createdAt: { $lt: { $numberLong: '1790000000002' } },
      },
      {
        accountId: 'acct-a',
        createdAt: { $numberLong: '1790000000002' },
        $and: [
          { _id: { $ne: defaultAddressId } },
          { _id: { $lt: 'addr-b' } },
        ],
      },
    ],
  });
});

test('F09 shared list entry rejects page sizes above the storage capability before storage reads', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const calls = { reads: 0, queries: 0 };
  const result = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', cursor: null, pageSize: 1000,
  }, {
    maxPageSize: 999,
    resolveAccountId: () => 'acct-a',
    deriveOwnerControlDocumentId: () => 'owner_acct-a',
    getDocument: async () => {
      calls.reads += 1;
      return null;
    },
    queryOwnerAddressPage: async () => {
      calls.queries += 1;
      return [];
    },
  });

  assert.deepEqual(result, { kind: 'invalid-cursor' });
  assert.deepEqual(calls, { reads: 0, queries: 0 });
});

test('F09 CloudBase document reader composes with list queries for control, default, and revision-bracket reads', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const { createCloudBasePrivateAddressBookDocumentReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts',
  );
  const {
    createCloudBasePrivateAddressBookListQueryPort,
    CLOUDBASE_PRIVATE_ADDRESS_BOOK_MAX_PAGE_SIZE,
  } = loadTypeScriptModule('apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts');
  const defaultAddressId = 'addr-default';
  const ownerControl = {
    _id: 'owner_acct-a', accountId: 'acct-a', defaultAddressId, defaultPointerRevision: 7, writeFenceId: 'fence-7',
  };
  const { database, calls } = createSyntheticDatabaseWithDocuments([
    { data: [address('addr-c', 1_790_000_000_003), address('addr-b', 1_790_000_000_002), address('addr-a', 1_790_000_000_001)] },
    { data: [address('addr-a', 1_790_000_000_001)] },
  ], {
    'f09_owner_controls/owner_acct-a': [
      { data: [ownerControl] }, { data: [ownerControl] },
      { data: [ownerControl] }, { data: [ownerControl] },
    ],
    'f09_address_entries/addr-default': [{ data: [address(defaultAddressId, 50)] }],
  });
  const dependencies = {
    maxPageSize: CLOUDBASE_PRIVATE_ADDRESS_BOOK_MAX_PAGE_SIZE,
    resolveAccountId: (scope) => scope === 'trusted:acct-a' ? 'acct-a' : '',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
    getDocument: createCloudBasePrivateAddressBookDocumentReader(database),
    queryOwnerAddressPage: createCloudBasePrivateAddressBookListQueryPort(database),
  };

  const first = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', cursor: null, pageSize: 2,
  }, dependencies);
  const second = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-a', cursor: first.nextCursor, pageSize: 2,
  }, dependencies);

  assert.equal(first.kind, 'listed');
  assert.equal(first.pinnedDefault.addressId, defaultAddressId);
  assert.deepEqual(first.entries.map((entry) => entry.addressId), ['addr-c', 'addr-b']);
  assert.equal(second.kind, 'listed');
  assert.equal(second.pinnedDefault, null);
  assert.deepEqual(second.entries.map((entry) => entry.addressId), ['addr-a']);
  assert.equal(calls.queryCount, 2);
  assert.deepEqual(calls.documents, [
    { collection: 'f09_owner_controls', documentId: 'owner_acct-a' },
    { collection: 'f09_address_entries', documentId: defaultAddressId },
    { collection: 'f09_owner_controls', documentId: 'owner_acct-a' },
    { collection: 'f09_owner_controls', documentId: 'owner_acct-a' },
    { collection: 'f09_owner_controls', documentId: 'owner_acct-a' },
  ]);
});
