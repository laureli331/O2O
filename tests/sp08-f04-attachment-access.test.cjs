'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { runInNewContext } = require('node:vm');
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
    if (specifier === 'node:buffer') return require(specifier);
    assert.ok(specifier.startsWith('.'), `unexpected runtime dependency: ${specifier}`);
    const target = `${path.resolve(path.dirname(filePath), specifier)}.ts`;
    return loadTypeScriptModule(path.relative(root, target), cache);
  };
  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  return module.exports;
}

const base = {
  actorRole: 'publisher',
  isPublished: false,
  isTaskEnded: false,
  hasUnresolvedDispute: false,
  attachmentId: 'att-1',
  disputeAttachmentIds: [],
};

test('F04 attachment access follows the confirmed participant and lifecycle rules', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );

  assert.deepEqual(evaluateErrandAttachmentAccess(base), { allowed: true, scope: 'publisher-management' });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'other' }), {
    allowed: false,
    reason: 'not-participant',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'selected-provider' }), {
    allowed: false,
    reason: 'not-selected-provider',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, isPublished: true }), {
    allowed: true,
    scope: 'publisher-management',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({ ...base, actorRole: 'selected-provider', isPublished: true }), {
    allowed: true,
    scope: 'task-fulfillment',
  });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    actorRole: 'selected-provider',
    isPublished: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-2'],
  }), { allowed: false, reason: 'attachment-not-linked-to-dispute' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
  }), { allowed: false, reason: 'task-ended' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    actorRole: 'selected-provider',
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: ['att-1'],
  }), { allowed: true, scope: 'dispute-handling' });
  assert.deepEqual(evaluateErrandAttachmentAccess({
    ...base,
    isPublished: true,
    isTaskEnded: true,
    hasUnresolvedDispute: true,
    disputeAttachmentIds: [],
  }), { allowed: false, reason: 'attachment-not-linked-to-dispute' });
});

test('F04 former and unknown participants cannot read attachments in a new round', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );
  const selected = { ...base, actorRole: 'selected-provider', isPublished: true };
  assert.deepEqual(evaluateErrandAttachmentAccess(selected), { allowed: true, scope: 'task-fulfillment' });

  const ended = { ...selected, isTaskEnded: true };
  assert.deepEqual(evaluateErrandAttachmentAccess(ended), { allowed: false, reason: 'task-ended' });
  const disputed = { ...ended, hasUnresolvedDispute: true, disputeAttachmentIds: ['att-1'] };
  assert.deepEqual(evaluateErrandAttachmentAccess(disputed), { allowed: true, scope: 'dispute-handling' });

  // The server resolves the former provider as a non-participant for the reopened round.
  const reopened = { ...disputed, isTaskEnded: false };
  for (const actorRole of ['other', 'former-provider', undefined]) {
    assert.deepEqual(evaluateErrandAttachmentAccess({ ...reopened, actorRole }), {
      allowed: false, reason: 'not-participant',
    });
  }
});

test('F04 attachment reads reject incomplete lifecycle and dispute facts', () => {
  const { evaluateErrandAttachmentAccess } = loadTypeScriptModule(
    'packages/shared/src/contracts/errand-attachment-access.ts',
  );
  const valid = {
    ...base, actorRole: 'selected-provider', isPublished: true,
    hasUnresolvedDispute: true, disputeAttachmentIds: ['att-1'],
  };
  assert.deepEqual(evaluateErrandAttachmentAccess(valid), { allowed: true, scope: 'dispute-handling' });

  for (const invalid of [
    { isPublished: 'true' },
    { isTaskEnded: undefined },
    { hasUnresolvedDispute: 'false' },
    { attachmentId: '' },
    { disputeAttachmentIds: 'att-1' },
    { disputeAttachmentIds: undefined },
    { disputeAttachmentIds: [42, 'att-1'] },
  ]) {
    assert.deepEqual(evaluateErrandAttachmentAccess({ ...valid, ...invalid }), {
      allowed: false, reason: 'invalid-facts',
    });
  }
});

test('F04 attachment access requires server-resolved roles and dispute links', () => {
  const source = fs.readFileSync(
    path.join(root, 'packages', 'shared', 'src', 'contracts', 'errand-attachment-access.ts'),
    'utf8',
  );
  assert.match(source, /server-resolved/i);
  assert.match(source, /client-supplied.*must not be used/i);
});

