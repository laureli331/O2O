'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const script = require.resolve('../tools/fr00-99-repair-budget.cjs');
const { singleTrade, createLedger, reserve, readLedger } = require(script);

const trial = () => {
  const directory = fs.mkdtempSync(join(tmpdir(), 'fr00-111-'));
  singleTrade.createLedger(directory, 0, 'trade');
  return directory;
};
const write = (id, subject = 'scheduler', operation = 'job.formCommission', key = id) => ({
  id, phase: 1, kind: 'mutation', tradeId: 'trade', original: { subject, operation, key },
});
const a = write('A', 'applicant', 'fee.decide', 'confirm-key');
const b1 = write('B1'), b2 = write('B2'), b3 = write('B3');
const triple = [a, b1, b2];
const read = id => ({ id, phase: 0, kind: 'read', tradeId: 'trade' });
const recovery = id => ({ ...read(id), phase: 2, original: { id: a.id, ...a.original } });
const now = () => 1;
const known = async () => 'known';

test('FR00-111 rejects malformed groups atomically and keeps full-plan and pending-batch limits', async t => {
  const directory = trial();
  const callback = t.mock.fn(known);
  const run = batch => singleTrade.runSynthetic(directory, now, batch, callback);
  const invalid = [
    [b1, a, b2], [a, b2, b1], [a, b1, b1], [a, b1, b3], [...triple, b3],
    [write('A'), b1, b2], [write('A', 'owner', 'fee.decide'), b1, b2],
    [write('A', 'applicant', 'fee.propose'), b1, b2],
    [a, write('B1', 'applicant'), b2], [a, b1, write('B2', 'scheduler', 'job.scanDue')],
    [a, b1, { ...b2, original: { ...b2.original, key: 'wrong' } }],
    [a, b1, { ...b2, tradeId: 'other' }], [a, b1, { ...b2, phase: 0 }],
    [a, b1, { ...b2, kind: 'read' }], [a, b1, { ...b2, original: undefined }],
    [{ ...a, original: { ...a.original, key: '' } }, b1, b2],
    [read('one'), read('two'), read('three')],
  ];
  for (const entries of invalid) await assert.rejects(run(entries), /invalid|wrong trial trade|missing original/);
  assert.equal(callback.mock.callCount(), 0);
  assert.deepEqual(singleTrade.readLedger(directory).entries, []);
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const pending = singleTrade.runSynthetic(directory, now, triple, async entry => {
    await hold;
    return callback(entry);
  });
  try {
    await assert.rejects(run([b3]), /unresolved reservation/);
    await assert.rejects(run([recovery('R')]), /unresolved reservation/);
  } finally {
    release();
    await pending;
  }
  await assert.rejects(run([write('other')]), /expected B3/);
  await assert.rejects(run([b3, write('extra')]), /expected B3/);
  await assert.rejects(run([write('B3', 'owner')]), /expected B3/);
  await run([b3]);
  assert.equal(callback.mock.callCount(), 4);
  const full = fs.mkdtempSync(join(tmpdir(), 'fr00-111-full-'));
  createLedger(full, 0);
  assert.throws(() => reserve(full, 1, triple), /invalid batch/);
  assert.deepEqual(readLedger(full).entries, []);
  const partial = trial();
  await singleTrade.runSynthetic(partial, now, [write('earlier')], known);
  await assert.rejects(singleTrade.runSynthetic(partial, now, triple, callback), /invalid batch/);
  assert.equal(callback.mock.callCount(), 4);
  assert.equal(singleTrade.readLedger(partial).entries.length, 1);
});

test('FR00-111 spends the full 608 attempts with a triple then B3 and two original-key reads', async () => {
  const directory = trial();
  const calls = [];
  const run = entries => singleTrade.runSynthetic(directory, now, entries, async (entry, send) => {
    const { pending } = singleTrade.readLedger(directory);
    assert.deepEqual(pending.map(item => item.id), entries.map(item => item.id));
    const dispatch = request => calls.push(request.id);
    const mutation = entry.kind === 'mutation';
    await send('start', dispatch);
    for (let i = 0; i < (mutation ? 126 : 14); i++) await send(mutation ? 'write' : 'read', dispatch);
    assert.equal((await send('commit', dispatch)).remaining, 0);
    return entry.id === 'B3' ? 'unknown' : 'known';
  });
  for (let i = 0; i < 4; i++) await run([read('pre' + i)]);
  await run(triple);
  await run([b3]);
  const lookup = id => ({ ...read(id), phase: 2, original: { id: b3.id, ...b3.original } });
  await run([lookup('R1')]);
  await run([lookup('R2')]);
  await assert.rejects(run([lookup('R3')]), /phase exhausted/);
  const { entries, pending, frozen } = singleTrade.readLedger(directory);
  assert.deepEqual(pending, []);
  assert.equal(frozen, true);
  assert.equal(entries.filter(entry => entry.kind === 'mutation').length, 4);
  assert.equal(entries.filter(entry => entry.kind === 'read').length, 6);
  assert.equal(calls.length, 608);
  assert.equal(entries.reduce((sum, entry) => sum + entry.sdk, 0), 608);
  for (const entry of entries) assert.equal(calls.filter(id => id === entry.id).length, entry.sdk);
  const events = fs.readFileSync(join(directory, 'trial.jsonl'), 'utf8').trim().split('\n').slice(1)
    .map(line => JSON.parse(line).event);
  assert.deepEqual(events.filter(event => event.reserve).map(event => event.reserve.length), [1, 1, 1, 1, 3, 1, 1, 1]);
});

