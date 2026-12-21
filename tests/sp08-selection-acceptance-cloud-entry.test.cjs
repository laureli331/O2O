'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');
const { ENVIRONMENT_ID } = require('../tools/sp08-selection-acceptance-probe.cjs');

const sdkName = '@cloudbase/node-sdk';
const { dependencies } = require('../apps/cloud-functions/package.json');
const artifact = buildSync({
  entryPoints: [path.resolve(__dirname, '../tools/sp08-selection-acceptance-cloud-entry.cjs')],
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: [sdkName], write: false,
}).outputFiles[0].text;
const bundle = { exports: {} };
new Function('require', 'module', 'exports', artifact)(require, bundle, bundle.exports);
const { createEntry } = bundle.exports;

const token = 'a'.repeat(64);
const runId = 'b'.repeat(32);
const config = {
  tokenDigest: createHash('sha256').update(token).digest('hex'),
  expiresAt: 5_000, runId,
};

function buildCase(options = {}) {
  const calls = [];
  const logs = [];
  const db = options.db ?? {};
  const mockExecute = async (receivedDb, receivedRunId) => {
    assert.equal(receivedDb, db);
    assert.equal(receivedRunId, runId);
    calls.push(['run']);
    if (options.resultError) throw options.resultError;
    return { ok: true };
  };
  const main = createEntry({
    config: options.config ?? config,
    now: () => options.time ?? 1000,
    loadSdk(name) {
      calls.push(['load', name]);
      if (name === sdkName + '/package.json') return { version: options.version ?? dependencies[sdkName] };
      assert.equal(name, sdkName);
      return {
        getCloudbaseContext: () => options.context ?? { TCB_ENV: ENVIRONMENT_ID, SCF_NAMESPACE: ENVIRONMENT_ID },
        init(input) {
          calls.push(['init', input]);
          return { database: () => db };
        },
      };
    },
    execute: options.db ? undefined : mockExecute,
    verifySameRound: options.verifySameRound,
    log: line => logs.push(JSON.parse(line)),
  });
  return { main, calls, logs };
}

const requestId = '3dfaa720-76be-4bb4-9397-fa1b0dccf8d0';
const unknownCode = 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN';
const privatePayload = 'private connection string and document payload';

function backendReply(code, id = requestId) {
  return { code, requestId: id, body: { token, data: privatePayload } };
}

function backendError(code) {
  return Object.assign(new Error(privatePayload), backendReply(code));
}

function scenario(respond = () => undefined, { commitFlag = true, verifySameRound } = {}) {
  const events = [];
  let rows = new Map();
  let transactionNumber = 0;
  function respondTo(operation, detail, normalResult) {
    events.push([operation, detail]);
    return respond(operation, detail) ?? normalResult();
  }
  const db = {
    env: ENVIRONMENT_ID,
    collection() {
      return { doc: id => ({
        get: async () => respondTo('read', id, () => ({ data: rows.has(id) ? [rows.get(id)] : [], requestId })),
        remove: async () => respondTo('remove', id, () => ({ deleted: Number(rows.delete(id)), requestId })),
      }) };
    },
    async startTransaction() {
      const number = ++transactionNumber;
      return respondTo('start', number, () => {
        const pending = new Map(rows);
        return {
          commited: false,
          aborted: false,
          getTransactionId: () => 'private-transaction-id',
          collection() {
            return { add: async row => respondTo('add', row.kind, () => {
              if (row.kind === 'duplicate') return backendReply('DATABASE_DUPLICATE_WRITE');
              pending.set(row._id, row);
              return { id: row._id, ok: 1, inserted: 1, requestId };
            }) };
          },
          async commit() {
            rows = pending;
            this.commited = commitFlag;
            return respondTo('commit', number, () => ({ requestId }));
          },
          async rollback() {
            return respondTo('rollback', number, () => {
              this.aborted = true;
              return { requestId };
            });
          },
        };
      });
    },
  };
  return { ...buildCase({ db, verifySameRound }), events };
}

