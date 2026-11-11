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

function createFakePorts() {
  const events = [];
  const transaction = { marker: 'fake-transaction' };
  const addresses = new Map();
  let pointer = { defaultAddressId: null, revision: 0 };
  return {
    events,
    transaction,
    addresses,
    get pointer() { return pointer; },
    set pointer(value) { pointer = value; },
    ports: {
      sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
      runAtomic: async (work) => {
        events.push('begin');
        const outcome = await work(transaction);
        events.push('commit');
        return outcome;
      },
      claimIdempotency: async (activeTransaction) => {
        assert.equal(activeTransaction, transaction);
        events.push('claim');
        return { kind: 'claimed' };
      },
      saveOriginalResult: async (activeTransaction, saved) => {
        assert.equal(activeTransaction, transaction);
        events.push(['save', saved.result]);
      },
      createAddressId: () => 'address-created',
      readOwnerDefaultPointer: async (activeTransaction, owner) => {
        assert.equal(activeTransaction, transaction);
        assert.equal(owner, 'owner-scope');
        events.push('read-pointer');
        return pointer;
      },
      readOwnerAddress: async (activeTransaction, owner, addressId) => {
        assert.equal(activeTransaction, transaction);
        assert.equal(owner, 'owner-scope');
        events.push('read-address');
        return addresses.get(addressId) ?? null;
      },
      applyMutationPlan: async (activeTransaction, owner, plan) => {
        assert.equal(activeTransaction, transaction);
        assert.equal(owner, 'owner-scope');
        events.push('apply');
        if (plan.address.kind === 'delete') {
          addresses.delete(plan.address.addressId);
        } else {
          addresses.set(plan.address.addressId, {
            addressId: plan.address.addressId,
            version: plan.address.version,
            draft: plan.address.draft,
          });
        }
        pointer = plan.defaultPointer;
      },
    },
  };
}

test('F09 command service plans and applies a create in the idempotency transaction', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const fake = createFakePorts();
  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'request-1',
    operationKey: 'operation-1',
    command: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: { draft, makeDefault: true },
    },
  }, fake.ports);

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'succeeded',
      requestId: 'request-1',
      value: {
        addressId: 'address-created',
        version: 1,
        defaultPointerId: 'address-created',
        defaultPointerRevision: 1,
      },
    },
  });
  assert.deepEqual(fake.events.slice(0, 4), ['begin', 'claim', 'read-pointer', 'apply']);
  assert.deepEqual(fake.events.at(-2), ['save', outcome.result]);
  assert.equal(fake.addresses.get('address-created').version, 1);
  assert.deepEqual(fake.pointer, { defaultAddressId: 'address-created', revision: 1 });
});

test('F09 update applies the next address version and reports the resulting default pointer', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const fake = createFakePorts();
  fake.addresses.set('address-1', { addressId: 'address-1', version: 7, draft });
  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'request-update',
    operationKey: 'operation-update',
    command: {
      operation: 'update',
      expectedVersion: 7,
      expectedDefaultPointerRevision: 0,
      payload: { addressId: 'address-1', draft, makeDefault: true },
    },
  }, fake.ports);

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'succeeded',
      requestId: 'request-update',
      value: {
        addressId: 'address-1',
        version: 8,
        defaultPointerId: 'address-1',
        defaultPointerRevision: 1,
      },
    },
  });
  assert.equal(fake.addresses.get('address-1').version, 8);
  assert.deepEqual(fake.pointer, { defaultAddressId: 'address-1', revision: 1 });
});