function createAttachmentReader() {
  const { readErrandAttachment } = loadTypeScriptModule(
    'packages/shared/src/application/read-errand-attachment.ts',
  );
  const input = { taskId: 'task-1', attachmentId: 'att-1' };
  const identity = { appId: 'app-1', openId: 'viewer-1' };
  const bytes = Uint8Array.of(1, 2, 3);
  const state = {
    accountId: 'provider-1',
    grant: {
      ...base, ...input, accountId: 'provider-1', actorRole: 'selected-provider',
      isPublished: true, currentRoundId: 'round-1', authorizedRoundId: 'round-1',
      storageReference: 'internal-object-version-1',
    },
    duringRead: () => {},
  };
  const calls = [];
  const ports = {
    expectedWechatAppId: identity.appId,
    maxFileBytes: 3,
    readVerifiedWechatIdentity: async () => { calls.push('identity'); return identity; },
    findWechatAccountBindings: async () => [{ ...identity, accountId: state.accountId }],
    async readCurrentGrant(request, accountId) {
      assert.deepEqual(request, input);
      assert.equal(accountId, 'provider-1');
      calls.push('grant');
      return state.grant;
    },
    async readPrivateFile(reference, maxBytes) {
      assert.equal(maxBytes, 3);
      assert.equal(reference, 'internal-object-version-1');
      calls.push('storage');
      state.duringRead();
      return bytes;
    },
  };
  return { readErrandAttachment, input, ports, state, calls, bytes };
}

test('F04 file read rechecks the current account and grant without exposing the storage reference', async () => {
  const { readErrandAttachment, input, ports, state, calls, bytes } = createAttachmentReader();
  assert.deepEqual(await readErrandAttachment(input, ports), { kind: 'read', bytes });
  assert.deepEqual(calls, ['identity', 'grant', 'storage', 'identity', 'grant']);

  state.grant = { ...state.grant, isTaskEnded: true };
  calls.length = 0;
  assert.deepEqual(await readErrandAttachment(input, ports), { kind: 'denied' });
  assert.deepEqual(calls, ['identity', 'grant']);
});

test('F04 event transport returns bytes only while the same request identity has a grant', async () => {
  const { createErrandAttachmentEventHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-event.ts',
  );
  const { input, ports, state, bytes } = createAttachmentReader();
  const grant = state.grant;
  let reads = 0;
  const read = createErrandAttachmentEventHandler(async () => {
    reads += 1;
    return Readable.from([bytes]);
  });
  assert.deepEqual(await read(input, { ...ports, readVerifiedWechatIdentity: async () => null }), { status: 404 });
  state.grant = null;
  assert.deepEqual(await read(input, ports), { status: 404 });
  assert.equal(reads, 0);

  state.grant = grant;
  const allowed = await read(input, ports);
  assert.deepEqual(allowed, { status: 200, dataBase64: Buffer.from(bytes).toString('base64') });
  state.grant = { ...grant, isTaskEnded: true };
  assert.deepEqual(await read(input, ports), { status: 404 });
  assert.equal(reads, 1);
});

test('F04 event transport withholds a buffered partial stream when permission is revoked', { timeout: 3000 }, async () => {
  const { createErrandAttachmentEventHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-event.ts',
  );
  const { input, ports, state, calls, bytes } = createAttachmentReader();
  let notifyFirstChunk;
  let releaseLastChunk;
  const firstChunk = new Promise((resolve) => { notifyFirstChunk = resolve; });
  const lastChunk = new Promise((resolve) => { releaseLastChunk = resolve; });
  let opened = 0;
  const read = createErrandAttachmentEventHandler(async () => {
    opened += 1;
    return Readable.from((async function* () {
      yield bytes.subarray(0, 1);
      notifyFirstChunk();
      await lastChunk;
      yield bytes.subarray(1);
    })(), { objectMode: true, highWaterMark: 1 });
  });

  let finished = false;
  const inFlight = read(input, ports).finally(() => { finished = true; });
  try {
    await firstChunk;
    assert.equal(finished, false);
    assert.deepEqual(calls, ['identity', 'grant']);
    state.grant = { ...state.grant, isTaskEnded: true };
    assert.deepEqual(await read(input, ports), { status: 404 });
    assert.equal(opened, 1);
    assert.equal(finished, false);
  } finally {
    releaseLastChunk();
  }
  assert.deepEqual(await inFlight, { status: 404 });
  assert.deepEqual(calls, ['identity', 'grant', 'identity', 'grant', 'identity', 'grant']);
});