test('FR00-20 follow-up checks round-two commit and deliberate rollback without rerunning the confirmed duplicate', async () => {
  assert.equal(typeof bundle.exports.verifySecondRoundAndRollback, 'function');
  const { main, logs, events } = scenario((operation, record) => {
    if (operation === 'add' && record === 'duplicate') assert.fail('duplicate write must not run');
  }, { verifySameRound: false });
  const result = await main({ token });
  assert.deepEqual(result, {
    ok: true, environmentId: ENVIRONMENT_ID,
    checks: ['commit-readback', 'separate-round-committed', 'rollback-absent', 'cleanup-confirmed'],
    cleanedCount: 4, retainedRunMarker: runId + '_fixture',
  });
  assert.deepEqual(events.filter(([operation]) => operation === 'add').map(([, record]) => record),
    ['fixture', 'trade', 'receipt', 'second-trade', 'second-receipt', 'rollback', 'rollback-receipt']);
  const operations = logs[0].operations;
  assert.deepEqual(operations.filter(step => /commitTransaction|abortTransaction/.test(step.operation))
    .map(step => [step.phase, step.transactionOutcome]), [
    ['first-round', 'committed'], ['second-round', 'committed'], ['planned-rollback', 'rolled-back'],
  ]);
  assert.deepEqual(operations.filter(step => step.phase === 'rollback-readback').map(step => [step.record, step.status]),
    [['rollback', 'ok'], ['rollback-receipt', 'ok']]);
});

test('FR00-20 follow-up stops before readback and cleanup when deliberate rollback cannot be confirmed', async () => {
  const { main, logs, events } = scenario((operation, number) => {
    if (operation === 'rollback' && number === 3) return backendReply('DATABASE_TRANSACTION_FAIL');
  }, { verifySameRound: false });
  assert.deepEqual(await main({ token }), { ok: false, code: unknownCode });
  assert.deepEqual(events.at(-1), ['rollback', 3]);
  assert(!events.some(([operation]) => operation === 'remove'));
  assert.equal(logs[0].operations.at(-1).transactionOutcome, 'unknown');
});

test('FR00-20 full probe still stops on the generic error observed in the prior isolated run', async () => {
  const { main, logs, events } = scenario((operation, record) => {
    if (operation === 'add' && record === 'duplicate') return backendReply('DATABASE_REQUEST_FAILED');
  });
  assert.deepEqual(await main({ token, verifySameRound: false }), { ok: false, code: 'probe-unauthorized' });
  assert.deepEqual(events, []);
  assert.deepEqual(await main({ token }), { ok: false, code: 'probe-outcome-unconfirmed' });
  assert.deepEqual(events.at(-1), ['rollback', 2]);
  assert.equal(logs[0].operations.find(step => step.record === 'duplicate' && step.status === 'failed').cloudBaseCode,
    'DATABASE_REQUEST_FAILED');
});

test('FR00-20 diagnoses the exact failed write for both SDK error forms and confirms rollback', async () => {
  for (const form of ['throw', 'return']) {
    const { main, logs, events } = scenario((operation, detail) => {
      if (operation !== 'add' || detail !== 'duplicate') return undefined;
      if (form === 'throw') throw backendError('DATABASE_PERMISSION_DENIED');
      return backendReply('DATABASE_PERMISSION_DENIED');
    });
    assert.deepEqual(await main({ token }), { ok: false, code: 'probe-outcome-unconfirmed' });
    assert.deepEqual(events.at(-1), ['rollback', 2]);
    assert.deepEqual(logs[0].operations.find(step => step.record === 'duplicate' && step.operation === 'database.insertDocument'), {
      phase: 'same-round-conflict', operation: 'database.insertDocument', collection: 'sp08_selection_trades',
      record: 'duplicate', status: 'failed', cloudBaseCode: 'DATABASE_PERMISSION_DENIED', requestId,
      transactionOutcome: 'rolled-back',
    });
  }
});