test('F09 version conflicts are returned and saved without applying a mutation', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const fake = createFakePorts();
  fake.addresses.set('address-1', { addressId: 'address-1', version: 2, draft });
  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'request-conflict',
    operationKey: 'operation-conflict',
    command: {
      operation: 'update',
      expectedVersion: 1,
      expectedDefaultPointerRevision: 0,
      payload: { addressId: 'address-1', draft, makeDefault: false },
    },
  }, fake.ports);

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'rejected',
      requestId: 'request-conflict',
      error: {
        category: 'version-conflict',
        code: 'ADDRESS_VERSION_CONFLICT',
        requestId: 'request-conflict',
      },
    },
  });
  assert.equal(fake.events.includes('apply'), false);
  assert.equal(fake.addresses.get('address-1').version, 2);
});

test('F09 stale default-pointer revisions use the generic version-conflict category', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const fake = createFakePorts();
  fake.addresses.set('address-1', { addressId: 'address-1', version: 2, draft });
  fake.pointer = { defaultAddressId: 'address-2', revision: 4 };
  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'request-pointer-conflict',
    operationKey: 'operation-pointer-conflict',
    command: {
      operation: 'update',
      expectedVersion: 2,
      expectedDefaultPointerRevision: 3,
      payload: { addressId: 'address-1', draft, makeDefault: true },
    },
  }, fake.ports);

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'rejected',
      requestId: 'request-pointer-conflict',
      error: {
        category: 'version-conflict',
        code: 'DEFAULT_POINTER_REVISION_CONFLICT',
        requestId: 'request-pointer-conflict',
      },
    },
  });
  assert.equal(fake.events.includes('apply'), false);
  assert.deepEqual(fake.pointer, { defaultAddressId: 'address-2', revision: 4 });
});

test('F09 delete returns a compact result and clears only the selected default pointer', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const fake = createFakePorts();
  fake.addresses.set('address-1', { addressId: 'address-1', version: 2, draft });
  fake.pointer = { defaultAddressId: 'address-1', revision: 3 };
  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'request-delete',
    operationKey: 'operation-delete',
    command: {
      operation: 'delete',
      expectedVersion: 2,
      expectedDefaultPointerRevision: 3,
      payload: { addressId: 'address-1' },
    },
  }, fake.ports);

  assert.deepEqual(outcome, {
    kind: 'executed',
    result: {
      status: 'succeeded',
      requestId: 'request-delete',
      value: {
        deletedAddressId: 'address-1',
        defaultPointerId: null,
        defaultPointerRevision: 4,
      },
    },
  });
  assert.equal(fake.addresses.has('address-1'), false);
  assert.deepEqual(fake.pointer, { defaultAddressId: null, revision: 4 });
});

test('F09 replay skips owner reads, ID allocation and mutation', async () => {
  const { executePrivateAddressBookCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-service.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const fake = createFakePorts();
  const command = {
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: { draft, makeDefault: true },
  };
  const hash = (input) => createHash('sha256').update(input, 'utf8').digest('hex');
  const digest = createPrivateAddressBookCommandPayloadDigest(command, hash);
  const originalResult = {
    status: 'succeeded',
    requestId: 'original-request',
    value: {
      addressId: 'original-address',
      version: 1,
      defaultPointerId: 'original-address',
      defaultPointerRevision: 1,
    },
  };
  let idAllocations = 0;
  fake.ports.claimIdempotency = async () => ({
    kind: 'existing',
    outcome: { payloadDigest: digest.digest, originalResult },
  });
  fake.ports.createAddressId = () => {
    idAllocations += 1;
    return 'should-not-be-allocated';
  };
  fake.ports.readOwnerDefaultPointer = async () => {
    throw new Error('replay must not read the owner pointer');
  };
  fake.ports.readOwnerAddress = async () => {
    throw new Error('replay must not read an address');
  };

  const outcome = await executePrivateAddressBookCommand({
    trustedOwnerScope: 'owner-scope',
    requestId: 'replayed-request',
    operationKey: 'operation-1',
    command,
  }, fake.ports);

  assert.deepEqual(outcome, { kind: 'replayed', result: originalResult });
  assert.equal(idAllocations, 0);
  assert.equal(fake.events.includes('apply'), false);
});
