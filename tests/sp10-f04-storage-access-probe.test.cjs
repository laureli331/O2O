'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { fileID, runStorageAccessProbe } = require('../tools/sp10-f04-storage-access-probe/miniprogram/probe.js');
const { createHandler } = require('../tools/sp10-f04-storage-access-probe/server-check.js');
const { main: inspectEventIdentity } = require('../tools/sp10-f04-storage-access-probe/event-identity-check.js');
const { createStorage } = require('../tools/sp10-f04-storage-access-probe/event-revocation-runtime.js');

test('F04 cloud runtime reads only the fixed phase document and opens a stream for the fixed file', async () => {
  const url = 'https://example.test/signed-file';
  const calls = [];
  const sdk = {
    init: () => ({
      database: () => ({ collection: (name) => ({ doc: (id) => ({ get: async () => {
        calls.push([name, id]);
        return { data: [{ _id: 'phase', phase: 'granted' }] };
      } }) }) }),
      getTempFileURL: async (options) => {
        calls.push(options);
        return { fileList: [{ tempFileURL: url }] };
      },
    }),
  };
  const storage = createStorage(sdk, async (requestUrl, options) => {
    assert.equal(requestUrl, url);
    assert.equal(options.redirect, 'error');
    return new Response(new Uint8Array([1, 2]));
  });
  assert.equal(await storage.readPhase(), 'granted');
  const chunks = [];
  for await (const chunk of await storage.openFixedFile()) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from([1, 2]));
  assert.deepEqual(calls, [['sp10_f04_revocation_probe', 'phase'], { fileList: [{ fileID, maxAge: 60 }] }]);
});

test('F04 event identity is request-scoped and does not use caller-supplied identity', async () => {
  const appId = 'wx2414399d423dfb65';
  const nonce = 'sp10-f04-event-nonce';
  const invocation = (openId) => ({ environment: JSON.stringify({ WX_APPID: appId, WX_OPENID: openId }) });
  const input = { nonce, WX_APPID: appId, WX_OPENID: 'spoof' };
  const first = await inspectEventIdentity(input, invocation('first-account'));
  assert.match(first.fingerprint, /^[a-f0-9]{24}$/);
  assert.deepEqual(await inspectEventIdentity(input, {}), { ok: false, code: 'IDENTITY_CONTEXT_MISSING' });
  assert.deepEqual(await inspectEventIdentity({ ...input, context: invocation('spoof') }),
    { ok: false, code: 'IDENTITY_CONTEXT_MISSING' });
  assert.notEqual((await inspectEventIdentity(input, invocation('second-account'))).fingerprint, first.fingerprint);
  assert.deepEqual(await inspectEventIdentity(input, invocation('first-account')), first);
  assert.deepEqual(await inspectEventIdentity(input, { environ: `WX_APPID=${appId};WX_OPENID=first-account` }), first);
  assert.deepEqual(await inspectEventIdentity(input, { environ: `WX_APPID=${appId};WX_OPENID=a;WX_OPENID=b` }),
    { ok: false, code: 'IDENTITY_CONTEXT_MISSING' });
  assert.deepEqual(await inspectEventIdentity(input, { environment: 'broken' }),
    { ok: false, code: 'IDENTITY_CONTEXT_MISSING' });
  assert.deepEqual(await inspectEventIdentity(input, { environment: '{"WX_APPID":"other","WX_OPENID":"a"}' }),
    { ok: false, code: 'APP_ID_MISMATCH' });
});

test('the server probe only reads the fixed test file and returns a byte comparison', async () => {
  const reads = [];
  const check = createHandler(() => ({
    downloadFile: async (options) => {
      reads.push(options);
      return { fileContent: Buffer.from([0, 1, 127, 128, 254, 255]) };
    },
  }));
  assert.equal((await check({ action: 'inspect' })).ok, true);
  assert.deepEqual(await check({ action: 'write' }), { ok: false, code: 'INVALID_ACTION' });
  assert.deepEqual(reads, []);
  assert.deepEqual(await check({ action: 'read', fileID: 'ignored' }), { ok: true, bytes: 6, matches: true });
  assert.deepEqual(reads, [{ fileID }]);
});

