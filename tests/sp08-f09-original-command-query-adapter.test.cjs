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

const sha256Utf8Hex = (input) => createHash('sha256').update(input, 'utf8').digest('hex');

function createCommand() {
  return {
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: {
      draft: {
        contact: '张三',
        phone: '13800138000',
        community: '湘阴渡社区',
        detailAddress: '测试地址',
        remark: '',
      },
      makeDefault: true,
    },
  };
}

test('F09 physical query adapter reads the deterministic claim once and preserves stored processing/unknown results', async () => {
  const { queryPrivateAddressBookOriginalCommand } = loadTypeScriptModule(
    'packages/shared/src/application/private-address-book-command-query.ts',
  );
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule(
    'packages/shared/src/contracts/private-address-book-command-digest.ts',
  );
  const { createPrivateAddressBookOriginalCommandQueryPorts } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-query-store.ts',
  );
  const command = createCommand();
  const digest = createPrivateAddressBookCommandPayloadDigest(command, sha256Utf8Hex);
  assert.equal(digest.ok, true);
  const storedResults = [
    { status: 'processing', requestId: 'request-original' },
    { status: 'unknown', requestId: 'request-original' },
  ];

  for (const originalResult of storedResults) {
    const reads = [];
    const ports = createPrivateAddressBookOriginalCommandQueryPorts(async (collection, documentId) => {
      reads.push({ collection, documentId });
      return { _id: documentId, payloadDigest: digest.digest, originalResult };
    });
    const outcome = await queryPrivateAddressBookOriginalCommand({
      trustedOwnerScope: 'owner:account-1',
      requestId: 'request-original',
      operationKey: 'operation-1',
      command,
    }, { sha256Utf8Hex, ...ports });

    assert.deepEqual(outcome, { kind: 'found', result: originalResult });
    assert.equal(reads.length, 1);
    assert.equal(reads[0].collection, 'f09_command_idempotency');
    assert.match(reads[0].documentId, /^idem_v1_[a-f0-9]{64}$/);
  }
});

test('F09 physical query adapter maps only a missing document to null', async () => {
  const { createPrivateAddressBookOriginalCommandQueryPorts } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-query-store.ts',
  );
  const reads = [];
  const ports = createPrivateAddressBookOriginalCommandQueryPorts(async (collection, documentId) => {
    reads.push({ collection, documentId });
    return null;
  });

  assert.equal(await ports.readIdempotencyOutcome('owner:account-1', 'idem_v1_example'), null);
  assert.deepEqual(reads, [{ collection: 'f09_command_idempotency', documentId: 'idem_v1_example' }]);
});

test('F09 physical query adapter fails closed on malformed or mismatched persisted records', async () => {
  const { createPrivateAddressBookOriginalCommandQueryPorts } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-command-query-store.ts',
  );

  const malformed = createPrivateAddressBookOriginalCommandQueryPorts(async (_collection, documentId) => ({
    _id: documentId,
    payloadDigest: 'not-a-digest',
    originalResult: { status: 'succeeded', requestId: 'request-original', value: {} },
  }));
  await assert.rejects(
    malformed.readIdempotencyOutcome('owner:account-1', 'idem_v1_example'),
    { message: 'INVALID_F09_IDEMPOTENCY_QUERY_RECORD' },
  );

  const mismatched = createPrivateAddressBookOriginalCommandQueryPorts(async () => ({
    _id: 'different-id',
    payloadDigest: 'a'.repeat(64),
    originalResult: { status: 'succeeded', requestId: 'request-original', value: { addressId: 'addr-1', version: 1, defaultPointerId: null, defaultPointerRevision: 0 } },
  }));
  await assert.rejects(
    mismatched.readIdempotencyOutcome('owner:account-1', 'idem_v1_example'),
    { message: 'INVALID_F09_IDEMPOTENCY_QUERY_RECORD' },
  );
});
