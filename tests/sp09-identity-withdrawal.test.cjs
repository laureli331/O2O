'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes } = require('node:crypto');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { buildSync } = require('esbuild');
const { buildRelease } = require('../tools/sp09-release/build.cjs');

const { outputFiles: [bundle] } = buildSync({
  stdin: { resolveDir: join(__dirname, '..'), contents: `
    export * from './tools/sp09-withdrawal-cloud-verification/index.ts';
    export * from './tools/sp09-withdrawal-cloud-verification/live-isolation.ts';
    export * from './apps/cloud-functions/src/entrypoints/sp09-identity-withdrawal-main.ts';
    export * from './apps/cloud-functions/src/entrypoints/sp09-identity-receipt-job.ts';
    export { sp09IdentityCollections, sp09BindingDocumentId } from './apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createVerification, environmentId, collections, createSp09IdentityWithdrawalMain,
  createSp09IdentityReceiptJob, sp09IdentityReceiptTrigger, sp09IdentityCollections, sp09BindingDocumentId,
  createProtectedLiveIsolation, cadenceCollection } = loaded.exports;
const now = Date.UTC(2026, 11, 12);
const token = 'a'.repeat(64);
const config = { tokenDigest: createHash('sha256').update(token).digest('hex'), expiresAt: now + 60_000 };

const browserBundle = buildSync({
  entryPoints: [join(__dirname, '../packages/wechat-adapter/src/identity-withdrawal-envelope.ts')],
  bundle: true, platform: 'browser', format: 'iife', globalName: 'wechat', define: { self: 'globalThis' }, write: false,
});
const worker = {};
runInNewContext(browserBundle.outputFiles[0].text, worker);
const envelopeKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const envelopePrivateKeyPem = envelopeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });
const envelopePublicModulus = Buffer.from(envelopeKeys.publicKey.export({ format: 'jwk' }).n, 'base64url').toString('hex');
const secureRandom = { async getRandomValues({ length }) { return { randomValues: Uint8Array.from(randomBytes(length)).buffer }; } };

function storage(onRead = () => {}) {
  const state = new Map();
  const snapshot = () => structuredClone(state);
  const session = (records, transaction, changed = new Set()) => ({
    collection(name) {
      const key = id => `${name}/${id}`;
      const save = (id, data) => { changed.add(key(id)); records.set(key(id), structuredClone({ ...data, _id: id })); };
      const remove = id => { changed.add(key(id)); return Number(records.delete(key(id))); };
      const matching = match => [...records.entries()].filter(([id, value]) => id.startsWith(`${name}/`)
        && Object.entries(match).every(([field, expected]) => typeof expected === 'object' && expected !== null
          ? value[field] <= expected.lte : value[field] === expected)).map(([, value]) => structuredClone(value));
      const query = (match, order, maximum = Infinity) => ({
        orderBy: field => query(match, field, maximum),
        limit: limit => query(match, order, limit),
        async get() {
          onRead(name, maximum);
          const values = matching(match);
          if (order) values.sort((a, b) => a[order] - b[order]);
          return { data: values.slice(0, maximum) };
        },
        async remove() { return { deleted: matching(match).reduce((sum, value) => sum + remove(value._id), 0) }; },
      });
      return {
        where: match => query(match),
        async add(data) {
          if (records.has(key(data._id))) throw new Error('duplicate');
          save(data._id, data);
          return { id: data._id, inserted: 1, ok: 1 };
        },
        doc: id => ({
          async get() {
            const value = structuredClone(records.get(key(id)));
            return { data: transaction ? value ?? null : value ? [value] : [] };
          },
          async update(patch) {
            const existing = records.get(key(id));
            if (!existing || (transaction && [collections.controls, sp09IdentityCollections.controls].includes(name)
              && state.get(key(id)).revision !== existing.revision)) {
              return { updated: 0 };
            }
            save(id, { ...existing, ...patch });
            return { updated: 1 };
          },
          async set(value) {
            const updated = Number(records.has(key(id)));
            save(id, value);
            return { updated };
          },
          async remove() { return { deleted: remove(id) }; },
        }),
      };
    },
  });
  return {
    state,
    database: {
      ...session(state, false), command: { lte: value => ({ lte: value }) },
      async startTransaction() {
        const pending = snapshot();
        const changed = new Set();
        return {
          ...session(pending, true, changed), commited: false, aborted: false, getTransactionId: () => 'transaction-id',
          async commit() {
            for (const id of changed) {
              if (pending.has(id)) state.set(id, structuredClone(pending.get(id)));
              else state.delete(id);
            }
            this.commited = true;
            return {};
          },
          async rollback() { this.aborted = true; return {}; },
        };
      },
    },
  };
}

for (const mode of ['withdrawal-first', 'business-first']) {
  test(`SP09 ${mode} checks repeatable readback on the same account control`, async () => {
    const { database, state } = storage();
    const run = createVerification(database, environmentId, config, () => now);
    assert.deepEqual(await run({ mode, token: 'b'.repeat(64) }), { ok: false, stage: 'scope' });
    assert.equal(state.size, 0);
    const result = await run({ mode, token });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.checks.originalBusiness, true);
    assert.equal(result.checks.staleRolledBack, true);
    const receipt = [...state].find(([id]) => id.startsWith(`${collections.receipts}/`))[1];
    assert.deepEqual(Object.keys(receipt).sort(), ['_id', 'completedAtMs', 'credentialDigest', 'expiresAtMs', 'operationId', 'status']);
  });
}

test('SP09 sweep retries a failed deletion, retains active rows and reports backlog over ten minutes', async () => {
  const { database, state } = storage();
  const run = createVerification(database, environmentId, config, () => now);
  const result = await run({ mode: 'sweep', token });
  assert.deepEqual(result, { ok: true, scenario: 'sweep', checks: {
    alertAtElevenMinutes: true, recovered: true, activePreserved: true, repeated: true, expiredAbsent: true,
  } });
  assert.equal(state.size, 1);
  assert.ok([...state.values()][0].expiresAtMs > now);
});

test('SP09 formal entry uses trusted WeChat context, preserves sign-in and reveals only the receipt status', async () => {
  const { database, state } = storage();
  const names = sp09IdentityCollections;
  const principal = { appId: 'wx1234567890abcdef', openId: 'original' };
  let context = { APPID: principal.appId, OPENID: principal.openId };
  let withdrawalsEnabled = true;
  let currentTime = now;
  const main = createSp09IdentityWithdrawalMain(database, {
    expectedWechatAppId: principal.appId, signingKey: '3'.repeat(64), envelopePrivateKeyPem,
    getWXContext: () => context, clock: () => currentTime,
    withdrawalsEnabled: () => withdrawalsEnabled,
  });
  const wire = [];
  let alterRequest = data => data;
  let alterResponse = data => data;
  const transport = worker.wechat.createWechatIdentityWithdrawalTransport({
    async callFunction({ data }) {
      const result = await main(alterRequest(data));
      wire.push([data, result]);
      return { result: alterResponse(result) };
    },
  }, 'verified-function', environmentId, envelopePublicModulus, secureRandom);
  async function invoke(event) { return JSON.parse(JSON.stringify(await transport.invoke(event))); }
  function flipHex(value) { return `${value[0] === '0' ? '1' : '0'}${value.slice(1)}`; }
  const bindingId = sp09BindingDocumentId(principal);
  const qualification = { accountId: 'internal', identityVersion: 2, phoneVerification: 'verified',
    identity: { state: 'verified', completedYears: 26 }, verifiedAt: now };
  await database.collection(names.bindings).add({ _id: bindingId, ...principal, accountId: 'internal', active: true });
  await database.collection(names.controls).add({ _id: 'internal', accountId: 'internal', revision: 1 });
  await database.collection(names.qualifications).add({ _id: 'internal', ...qualification });
  assert.equal(await main({ mode: 'prepare' }), null);
  alterResponse = () => ({ status: 'prepared', credential: 'unexpected plaintext' });
  await assert.rejects(invoke({ mode: 'prepare' }), /INVALID_ENCRYPTED_RESPONSE/);
  alterResponse = data => data;
  const prepared = await invoke({ mode: 'prepare', accountId: 'forged' });
  assert.equal(prepared.status, 'prepared');
  const request = { mode: 'submit', operationId: prepared.operationId, ticket: prepared.ticket };
  context = { APPID: principal.appId, OPENID: 'unbound' };
  assert.deepEqual(await invoke({ ...request, OPENID: principal.openId }), { status: 'rejected' });
  context = { APPID: principal.appId, OPENID: principal.openId };
  await database.collection(names.qualifications).doc('internal').update({ identityVersion: 3 });
  assert.deepEqual(await invoke(request), { status: 'rejected' });
  await database.collection(names.qualifications).doc('internal').update({ identityVersion: 2 });
  assert.equal(await main(request), null);
  alterRequest = data => ({ ...data, tag: flipHex(data.tag) });
  await assert.rejects(invoke(request), /INVALID_ENCRYPTED_RESPONSE/);
  alterRequest = data => data;
  assert.equal(state.get(`${names.controls}/internal`).revision, 1);
  withdrawalsEnabled = false;
  assert.deepEqual(await invoke({ mode: 'prepare' }), { status: 'rejected' });
  assert.deepEqual(await invoke(request), { status: 'rejected' });
  assert.equal(state.get(`${names.controls}/internal`).revision, 1);
  withdrawalsEnabled = true;
  assert.deepEqual(await invoke(request), { status: 'completed' });
  assert.deepEqual(await invoke(request), { status: 'completed' });
  assert.equal(state.get(`${names.controls}/internal`).revision, 2);
  assert.equal(state.get(`${names.bindings}/${bindingId}`).active, true);
  withdrawalsEnabled = false;
  context = {};
  const query = { mode: 'query', operationId: prepared.operationId, credential: prepared.credential };
  assert.equal(await main(query), null);
  assert.deepEqual(await invoke(query),
    { status: 'completed' });
  assert.deepEqual(await invoke({ ...query, credential: 'f'.repeat(64) }),
    { status: 'unavailable' });
  // Skip all scheduled sweeps and check the query boundary while the receipt still exists.
  const expiry = now + 7 * 24 * 60 * 60 * 1000;
  const [receipt] = [...state.values()].filter(row => row.operationId === prepared.operationId);
  assert.equal(receipt.expiresAtMs, expiry);
  currentTime = expiry - 1;
  assert.deepEqual(await invoke(query), { status: 'completed' });
  currentTime = expiry;
  assert.deepEqual(await invoke(query), { status: 'unavailable' });
  assert.equal(state.has(`${names.receipts}/${receipt._id}`), true);
  assert.equal(JSON.stringify([...state.values()]).includes(prepared.credential), false);
  const platformLog = JSON.stringify(wire);
  for (const secret of [prepared.operationId, prepared.credential, prepared.ticket]) assert.ok(!platformLog.includes(secret));
  for (const [requestBody, reply] of wire) {
    assert.deepEqual(Object.keys(requestBody).sort(), ['ciphertext', 'iv', 'protocol', 'tag', 'wrappedKeys']);
    if (reply !== null) assert.deepEqual(Object.keys(reply).sort(), ['ciphertext', 'iv', 'tag']);
  }
  assert.equal(new Set(wire.map(([data]) => data.wrappedKeys)).size, wire.length);
  const [, previous] = wire.at(-1);
  alterResponse = () => previous;
  await assert.rejects(invoke(query), /RESPONSE_AUTHENTICATION_FAILED/);
  alterResponse = data => ({ ...data, tag: flipHex(data.tag) });
  await assert.rejects(invoke(query), /RESPONSE_AUTHENTICATION_FAILED/);
});

test('SP09 formal entry contains a server exception after decrypting a receipt query', async () => {
  const { database, state } = storage();
  const query = { mode: 'query', operationId: '1'.repeat(32), credential: '2'.repeat(64) };
  let enteredHandler = false;
  const main = createSp09IdentityWithdrawalMain(database, {
    expectedWechatAppId: 'wx1234567890abcdef', signingKey: '3'.repeat(64), envelopePrivateKeyPem,
    getWXContext: () => null,
    clock() {
      enteredHandler = true;
      throw new Error(`Synthetic server exception carrying ${query.credential}`);
    },
  });
  let serverResponse;
  const transport = worker.wechat.createWechatIdentityWithdrawalTransport({
    async callFunction({ data }) {
      const wire = JSON.stringify(data);
      assert.ok(!wire.includes(query.credential));
      assert.ok(!wire.includes(query.operationId));
      serverResponse = await main(data);
      return { result: serverResponse };
    },
  }, 'verified-function', environmentId, envelopePublicModulus, secureRandom);

  await assert.rejects(transport.invoke(query), error => error.message === 'SP09_INVALID_ENCRYPTED_RESPONSE');
  assert.equal(enteredHandler, true);
  assert.equal(serverResponse, null);
  assert.equal(state.size, 0);
});

test('SP09 job defines five-minute cadence and emits only aggregate metrics', async () => {
  const receipts = sp09IdentityCollections.receipts;
  const readLimits = [];
  const { database } = storage((name, limit) => {
    assert.equal(name, receipts);
    readLimits.push(limit);
  });
  await database.collection(receipts).add({ _id: 'expired', expiresAtMs: now, status: 'completed' });
  assert.equal(sp09IdentityReceiptTrigger.config, '0 */5 * * * * *');
  const reported = [];
  const job = createSp09IdentityReceiptJob(database, async metrics => { reported.push(metrics); }, () => now);
  assert.deepEqual(await job(), { scanned: 1, deleted: 1, failed: 0, backlogMs: 0, alert: false });
  readLimits.length = 0;
  assert.deepEqual(await job(), { scanned: 0, deleted: 0, failed: 0, backlogMs: 0, alert: false });
  assert.deepEqual(readLimits, [100, 1]);
  assert.deepEqual(reported.map(item => item.deleted), [1, 0]);
});

test('FR00-100 resuming SP09 after missed ticks drains only due receipts in bounded batches', async () => {
  const { database, state } = storage();
  const receipts = sp09IdentityCollections.receipts;
  const table = database.collection(receipts);
  const reports = [];
  const interval = 5 * 60_000;
  let clock = now;
  const job = createSp09IdentityReceiptJob(database, async metrics => { reports.push(metrics); }, () => clock);
  for (let index = 0; index < 101; index++) {
    await table.add({ _id: `due-${index}`, expiresAtMs: now, status: 'completed' });
  }
  await table.add({ _id: 'active', expiresAtMs: now + 6 * interval, status: 'completed' });
  await database.collection(sp09IdentityCollections.controls).add({ _id: 'control', revision: 1 });

  // Model the pause by skipping three ticks. No scheduler or platform API is involved.
  clock += 3 * interval;
  assert.equal(state.size, 103);
  assert.deepEqual(reports, []);
  assert.deepEqual(await job(), { scanned: 100, deleted: 100, failed: 0, backlogMs: 3 * interval, alert: true });
  clock += interval;
  assert.deepEqual(await job(), { scanned: 1, deleted: 1, failed: 0, backlogMs: 0, alert: false });
  clock += interval;
  assert.deepEqual(await job(), { scanned: 0, deleted: 0, failed: 0, backlogMs: 0, alert: false });
  assert.deepEqual(reports.map(metrics => metrics.alert), [true, false, false]);
  assert.deepEqual([...state.keys()], [`${receipts}/active`, `${sp09IdentityCollections.controls}/control`]);
});

test('SP09 release bundles scope requests and retry timer failures with status-only logs', async () => {
  const [withdrawalDir, jobDir] = buildRelease(mkdtempSync(join(tmpdir(), 'sp09-release-')));
  const manifest = directory => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  assert.equal(manifest(withdrawalDir).dependencies['@cloudbase/node-sdk'], '3.18.7');
  assert.equal(manifest(withdrawalDir).dependencies['wx-server-sdk'], '4.0.2');
  assert.deepEqual(manifest(jobDir).dependencies, { '@cloudbase/node-sdk': '3.18.7' });
  const timerConfig = JSON.parse(readFileSync(join(jobDir, 'config.json'), 'utf8'));
  // FR00-101: compare the release artifact with the independently recorded timer.
  assert.deepEqual(timerConfig.triggers, [{
    name: 'sp09IdentityReceiptExpiry', type: 'timer', config: '0 */5 * * * * *',
  }]);
  const [timer] = timerConfig.triggers;
  const restored = {
    FunctionName: basename(jobDir),
    TriggerName: timer.name, Type: timer.type, TriggerDesc: timer.config,
  };
  assert.deepEqual(restored, {
    FunctionName: 'sp09IdentityReceiptJob', TriggerName: 'sp09IdentityReceiptExpiry',
    Type: 'timer', TriggerDesc: '0 */5 * * * * *',
  });

  const { database, state } = storage();
  const calls = [];
  let runtime = 'unconfigured';
  let principalReads = 0;
  const cloudSdk = {
    getCloudbaseContext: () => ({ TCB_ENV: runtime }),
    init({ env }) { calls.push(env); return { database: () => database }; },
  };
  const wxSdk = { init() {}, getWXContext() { principalReads++; return {}; } };
  const modules = { '@cloudbase/node-sdk': cloudSdk, 'wx-server-sdk': wxSdk };
  const config = { SP09_ENV_ID: 'verified-test-env', SP09_WECHAT_APP_ID: 'wx1234567890abcdef',
    SP09_WITHDRAWAL_SIGNING_KEY: '3'.repeat(64), SP09_ENVELOPE_PRIVATE_KEY_B64: Buffer.from(envelopePrivateKeyPem).toString('base64') };
  const logs = [];
  function loadRelease(directory) {
    const out = { exports: {} };
    new Function('require', 'module', 'exports', 'process', 'console', readFileSync(join(directory, 'index.js'), 'utf8'))(
      name => modules[name] ?? require(name), out, out.exports, { env: config }, { info: line => logs.push(line), warn: line => logs.push(line) },
    );
    return out.exports.main;
  }
  const withdrawal = loadRelease(withdrawalDir);
  const job = loadRelease(jobDir);
  const trigger = { Type: 'Timer', TriggerName: restored.TriggerName };
  assert.equal(await withdrawal({ mode: 'prepare' }), null);
  assert.deepEqual(await job(trigger), { status: 'rejected' });
  config.TRIGGER_SRC = 'timer';
  assert.deepEqual(await job(trigger), { status: 'rejected' });
  assert.deepEqual(calls, []);

  runtime = config.SP09_ENV_ID;
  const transport = worker.wechat.createWechatIdentityWithdrawalTransport({
    async callFunction({ data }) { return { result: await withdrawal(data) }; },
  }, 'withdrawal', runtime, envelopePublicModulus, secureRandom);
  assert.equal((await transport.invoke({ mode: 'prepare' })).status, 'rejected');
  assert.equal((await transport.invoke({ mode: 'prepare' })).status, 'rejected');
  assert.equal(principalReads, 2);
  config.SP09_WITHDRAWAL_MODE = 'query-only';
  assert.equal((await transport.invoke({ mode: 'prepare' })).status, 'rejected');
  assert.equal((await transport.invoke({ mode: 'submit', operationId: '1'.repeat(32), ticket: 'unused' })).status, 'rejected');
  assert.equal(principalReads, 2);
  assert.equal((await transport.invoke({ mode: 'query', operationId: '1'.repeat(32), credential: '2'.repeat(64) })).status,
    'unavailable');

  const receipts = sp09IdentityCollections.receipts;
  const expiredId = 'synthetic-expired';
  const activeId = 'synthetic-active';
  await database.collection(receipts).add({ _id: expiredId, expiresAtMs: Date.now() - 11 * 60_000, status: 'completed' });
  await database.collection(receipts).add({ _id: activeId, expiresAtMs: Date.now() + 60_000, status: 'completed' });
  assert.deepEqual(await job({ ...trigger, TriggerName: 'another-timer' }), { status: 'rejected' });
  assert.equal(state.has(`${receipts}/${expiredId}`), true);

  const originalCollection = database.collection;
  database.collection = name => {
    const collection = originalCollection(name);
    return { ...collection, where(match) {
      const query = collection.where(match);
      if (match._id !== expiredId) return query;
      return { ...query, async remove() { throw new Error(`synthetic delete failure for ${expiredId}`); } };
    } };
  };
  await assert.rejects(job(trigger), error => error.message === 'SP09_RECEIPT_JOB_FAILED');
  assert.equal(state.has(`${receipts}/${expiredId}`), true);
  const [failedSweep, alert] = logs.map(line => JSON.parse(line));
  assert.equal(failedSweep.failed, 1);
  assert.equal(failedSweep.alert, true);
  assert.equal(alert.event, 'SP09_RECEIPT_BACKLOG_OVER_10M');
  assert.equal(alert.backlogMs >= 11 * 60_000, true);
  assert.deepEqual(Object.keys(alert).sort(), ['backlogMs', 'event']);

  database.collection = originalCollection;
  assert.equal((await job(trigger)).deleted, 1);
  assert.equal((await job(trigger)).deleted, 0);
  assert.equal(state.has(`${receipts}/${expiredId}`), false);
  assert.equal(state.has(`${receipts}/${activeId}`), true);
  assert.deepEqual(logs.map(line => JSON.parse(line).event), [
    'SP09_RECEIPT_CADENCE', 'SP09_RECEIPT_BACKLOG_OVER_10M', 'SP09_RECEIPT_CADENCE', 'SP09_RECEIPT_CADENCE',
  ]);
  assert.ok(!JSON.stringify(logs).includes(expiredId));
  assert.ok(!JSON.stringify(logs).includes(activeId));
  assert.deepEqual(calls, Array(4).fill(config.SP09_ENV_ID));
});

test('V05 settings link reaches the configured withdrawal page without replacing errand publishing', () => {
  const root = join(__dirname, '../apps/mini-program/src');
  const source = (target) => readFileSync(join(root, target), 'utf8');
  assert.match(source('app.config.ts'), /'pages\/errand-publish\/index'[^\n]*'pages\/profile\/index'[^\n]*'pages\/identity-withdrawal\/index'/);
  assert.match(source('pages/index/index.tsx'), /<Navigator url="\/pages\/profile\/index">我的/);
  assert.match(source('pages/profile/index.tsx'), /设置[\s\S]*IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION[\s\S]*url="\/pages\/identity-withdrawal\/index"/);
});

test('SP09 live isolation protects device events and emits only scoped backlog metrics', async () => {
  const { database, state } = storage();
  const appId = 'wx1234567890abcdef';
  let context = {};
  let time = now;
  const events = [];
  const isolated = createProtectedLiveIsolation(database, { environment: environmentId, appId, getWechatContext: () => context }, {
    run: 'b'.repeat(32), operatorDigest: config.tokenDigest, signingKey: 'c'.repeat(64),
    expiresAt: now + 30 * 60_000, releaseAt: now + 6 * 60_000, envelopePrivateKeyPem,
  }, event => events.push(event), () => time);
  const transport = worker.wechat.createWechatIdentityWithdrawalTransport({
    async callFunction({ data }) { return { result: await isolated(data) }; },
  }, 'isolated-function', environmentId, envelopePublicModulus, secureRandom);
  async function invoke(event) { return JSON.parse(JSON.stringify(await transport.invoke(event))); }
  const trigger = { Type: 'Timer', TriggerName: 'sp09ReceiptCadence' };
  await database.collection(cadenceCollection).add({ _id: 'other-run', run: 'other', status: 'completed', expiresAtMs: now - 1 });
  assert.equal(await isolated({ mode: 'seed-cadence', token }), null);
  assert.deepEqual(await invoke({ mode: 'seed-cadence', token }), { status: 'seeded' });
  assert.deepEqual(await invoke(trigger), { status: 'unavailable' });
  context = { APPID: appId, OPENID: 'synthetic-device-principal' };
  assert.deepEqual(await isolated({ ...trigger }), { status: 'unavailable' });
  assert.deepEqual(await invoke({ mode: 'enroll', token }), { status: 'enrolled' });
  const prepared = await invoke({ mode: 'prepare' });
  assert.equal(prepared.status, 'prepared');
  context = { APPID: appId, OPENID: 'different-device-principal' };
  assert.deepEqual(await invoke({ mode: 'prepare' }), { status: 'unavailable' });
  assert.deepEqual(await invoke({ mode: 'enroll', token }), { status: 'unavailable' });
  context = { APPID: appId, OPENID: 'synthetic-device-principal' };
  assert.deepEqual(await invoke({ mode: 'submit', operationId: prepared.operationId, ticket: prepared.ticket }), { status: 'completed' });
  assert.deepEqual(await invoke({ mode: 'query', operationId: prepared.operationId, credential: prepared.credential }), { status: 'completed' });
  assert.equal(JSON.stringify([...state.values()]).includes(context.OPENID), false);
  assert.equal(JSON.stringify([...state.values()]).includes(prepared.credential), false);
  context = {};
  time += 5 * 60_000;
  assert.deepEqual(await isolated(trigger), { status: 'checked', scanned: 2, deleted: 1, failed: 1, backlogMs: 16 * 60_000, alert: true });
  time += 5 * 60_000;
  assert.deepEqual(await isolated(trigger), { status: 'checked', scanned: 1, deleted: 1, failed: 0, backlogMs: 0, alert: false });
  assert.deepEqual(events.map(item => item.event), ['SP09_RECEIPT_CADENCE', 'SP09_RECEIPT_BACKLOG_OVER_10M', 'SP09_RECEIPT_CADENCE']);
  assert.equal(state.has(`${cadenceCollection}/other-run`), true);
});
