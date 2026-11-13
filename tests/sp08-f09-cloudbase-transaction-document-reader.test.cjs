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
  const loaded = { exports: {} };
  cache.set(filePath, loaded);
  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(loaded.exports, localRequire, loaded);
  return loaded.exports;
}

function createTransaction(result) {
  const calls = [];
  return {
    calls,
    transaction: {
      getTransactionId() { return 'synthetic-transaction'; },
      collection(name) {
        return {
          doc(documentId) {
            return {
              async get() {
                calls.push({ collection: name, documentId });
                if (result instanceof Error) throw result;
                return result;
              },
            };
          },
        };
      },
    },
  };
}

test('F09 CloudBase transactional document reader maps object and null data shapes', async () => {
  const { readPrivateAddressBookDocumentInCloudBaseTransaction } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-document-reader.ts',
  );
  const document = { _id: 'address-a', accountId: 'acct-a' };
  const found = createTransaction({ data: document, requestId: 'synthetic-read' });
  const missing = createTransaction({ data: null, requestId: 'synthetic-read' });

  assert.deepEqual(await readPrivateAddressBookDocumentInCloudBaseTransaction(
    found.transaction, 'f09_address_entries', 'address-a',
  ), document);
  assert.equal(await readPrivateAddressBookDocumentInCloudBaseTransaction(
    missing.transaction, 'f09_owner_controls', 'owner-a',
  ), null);
  assert.deepEqual(found.calls, [{ collection: 'f09_address_entries', documentId: 'address-a' }]);
  assert.deepEqual(missing.calls, [{ collection: 'f09_owner_controls', documentId: 'owner-a' }]);
});

test('F09 CloudBase transactional document reader rejects invalid transaction/result without masking SDK errors', async (context) => {
  const { readPrivateAddressBookDocumentInCloudBaseTransaction } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-document-reader.ts',
  );
  const noTransactionId = createTransaction({ data: null });
  noTransactionId.transaction.getTransactionId = () => '';
  await assert.rejects(
    readPrivateAddressBookDocumentInCloudBaseTransaction(noTransactionId.transaction, 'f09_address_entries', 'address-a'),
    { message: 'INVALID_F09_TRANSACTION_DOCUMENT_READ' },
  );
  assert.deepEqual(noTransactionId.calls, []);

  for (const result of [null, {}, { data: [] }, { data: 'not-a-record' }]) {
    await context.test(JSON.stringify(result), async () => {
      const { transaction } = createTransaction(result);
      await assert.rejects(
        readPrivateAddressBookDocumentInCloudBaseTransaction(transaction, 'f09_address_entries', 'address-a'),
        { message: 'INVALID_F09_TRANSACTION_DOCUMENT_READ_RESULT' },
      );
    });
  }

  const sdkFailure = new Error('synthetic transaction SDK rejection');
  const { transaction } = createTransaction(sdkFailure);
  await assert.rejects(
    readPrivateAddressBookDocumentInCloudBaseTransaction(transaction, 'f09_address_entries', 'address-a'),
    (error) => error === sdkFailure,
  );
});