test('F04 event candidate can return bytes when revocation commits after the final grant snapshot', { timeout: 3000 }, async () => {
  const { createErrandAttachmentEventHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-event.ts',
  );
  const { input, ports, state, bytes } = createAttachmentReader();
  let notifySnapshot;
  let returnSnapshot;
  const snapshotTaken = new Promise((resolve) => { notifySnapshot = resolve; });
  const snapshotResponse = new Promise((resolve) => { returnSnapshot = resolve; });
  let grantReads = 0;
  let storageReads = 0;
  const requestPorts = {
    ...ports,
    async readCurrentGrant(request, accountId) {
      const snapshot = await ports.readCurrentGrant(request, accountId);
      grantReads += 1;
      if (grantReads === 2) {
        notifySnapshot();
        await snapshotResponse;
      }
      return snapshot;
    },
  };
  const read = createErrandAttachmentEventHandler(async () => {
    storageReads += 1;
    return Readable.from([bytes]);
  });

  const inFlight = read(input, requestPorts);
  try {
    await snapshotTaken;
    assert.equal(storageReads, 1);
    state.grant = { ...state.grant, isTaskEnded: true };
    assert.deepEqual(await read(input, requestPorts), { status: 404 });
    assert.equal(storageReads, 1);
  } finally {
    returnSnapshot();
  }

  // Characterize the candidate's current gap. A production gate must replace this assertion.
  assert.deepEqual(await inFlight, { status: 200, dataBase64: Buffer.from(bytes).toString('base64') });
});

test('F04 cloud probe gates the test account and follows the server-side phase', async () => {
  const { createErrandAttachmentEventHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-event.ts',
  );
  const { createProbe } = require('../tools/sp10-f04-storage-access-probe/event-revocation-check.js');
  const { main: fingerprint } = require('../tools/sp10-f04-storage-access-probe/event-identity-check.js');
  const context = (openId) => ({ environment: JSON.stringify({ WX_APPID: 'wx2414399d423dfb65', WX_OPENID: openId }) });
  const { fingerprint: allowed } = await fingerprint({ nonce: 'be89fa3e41d0479cbf13707580db4be4' }, context('reader'));
  const input = { taskId: 'f04-probe-task', attachmentId: 'f04-probe-file' };
  const bytes = Buffer.from([0, 1, 127, 128, 254, 255]);
  let phase = 'ungranted';
  let phaseReads = 0;
  let revokeDuringRead = false;
  const handler = createProbe(createErrandAttachmentEventHandler, () => ({
    async readPhase() { phaseReads += 1; return phase; },
    async openFixedFile() {
      if (revokeDuringRead) phase = 'revoked';
      return Readable.from([bytes]);
    },
  }), allowed);

  assert.deepEqual(await handler(input, context('other')), { status: 404, storageReads: 0 });
  assert.deepEqual(await handler({ ...input, attachmentId: 'other' }, context('reader')), { status: 400, storageReads: 0 });
  assert.equal(phaseReads, 0);
  const platformEvent = { ...input, userInfo: { openId: 'not-a-trusted-input' }, phase: 'granted' };
  assert.deepEqual(await handler(platformEvent, context('reader')), { status: 404, storageReads: 0 });
  phase = 'granted';
  assert.deepEqual(await handler(platformEvent, context('reader')),
    { status: 200, storageReads: 1, dataBase64: bytes.toString('base64') });
  phase = 'revoked';
  assert.deepEqual(await handler(input, context('reader')), { status: 404, storageReads: 0 });
  phase = 'granted';
  revokeDuringRead = true;
  assert.deepEqual(await handler(input, context('reader')), { status: 404, storageReads: 1 });
  phase = null;
  assert.deepEqual(await handler(input, context('reader')), { status: 503, storageReads: 0 });
});

test('F04 file read keeps invalid requests and mismatched task, account, or round away from storage', async () => {
  const { readErrandAttachment, input, ports, state, calls } = createAttachmentReader();
  assert.deepEqual(await readErrandAttachment({ ...input, storageReference: 'client-value' }, ports),
    { kind: 'invalid-request' });
  assert.deepEqual(calls, []);

  const correct = state.grant;
  for (const changes of [
    { taskId: 'task-2' }, { attachmentId: 'att-2' }, { accountId: 'provider-2' },
    { authorizedRoundId: 'old-round' }, { actorRole: 'other' },
    { hasUnresolvedDispute: true, disputeAttachmentIds: ['att-2'] },
  ]) {
    state.grant = { ...correct, ...changes };
    calls.length = 0;
    assert.deepEqual(await readErrandAttachment(input, ports), { kind: 'denied' });
    assert.deepEqual(calls, ['identity', 'grant']);
  }
});

