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
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: filePath,
  }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module);
  const localRequire = (specifier) => {
    const match = /^\.\.\/\.\.\/\.\.\/\.\.\/packages\/shared\/src\/contracts\/([a-z-]+)$/.exec(specifier);
    assert.ok(match, `unexpected runtime dependency: ${specifier}`);
    return loadTypeScriptModule(`packages/shared/src/contracts/${match[1]}.ts`, cache);
  };

  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

const normalizedDraft = {
  contact: '小林',
  phone: '13800138000',
  community: '莲花社区',
  detailAddress: '2栋301室',
  remark: '',
};

test('F09 address document encoder normalizes the accepted fields and version', () => {
  const { createPrivateAddressBookAddressDocument } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-documents.ts',
  );

  assert.deepEqual(createPrivateAddressBookAddressDocument(
    'addr_test_1',
    'acct_test_1',
    1,
    { ...normalizedDraft, contact: ' 小林 ' },
    1_800_000_000_123,
  ), {
    _id: 'addr_test_1',
    accountId: 'acct_test_1',
    version: 1,
    createdAt: 1_800_000_000_123,
    ...normalizedDraft,
  });
  for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', 'acct_test_1', version, normalizedDraft, 1_800_000_000_123), null);
  }
  assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', 'acct_test_1', 1, normalizedDraft, -1), null);
  assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', 'acct_test_1', 1, normalizedDraft, 1.5), null);
  assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', 'acct_test_1', 1, normalizedDraft, Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(createPrivateAddressBookAddressDocument('', 'acct_test_1', 1, normalizedDraft, 1_800_000_000_123), null);
  assert.equal(createPrivateAddressBookAddressDocument('地址-1', 'acct_test_1', 1, normalizedDraft, 1_800_000_000_123), null);
  assert.equal(createPrivateAddressBookAddressDocument('addr/1', 'acct_test_1', 1, normalizedDraft, 1_800_000_000_123), null);
  assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', ' ', 1, normalizedDraft, 1_800_000_000_123), null);
  assert.equal(createPrivateAddressBookAddressDocument('addr_test_1', 'acct_test_1', 1, { ...normalizedDraft, extra: true }, 1_800_000_000_123), null);
});

test('F09 address document parser rejects malformed, noncanonical, and unexpected persisted fields', () => {
  const { parsePrivateAddressBookAddressDocument } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-documents.ts',
  );
  const address = {
    _id: 'addr_test_1',
    accountId: 'acct_test_1',
    version: 3,
    createdAt: 1_800_000_000_123,
    ...normalizedDraft,
  };

  assert.deepEqual(parsePrivateAddressBookAddressDocument(address), address);
  assert.equal(parsePrivateAddressBookAddressDocument({ ...address, version: Number.MAX_SAFE_INTEGER + 1 }), null);
  assert.equal(parsePrivateAddressBookAddressDocument({ ...address, _id: '地址-1' }), null);
  assert.equal(parsePrivateAddressBookAddressDocument({ ...address, phone: '1380013800x' }), null);
  assert.equal(parsePrivateAddressBookAddressDocument({ ...address, contact: ' 小林 ' }), null);
  assert.equal(parsePrivateAddressBookAddressDocument({ ...address, ownerId: 'attacker' }), null);
});

test('F09 owner control parser validates pointer and revision shape without claiming target ownership', () => {
  const { parsePrivateAddressBookOwnerControlDocument } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-documents.ts',
  );
  const control = {
    _id: 'owner_test_1',
    accountId: 'acct_test_1',
    defaultAddressId: null,
    defaultPointerRevision: 0,
    writeFenceId: 'fence_test_1',
  };

  assert.deepEqual(parsePrivateAddressBookOwnerControlDocument(control), control);
  assert.deepEqual(parsePrivateAddressBookOwnerControlDocument({
    ...control,
    defaultAddressId: 'addr_test_1',
    defaultPointerRevision: 8,
  }), { ...control, defaultAddressId: 'addr_test_1', defaultPointerRevision: 8 });
  assert.equal(parsePrivateAddressBookOwnerControlDocument({ ...control, defaultPointerRevision: -1 }), null);
  assert.equal(parsePrivateAddressBookOwnerControlDocument({ ...control, defaultPointerRevision: 1.25 }), null);
  assert.equal(parsePrivateAddressBookOwnerControlDocument({ ...control, defaultAddressId: '' }), null);
  assert.equal(parsePrivateAddressBookOwnerControlDocument({ ...control, defaultAddressId: '地址-1' }), null);
  assert.equal(parsePrivateAddressBookOwnerControlDocument({ ...control, extra: 1 }), null);
});

test('F09 idempotency parser keeps only the digest and validated original result envelope', () => {
  const { parsePrivateAddressBookIdempotencyDocument } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-documents.ts',
  );
  const record = {
    _id: `idem_v1_${'a'.repeat(64)}`,
    payloadDigest: 'b'.repeat(64),
    originalResult: {
      status: 'succeeded',
      requestId: 'request_test_1',
      value: {
        addressId: 'addr_test_1',
        version: 1,
        defaultPointerId: null,
        defaultPointerRevision: 0,
      },
    },
  };

  assert.deepEqual(parsePrivateAddressBookIdempotencyDocument(record), record);
  assert.deepEqual(parsePrivateAddressBookIdempotencyDocument({
    ...record,
    originalResult: {
      status: 'rejected',
      requestId: 'request_test_2',
      error: { category: 'business-rejected', code: 'ADDRESS_NOT_FOUND', requestId: 'request_test_2' },
    },
  })?.originalResult, {
    status: 'rejected',
    requestId: 'request_test_2',
    error: { category: 'business-rejected', code: 'ADDRESS_NOT_FOUND', requestId: 'request_test_2' },
  });
  assert.equal(parsePrivateAddressBookIdempotencyDocument({ ...record, payloadDigest: 'B'.repeat(64) }), null);
  assert.equal(parsePrivateAddressBookIdempotencyDocument({ ...record, originalResult: { status: 'unknown', requestId: 'x', value: 1 } }), null);
  assert.equal(parsePrivateAddressBookIdempotencyDocument({
    ...record,
    originalResult: {
      status: 'succeeded',
      requestId: 'request_test_1',
      value: { ...record.originalResult.value, contact: 'should-not-persist' },
    },
  }), null);
  assert.equal(parsePrivateAddressBookIdempotencyDocument({ ...record, operationKey: 'should-not-persist' }), null);
});

test('F09 physical document codec uses only shared pure contracts and performs no SDK or network calls', () => {
  const source = fs.readFileSync(
    path.join(root, 'apps/cloud-functions/src/adapters/private-address-book-documents.ts'),
    'utf8',
  );

  assert.match(source, /parsePrivateAddressBookEntryDraft/);
  assert.match(source, /parseCommandResult/);
  assert.doesNotMatch(source, /@cloudbase\/node-sdk|wx-server-sdk|fetch\s*\(|https?:\/\//);
});
