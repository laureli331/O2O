'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const unresolvedPath = path.resolve(root, relativePath);
  const filePath = unresolvedPath.endsWith('.ts') ? unresolvedPath : `${unresolvedPath}.ts`;
  if (cache.has(filePath)) return cache.get(filePath);

  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: filePath,
  }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module.exports);

  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const moduleFile = fs.existsSync(`${resolved}.ts`)
      ? `${resolved}.ts`
      : path.join(resolved, 'index.ts');
    return loadTypeScriptModule(path.relative(root, moduleFile), cache);
  };

  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

const validDraft = {
  contact: '张三',
  phone: '13800138000',
  community: '湘阴渡社区',
  detailAddress: '1号楼101室',
};

test('F09 pointer revision follows the confirmed command precondition scope', () => {
  const { parsePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );

  assert.equal(parsePrivateAddressBookCommand({
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: { draft: validDraft, makeDefault: true },
  }).ok, true);
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'create',
    payload: { draft: validDraft, makeDefault: false },
  }).ok, true);
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'update',
    expectedVersion: 1,
    expectedDefaultPointerRevision: 4,
    payload: { addressId: 'addr-1', draft: validDraft, makeDefault: false },
  }).ok, true);
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: 1,
    expectedDefaultPointerRevision: 5,
    payload: { addressId: 'addr-1' },
  }).ok, true);
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: 1,
    expectedDefaultPointerRevision: 5,
    payload: { addressId: '地址-1' },
  }).ok, false);

  assert.deepEqual(parsePrivateAddressBookCommand({
    operation: 'create',
    payload: { draft: validDraft, makeDefault: true },
  }), {
    ok: false,
    reason: { code: 'missing-field', field: 'expectedDefaultPointerRevision' },
  });
  assert.deepEqual(parsePrivateAddressBookCommand({
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: { draft: validDraft, makeDefault: false },
  }), {
    ok: false,
    reason: { code: 'unexpected-field', field: 'expectedDefaultPointerRevision' },
  });
  for (const input of [
    { operation: 'update', expectedVersion: 1, payload: { addressId: 'addr-1', draft: validDraft, makeDefault: false } },
    { operation: 'delete', expectedVersion: 1, payload: { addressId: 'addr-1' } },
  ]) {
    assert.deepEqual(parsePrivateAddressBookCommand(input), {
      ok: false,
      reason: { code: 'missing-field', field: 'expectedDefaultPointerRevision' },
    });
  }
});

test('F09 pointer revision accepts nonnegative safe integers and rejects malformed values', () => {
  const { parsePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const invalidRevisions = [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    '0',
    null,
  ];

  assert.equal(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: 1,
    expectedDefaultPointerRevision: 0,
    payload: { addressId: 'addr-1' },
  }).ok, true);
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: 1,
    expectedDefaultPointerRevision: Number.MAX_SAFE_INTEGER,
    payload: { addressId: 'addr-1' },
  }).ok, true);

  for (const expectedDefaultPointerRevision of invalidRevisions) {
    assert.deepEqual(parsePrivateAddressBookCommand({
      operation: 'delete',
      expectedVersion: 1,
      expectedDefaultPointerRevision,
      payload: { addressId: 'addr-1' },
    }), {
      ok: false,
      reason: { code: 'invalid-default-pointer-revision' },
    });
  }
});

test('F09 pointer revision participates in the normalized command payload digest', () => {
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const hashInputs = [];
  const hash = (input) => {
    hashInputs.push(input);
    return createHash('sha256').update(input, 'utf8').digest('hex');
  };
  const command = {
    operation: 'update',
    expectedVersion: 1,
    expectedDefaultPointerRevision: 7,
    payload: { addressId: 'addr-1', draft: validDraft, makeDefault: false },
  };

  const first = createPrivateAddressBookCommandPayloadDigest(command, hash);
  const same = createPrivateAddressBookCommandPayloadDigest({
    ...command,
    expectedDefaultPointerRevision: 7,
  }, hash);
  const staleSnapshot = createPrivateAddressBookCommandPayloadDigest({
    ...command,
    expectedDefaultPointerRevision: 8,
  }, hash);

  assert.equal(first.ok, true);
  assert.deepEqual(same, first);
  assert.notEqual(staleSnapshot.digest, first.digest);
  assert.notEqual(hashInputs[0], hashInputs[2]);
  assert.match(hashInputs[0], /"expectedDefaultPointerRevision":7/);
  assert.match(hashInputs[2], /"expectedDefaultPointerRevision":8/);
});