test('the server probe detects mismatches and does not expose raw SDK errors', async () => {
  const readResult = (fileContent) => createHandler(() => ({ downloadFile: async () => ({ fileContent }) }));
  assert.deepEqual(await readResult(Buffer.alloc(6))({ action: 'read' }), { ok: false, bytes: 6, matches: false });
  assert.deepEqual(await readResult('unexpected')({ action: 'read' }), { ok: false, code: 'EXPECTED_BYTES' });
  const initFailure = createHandler(() => { throw new Error('credentials detail'); });
  assert.deepEqual(await initFailure({ action: 'read' }), { ok: false, code: 'STORAGE_INIT_FAILED' });
  const readFailure = createHandler(() => ({ downloadFile() { throw new Error('private address'); } }));
  assert.deepEqual(await readFailure({ action: 'read' }), { ok: false, code: 'STORAGE_READ_FAILED' });
});

test('the registered mini program route includes the files required by WeChat DevTools', () => {
  const root = path.join(__dirname, '../tools/sp10-f04-storage-access-probe/miniprogram');
  const config = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  assert.deepEqual(config.pages, ['pages/index']);
  for (const extension of ['json', 'js', 'wxml', 'wxss']) {
    assert.equal(fs.statSync(path.join(root, `pages/index.${extension}`)).isFile(), true);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'pages/index.json'), 'utf8')), {});
});

test('storage access probe reports both successful requests without showing the link or local path', async () => {
  const calls = [];
  const report = await runStorageAccessProbe({
    init: (options) => calls.push(options),
    downloadFile: (options) => {
      calls.push(options);
      return { statusCode: 200, tempFilePath: 'wxfile://private-path' };
    },
    getTempFileURL: (options) => {
      calls.push(options);
      return { fileList: [{ fileID, status: 0, tempFileURL: 'https://example.test/private-link' }] };
    },
  });
  assert.deepEqual(calls, [
    { env: 'cloud1-d2gjahlq39bf141c7', traceUser: false },
    { fileID },
    { fileList: [fileID] },
  ]);
  assert.deepEqual(report, { downloaded: true, downloadCode: 200, linkIssued: true, linkCode: 0 });
});

test('storage access probe reports denial, unknown errors and initialization failure without raw messages', async () => {
  const cloud = {
    init() {},
    downloadFile: async () => { throw { errCode: -403003, errMsg: 'private diagnostic' }; },
    getTempFileURL: () => ({ fileList: [{ fileID, status: -403003 }] }),
  };
  assert.deepEqual(await runStorageAccessProbe(cloud), {
    downloaded: false, downloadCode: -403003, linkIssued: false, linkCode: -403003,
  });
  assert.deepEqual(await runStorageAccessProbe({
    ...cloud,
    getTempFileURL() { throw { code: 'https://example.test/private-link' }; },
  }), { downloaded: false, downloadCode: -403003, linkIssued: false, linkCode: null });
  assert.deepEqual(await runStorageAccessProbe({
    ...cloud,
    getTempFileURL() { return { fileList: { status: 0 } }; },
  }), { downloaded: false, downloadCode: -403003, linkIssued: false, linkCode: null });
  assert.deepEqual(await runStorageAccessProbe({
    init: async () => { throw { code: 'INIT_FAILED' }; },
    downloadFile: () => assert.fail('must not call storage after initialization fails'),
    getTempFileURL: () => assert.fail('must not call storage after initialization fails'),
  }), { stage: 'init', code: 'INIT_FAILED' });
});

test('storage access page waits for a tap, ignores a second tap during the test and copies only the report', async () => {
  const pagePath = path.join(__dirname, '../tools/sp10-f04-storage-access-probe/miniprogram/pages/index.js');
  let page;
  let finish;
  let checks = 0;
  const copied = [];
  runInNewContext(fs.readFileSync(pagePath, 'utf8'), {
    Page: (definition) => { page = definition; },
    wx: { cloud: {}, setClipboardData: ({ data }) => copied.push(data) },
    require: () => ({ runStorageAccessProbe: () => {
      checks += 1;
      return new Promise((resolve) => { finish = resolve; });
    } }),
  });
  page.setData = (changes) => Object.assign(page.data, changes);
  assert.equal(checks, 0);
  page.copyResult();
  const pending = page.runCheck();
  await page.runCheck();
  assert.equal(checks, 1);
  finish({ downloaded: false, linkIssued: false });
  await pending;
  assert.equal(page.data.running, false);
  page.copyResult();
  assert.deepEqual(copied.map(JSON.parse), [{ downloaded: false, linkIssued: false }]);
});