test('F04 file read withholds bytes if authorization changes while reading storage', async () => {
  for (const change of [
    (state) => { state.grant = { ...state.grant, isTaskEnded: true }; },
    (state) => { state.grant = { ...state.grant, currentRoundId: 'round-2', authorizedRoundId: 'round-2' }; },
    (state) => { state.grant = { ...state.grant, storageReference: 'internal-object-version-2' }; },
    (state) => { state.accountId = 'provider-2'; },
  ]) {
    const { readErrandAttachment, input, ports, state, calls } = createAttachmentReader();
    state.duringRead = () => change(state);
    assert.deepEqual(await readErrandAttachment(input, ports), { kind: 'denied' });
    assert.equal(calls.filter((call) => call === 'storage').length, 1);
  }
});

test('F04 file reads enforce the configured byte budget at the storage boundary', async () => {
  const { readErrandAttachment, input, ports, calls } = createAttachmentReader();
  for (const maxFileBytes of [undefined, 0, 1.5, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(await readErrandAttachment(input, { ...ports, maxFileBytes }), { kind: 'unavailable' });
    assert.deepEqual(calls, []);
  }

  const oversized = {
    ...ports,
    async readPrivateFile(reference, maxBytes) {
      assert.equal(reference, 'internal-object-version-1');
      assert.equal(maxBytes, ports.maxFileBytes);
      calls.push('storage');
      return new Uint8Array(maxBytes + 1);
    },
  };
  assert.deepEqual(await readErrandAttachment(input, oversized), { kind: 'unavailable' });
  assert.deepEqual(calls, ['identity', 'grant', 'storage']);
});

test('F04 bounded Node reader returns complete bytes and closes a stream on overflow', async () => {
  const { createBoundedPrivateFileReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/bounded-private-file-reader.ts',
  );
  const { readErrandAttachment, input, ports } = createAttachmentReader();
  const valid = createBoundedPrivateFileReader(async (reference) => {
    assert.equal(reference, 'internal-object-version-1');
    return Readable.from([Buffer.from([1]), Buffer.from([2, 3])]);
  });
  assert.deepEqual(await readErrandAttachment(input, { ...ports, readPrivateFile: valid }), {
    kind: 'read', bytes: Buffer.from([1, 2, 3]),
  });

  let produced = 0;
  const oversizedStream = Readable.from((async function* () {
    for (let index = 0; index < 10; index += 1) {
      produced += 1;
      yield Buffer.alloc(2, index);
    }
  })(), { highWaterMark: 1 });
  const oversized = createBoundedPrivateFileReader(async () => oversizedStream);
  assert.deepEqual(await readErrandAttachment(input, { ...ports, readPrivateFile: oversized }),
    { kind: 'unavailable' });
  assert.equal(oversizedStream.destroyed, true);
  assert.ok(produced < 10);
});

test('F04 bounded Node reader never returns partially read or nonbinary data', async () => {
  const { createBoundedPrivateFileReader } = loadTypeScriptModule(
    'apps/cloud-functions/src/adapters/bounded-private-file-reader.ts',
  );
  const { readErrandAttachment, input, ports } = createAttachmentReader();
  for (const source of [
    () => Readable.from(['string supplied by an invalid adapter']),
    () => Readable.from((async function* () {
      yield Buffer.from([1]);
      throw new Error('fixture stream interrupted');
    })()),
    () => null,
  ]) {
    const readPrivateFile = createBoundedPrivateFileReader(async () => source());
    assert.deepEqual(await readErrandAttachment(input, { ...ports, readPrivateFile }),
      { kind: 'unavailable' });
  }
});

test('F04 response handler disables caching and serves bytes only while access is current', async () => {
  const { createErrandAttachmentResponseHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-response.ts',
  );
  const { input, ports, state } = createAttachmentReader();
  const opened = [];
  const handler = createErrandAttachmentResponseHandler(async (reference) => {
    opened.push(reference);
    return Readable.from([Buffer.from([1, 2, 3])]);
  });
  assert.deepEqual(await handler(input, ports), {
    statusCode: 200,
    headers: {
      'Cache-Control': 'no-store, private', 'Content-Type': 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    },
    body: Buffer.from([1, 2, 3]),
  });

  const headers = { 'Cache-Control': 'no-store, private' };
  state.grant = { ...state.grant, isTaskEnded: true };
  assert.deepEqual(await handler(input, ports), { statusCode: 404, headers, body: null });
  state.grant = null;
  assert.deepEqual(await handler(input, ports), { statusCode: 404, headers, body: null });
  assert.deepEqual(await handler({ ...input, accountId: 'client-value' }, ports),
    { statusCode: 400, headers, body: null });
  assert.deepEqual(await handler(input, { ...ports, maxFileBytes: 0 }),
    { statusCode: 503, headers, body: null });
  assert.deepEqual(opened, ['internal-object-version-1']);
});

test('F04 response rejects missing or unavailable verified identity before any data access', async () => {
  const { createErrandAttachmentResponseHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-response.ts',
  );
  const { input, ports } = createAttachmentReader();
  let dataReads = 0;
  const handle = createErrandAttachmentResponseHandler(async () => {
    dataReads += 1;
    return null;
  });
  for (const readVerifiedWechatIdentity of [
    async () => null,
    async () => ({ appId: ports.expectedWechatAppId }),
    async () => ({ appId: 'different-app', openId: 'viewer-1' }),
    async () => { throw new Error('fixture identity provider unavailable'); },
  ]) {
    assert.deepEqual(await handle(input, {
      ...ports,
      readVerifiedWechatIdentity,
      async findWechatAccountBindings() { dataReads += 1; return []; },
      async readCurrentGrant() { dataReads += 1; return null; },
    }), { statusCode: 404, headers: { 'Cache-Control': 'no-store, private' }, body: null });
  }
  assert.equal(dataReads, 0);
});

test('F04 failure response excludes storage error details and partial bytes', async () => {
  const { createErrandAttachmentResponseHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-response.ts',
  );
  const { input, ports } = createAttachmentReader();
  const handler = createErrandAttachmentResponseHandler(async () => Readable.from((async function* () {
    yield Buffer.from([1]);
    throw new Error('internal storage diagnostics');
  })()));
  assert.deepEqual(await handler(input, ports), {
    statusCode: 503, headers: { 'Cache-Control': 'no-store, private' }, body: null,
  });
});

test('F04 installed Taro WeChat runtime exposes the native cloud object without adding APIs', () => {
  const { version } = require('@tarojs/plugin-platform-weapp/package.json');
  assert.equal(version, '4.3.2');
  const runtimePath = require.resolve('@tarojs/plugin-platform-weapp/dist/runtime.js');
  const javascript = ts.transpileModule(fs.readFileSync(runtimePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: runtimePath,
  }).outputText;
  const cloud = {};
  const wx = { cloud };
  let hostConfig;
  runInNewContext(javascript, {
    exports: {},
    wx,
    require: (name) => {
      assert.equal(name, '@tarojs/shared');
      return {
        processApis() {},
        mergeReconciler(config) { hostConfig = config; },
        mergeInternalComponents() {},
      };
    },
  });
  assert.ok(hostConfig);
  const taro = {};
  hostConfig.initNativeApi(taro);
  assert.equal(taro.cloud, cloud);
  assert.equal(typeof taro.cloud.callHTTPFunction, 'undefined');

  cloud.callHTTPFunction = async () => {};
  assert.equal(taro.cloud.callHTTPFunction, cloud.callHTTPFunction);
});

test('F04 loopback HTTP preserves binary bytes and sends no content after revocation', async (context) => {
  const { createErrandAttachmentResponseHandler } = loadTypeScriptModule(
    'apps/cloud-functions/src/entrypoints/errand-attachment-response.ts',
  );
  const { input, ports, state } = createAttachmentReader();
  const bytes = Buffer.from([0x00, 0x80, 0xff]);
  let storageReads = 0;
  const handle = createErrandAttachmentResponseHandler(async () => {
    storageReads += 1;
    return Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]);
  });
  const server = createServer((request, response) => {
    void handle(input, ports).then((result) => {
      response.writeHead(result.statusCode, result.headers);
      response.end(result.body ?? undefined);
    }).catch((error) => response.destroy(error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const url = 'http://127.0.0.1:' + server.address().port + '/attachment';
  const fetchAttachment = () => fetch(url, {
    headers: { Connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  const first = await fetchAttachment();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'application/octet-stream');
  assert.equal(first.headers.get('cache-control'), 'no-store, private');
  assert.equal(first.headers.get('location'), null);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes);
  assert.equal(storageReads, 1);

  state.grant = { ...state.grant, isTaskEnded: true };
  const afterRevocation = await fetchAttachment();
  assert.equal(afterRevocation.status, 404);
  assert.equal(afterRevocation.headers.get('cache-control'), 'no-store, private');
  assert.equal((await afterRevocation.arrayBuffer()).byteLength, 0);
  assert.equal(storageReads, 1);
});
