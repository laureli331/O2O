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
  const module = { exports: {} };
  cache.set(filePath, module);
  const localRequire = (specifier) => {
    if (specifier === 'node:crypto') return require('node:crypto');
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

const sample = (addressId, createdAt, marker = addressId) => ({ addressId, createdAt, marker });

test('F09 address IDs use only the confirmed ASCII-safe alphabet', () => {
  const { isPrivateAddressBookAddressId } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book.ts',
  );

  assert.equal(isPrivateAddressBookAddressId('AZaz09_-'), true);
  for (const addressId of ['', 'addr/1', 'addr.1', 'addr 1', '地址-1', 'addr-1\n', '𐐀']) {
    assert.equal(isPrivateAddressBookAddressId(addressId), false, JSON.stringify(addressId));
  }
});

test('F09 list candidate sorts default first then createdAt and addressId descending', () => {
  const { orderPrivateAddressBookListEntries } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-list.ts',
  );
  const rows = [sample('addr-a', 10), sample('addr-z', 10), sample('addr-old', 9), sample('addr-default', 1)];

  assert.deepEqual(orderPrivateAddressBookListEntries(rows, 'addr-default'), {
    pinnedDefault: sample('addr-default', 1),
    entries: [sample('addr-z', 10), sample('addr-a', 10), sample('addr-old', 9)],
  });
  assert.deepEqual(orderPrivateAddressBookListEntries(rows, null), {
    pinnedDefault: null,
    entries: [sample('addr-z', 10), sample('addr-a', 10), sample('addr-old', 9), sample('addr-default', 1)],
  });
});

test('F09 keyset cursor keeps tied timestamps stable and excludes its exact boundary', () => {
  const { isPrivateAddressBookEntryAfterCursor } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-list.ts',
  );
  const cursor = { createdAt: 10, addressId: 'addr-z' };

  assert.equal(isPrivateAddressBookEntryAfterCursor(sample('addr-y', 10), cursor), true);
  assert.equal(isPrivateAddressBookEntryAfterCursor(sample('addr-a', 10), cursor), true);
  assert.equal(isPrivateAddressBookEntryAfterCursor(sample('addr-z', 10), cursor), false);
  assert.equal(isPrivateAddressBookEntryAfterCursor(sample('addr-newer', 11), cursor), false);
  assert.equal(isPrivateAddressBookEntryAfterCursor(sample('addr-older', 9), cursor), true);
});

test('F09 list cursor parser rejects malformed, unsafe and noncanonical cursors', () => {
  const { parsePrivateAddressBookListCursor } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-list.ts',
  );

  assert.deepEqual(parsePrivateAddressBookListCursor({ createdAt: 0, addressId: 'addr-1', defaultPointerRevision: 0 }), {
    ok: true,
    value: { createdAt: 0, addressId: 'addr-1', defaultPointerRevision: 0 },
  });
  for (const input of [null, [], {}, { createdAt: -1, addressId: 'addr-1', defaultPointerRevision: 0 },
    { createdAt: 1.5, addressId: 'addr-1', defaultPointerRevision: 0 },
    { createdAt: Number.MAX_SAFE_INTEGER + 1, addressId: 'addr-1', defaultPointerRevision: 0 },
    { createdAt: 1, addressId: ' ', defaultPointerRevision: 0 },
    { createdAt: 1, addressId: '地址-1', defaultPointerRevision: 0 },
    { createdAt: 1, addressId: 'addr/1', defaultPointerRevision: 0 },
    { createdAt: 1, addressId: 'addr-1\n', defaultPointerRevision: 0 },
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: -1 },
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: 1.5 },
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: 0, extra: true }]) {
    assert.equal(parsePrivateAddressBookListCursor(input).ok, false, JSON.stringify(input));
  }
});

test('F09 list service pins default and emits a revision-bound next keyset cursor', async () => {
  const { listPrivateAddressBookEntries } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-list-service.ts',
  );
  const calls = [];
  const rows = [sample('addr-c', 8), sample('addr-b', 7), sample('addr-a', 6)];
  const result = await listPrivateAddressBookEntries({
    trustedOwnerScope: 'trusted:acct-1',
    cursor: null,
    pageSize: 2,
  }, {
    maxPageSize: 999,
    resolveAccountId: (scope) => scope === 'trusted:acct-1' ? 'acct-1' : '',
    readOwnerDefaultPointer: async (accountId) => {
      calls.push({ kind: 'pointer', accountId });
      return { defaultAddressId: 'addr-default', revision: 4 };
    },
    readOwnerAddress: async (accountId, addressId) => {
      calls.push({ kind: 'default', accountId, addressId });
      return sample(addressId, 2, 'pinned');
    },
    queryOwnerAddressPage: async (query) => {
      calls.push({ kind: 'query', ...query });
      return rows;
    },
  });

  assert.deepEqual(result, {
    kind: 'listed',
    pinnedDefault: sample('addr-default', 2, 'pinned'),
    entries: [sample('addr-c', 8), sample('addr-b', 7)],
    nextCursor: { createdAt: 7, addressId: 'addr-b', defaultPointerRevision: 4 },
  });
  assert.deepEqual(calls, [
    { kind: 'pointer', accountId: 'acct-1' },
    { kind: 'default', accountId: 'acct-1', addressId: 'addr-default' },
    {
      kind: 'query', accountId: 'acct-1', excludeAddressId: 'addr-default', after: null, limit: 3,
    },
    { kind: 'pointer', accountId: 'acct-1' },
  ]);
});

