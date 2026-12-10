'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { probeAccountControlConflict } = require('./helpers/account-control-conflict-probe.cjs');
const {
  cleanIsolatedAccountControlProbe, runIsolatedAccountControlProbe, cleanPgAccountControlProbe, runPgAccountControlProbe,
} = require('../tools/sp09-account-control-cloud-probe/driver.cjs');
const { createPgProbeEntry, createProbeEntry, readProbeRuntime } = require('../tools/sp09-account-control-cloud-probe/entry.cjs');

const runId = `sp09_${'a'.repeat(32)}`;
const environmentId = 'cloud1-d2gjahlq39bf141c7';
const collectionName = 'sp01_probe_20261028';
const pgEnvironmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
const pgCollectionName = 'sp09_pg_control_conflict_probe';
const pgRunId = `sp09_pg_${'b'.repeat(32)}`;

function createDatabase(initial = [], readMissing = () => ({ data: [] }), {
  expectedCollection = collectionName, conflictAt = 'write-control', loseBusinessCommit = false,
} = {}) {
  const records = new Map(initial);
  const removed = [];
  const stagedInserts = [];
  function collection(name) {
    assert.equal(name, expectedCollection);
    return {
      doc: id => ({
        async get() { return records.has(id) ? { data: [records.get(id)] } : readMissing(); },
        async remove() {
          removed.push(id);
          return { deleted: records.delete(id) ? 1 : 0 };
        },
      }),
      async add(record) {
        if (records.has(record._id)) throw new Error('duplicate ID');
        records.set(record._id, record);
        return { id: record._id };
      },
    };
  }
  return {
    records,
    removed,
    stagedInserts,
    collection,
    async startTransaction() {
      const snapshot = new Map(records);
      const staged = new Map();
      return {
        aborted: false,
        commited: false,
        collection(name) {
          assert.equal(name, expectedCollection);
          return {
            async add(record) {
              assert.equal(expectedCollection, pgCollectionName);
              assert.equal(records.has(record._id), false);
              assert.equal(staged.has(record._id), false);
              stagedInserts.push(record._id);
              staged.set(record._id, record);
              return { id: record._id };
            },
            doc: id => ({
              async get() { return { data: snapshot.get(id) ?? null }; },
              async update(patch) {
                const current = snapshot.get(id);
                const committed = records.get(id);
                if (current?.revision !== committed?.revision) {
                  if (expectedCollection === pgCollectionName) {
                    assert.deepEqual(patch, { revision: committed.revision, marker: 'stale-write' });
                    assert.notEqual(patch.marker, committed.marker);
                  }
                  if (conflictAt === 'write-control') return { code: 'DATABASE_TRANSACTION_CONFLICT' };
                  if (conflictAt === 'zero-updates') return { updated: 0 };
                }
                if (current === undefined) return { updated: 0 };
                staged.set(id, { ...current, ...patch });
                return { updated: 1 };
              },
              async set(record) {
                assert.equal(expectedCollection, collectionName);
                staged.set(id, { _id: id, ...record });
                return { updated: 0, upserted: [{ _id: id }] };
              },
            }),
          };
        },
        async commit() {
          const witness = [...staged.values()].find(record => record.marker === 'witness');
          const businessFirst = witness?._id === `${pgRunId}_business-first_witness`;
          if (conflictAt === 'commit' && witness && !businessFirst) {
            throw Object.assign(new Error('synthetic commit conflict'), { code: 'DATABASE_TRANSACTION_CONFLICT' });
          }
          for (const [id, record] of staged) records.set(id, record);
          if (businessFirst && loseBusinessCommit) throw new Error('synthetic missing commit receipt');
          this.commited = true;
          return { requestId: 'synthetic-commit' };
        },
        async rollback() {
          staged.clear();
          this.aborted = true;
          return { requestId: 'synthetic-rollback' };
        },
      };
    },
  };
}

