'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');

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
  createLiveIsolation, cadenceCollection } = loaded.exports;
const now = Date.UTC(2026, 11, 12);
const token = 'a'.repeat(64);
const config = { tokenDigest: createHash('sha256').update(token).digest('hex'), expiresAt: now + 60_000 };

function storage() {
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
  const main = createSp09IdentityWithdrawalMain(database, {
    expectedWechatAppId: principal.appId, signingKey: '3'.repeat(64), getWXContext: () => context, clock: () => now,
  });
  const bindingId = sp09BindingDocumentId(principal);
  const qualification = { accountId: 'internal', identityVersion: 2, phoneVerification: 'verified',
    identity: { state: 'verified', completedYears: 26 }, verifiedAt: now };
  await database.collection(names.bindings).add({ _id: bindingId, ...principal, accountId: 'internal', active: true });
  await database.collection(names.controls).add({ _id: 'internal', accountId: 'internal', revision: 1 });
  await database.collection(names.qualifications).add({ _id: 'internal', ...qualification });
  const prepared = await main({ mode: 'prepare', accountId: 'forged' });
  assert.equal(prepared.status, 'prepared');
  const request = { mode: 'submit', operationId: prepared.operationId, ticket: prepared.ticket };
  context = { APPID: principal.appId, OPENID: 'unbound' };
  assert.deepEqual(await main({ ...request, OPENID: principal.openId }), { status: 'rejected' });
  context = { APPID: principal.appId, OPENID: principal.openId };
  await database.collection(names.qualifications).doc('internal').update({ identityVersion: 3 });
  assert.deepEqual(await main(request), { status: 'rejected' });
  await database.collection(names.qualifications).doc('internal').update({ identityVersion: 2 });
  assert.deepEqual(await main(request), { status: 'completed' });
  assert.deepEqual(await main(request), { status: 'completed' });
  assert.equal(state.get(`${names.controls}/internal`).revision, 2);
  assert.equal(state.get(`${names.bindings}/${bindingId}`).active, true);
  context = {};
  assert.deepEqual(await main({ mode: 'query', operationId: prepared.operationId, credential: prepared.credential }),
    { status: 'completed' });
  assert.deepEqual(await main({ mode: 'query', operationId: prepared.operationId, credential: 'f'.repeat(64) }),
    { status: 'unavailable' });
  assert.equal(JSON.stringify([...state.values()]).includes(prepared.credential), false);
});

test('SP09 job defines five-minute cadence and emits only aggregate metrics', async () => {
  const { database } = storage();
  const receipts = sp09IdentityCollections.receipts;
  await database.collection(receipts).add({ _id: 'expired', expiresAtMs: now, status: 'completed' });
  assert.equal(sp09IdentityReceiptTrigger.config, '0 */5 * * * * *');
  const reported = [];
  const job = createSp09IdentityReceiptJob(database, async metrics => { reported.push(metrics); }, () => now);
  assert.deepEqual(await job(), { scanned: 1, deleted: 1, failed: 0, backlogMs: 0, alert: false });
  assert.deepEqual(await job(), { scanned: 0, deleted: 0, failed: 0, backlogMs: 0, alert: false });
  assert.deepEqual(reported.map(item => item.deleted), [1, 0]);
});

test('V05 settings link reaches the configured withdrawal page without replacing errand publishing', () => {
  const root = join(__dirname, '../apps/mini-program/src');
  const source = (target) => readFileSync(join(root, target), 'utf8');
  assert.match(source('app.config.ts'), /'pages\/errand-publish\/index'[^\n]*'pages\/profile\/index'[^\n]*'pages\/identity-withdrawal\/index'/);
  assert.match(source('pages/index/index.tsx'), /<Navigator url="\/pages\/profile\/index">我的/);
  assert.match(source('pages/profile/index.tsx'), /设置[\s\S]*IDENTITY_WITHDRAWAL_ENV && IDENTITY_WITHDRAWAL_FUNCTION[\s\S]*url="\/pages\/identity-withdrawal\/index"/);
});

test('SP09 live isolation pseudonymizes one device session and emits only scoped backlog metrics', async () => {
  const { database, state } = storage();
  const appId = 'wx1234567890abcdef';
  let context = {};
  let time = now;
  const events = [];
  const isolated = createLiveIsolation(database, { environment: environmentId, appId, getWechatContext: () => context }, {
    run: 'b'.repeat(32), operatorDigest: config.tokenDigest, signingKey: 'c'.repeat(64),
    expiresAt: now + 30 * 60_000, releaseAt: now + 6 * 60_000,
  }, event => events.push(event), () => time);
  const trigger = { Type: 'Timer', TriggerName: 'sp09ReceiptCadence' };
  await database.collection(cadenceCollection).add({ _id: 'other-run', run: 'other', status: 'completed', expiresAtMs: now - 1 });
  assert.deepEqual(await isolated({ mode: 'seed-cadence', token }), { status: 'seeded' });
  context = { APPID: appId, OPENID: 'synthetic-device-principal' };
  assert.deepEqual(await isolated({ ...trigger }), { status: 'unavailable' });
  assert.deepEqual(await isolated({ mode: 'enroll', token }), { status: 'enrolled' });
  let prepared = await isolated({ mode: 'prepare' });
  assert.equal(prepared.status, 'prepared');
  context = { APPID: appId, OPENID: 'different-device-principal' };
  assert.deepEqual(await isolated({ mode: 'prepare' }), { status: 'unavailable' });
  assert.deepEqual(await isolated({ mode: 'enroll', token }), { status: 'unavailable' });
  context = { APPID: appId, OPENID: 'synthetic-device-principal' };
  assert.deepEqual(await isolated({ mode: 'submit', operationId: prepared.operationId, ticket: prepared.ticket }), { status: 'completed' });
  assert.deepEqual(await isolated({ mode: 'query', operationId: prepared.operationId, credential: prepared.credential }), { status: 'completed' });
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
