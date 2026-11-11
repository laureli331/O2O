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
    if (specifier === 'node:crypto') return require(specifier);
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const moduleFile = fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts');
    return loadTypeScriptModule(path.relative(root, moduleFile), cache);
  };

  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

function createCommand(contact = '张三') {
  return {
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: {
      draft: {
        contact,
        phone: '13800138000',
        community: '湘阴渡社区',
        detailAddress: '1号楼101室',
        remark: '',
      },
      makeDefault: true,
    },
  };
}

test('F09 new command applies and stores its original result inside the same atomic callback', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  const events = [];
  const transaction = { marker: 'same-transaction' };
  const result = { status: 'succeeded', requestId: 'request-1', value: { addressId: 'addr-1', version: 1 } };

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-1',
    operationKey: 'key-1',
    command: createCommand(),
  }, {
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    runAtomic: async (work) => {
      events.push('begin');
      const value = await work(transaction);
      events.push('commit');
      return value;
    },
    claimIdempotency: async (activeTransaction, claim) => {
      assert.equal(activeTransaction, transaction);
      assert.match(claim.documentId, /^idem_v1_[a-f0-9]{64}$/);
      events.push('claim');
      return { kind: 'claimed' };
    },
    applyCommand: async (activeTransaction, input) => {
      assert.equal(activeTransaction, transaction);
      assert.equal(input.trustedOwnerScope, 'opaque-owner-scope');
      assert.equal(input.requestId, 'request-1');
      assert.equal(input.command.operation, 'create');
      events.push('apply');
      return result;
    },
    saveOriginalResult: async (activeTransaction, saved) => {
      assert.equal(activeTransaction, transaction);
      assert.deepEqual(saved.result, result);
      events.push('save');
    },
  });

  assert.deepEqual(events, ['begin', 'claim', 'apply', 'save', 'commit']);
  assert.deepEqual(outcome, { kind: 'executed', result });
});

test('F09 same-key replay returns the original result without invoking mutation or save', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const hash = (input) => createHash('sha256').update(input, 'utf8').digest('hex');
  const command = createCommand();
  const digest = createPrivateAddressBookCommandPayloadDigest(command, hash);
  assert.equal(digest.ok, true);
  const originalResult = { status: 'succeeded', requestId: 'request-original', value: { addressId: 'addr-1', version: 1 } };
  const events = [];

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-retry',
    operationKey: 'key-1',
    command,
  }, {
    sha256Utf8Hex: hash,
    runAtomic: async (work) => work({}),
    claimIdempotency: async () => {
      events.push('claim');
      return { kind: 'existing', outcome: { payloadDigest: digest.digest, originalResult } };
    },
    applyCommand: async () => {
      events.push('apply');
      throw new Error('replayed command must not mutate');
    },
    saveOriginalResult: async () => {
      events.push('save');
      throw new Error('replayed result must not be rewritten');
    },
  });

  assert.deepEqual(outcome, { kind: 'replayed', result: originalResult });
  assert.deepEqual(events, ['claim']);
});

test('F09 same key with a different payload is rejected without invoking mutation', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const hash = (input) => createHash('sha256').update(input, 'utf8').digest('hex');
  const originalDigest = createPrivateAddressBookCommandPayloadDigest(createCommand(), hash);
  assert.equal(originalDigest.ok, true);
  const originalResult = { status: 'rejected', requestId: 'request-original', error: {
    category: 'business-rejected', code: 'ORIGINAL_RESULT', requestId: 'request-original',
  } };
  let mutationCalled = false;

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-retry',
    operationKey: 'key-1',
    command: createCommand('Changed address'),
  }, {
    sha256Utf8Hex: hash,
    runAtomic: async (work) => work({}),
    claimIdempotency: async () => ({
      kind: 'existing',
      outcome: { payloadDigest: originalDigest.digest, originalResult },
    }),
    applyCommand: async () => {
      mutationCalled = true;
      return { status: 'succeeded', requestId: 'request-retry', value: null };
    },
    saveOriginalResult: async () => {
      throw new Error('rejected payload must not be saved');
    },
  });

  assert.deepEqual(outcome, { kind: 'rejected', reason: 'payload-mismatch' });
  assert.equal(mutationCalled, false);
});

test('F09 malformed commands are rejected before opening an atomic transaction', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  let transactionOpened = false;

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-1',
    operationKey: 'key-1',
    command: { operation: 'unsupported', payload: {} },
  }, {
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    runAtomic: async () => {
      transactionOpened = true;
      throw new Error('invalid command must not open a transaction');
    },
    claimIdempotency: async () => ({ kind: 'claimed' }),
    applyCommand: async () => ({ status: 'succeeded', requestId: 'request-1', value: null }),
    saveOriginalResult: async () => {},
  });

  assert.deepEqual(outcome, { kind: 'invalid', reason: 'invalid-command' });
  assert.equal(transactionOpened, false);
});

test('F09 blank idempotency keys are rejected before opening an atomic transaction', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  let transactionOpened = false;

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-1',
    operationKey: '   ',
    command: createCommand(),
  }, {
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    runAtomic: async () => {
      transactionOpened = true;
      throw new Error('blank key must not open a transaction');
    },
    claimIdempotency: async () => ({ kind: 'claimed' }),
    applyCommand: async () => ({ status: 'succeeded', requestId: 'request-1', value: null }),
    saveOriginalResult: async () => {},
  });

  assert.deepEqual(outcome, { kind: 'invalid', reason: 'invalid-claim-input' });
  assert.equal(transactionOpened, false);
});

test('F09 invalid mutation result rejects the transaction callback before result persistence', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  const events = [];

  await assert.rejects(executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-1',
    operationKey: 'key-1',
    command: createCommand(),
  }, {
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    runAtomic: async (work) => {
      events.push('begin');
      const value = await work({});
      events.push('commit');
      return value;
    },
    claimIdempotency: async () => ({ kind: 'claimed' }),
    applyCommand: async () => ({ status: 'succeeded', requestId: 'different-request', value: null }),
    saveOriginalResult: async () => {
      events.push('save');
    },
  }), { message: 'INVALID_PRIVATE_ADDRESS_BOOK_COMMAND_RESULT' });

  assert.deepEqual(events, ['begin']);
});

test('F09 atomic callback can be re-entered without carrying transaction-local state across attempts', async () => {
  const { executePrivateAddressBookAtomicCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-atomic-command.ts',
  );
  const claimIds = [];
  const mutationTransactions = [];
  const result = { status: 'succeeded', requestId: 'request-1', value: { addressId: 'addr-1', version: 1 } };

  const outcome = await executePrivateAddressBookAtomicCommand({
    trustedOwnerScope: 'opaque-owner-scope',
    requestId: 'request-1',
    operationKey: 'key-1',
    command: createCommand(),
  }, {
    sha256Utf8Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
    runAtomic: async (work) => {
      const firstAttempt = await work({ attempt: 1 });
      assert.equal(firstAttempt.kind, 'executed');
      return work({ attempt: 2 });
    },
    claimIdempotency: async (transaction, claim) => {
      claimIds.push(claim.documentId);
      return { kind: 'claimed' };
    },
    applyCommand: async (transaction) => {
      mutationTransactions.push(transaction);
      return result;
    },
    saveOriginalResult: async () => {},
  });

  assert.equal(mutationTransactions.length, 2);
  assert.notEqual(mutationTransactions[0], mutationTransactions[1]);
  assert.equal(claimIds.length, 2);
  assert.equal(claimIds[0], claimIds[1]);
  assert.deepEqual(outcome, { kind: 'executed', result });
});