test('SP09 isolated driver closes wrong environment and invalid run ID before database access', async () => {
  const openDatabase = () => assert.fail('out-of-scope environment must not open the database');
  for (const input of [{ environmentId: 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a', runId }, { environmentId, runId: 'invalid' }]) {
    await assert.rejects(runIsolatedAccountControlProbe({ ...input, openDatabase, probeConflict: probeAccountControlConflict }), /SP09_PROBE_SCOPE_REJECTED/);
    await assert.rejects(cleanIsolatedAccountControlProbe({ ...input, openDatabase }), /SP09_PROBE_SCOPE_REJECTED/);
  }
});

test('SP09 isolated driver runs one reservation and two synthetic conflict cases, then cleans only owned documents', async () => {
  const unrelated = { _id: 'unrelated', marker: 'untouched' };
  const database = createDatabase([[unrelated._id, unrelated]]);
  const input = { environmentId, runId, openDatabase: () => database, probeConflict: probeAccountControlConflict };
  const result = await runIsolatedAccountControlProbe(input);
  assert.deepEqual(result, { runId, results: ['revoke', 'rebind'].map(scenario => ({
    scenario, outcome: 'conflict-confirmed', stage: 'write-control', witness: 'absent',
  })), cleanupPending: true });
  await assert.rejects(runIsolatedAccountControlProbe(input), /SP09_PROBE_RECORD_EXISTS/);
  const cleanup = await cleanIsolatedAccountControlProbe(input);
  assert.deepEqual(cleanup, { runId, deletedCount: 3 });
  assert.deepEqual(database.removed, [`${runId}_revoke_control`, `${runId}_rebind_control`, `${runId}_run`]);
  assert.deepEqual([...database.records.entries()], [[unrelated._id, unrelated]]);
});

test('SP09 isolated driver stops record cleanup before deletion if any candidate has the wrong owner', async () => {
  const owned = { _id: `${runId}_revoke_control`, sp09ProbeRun: runId };
  const other = { _id: `${runId}_rebind_control`, sp09ProbeRun: `sp09_${'b'.repeat(32)}` };
  const database = createDatabase([[owned._id, owned], [other._id, other]]);
  await assert.rejects(cleanIsolatedAccountControlProbe({ environmentId, runId, openDatabase: () => database }),
    /SP09_PROBE_CLEANUP_OWNERSHIP_MISMATCH/);
  assert.deepEqual(database.removed, []);
});

test('SP09 isolated driver handles an explicitly missing document throughout the probe and cleanup', async () => {
  const missing = { code: 'DOCUMENT_NOT_FOUND' };
  for (const readMissing of [() => missing, () => { throw Object.assign(new Error('missing fixture'), missing); }]) {
    const database = createDatabase([], readMissing);
    const input = { environmentId, runId, openDatabase: () => database, probeConflict: probeAccountControlConflict };
    const result = await runIsolatedAccountControlProbe(input);
    assert.deepEqual(result.results.map(({ outcome, witness }) => [outcome, witness]), [
      ['conflict-confirmed', 'absent'], ['conflict-confirmed', 'absent'],
    ]);
    assert.deepEqual(await cleanIsolatedAccountControlProbe(input), { runId, deletedCount: 3 });
    assert.equal(database.records.size, 0);
  }
});

test('SP09 isolated driver stops before writes when a collection is missing or inaccessible', async () => {
  for (const code of ['DATABASE_COLLECTION_NOT_EXIST', 'DATABASE_PERMISSION_DENIED', 'DATABASE_TIMEOUT']) {
    const record = { _id: `${runId}_run`, sp09ProbeRun: runId };
    const database = createDatabase([[record._id, record]], () => ({ code }));
    const input = { environmentId, runId, openDatabase: () => database, probeConflict: probeAccountControlConflict };
    await assert.rejects(runIsolatedAccountControlProbe(input), /SP09_PROBE_SDK_RESULT_UNCONFIRMED/);
    await assert.rejects(cleanIsolatedAccountControlProbe(input), /SP09_PROBE_SDK_RESULT_UNCONFIRMED/);
    assert.deepEqual(database.removed, []);
    assert.deepEqual([...database.records.values()], [record]);
  }
});

test('SP09 temporary entry checks authorization and runtime before opening the database', async () => {
  const token = 'c'.repeat(64);
  const config = { tokenDigest: createHash('sha256').update(token).digest('hex'), expiresAt: 101, runId };
  const runtime = { environmentId, sdkVersion: '3.18.7', nodeVersion: 'fixture-runtime' };
  let clock = 100;
  const options = { config, runtime, now: () => clock, probeConflict: probeAccountControlConflict,
    openDatabase: () => assert.fail('a rejected or inspect event must not open the database') };
  const entry = createProbeEntry(options);
  assert.deepEqual(await entry({ mode: 'inspect', token }), { ok: true, mode: 'inspect', ...runtime });
  assert.deepEqual(await entry({ mode: 'inspect', token, tcbContext: { accessToken: 'synthetic' } }), {
    ok: true, mode: 'inspect', ...runtime,
  });
  for (const event of [{ mode: 'run' }, { mode: 'run', token: 'd'.repeat(64) },
    { mode: 'run', token: 'd'.repeat(64), tcbContext: { accessToken: 'synthetic' } },
    { mode: 'run', token, runId }, { mode: 'cleanup', token }]) {
    assert.deepEqual(await entry(event), { ok: false, code: 'SP09_PROBE_UNAUTHORIZED' });
  }
  const wrongRuntime = createProbeEntry({ ...options, runtime: { ...runtime, environmentId: 'another-env' } });
  assert.deepEqual(await wrongRuntime({ mode: 'run', token }), {
    ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches: false, sdkVersionMatches: true,
  });
  const wrongSdk = createProbeEntry({ ...options, runtime: { ...runtime, sdkVersion: '4.0.0' } });
  assert.deepEqual(await wrongSdk({ mode: 'inspect', token }), {
    ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches: true, sdkVersionMatches: false,
  });
  clock = 101;
  assert.deepEqual(await entry({ mode: 'run', token }), { ok: false, code: 'SP09_PROBE_UNAUTHORIZED' });
});

test('SP09 PG entry checks the installed SDK version, environment and token before opening its database', async () => {
  const token = 'd'.repeat(64);
  const config = { tokenDigest: createHash('sha256').update(token).digest('hex'), expiresAt: 101, runId: pgRunId };
  const database = createDatabase([], () => ({ code: 'DOCUMENT_NOT_FOUND' }), {
    expectedCollection: pgCollectionName, conflictAt: 'commit',
  });
  let opened = 0;
  const entry = (environment, version, configOverride = config) => createPgProbeEntry({
    config: configOverride, now: () => 100, nodeVersion: 'fixture-node', probeConflict: probeAccountControlConflict,
    loadSdk(moduleName) {
      if (moduleName === '@cloudbase/node-sdk/package.json') return { version };
      assert.equal(moduleName, '@cloudbase/node-sdk');
      return {
        version: '3.10.4', getCloudbaseContext: () => ({ SCF_NAMESPACE: environment }),
        init(options) {
          assert.deepEqual(options, { env: pgEnvironmentId, endPointMode: 'GATEWAY' });
          opened++;
          return { database: () => database };
        },
      };
    },
  });
  const pg = entry(pgEnvironmentId, '4.2.1');
  assert.deepEqual(await pg({ mode: 'inspect', token }), {
    ok: true, mode: 'inspect', environmentId: pgEnvironmentId, sdkVersion: '4.2.1', nodeVersion: 'fixture-node',
  });
  assert.deepEqual(await pg({ mode: 'run', token: 'e'.repeat(64) }), { ok: false, code: 'SP09_PROBE_UNAUTHORIZED' });
  assert.deepEqual(await entry(environmentId, '4.2.1')({ mode: 'run', token }), {
    ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches: false, sdkVersionMatches: true,
  });
  assert.deepEqual(await entry(pgEnvironmentId, '3.10.4')({ mode: 'run', token }), {
    ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches: true, sdkVersionMatches: false,
  });
  assert.equal((await entry(pgEnvironmentId, '4.2.1', { ...config, runId })({ mode: 'run', token })).code,
    'SP09_PROBE_SCOPE_REJECTED');
  assert.equal(opened, 0);

  const result = await pg({ mode: 'run', token });
  assert.deepEqual(result, { ok: true, mode: 'run', runId: pgRunId, cleanupPending: true,
    results: [...['revoke', 'rebind'].map(scenario => ({
      scenario, outcome: 'conflict-confirmed', stage: 'commit', witness: 'absent',
    })), { scenario: 'business-first', outcome: 'business-preserved', stage: 'readback', witness: 'present', revocation: 'observed' }],
  });
  assert.deepEqual(database.stagedInserts, [
    `${pgRunId}_revoke_witness`, `${pgRunId}_rebind_witness`, `${pgRunId}_business-first_witness`,
  ]);
  assert.equal(database.records.get(`${pgRunId}_business-first_control`).revision, 3);
  assert.equal(database.records.get(`${pgRunId}_business-first_witness`).marker, 'witness');
  assert.equal(opened, 1);
  assert.equal((await pg({ mode: 'run', token })).code, 'SP09_PROBE_RECORD_EXISTS');

  assert.deepEqual(await cleanPgAccountControlProbe({
    environmentId: pgEnvironmentId, runId: pgRunId, openDatabase: () => database,
  }), { runId: pgRunId, deletedCount: 5 });
  assert.equal(database.records.size, 0);
});

test('SP09 PG keeps a zero update with distinct values inconclusive and stages no business record', async () => {
  const database = createDatabase([], () => ({ code: 'DOCUMENT_NOT_FOUND' }), {
    expectedCollection: pgCollectionName, conflictAt: 'zero-updates',
  });
  const result = await runPgAccountControlProbe({
    environmentId: pgEnvironmentId, runId: pgRunId, openDatabase: () => database,
    probeConflict: probeAccountControlConflict,
  });
  assert.deepEqual(result.results, [{
    scenario: 'revoke', outcome: 'inconclusive', stage: 'write-control', witness: 'absent',
    writeResult: 'zero-updates', rollbackConfirmed: true,
  }]);
  assert.deepEqual(database.stagedInserts, []);
  assert.equal(database.records.get(`${pgRunId}_revoke_control`).marker, 'revoke');
});

test('SP09 PG reports a committed stale write and stops before running other scenarios', async () => {
  const database = createDatabase([], () => ({ code: 'DOCUMENT_NOT_FOUND' }), {
    expectedCollection: pgCollectionName, conflictAt: 'none',
  });
  const input = {
    environmentId: pgEnvironmentId, runId: pgRunId, openDatabase: () => database,
    probeConflict: probeAccountControlConflict,
  };
  const result = await runPgAccountControlProbe(input);
  assert.deepEqual(result, { runId: pgRunId, cleanupPending: true, results: [{
    scenario: 'revoke', outcome: 'stale-write-observed', stage: 'commit', witness: 'present',
  }] });
  assert.deepEqual([...database.records.keys()], [
    `${pgRunId}_run`, `${pgRunId}_revoke_control`, `${pgRunId}_revoke_witness`,
  ]);
  assert.equal(database.records.get(`${pgRunId}_revoke_control`).marker, 'stale-write');
  assert.deepEqual(await cleanPgAccountControlProbe(input), { runId: pgRunId, deletedCount: 3 });
  assert.equal(database.records.size, 0);
});

test('SP09 PG business-first stops before revocation when the business commit receipt is lost', async () => {
  const database = createDatabase([], () => ({ code: 'DOCUMENT_NOT_FOUND' }), {
    expectedCollection: pgCollectionName, loseBusinessCommit: true,
  });
  const result = await runPgAccountControlProbe({
    environmentId: pgEnvironmentId, runId: pgRunId, openDatabase: () => database,
    probeConflict: probeAccountControlConflict,
  });
  assert.deepEqual(result.results.at(-1), {
    scenario: 'business-first', outcome: 'inconclusive', stage: 'commit-business', witness: 'unknown',
  });
  assert.equal(database.records.get(`${pgRunId}_business-first_control`).revision, 2);
  assert.equal(database.records.get(`${pgRunId}_business-first_witness`).marker, 'witness');
  assert.deepEqual(database.stagedInserts, [`${pgRunId}_business-first_witness`]);
});

test('SP09 PG driver rejects classic environment and IDs before opening storage', async () => {
  const openDatabase = () => assert.fail('out-of-scope PG run must not open the database');
  for (const scope of [{ environmentId, runId: pgRunId }, { environmentId: pgEnvironmentId, runId }]) {
    await assert.rejects(runPgAccountControlProbe({ ...scope, openDatabase }), /SP09_PROBE_SCOPE_REJECTED/);
    await assert.rejects(cleanPgAccountControlProbe({ ...scope, openDatabase }), /SP09_PROBE_SCOPE_REJECTED/);
  }
});

test('SP09 runtime uses the locked SDK context environment selection', () => {
  const resolve = context => readProbeRuntime({
    getCloudbaseContext: () => context, version: '3.18.7',
  }, 'fixture-runtime');
  assert.deepEqual(resolve({ TCB_ENV: environmentId, SCF_NAMESPACE: 'another-env' }), {
    environmentId, sdkVersion: '3.18.7', nodeVersion: 'fixture-runtime',
  });
  assert.equal(resolve({ SCF_NAMESPACE: environmentId }).environmentId, environmentId);
  assert.equal(resolve({}).environmentId, undefined);
});

test('SP09 checks the locked Node SDK context result and its process-wide state separately', () => {
  const sdk = require('@cloudbase/node-sdk');
  assert.equal(sdk.version, '3.18.7');
  const { CloudBase } = require('@cloudbase/node-sdk/dist/cloudbase');
  const previousContext = Object.getOwnPropertyDescriptor(CloudBase, 'scfContext');

  try {
    const first = sdk.parseContext({
      request_id: 'first-fixture-request',
      environment: JSON.stringify({ WX_OPENID: 'fixture-open-id', WX_APPID: 'fixture-app-id' }),
    });
    const second = sdk.parseContext({
      request_id: 'second-fixture-request',
      environment: '{}',
    });

    assert.equal(first.requestId, 'first-fixture-request');
    assert.deepEqual(first.environment, { WX_OPENID: 'fixture-open-id', WX_APPID: 'fixture-app-id' });
    assert.equal(second.requestId, 'second-fixture-request');
    assert.deepEqual(second.environment, {});
    assert.equal(CloudBase.scfContext, second);
  } finally {
    if (previousContext) Object.defineProperty(CloudBase, 'scfContext', previousContext);
    else delete CloudBase.scfContext;
  }
});
