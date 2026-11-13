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
    const match = /^\.\/([a-z-]+)$/.exec(specifier);
    assert.ok(match, `unexpected runtime dependency: ${specifier}`);
    return loadTypeScriptModule(`packages/shared/src/contracts/${match[1]}.ts`, cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

const sample = (addressId, createdAt, marker = addressId) => ({ addressId, createdAt, marker });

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
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: -1 },
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: 1.5 },
    { createdAt: 1, addressId: 'addr-1', defaultPointerRevision: 0, extra: true }]) {
    assert.equal(parsePrivateAddressBookListCursor(input).ok, false, JSON.stringify(input));
  }
});