test('FR00-111 freezes on one lost response, stops both siblings and preserves rollbacks and original binding', async t => {
  const directory = trial();
  const trace = [];
  let release;
  const stopped = new Promise(resolve => { release = resolve; });
  let ready;
  const siblingsStarted = new Promise(resolve => { ready = resolve; });
  const result = await singleTrade.runSynthetic(directory, now, triple, async (entry, send) => {
    if (entry.id === 'A') {
      await siblingsStarted;
      try {
        await assert.rejects(send('write', () => { throw new Error('lost response'); }), /lost response/);
      } finally { release(); }
    } else {
      await send('start', () => trace.push(entry.id + '-start'));
      if (trace.length === 2) ready();
      await stopped;
      await assert.rejects(send('write', () => trace.push('unexpected')), /batch stopped/);
      await send('rollback', () => trace.push(entry.id + '-rollback'));
    }
    return 'known';
  });
  assert.deepEqual(result.map(outcome => outcome.value), ['unknown', 'unknown', 'unknown']);
  assert.deepEqual(trace.sort(), ['B1-rollback', 'B1-start', 'B2-rollback', 'B2-start']);
  const callback = t.mock.fn(known);
  await assert.rejects(singleTrade.runSynthetic(directory, now, [b3], callback), /unknown outcome/);
  for (const field of ['id', 'subject', 'operation', 'key']) {
    const query = recovery('R');
    query.original[field] = 'wrong';
    await assert.rejects(singleTrade.runSynthetic(directory, now, [query], callback), /recovery requires/);
  }
  assert.equal(callback.mock.callCount(), 0);
  await singleTrade.runSynthetic(directory, now, [recovery('R')], callback);
  assert.equal(callback.mock.callCount(), 1);
  assert.equal(singleTrade.readLedger(directory).frozen, true);
});

test('FR00-111 enforces the 5-minute window, 10-second deadline and unfinished restart freeze', async t => {
  const directory = trial();
  const callback = t.mock.fn(known);
  let time = 290001;
  await assert.rejects(singleTrade.runSynthetic(directory, () => time, triple, callback), /window exhausted/);
  assert.equal(callback.mock.callCount(), 0);
  time--;
  const dispatch = t.mock.fn();
  const result = await singleTrade.runSynthetic(directory, () => time, triple, async (_, send) => {
    await send('read', dispatch);
    time = 300000;
    await assert.rejects(send('read', dispatch), /send window exhausted/);
    return 'known';
  });
  assert.deepEqual(result.map(outcome => outcome.value), ['unknown', 'unknown', 'unknown']);
  assert.equal(dispatch.mock.callCount(), 3);
  assert.equal(singleTrade.readLedger(directory).frozen, true);
  const interrupted = trial();
  const child = spawnSync(process.execPath, ['-e', `
    const { singleTrade } = require(process.argv[1]);
    singleTrade.runSynthetic(process.argv[2], () => 1, JSON.parse(process.argv[3]),
      (_, send) => send('start', () => process.exit(9)));
  `, script, interrupted, JSON.stringify(triple)]);
  assert.equal(child.status, 9);
  const { pending } = singleTrade.readLedger(interrupted);
  assert.deepEqual(pending.map(entry => entry.id), ['A', 'B1', 'B2']);
  assert.equal(pending.reduce((sum, entry) => sum + entry.sdk, 0), 384);
  await assert.rejects(singleTrade.runSynthetic(interrupted, now, [b3], callback), /unresolved reservation/);
  await assert.rejects(singleTrade.runSynthetic(interrupted, now, [recovery('R')], callback), /unresolved reservation/);
  assert.equal(callback.mock.callCount(), 0);
});

test('FR00-111 records local evidence and retains release gates in the plan and handoff', () => {
  const filename = 'fr00-111-repair-single-trade-concurrency.md';
  const readDoc = name => fs.readFileSync(join(__dirname, '../docs', name), 'utf8');
  const detail = readDoc(filename);
  const figures = [...detail.matchAll(/^\| [^|]+ \| [^|]+ \| (\d+) \|$/gm)].map(match => Number(match[1]));
  assert.deepEqual(figures, [6, 3, 4, 2, 2, 3, 20, 10, 4, 105, 21]);
  assert.equal(figures.slice(0, 6).reduce((sum, value) => sum + value, 0), 20);
  assert.equal(figures.slice(7).reduce((sum, value) => sum + value, 0), 140);
  for (const phrase of ['共 42 次准备请求', 'FEE_FACTS_UNCONFIRMED', '共 126 次', '7 次只读，零写',
    '4 写、6 读，共 10 入口、608 次 SDK', '新增现金批准额 ¥0', '隔离试跑继续阻塞', 'FR00/SP08 未通过',
    'FR01 未放行', 'OPPO B 挂起', 'A3-03 保持 HOLD', '12/31 检查点不变']) {
    assert.ok(detail.includes(phrase), phrase);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(readDoc(name).includes('[FR00-111](' + filename + ')'));
  }
});