test('FR00-20 distinguishes a bad add receipt from a reported CloudBase error', async () => {
  const { main, logs, events } = scenario((operation, detail) => operation === 'add' && detail === 'receipt'
    ? { id: token, requestId, ok: 0, inserted: 0 } : undefined);
  assert.equal((await main({ token })).ok, false);
  assert.deepEqual(events.at(-1), ['rollback', 1]);
  const failure = logs[0].operations.find(step => step.status === 'failed');
  assert.equal(failure.record, 'receipt');
  assert.equal(failure.phase, 'first-round');
  assert.equal(failure.probeCode, 'CLOUDBASE_ADD_UNCONFIRMED');
  assert.equal(failure.cloudBaseCode, undefined);
  assert.equal(failure.requestId, requestId);
  assert.equal(failure.transactionOutcome, 'rolled-back');
});

test('FR00-20 stops immediately on unknown start, commit or rollback and preserves the terminal operation', async () => {
  for (const [action, operation, tx] of [
    ['start', 'database.startTransaction', 1],
    ['commit', 'database.commitTransaction', 1],
    ['rollback', 'database.abortTransaction', 2],
  ]) {
    for (const form of ['throw', 'return']) {
      const { main, logs, events } = scenario((name, detail) => {
        if (name !== action || detail !== tx) return undefined;
        if (form === 'throw') throw backendError('DATABASE_TRANSACTION_FAIL');
        return backendReply('DATABASE_TRANSACTION_FAIL');
      });
      assert.deepEqual(await main({ token }), { ok: false, code: unknownCode });
      assert.deepEqual(events.at(-1), [action, tx]);
      const terminal = logs[0].operations.at(-1);
      assert.equal(terminal.operation, operation);
      assert.equal(terminal.status, 'failed');
      assert.equal(terminal.transactionOutcome, 'unknown');
      assert.equal(terminal.cloudBaseCode, 'DATABASE_TRANSACTION_FAIL');
      assert.equal(terminal.requestId, requestId);
    }
  }
});

test('FR00-20 captures passed checkpoints, including real duplicate classification and planned rollback', async () => {
  for (const throwDuplicate of [false, true]) {
    const { main, logs } = scenario((action, value) => {
      if (throwDuplicate && action === 'add' && value === 'duplicate') throw backendError('DATABASE_DUPLICATE_WRITE');
    });
    const result = await main({ token });
    assert.equal(result.ok, true);
    assert.equal(result.cleanedCount, 4);
    const terminal = logs[0].operations.filter(step => /commitTransaction|abortTransaction/.test(step.operation));
    assert.deepEqual(terminal.map(step => [step.phase, step.transactionOutcome]), [
      ['first-round', 'committed'], ['same-round-conflict', 'rolled-back'],
      ['second-round', 'committed'], ['planned-rollback', 'rolled-back'],
    ]);
    assert.equal(logs[0].operations.find(step => step.cloudBaseCode)?.cloudBaseCode, 'DATABASE_DUPLICATE_WRITE');
    assert(!JSON.stringify(logs).includes(runId));
  }
});

test('FR00-20 keeps a success-shaped commit with an unset terminal flag unknown', async () => {
  const { main, logs, events } = scenario(undefined, { commitFlag: false });
  assert.deepEqual(await main({ token }), { ok: false, code: unknownCode });
  assert.deepEqual(events.at(-1), ['commit', 1]);
  assert.deepEqual(logs[0].operations.at(-1), {
    phase: 'first-round', operation: 'database.commitTransaction', status: 'failed', requestId,
    transactionOutcome: 'unknown', probeCode: unknownCode,
  });
});