test('F09 list discards first or continuation pages when the default pointer changes during the query', async () => {
  const { listPrivateAddressBookEntries } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-list-service.ts',
  );

  for (const cursor of [
    null,
    { createdAt: 7, addressId: 'addr-b', defaultPointerRevision: 7 },
  ]) {
    let pointerReads = 0;
    let queryCalls = 0;
    const result = await listPrivateAddressBookEntries({
      trustedOwnerScope: 'trusted:acct-1', cursor, pageSize: 2,
    }, {
      maxPageSize: 999,
      resolveAccountId: () => 'acct-1',
      readOwnerDefaultPointer: async () => {
        pointerReads += 1;
        return { defaultAddressId: 'addr-default', revision: pointerReads === 1 ? 7 : 8 };
      },
      readOwnerAddress: async (_accountId, addressId) => sample(addressId, 1),
      queryOwnerAddressPage: async () => {
        queryCalls += 1;
        return [sample('addr-a', 6)];
      },
    });

    assert.deepEqual(result, { kind: 'stale-cursor' });
    assert.equal(pointerReads, 2);
    assert.equal(queryCalls, 1);
  }
});

test('F09 list service continues after the cursor and rejects stale pointer revisions before querying', async () => {
  const { listPrivateAddressBookEntries } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-list-service.ts',
  );
  let queryCalls = 0;
  const ports = {
    maxPageSize: 999,
    resolveAccountId: () => 'acct-1',
    readOwnerDefaultPointer: async () => ({ defaultAddressId: 'addr-default', revision: 5 }),
    readOwnerAddress: async (_accountId, addressId) => sample(addressId, 1),
    queryOwnerAddressPage: async (query) => {
      queryCalls += 1;
      assert.deepEqual(query.after, { createdAt: 7, addressId: 'addr-b' });
      assert.equal(query.excludeAddressId, 'addr-default');
      return [sample('addr-a', 6)];
    },
  };

  const continued = await listPrivateAddressBookEntries({
    trustedOwnerScope: 'trusted:acct-1',
    cursor: { createdAt: 7, addressId: 'addr-b', defaultPointerRevision: 5 },
    pageSize: 2,
  }, ports);
  assert.deepEqual(continued, {
    kind: 'listed',
    pinnedDefault: null,
    entries: [sample('addr-a', 6)],
    nextCursor: null,
  });

  const stale = await listPrivateAddressBookEntries({
    trustedOwnerScope: 'trusted:acct-1',
    cursor: { createdAt: 7, addressId: 'addr-b', defaultPointerRevision: 4 },
    pageSize: 2,
  }, ports);
  assert.deepEqual(stale, { kind: 'stale-cursor' });
  assert.equal(queryCalls, 1);
});

test('F09 list service fails closed on invalid context, pointer target and query ordering', async () => {
  const { listPrivateAddressBookEntries } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-list-service.ts',
  );
  const base = {
    maxPageSize: 999,
    resolveAccountId: () => 'acct-1',
    readOwnerDefaultPointer: async () => ({ defaultAddressId: null, revision: 0 }),
    readOwnerAddress: async () => null,
    queryOwnerAddressPage: async () => [sample('addr-a', 1)],
  };
  assert.deepEqual(await listPrivateAddressBookEntries({
    trustedOwnerScope: 'untrusted', cursor: null, pageSize: 1,
  }, { ...base, resolveAccountId: () => '' }), { kind: 'invalid-context' });
  assert.deepEqual(await listPrivateAddressBookEntries({
    trustedOwnerScope: 'trusted:acct-1', cursor: null, pageSize: 1,
  }, { ...base, readOwnerDefaultPointer: async () => ({ defaultAddressId: 'addr-default', revision: 0 }) }), {
    kind: 'invalid-state',
  });
  assert.deepEqual(await listPrivateAddressBookEntries({
    trustedOwnerScope: 'trusted:acct-1', cursor: null, pageSize: 1,
  }, { ...base, queryOwnerAddressPage: async () => [sample('addr-z', 1), sample('addr-a', 2)] }), {
    kind: 'invalid-state',
  });
});

