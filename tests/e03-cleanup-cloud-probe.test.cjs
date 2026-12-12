'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');

const { outputFiles: [bundle] } = buildSync({
  entryPoints: [path.join(__dirname, '../tools/e03-cleanup-cloud-probe/index.ts')],
  platform: 'node', format: 'cjs', bundle: true, write: false,
});
const probeModule = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, probeModule, probeModule.exports);
const { createProbe, environmentId } = probeModule.exports;

const token = 'a'.repeat(64);
const runId = `e03c-${'d'.repeat(32)}`;
const now = Date.UTC(2026, 11, 12);
const timerName = 'e03CleanupTest';
const receiptCollection = 'e03_ix_receipt_probe';
const config = {
  environment: environmentId, runId, timerName, authorizationExpiresAt: now + 60_000,
  tokenDigest: createHash('sha256').update(token).digest('hex'),
};

function fixtureDatabase({ uncertainRollback = false } = {}) {
  let rows = new Map([[`${receiptCollection}/earlier-run`, { _id: 'earlier-run', expiresAtMs: now - 1 }]]);
  const removed = [];
  const session = (getRows, isTransaction) => ({
    collection: (name) => ({
      async add(data) {
        const key = `${name}/${data._id}`;
        if (getRows().has(key)) throw new Error('fixture already exists');
        getRows().set(key, structuredClone(data));
        return { id: data._id };
      },
      doc: (id) => ({
        async get() {
          const record = structuredClone(getRows().get(`${name}/${id}`));
          return { data: isTransaction ? record ?? null : record ? [record] : [] };
        },
        async update(data) {
          const key = `${name}/${id}`;
          const current = getRows().get(key);
          if (!current) return { updated: 0 };
          getRows().set(key, { ...current, ...structuredClone(data) });
          return { updated: 1 };
        },
        async remove() {
          removed.push(`${name}/${id}`);
          return { deleted: Number(getRows().delete(`${name}/${id}`)) };
        },
      }),
    }),
  });
  const database = {
    ...session(() => rows, false),
    async startTransaction() {
      const pending = structuredClone(rows);
      return {
        ...session(() => pending, true),
        getTransactionId: () => 'synthetic-transaction', commited: false, aborted: false,
        async commit() { rows = pending; this.commited = true; return {}; },
        async rollback() { this.aborted = !uncertainRollback; return {}; },
      };
    },
  };
  return { database, removed, rows: () => rows };
}

test('E03 reuses shared cleanup and receipt boundaries and deletes only the fixed expired fixture', async () => {
  const { database, removed, rows } = fixtureDatabase();
  const probe = createProbe(config, () => database, () => now);
  const timer = { Type: 'Timer', TriggerName: timerName, id: 'earlier-run' };
  assert.deepEqual(await probe(timer), { ok: false, code: 'fixtures-unconfirmed' });
  assert.deepEqual(await probe({ mode: 'run', token: 'b'.repeat(64) }), { ok: false, code: 'unauthorized' });
  assert.equal(rows().size, 1);
  assert.deepEqual(await probe({ mode: 'run', token }), { ok: true, checks: {
    initiallyQualified: true, rolledBack: true, completed: true, unbound: true,
    replayed: true, statusOnly: true, atExpiry: true, reboundDenied: true, wrongProofDenied: true,
  } });
  const active = rows().get(`${receiptCollection}/${runId}-unlink`);
  assert.deepEqual(Object.keys(active).sort(), [
    '_id', 'completedAtMs', 'credentialDigest', 'expiresAtMs', 'operationId', 'probeRun', 'status',
  ]);
  assert.match(active.credentialDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(await probe({ mode: 'inspect', token }), {
    ok: true, activePresent: true, expiredPresent: true, deleted: 0,
  });
  assert.deepEqual(await probe({ ...timer, TriggerName: 'other' }), { ok: false, code: 'unauthorized' });
  const expiredKey = `${receiptCollection}/${runId}-expired`;
  const expired = rows().get(expiredKey);
  rows().set(expiredKey, { ...expired, probeRun: 'earlier-run' });
  assert.deepEqual(await probe(timer), { ok: false, code: 'expired-fixture-unconfirmed' });
  assert.deepEqual(removed, []);
  rows().set(expiredKey, expired);
  assert.deepEqual(await probe(timer), { ok: true, activePresent: true, expiredPresent: false, deleted: 1 });
  assert.deepEqual(await probe(timer), { ok: true, activePresent: true, expiredPresent: false, deleted: 0 });
  assert.deepEqual(removed, [`${receiptCollection}/${runId}-expired`]);
  assert.equal(rows().has(`${receiptCollection}/earlier-run`), true);
  assert.deepEqual(rows().get(`${receiptCollection}/${runId}-unlink`), active);
  assert.equal((await probe({ mode: 'run', token })).ok, false);
  assert.deepEqual(rows().get(`${receiptCollection}/${runId}-unlink`), active);
});

test('E03 refuses wrong environment, expired authorization and uncertain rollback', async () => {
  const { database, removed, rows } = fixtureDatabase({ uncertainRollback: true });
  const open = () => database;
  const event = { mode: 'run', token };
  assert.deepEqual(await createProbe({ ...config, environment: 'other' }, open, () => now)(event), {
    ok: false, code: 'scope-rejected',
  });
  assert.deepEqual(await createProbe(config, open, () => config.authorizationExpiresAt)(event), {
    ok: false, code: 'authorization-expired',
  });
  assert.equal(rows().size, 1);
  const probe = createProbe(config, open, () => now);
  assert.deepEqual(await probe(event), { ok: false, code: 'probe-unconfirmed' });
  assert.equal(rows().has(`${receiptCollection}/${runId}-unlink`), false);
  assert.deepEqual(await probe({ Type: 'Timer', TriggerName: timerName }), { ok: false, code: 'fixtures-unconfirmed' });
  assert.deepEqual(removed, []);
});
