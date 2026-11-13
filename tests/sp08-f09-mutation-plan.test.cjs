'use strict';

const assert = require('node:assert/strict');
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
    const moduleFile = fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts');
    return loadTypeScriptModule(path.relative(root, moduleFile), cache);
  };

  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

const draft = {
  contact: '张三',
  phone: '13800138000',
  community: '湘阴渡社区',
  detailAddress: '1号楼101室',
  remark: '',
};

test('F09 create plans version 1 and leaves a non-default pointer unchanged', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );

  assert.deepEqual(planPrivateAddressBookCommandMutation({
    command: { operation: 'create', payload: { draft, makeDefault: false } },
    currentAddress: null,
    newAddressId: 'opaque-address-id',
    defaultPointer: { defaultAddressId: 'existing-address', revision: 4 },
  }), {
    kind: 'planned',
    address: { kind: 'create', addressId: 'opaque-address-id', version: 1, draft },
    defaultPointer: { defaultAddressId: 'existing-address', revision: 4 },
  });
});

test('F09 create-default checks the observed pointer revision and increments only on change', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );
  const input = {
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 4,
      payload: { draft, makeDefault: true },
    },
    currentAddress: null,
    newAddressId: 'new-address',
    defaultPointer: { defaultAddressId: 'existing-address', revision: 4 },
  };

  assert.deepEqual(planPrivateAddressBookCommandMutation(input), {
    kind: 'planned',
    address: { kind: 'create', addressId: 'new-address', version: 1, draft },
    defaultPointer: { defaultAddressId: 'new-address', revision: 5 },
  });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...input,
    command: { ...input.command, expectedDefaultPointerRevision: 3 },
  }), { kind: 'conflict', target: 'default-pointer-revision' });
});

test('F09 create does not accept an already-referenced address ID as a new address', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );
  const input = {
    command: { operation: 'create', payload: { draft, makeDefault: false } },
    currentAddress: null,
    newAddressId: 'existing-address',
    defaultPointer: { defaultAddressId: 'existing-address', revision: 4 },
  };

  assert.deepEqual(planPrivateAddressBookCommandMutation(input), {
    kind: 'invalid-state', target: 'new-address-id',
  });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...input,
    newAddressId: '地址-1',
    defaultPointer: { defaultAddressId: null, revision: 0 },
  }), { kind: 'invalid-state', target: 'new-address-id' });
});

test('F09 update checks both observed versions and increments the address version', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );
  const input = {
    command: {
      operation: 'update',
      expectedVersion: 7,
      expectedDefaultPointerRevision: 4,
      payload: { addressId: 'address-1', draft, makeDefault: false },
    },
    currentAddress: { addressId: 'address-1', version: 7, draft },
    defaultPointer: { defaultAddressId: 'address-2', revision: 4 },
  };

  assert.deepEqual(planPrivateAddressBookCommandMutation(input), {
    kind: 'planned',
    address: { kind: 'update', addressId: 'address-1', version: 8, draft },
    defaultPointer: { defaultAddressId: 'address-2', revision: 4 },
  });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...input,
    currentAddress: { ...input.currentAddress, version: 8 },
  }), { kind: 'conflict', target: 'address-version' });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...input,
    defaultPointer: { ...input.defaultPointer, revision: 5 },
  }), { kind: 'conflict', target: 'default-pointer-revision' });
});

test('F09 deleting the default clears its pointer without promoting another address', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );

  assert.deepEqual(planPrivateAddressBookCommandMutation({
    command: {
      operation: 'delete',
      expectedVersion: 2,
      expectedDefaultPointerRevision: 9,
      payload: { addressId: 'address-1' },
    },
    currentAddress: { addressId: 'address-1', version: 2, draft },
    defaultPointer: { defaultAddressId: 'address-1', revision: 9 },
  }), {
    kind: 'planned',
    address: { kind: 'delete', addressId: 'address-1' },
    defaultPointer: { defaultAddressId: null, revision: 10 },
  });
});

test('F09 revisions never wrap at MAX_SAFE_INTEGER and malformed stored versions are rejected', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );
  const updateInput = {
    command: {
      operation: 'update',
      expectedVersion: Number.MAX_SAFE_INTEGER,
      expectedDefaultPointerRevision: Number.MAX_SAFE_INTEGER,
      payload: { addressId: 'address-1', draft, makeDefault: true },
    },
    currentAddress: { addressId: 'address-1', version: Number.MAX_SAFE_INTEGER, draft },
    defaultPointer: { defaultAddressId: 'address-1', revision: Number.MAX_SAFE_INTEGER },
  };

  assert.deepEqual(planPrivateAddressBookCommandMutation(updateInput), {
    kind: 'revision-exhausted', target: 'address-version',
  });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...updateInput,
    command: { ...updateInput.command, expectedVersion: 1 },
    currentAddress: { ...updateInput.currentAddress, version: 1 },
    defaultPointer: { defaultAddressId: null, revision: Number.MAX_SAFE_INTEGER },
  }), { kind: 'revision-exhausted', target: 'default-pointer-revision' });
  assert.deepEqual(planPrivateAddressBookCommandMutation({
    ...updateInput,
    command: { ...updateInput.command, expectedVersion: Number.MAX_SAFE_INTEGER },
    currentAddress: { ...updateInput.currentAddress, version: 1.5 },
  }), { kind: 'invalid-state', target: 'address-version' });
});

test('F09 unchanged default pointer does not increment an exhausted pointer revision', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );

  assert.deepEqual(planPrivateAddressBookCommandMutation({
    command: {
      operation: 'update',
      expectedVersion: 3,
      expectedDefaultPointerRevision: Number.MAX_SAFE_INTEGER,
      payload: { addressId: 'address-1', draft, makeDefault: true },
    },
    currentAddress: { addressId: 'address-1', version: 3, draft },
    defaultPointer: { defaultAddressId: 'address-1', revision: Number.MAX_SAFE_INTEGER },
  }), {
    kind: 'planned',
    address: { kind: 'update', addressId: 'address-1', version: 4, draft },
    defaultPointer: { defaultAddressId: 'address-1', revision: Number.MAX_SAFE_INTEGER },
  });
});

test('F09 mutation planner refuses a loaded address that differs from the command target', () => {
  const { planPrivateAddressBookCommandMutation } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-mutation-plan.ts',
  );

  assert.deepEqual(planPrivateAddressBookCommandMutation({
    command: {
      operation: 'delete',
      expectedVersion: 1,
      expectedDefaultPointerRevision: 0,
      payload: { addressId: 'requested-address' },
    },
    currentAddress: { addressId: 'different-address', version: 1, draft },
    defaultPointer: { defaultAddressId: null, revision: 0 },
  }), { kind: 'invalid-state', target: 'address-id' });
});
