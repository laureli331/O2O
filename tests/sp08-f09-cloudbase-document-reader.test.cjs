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

function createDatabase(response) {
  const calls = [];
  return {
    calls,
    database: {
      collection(name) {
        return {
          doc(documentId) {
            return {
              async get() {
                calls.push({ collection: name, documentId });
                if (response instanceof Error) throw response;
                return response;
              },
            };
          },
        };
      },
    },
  };
}

test('F09 CloudBase document reader returns one document or null for an empty SDK data array', async () => {
  const { createCloudBasePrivateAddressBookDocumentReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts',
  );
  const document = { _id: 'owner_acct-a', accountId: 'acct-a' };
  const found = createDatabase({ data: [document] });
  const missing = createDatabase({ data: [] });

  assert.deepEqual(await createCloudBasePrivateAddressBookDocumentReader(found.database)(
    'f09_owner_controls', 'owner_acct-a',
  ), document);
  assert.equal(await createCloudBasePrivateAddressBookDocumentReader(missing.database)(
    'f09_owner_controls', 'owner_acct-a',
  ), null);
  assert.deepEqual(found.calls, [{ collection: 'f09_owner_controls', documentId: 'owner_acct-a' }]);
  assert.deepEqual(missing.calls, [{ collection: 'f09_owner_controls', documentId: 'owner_acct-a' }]);
});

test('F09 CloudBase document reader rejects malformed results and propagates SDK failures', async (context) => {
  const { createCloudBasePrivateAddressBookDocumentReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts',
  );
  for (const response of [null, {}, { data: null }, { data: [{}, {}] }]) {
    await context.test(JSON.stringify(response), async () => {
      const { database } = createDatabase(response);
      await assert.rejects(
        createCloudBasePrivateAddressBookDocumentReader(database)('f09_address_entries', 'addr-a'),
        { message: 'INVALID_F09_DOCUMENT_READ_RESULT' },
      );
    });
  }

  const sdkFailure = new Error('synthetic SDK rejection');
  const { database } = createDatabase(sdkFailure);
  await assert.rejects(
    createCloudBasePrivateAddressBookDocumentReader(database)('f09_address_entries', 'addr-a'),
    (error) => error === sdkFailure,
  );
});

test('F09 CloudBase document reader rejects invalid collection and blank ID before SDK access', async () => {
  const { createCloudBasePrivateAddressBookDocumentReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts',
  );
  const { database, calls } = createDatabase({ data: [] });
  const read = createCloudBasePrivateAddressBookDocumentReader(database);
  await assert.rejects(read('other_collection', 'addr-a'), { message: 'INVALID_F09_DOCUMENT_READ' });
  await assert.rejects(read('f09_address_entries', '  '), { message: 'INVALID_F09_DOCUMENT_READ' });
  assert.deepEqual(calls, []);
});
