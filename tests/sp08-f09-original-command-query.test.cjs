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

const sha256Utf8Hex = (input) => createHash('sha256').update(input, 'utf8').digest('hex');

function createCommand(contact = '张三') {
  return {
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: {
      draft: {
        contact,
        phone: '13800138000',
        community: '湘阴渡社区',
        detailAddress: '测试地址',
        remark: '',
      },
      makeDefault: true,
    },
  };
}

test('F09 query returns the stored original result for the same owner, key and payload', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const command = createCommand();
  const digest = createPrivateAddressBookCommandPayloadDigest(command, sha256Utf8Hex);
  assert.equal(digest.ok, true);
  const originalResult = { status: 'unknown', requestId: 'request-original' };
  const reads = [];

  const outcome = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command,
  }, {
    sha256Utf8Hex,
    readIdempotencyOutcome: async (ownerScope, documentId) => {
      reads.push({ ownerScope, documentId });
      return { payloadDigest: digest.digest, originalResult };
    },
  });

  assert.equal(outcome.kind, 'found');
  assert.deepEqual(outcome.result, originalResult);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].ownerScope, 'owner:account-1');
  assert.match(reads[0].documentId, /^idem_v1_[a-f0-9]{64}$/);
});

test('F09 query with no committed record stays unknown and does not expose a resubmit action', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const reads = [];

  const outcome = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command: createCommand(),
  }, {
    sha256Utf8Hex,
    readIdempotencyOutcome: async (ownerScope, documentId) => {
      reads.push({ ownerScope, documentId });
      return null;
    },
  });

  assert.deepEqual(outcome, {
    kind: 'unknown',
    result: { status: 'unknown', requestId: 'request-original' },
  });
  assert.equal(reads.length, 1);
  assert.equal(reads[0].ownerScope, 'owner:account-1');
  assert.equal(Object.hasOwn(outcome, 'command'), false);
});

test('F09 query rejects the same operation key when the normalized command payload differs', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const originalDigest = createPrivateAddressBookCommandPayloadDigest(createCommand(), sha256Utf8Hex);
  assert.equal(originalDigest.ok, true);
  const reads = [];

  const outcome = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command: createCommand('另一个联系人'),
  }, {
    sha256Utf8Hex,
    readIdempotencyOutcome: async (ownerScope, documentId) => {
      reads.push({ ownerScope, documentId });
      return {
        payloadDigest: originalDigest.digest,
        originalResult: { status: 'succeeded', requestId: 'request-original', value: { addressId: 'addr-1' } },
      };
    },
  });

  assert.deepEqual(outcome, { kind: 'rejected', reason: 'payload-mismatch' });
  assert.equal(reads.length, 1);
});

test('F09 query preserves a stored processing result without converting it to success', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const command = createCommand();
  const digest = createPrivateAddressBookCommandPayloadDigest(command, sha256Utf8Hex);
  assert.equal(digest.ok, true);

  const outcome = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command,
  }, {
    sha256Utf8Hex,
    readIdempotencyOutcome: async () => ({
      payloadDigest: digest.digest,
      originalResult: { status: 'processing', requestId: 'request-original' },
    }),
  });

  assert.deepEqual(outcome, {
    kind: 'found',
    result: { status: 'processing', requestId: 'request-original' },
  });
});

test('F09 query rejects malformed stored outcomes and malformed commands before unsafe use', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const command = createCommand();
  const digest = createPrivateAddressBookCommandPayloadDigest(command, sha256Utf8Hex);
  assert.equal(digest.ok, true);
  let reads = 0;
  const ports = {
    sha256Utf8Hex,
    readIdempotencyOutcome: async () => {
      reads += 1;
      return { payloadDigest: digest.digest, originalResult: { status: 'succeeded' } };
    },
  };

  const malformedOutcome = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command,
  }, ports);
  assert.deepEqual(malformedOutcome, { kind: 'invalid', reason: 'invalid-existing-outcome' });
  assert.equal(reads, 1);

  const malformedCommand = await queryPrivateAddressBookOriginalCommand({
    trustedOwnerScope: 'owner:account-1',
    requestId: 'request-original',
    operationKey: 'operation-1',
    command: { operation: 'create', payload: {} },
  }, ports);
  assert.deepEqual(malformedCommand, { kind: 'invalid', reason: 'invalid-command' });
  assert.equal(reads, 1, 'invalid command must not issue the storage read');
});

test('SP09 account resolution keeps the existing F09 original result scoped after rebinding', async () => {
  const { resolveAccountIdentity } = loadTypeScriptModule(
    'packages/shared/src/application/resolve-account-identity.ts',
  );
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createIdempotencyDocumentId } = loadTypeScriptModule(
    'packages/shared/src/contracts/idempotency.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const principal = { appId: 'test-app', openId: 'test-open-id' };
  const command = createCommand();
  const requestId = 'original-request';
  const operationKey = 'original-key';
  const firstScope = 'owner:account-1';
  const secondScope = 'owner:account-2';
  const originalResult = { status: 'succeeded', requestId, value: { addressId: 'original-address' } };
  const digest = createPrivateAddressBookCommandPayloadDigest(command, sha256Utf8Hex);
  assert.equal(digest.ok, true);
  const claimFor = (trustedScope) => createIdempotencyDocumentId({
    trustedScope, operation: command.operation, operationKey,
  }, sha256Utf8Hex);
  const originalClaim = claimFor(firstScope);
  const secondClaim = claimFor(secondScope);
  assert.equal(originalClaim.ok, true);
  assert.equal(secondClaim.ok, true);
  assert.notEqual(originalClaim.documentId, secondClaim.documentId);

  let binding = { ...principal, accountId: 'account-1' };
  const reads = [];
  const queryCurrentAccount = async () => {
    const account = await resolveAccountIdentity({
      expectedWechatAppId: principal.appId,
      readVerifiedWechatIdentity: async () => principal,
      findWechatAccountBindings: async (identity) => {
        assert.deepEqual(identity, principal);
        return binding ? [binding] : [];
      },
    });
    if (account.kind !== 'resolved') return account;
    return queryPrivateAddressBookOriginalCommand({
      trustedOwnerScope: 'owner:' + account.accountId, requestId, operationKey, command,
    }, {
      sha256Utf8Hex,
      readIdempotencyOutcome: async (scope, documentId) => {
        reads.push([scope, documentId]);
        return scope === firstScope && documentId === originalClaim.documentId
          ? { payloadDigest: digest.digest, originalResult } : null;
      },
    });
  };

  assert.deepEqual(await queryCurrentAccount(), { kind: 'found', result: originalResult });
  binding = { ...principal, accountId: 'account-2' };
  assert.deepEqual(await queryCurrentAccount(), { kind: 'unknown', result: { status: 'unknown', requestId } });
  binding = null;
  assert.deepEqual(await queryCurrentAccount(), { kind: 'binding-not-found' });
  assert.deepEqual(reads, [
    [firstScope, originalClaim.documentId],
    [secondScope, secondClaim.documentId],
  ]);
});