test('FR00-20 preserves both the write error and the unfinished rollback error', async () => {
  const { main, logs, events } = scenario((action, detail) => {
    if (action === 'add' && detail === 'duplicate') throw backendError('DATABASE_DUPLICATE_WRITE');
    if (action === 'rollback' && detail === 2) return backendReply('DATABASE_TRANSACTION_FAIL');
  });
  assert.deepEqual(await main({ token }), { ok: false, code: unknownCode });
  assert.deepEqual(events.at(-1), ['rollback', 2]);
  assert.deepEqual(logs[0].operations.slice(-2).map(step => [step.operation, step.cloudBaseCode, step.transactionOutcome]), [
    ['database.insertDocument', 'DATABASE_DUPLICATE_WRITE', 'unknown'],
    ['database.abortTransaction', 'DATABASE_TRANSACTION_FAIL', 'unknown'],
  ]);
});

test('FR00-20 logs only agreed diagnostic metadata and omits tokens, payloads and unrecognized values', async () => {
  const { main, logs, events } = scenario((operation, detail) => {
    if (operation === 'read' && detail.endsWith('_fixture')) {
      return backendReply('DATABASE_' + token, token);
    }
  });
  const result = await main({ token, tcbContext: { privatePayload } });
  assert.deepEqual(result, { ok: false, code: 'read-unconfirmed' });
  assert.equal(events.length, 1);
  assert.deepEqual(logs[0].operations, [{
    phase: 'preflight', operation: 'database.getDocument', collection: 'sp08_selection_acceptance_fixture',
    record: 'fixture', status: 'failed', probeCode: 'read-unconfirmed', cloudBaseCode: 'unrecognized',
    transactionOutcome: 'not-applicable',
  }]);
  const serialized = JSON.stringify({ result, logs });
  for (const secret of [token, config.tokenDigest, runId, privatePayload, 'private-transaction-id', 'stack', 'body']) {
    assert(!serialized.includes(secret));
  }
});

test('FR00-20 bundled function fails closed before loading SDK on invalid, expired or out-of-scope authorization', async () => {
  for (const [options, event] of [
    [{}, { token: 'x'.repeat(64) }],
    [{}, { token, runId: 'f'.repeat(32) }],
    [{}, { token, env: ENVIRONMENT_ID }],
    [{ time: config.expiresAt }, { token }],
    [{ config: { ...config, expiresAt: 2_000_000 } }, { token }],
    [{ config: { ...config, runId: '' } }, { token }],
  ]) {
    const { main, calls } = buildCase(options);
    assert.deepEqual(await main(event), { ok: false, code: 'probe-unauthorized' });
    assert.deepEqual(calls, []);
  }
});

test('FR00-20 bundled function rejects missing or mismatched runtime before initializing the database', async () => {
  for (const options of [
    { context: {} },
    { context: { TCB_ENV: 'another-environment' } },
    { context: { TCB_ENV: ENVIRONMENT_ID, SCF_NAMESPACE: 'another-environment' } },
    { version: '4.2.1' },
  ]) {
    const { main, calls } = buildCase(options);
    assert.deepEqual(await main({ token, tcbContext: { TCB_ENV: ENVIRONMENT_ID } }), { ok: false, code: 'runtime-mismatch' });
    assert(calls.every(([event]) => event === 'load'));
  }
});

test('FR00-20 bundled function uses the fixed environment and run id and sanitizes unknown errors', async () => {
  const { main, calls } = buildCase();
  assert.deepEqual(await main({ token, tcbContext: { TCB_ENV: 'untrusted' } }), { ok: true });
  assert.deepEqual(calls.slice(-2), [['init', { env: ENVIRONMENT_ID }], ['run']]);
  const unknown = new Error('raw backend error body');
  unknown.code = 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN';
  assert.deepEqual(await buildCase({ resultError: unknown }).main({ token }),
    { ok: false, code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
  assert.deepEqual(await buildCase({ resultError: new Error(token) }).main({ token }),
    { ok: false, code: 'probe-outcome-unconfirmed' });
});
