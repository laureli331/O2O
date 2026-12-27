'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { phases, limits } = require('../tools/fr00-98-repair-pg-budget.cjs');
const script = require.resolve('../tools/fr00-99-repair-budget.cjs');
const { createLedger, readLedger, reserve, finish, runSynthetic, model } = require(script);

function trial() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fr00-99-'));
  createLedger(directory, 0);
  return directory;
}

const request = (id, phase = 0, kind = 'read') => ({ id, phase, kind });
const known = async () => 'known';

test('FR00-99 consumes all stage slots, preserves readback, rejects replay and overdraw', async () => {
  const directory = trial();
  let sequence = 0;
  for (const [index, phase] of phases.entries()) {
    for (const kind of ['mutation', 'read']) {
      for (let i = 0; i < phase[kind]; i++) {
        const item = request(String(++sequence), index, kind);
        await runSynthetic(directory, () => sequence, [item], known);
        assert.throws(() => reserve(directory, sequence, [item]), /duplicate/);
      }
      assert.throws(() => reserve(directory, sequence, [request('extra', index, kind)]), /phase exhausted/);
    }
  }
  const { entries } = readLedger(directory);
  assert.equal(entries.length, 48);
  assert.equal(entries.reduce((sum, entry) => sum + entry.sdk, 0), 4352);
  assert.throws(() => createLedger(directory, 1), /EEXIST/);
  assert.throws(() => reserve(directory, 100, [request('old')]), /phase reversed/);
});