test('F09 SDK-neutral list adapter enforces owner mapping and maps physical documents', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const document = (id, accountId, createdAt) => ({
    _id: id,
    accountId,
    version: 1,
    createdAt,
    contact: '小林',
    phone: '13800138000',
    community: '莲花社区',
    detailAddress: '2栋301室',
    remark: '',
  });
  const calls = [];
  const result = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-1',
    cursor: null,
    pageSize: 1,
  }, {
    maxPageSize: 999,
    resolveAccountId: (scope) => scope === 'trusted:acct-1' ? 'acct-1' : '',
    deriveOwnerControlDocumentId: (accountId) => `owner_${accountId}`,
    getDocument: async (collection, id) => {
      calls.push({ kind: 'get', collection, id });
      if (collection === 'f09_owner_controls') {
        return {
          _id: id,
          accountId: 'acct-1',
          defaultAddressId: 'addr-default',
          defaultPointerRevision: 3,
          writeFenceId: 'fence-1',
        };
      }
      return document('addr-default', 'acct-1', 1);
    },
    queryOwnerAddressPage: async (query) => {
      calls.push({ kind: 'query', ...query });
      return [document('addr-new', 'acct-1', 9), document('addr-foreign', 'acct-other', 8)];
    },
  });
  assert.deepEqual(result, { kind: 'invalid-state' });
  assert.deepEqual(calls, [
    { kind: 'get', collection: 'f09_owner_controls', id: 'owner_acct-1' },
    { kind: 'get', collection: 'f09_address_entries', id: 'addr-default' },
    {
      kind: 'query', accountId: 'acct-1', excludeAddressId: 'addr-default', after: null, limit: 2,
    },
  ]);
});

test('F09 physical list adapter defaults to the shared owner-control ID candidate', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const { createPrivateAddressBookOwnerControlDocumentId } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-owner-control-id.ts',
  );
  const accountId = 'acct-1';
  const ownerControlId = createPrivateAddressBookOwnerControlDocumentId(accountId);
  const reads = [];

  const result = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-1', cursor: null, pageSize: 1,
  }, {
    maxPageSize: 999,
    resolveAccountId: () => accountId,
    getDocument: async (collection, documentId) => {
      reads.push({ collection, documentId });
      return null;
    },
    queryOwnerAddressPage: async () => [],
  });

  assert.equal(result.kind, 'listed');
  assert.deepEqual(reads, [
    { collection: 'f09_owner_controls', documentId: ownerControlId },
    { collection: 'f09_owner_controls', documentId: ownerControlId },
  ]);
});

test('F09 physical list adapter maps a pinned default and carries the query boundary', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  const document = (id, createdAt) => ({
    _id: id,
    accountId: 'acct-1',
    version: 1,
    createdAt,
    contact: '小林',
    phone: '13800138000',
    community: '莲花社区',
    detailAddress: '2栋301室',
    remark: '',
  });
  const queries = [];
  let ownerControlReads = 0;
  const result = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-1', cursor: null, pageSize: 1,
  }, {
    maxPageSize: 999,
    resolveAccountId: () => 'acct-1',
    deriveOwnerControlDocumentId: () => 'owner_acct-1',
    getDocument: async (collection) => {
      if (collection === 'f09_owner_controls') {
        ownerControlReads += 1;
        return {
          _id: 'owner_acct-1', accountId: 'acct-1', defaultAddressId: 'addr-default',
          defaultPointerRevision: 2, writeFenceId: 'fence-1',
        };
      }
      return document('addr-default', 1);
    },
    queryOwnerAddressPage: async (query) => {
      queries.push(query);
      return [document('addr-new', 9), document('addr-old', 8)];
    },
  });
  assert.deepEqual(result, {
    kind: 'listed',
    pinnedDefault: {
      addressId: 'addr-default', createdAt: 1, contact: '小林', phone: '13800138000',
      community: '莲花社区', detailAddress: '2栋301室', remark: '',
    },
    entries: [{
      addressId: 'addr-new', createdAt: 9, contact: '小林', phone: '13800138000',
      community: '莲花社区', detailAddress: '2栋301室', remark: '',
    }],
    nextCursor: { createdAt: 9, addressId: 'addr-new', defaultPointerRevision: 2 },
  });
  assert.deepEqual(queries, [{
    accountId: 'acct-1', excludeAddressId: 'addr-default', after: null, limit: 2,
  }]);
  assert.equal(ownerControlReads, 2);
});

test('F09 physical list adapter refuses stale cursor before issuing the address query', async () => {
  const { listPrivateAddressBookWithPhysicalStore } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts',
  );
  let queryCalls = 0;
  const result = await listPrivateAddressBookWithPhysicalStore({
    trustedOwnerScope: 'trusted:acct-1',
    cursor: { createdAt: 4, addressId: 'addr-4', defaultPointerRevision: 1 },
    pageSize: 2,
  }, {
    maxPageSize: 999,
    resolveAccountId: () => 'acct-1',
    deriveOwnerControlDocumentId: () => 'owner_acct-1',
    getDocument: async () => ({
      _id: 'owner_acct-1', accountId: 'acct-1', defaultAddressId: null,
      defaultPointerRevision: 2, writeFenceId: 'fence-2',
    }),
    queryOwnerAddressPage: async () => {
      queryCalls += 1;
      return [];
    },
  });
  assert.deepEqual(result, { kind: 'stale-cursor' });
  assert.equal(queryCalls, 0);
});