test('FR00-99 two processes race for the final slot, a restart cannot renew it', async () => {
  const directory = trial();
  for (const id of ['a', 'b', 'c']) await runSynthetic(directory, () => 1, [request(id)], known);
  const program = `
    const { reserve, finish } = require(process.argv[1]);
    const [directory, id] = process.argv.slice(2);
    process.on('message', () => {
      try {
        reserve(directory, 2, [{ phase: 0, kind: 'read', id }]);
        finish(directory, 3, [id], false);
        process.exit(0);
      } catch (error) {
        process.exit(/EEXIST|unresolved reservation|phase exhausted|clock reversed/.test(error.message) ? 1 : 2);
      }
    });
    process.send('ready');
  `;
  const workers = ['A', 'B'].map(id => spawn(process.execPath, ['-e', program, script, directory, id],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  await Promise.all(workers.map(worker => once(worker, 'message')));
  const results = workers.map(worker => once(worker, 'exit'));
  workers.forEach(worker => worker.send('start'));
  assert.deepEqual((await Promise.all(results)).map(([code]) => code).sort(), [0, 1]);
  assert.equal(readLedger(directory).entries.length, 4);
  assert.throws(() => reserve(directory, 4, [request('restart')]), /phase exhausted/);
});

test('FR00-99 paired dispatch reserves atomically, keeps rollback and freezes on ambiguity', async () => {
  const directory = trial();
  const pair = ['A', 'B'].map(id => request(id, 4, 'mutation'));
  const results = await runSynthetic(directory, () => 1, pair, async (item, send) => {
    assert.equal(readLedger(directory).pending.length, 2);
    send('start');
    for (let i = 0; i < 126; i++) send('write');
    assert.throws(() => send('write'), /sdk exhausted/);
    assert.equal(send('rollback'), 0);
    assert.throws(() => send('start'), /no terminal reserve/);
    return 'known';
  });
  assert.deepEqual(results.map(result => result.value), ['known', 'known']);
  assert.throws(() => reserve(directory, 2, ['C', 'D'].map(id => request(id, 4, 'mutation'))), /phase exhausted/);
  assert.equal(readLedger(directory).entries.length, 2);
  await runSynthetic(directory, () => 3, [request('C', 4, 'mutation')], async () => { throw new Error('lost'); });
  assert.throws(() => reserve(directory, 4, [request('other', 5, 'mutation')]), /unknown outcome/);
  assert.throws(() => reserve(directory, 4, [request('other', 9)]), /unknown outcome/);
  for (const id of ['read1', 'read2']) {
    const [result] = await runSynthetic(directory, () => 5, [request(id, 11)], async (_, send) => {
      assert.throws(() => send('write'), /read only/);
      send('start');
      for (let i = 0; i < 14; i++) send('read');
      assert.throws(() => send('read'), /sdk exhausted/);
      assert.equal(send('commit'), 0);
      return 'known';
    });
    assert.equal(result.value, 'known');
  }
  assert.throws(() => reserve(directory, 6, [request('read3', 11)]), /phase exhausted/);
});

test('FR00-99 interrupted reservations, malformed ledgers and expired windows fail closed', () => {
  const directory = trial();
  const lastStart = limits.windowMinutes * 60_000 - limits.timeoutSeconds * 1000;
  assert.throws(() => reserve(directory, lastStart + 1, [request('late')]), /window exhausted/);
  const worker = spawnSync(process.execPath, ['-e', `
    require(process.argv[1]).reserve(process.argv[2], Number(process.argv[3]), [{ phase: 0, id: 'pending', kind: 'read' }]);
    process.exit(9);
  `, script, directory, String(lastStart)]);
  assert.equal(worker.status, 9);
  assert.throws(() => finish(directory, lastStart, ['wrong'], false), /pending mismatch/);
  assert.throws(() => reserve(directory, lastStart, [request('restart')]), /unresolved/);
  assert.throws(() => finish(directory, lastStart - 1, ['pending'], false), /clock reversed/);
  fs.appendFileSync(path.join(directory, 'trial.jsonl'), 'partial');
  assert.throws(() => readLedger(directory), /incomplete ledger/);
  assert.throws(() => readLedger(path.join(directory, 'absent')), /ENOENT/);
});

test('FR00-99 locked SDK retries are opt-in but per-request options can override zero', async t => {
  const sdk = require('@cloudbase/node-sdk');
  assert.equal(sdk.version, '3.18.7');
  const { TcbApiHttpRequester } = require('@cloudbase/node-sdk/dist/utils/tcbapirequester');
  const transport = require('@cloudbase/node-sdk/dist/utils/request-core');
  const fail = t.mock.method(transport, 'request', (_, callback) => callback(Object.assign(new Error('offline'), { code: 'ENOTFOUND' })));
  for (const [options, expected] of [[undefined, 1], [{ retries: 0 }, 1], [{ retries: 1, timeouts: [1] }, 2]]) {
    const requester = new TcbApiHttpRequester({ config: { retries: 0, keepalive: false },
      params: { action: 'database.startTransaction' }, opts: { retryOptions: options } });
    requester.prepareCredentials = async () => {};
    requester.makeParams = async () => ({});
    requester.getHeaders = () => ({});
    const params = requester.makeReqOpts({});
    assert.equal(params.keepalive, false);
    assert.equal(params.times, undefined);
    fail.mock.resetCalls();
    await assert.rejects(requester.request(), /offline/);
    assert.equal(fail.mock.callCount(), expected);
  }
});

test('FR00-99 manual start does not replay, SDK runTransaction retries transaction conflicts', async t => {
  const { Db } = require('@cloudbase/database');
  const { ERRORS } = require('@cloudbase/database/dist/commonjs/const/code');
  const db = require('@cloudbase/node-sdk').init({ env: 'synthetic', retries: 0, keepalive: false }).database();
  const send = t.mock.method(Db.reqClass.prototype, 'send', async () => { throw new Error('offline'); });
  await assert.rejects(db.startTransaction(), /offline/);
  assert.equal(send.mock.callCount(), 1);
  send.mock.resetCalls();
  await assert.rejects(db.runTransaction(async () => {}), /offline/);
  assert.equal(send.mock.callCount(), 1);
  send.mock.resetCalls();
  send.mock.mockImplementation(async () => ({ transactionId: 'synthetic' }));
  const conflict = Object.assign(new Error('conflict'), { code: ERRORS.DATABASE_TRANSACTION_CONFLICT.code });
  const work = t.mock.fn(async () => { throw conflict; });
  await assert.rejects(db.runTransaction(work), /conflict/);
  assert.equal(work.mock.callCount(), 4);
  assert.deepEqual(send.mock.calls.map(call => call.arguments[0]), [
    ...Array(4).fill('database.startTransaction'), 'database.abortTransaction',
  ]);
});

test('FR00-99 setup, cleanup and conditional points reconcile with the handoff', () => {
  const { setup, cleanup, api, estimate, buckets, approvedCashYuan, rows } = model();
  assert.deepEqual(setup, { management: 179, fixture: 800 });
  assert.equal(rows, 4752);
  assert.deepEqual(cleanup, { management: 179, pages: 1372, ownership: rows, deletion: rows, verify: rows });
  assert.deepEqual([api, estimate, buckets, approvedCashYuan], [21186, 455, 14, 0]);
  const single = model(true);
  assert.deepEqual([single.entries, single.sdk, single.rows, single.api, single.estimate], [10, 608, 640, 3184, 193]);
  for (const file of ['fr00-99-repair-budget.md', 'fr00-dispatch-handoff.md', 'first-release-plan-20261123.md']) {
    const text = fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');
    assert.match(text, /FR00-99/);
    assert.match(text, /455 点/);
    assert.match(text, /¥0/);
    assert.match(text, /OPPO B 挂起，A3-03 保持 HOLD/);
  }
});
