'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');
const script = require.resolve('../tools/fr00-99-repair-budget.cjs');
const { singleTrade } = require(script);
const helper = require.resolve('./helpers/fr00-114-anchor.cjs');
const { syntheticAnchor } = require(helper);
const { projection, requireCapacity } = require('../tools/fr00-114-repair-budget.cjs');

const clock = () => 1;
const read = id => ({ id, tradeId: 'trade', phase: 0, kind: 'read' });
const write = id => ({ ...read(id), kind: 'mutation', phase: 1, original: id === 'A'
  ? { subject: 'applicant', operation: 'fee.decide', key: 'confirm-key' }
  : { subject: 'scheduler', operation: 'job.formCommission', key: id } });
const batch = ['A', 'B1', 'B2'].map(write);
const [a] = batch;
const b3 = write('B3');
const recovery = id => ({ ...read(id), phase: 2, original: { ...a.original, id: a.id } });
const known = async () => 'known';

function fixture() {
  const directory = fs.mkdtempSync(join(tmpdir(), 'fr00-114-'));
  const anchor = syntheticAnchor();
  singleTrade.createLedger(directory, 0, 'trade', anchor);
  const run = (entries, work = known) => singleTrade.runSynthetic(directory, clock, entries, work, anchor);
  return { directory, anchor, run, path: join(directory, 'trial.jsonl') };
}

function cleanupEvidence({ hash, tradeId }) {
  return { hash, tradeId, stopped: true, approved: true, manifestId: 'approved-batch',
    proofId: 'terminal-record', outcomes: ['succeeded', 'deferred', 'deferred', 'succeeded'] };
}

test('FR00-114 rejects a valid shorter chain, stale replacement and an unanchored ledger', async t => {
  const { directory, anchor, run, path } = fixture();
  const header = fs.readFileSync(path);
  await run(batch);
  const older = fs.readFileSync(path);
  await run([b3]);
  const complete = fs.readFileSync(path);
  const callback = t.mock.fn(known);
  for (const bytes of [older, header]) {
    fs.writeFileSync(path, bytes);
    await assert.rejects(run(batch, callback), /anchor mismatch/);
    assert.throws(() => singleTrade.assertCleanup(directory, anchor, cleanupEvidence), /anchor mismatch/);
  }
  fs.writeFileSync(path, complete);
  await assert.rejects(run([b3], callback), /duplicate id/);
  assert.throws(() => singleTrade.readLedger(directory), /anchor mode mismatch/);
  const old = fs.mkdtempSync(join(tmpdir(), 'fr00-114-old-'));
  singleTrade.createLedger(old, 0, 'trade');
  await assert.rejects(singleTrade.runSynthetic(old, clock, batch, callback, anchor), /anchor mode mismatch/);
  assert.equal(callback.mock.callCount(), 0);
});

test('FR00-114 preserves precharges and refuses retries with either request ID', async t => {
  const { directory, anchor, run } = fixture();
  const callback = t.mock.fn(known);
  await run([a]);
  await assert.rejects(run([a], callback), /duplicate id/);
  await assert.rejects(run([{ ...a, id: 'new-id' }], callback), /duplicate original binding/);
  assert.equal(callback.mock.callCount(), 0);
  assert.equal(singleTrade.readLedger(directory, anchor).entries.length, 1);
});

test('FR00-114 two local processes contend for the whole anchored triple', async () => {
  const { directory, anchor } = fixture();
  const program = `
    const { singleTrade } = require(process.argv[1]);
    const anchor = require(process.argv[2]).syntheticAnchor(process.argv[3]);
    const directory = process.argv[4];
    const batch = JSON.parse(process.argv[5]);
    process.once('message', async () => {
      try {
        const outcomes = await singleTrade.runSynthetic(directory, () => 1, batch, async () => {
          const { pending } = singleTrade.readLedger(directory, anchor);
          if (pending.reduce((sum, item) => sum + item.sdk, 0) !== 384) throw new Error('incomplete');
          return 'known';
        }, anchor);
        process.exit(outcomes.every(item => item.value === 'known') ? 0 : 2);
      } catch (error) {
        process.exit(/EEXIST|unresolved reservation|expected B3/.test(error.message) ? 1 : 2);
      }
    });
    process.send('ready');
  `;
  const workers = [1, 2].map(() => spawn(process.execPath, ['-e', program, script, helper, anchor.directory,
    directory, JSON.stringify(batch)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  await Promise.all(workers.map(worker => once(worker, 'message')));
  const exits = workers.map(worker => once(worker, 'exit'));
  workers.forEach(worker => worker.send('go'));
  assert.deepEqual((await Promise.all(exits)).map(([code]) => code).sort(), [0, 1]);
  const state = singleTrade.readLedger(directory, anchor);
  assert.deepEqual(state.entries.map(item => item.id), ['A', 'B1', 'B2']);
  assert.deepEqual(state.pending, []);
});

test('FR00-114 loss of the anchor at reserve, admission, send or finish stops further transport', async t => {
  for (const failAt of [1, 2, 3, 4]) {
    const { directory, anchor, run } = fixture();
    const readHead = anchor.read;
    let checked = 0;
    anchor.read = () => {
      if (++checked === failAt) throw new Error('anchor unavailable');
      return readHead();
    };
    const dispatch = t.mock.fn();
    await assert.rejects(run([a], async (_, send) => {
      await send('read', dispatch);
      return 'known';
    }), /anchor unavailable/);
    assert.equal(dispatch.mock.callCount(), Number(failAt === 4));
    assert.equal(checked, failAt);
    const state = singleTrade.readLedger(directory, anchor);
    assert.equal(state.pending.length, Number(failAt > 1));
    assert.throws(() => singleTrade.assertCleanup(directory, anchor, cleanupEvidence), /cleanup blocked/);
    if (failAt > 1) await assert.rejects(run([a]), /unresolved reservation/);
  }
  for (const failAt of [2, 3]) {
    const { anchor, run } = fixture();
    const advance = anchor.advance;
    anchor.advance = (previous, hash) => {
      const result = advance(previous, hash);
      if (anchor.counts.writes === failAt) throw new Error('ack lost');
      return result;
    };
    const callback = t.mock.fn(known);
    await assert.rejects(run([a], callback), /ack lost/);
    assert.equal(callback.mock.callCount(), Number(failAt === 3));
    await assert.rejects(run([a], callback), /anchor mismatch/);
  }
});

test('FR00-114 process exits leave the full reservation pending until independently reviewed', async t => {
  for (const stage of ['reserved', 'started', 'written', 'committed', 'before-finish']) {
    const { directory, anchor, run } = fixture();
    const program = `
      const { singleTrade } = require(process.argv[1]);
      const anchor = require(process.argv[2]).syntheticAnchor(process.argv[3]);
      const [directory, stage] = process.argv.slice(4);
      const stop = point => { if (point === stage) process.exit(9); };
      let completed = false;
      const clock = () => { if (completed) stop('before-finish'); return 1; };
      singleTrade.runSynthetic(directory, clock, JSON.parse(process.argv[6]), async (entry, send) => {
        if (entry.id !== 'A') return 'known';
        stop('reserved');
        await send('start', () => stop('started'));
        await send('write', () => stop('written'));
        await send('commit', () => stop('committed'));
        completed = true;
        return 'known';
      }, anchor);
    `;
    const result = spawnSync(process.execPath, ['-e', program, script, helper, anchor.directory, directory,
      stage, JSON.stringify(batch)]);
    assert.equal(result.status, 9, stage + result.stderr.toString());
    const state = singleTrade.readLedger(directory, anchor);
    assert.equal(state.pending.reduce((sum, item) => sum + item.sdk, 0), 384);
    const callback = t.mock.fn(known);
    for (const entries of [batch, [b3], [recovery('R')]]) {
      await assert.rejects(run(entries, callback), stage === 'before-finish' ? /EEXIST/ : /unresolved reservation/);
    }
    assert.equal(callback.mock.callCount(), 0);
    assert.throws(() => singleTrade.assertCleanup(directory, anchor, cleanupEvidence), /cleanup blocked/);
    const committed = ['committed', 'before-finish'].includes(stage);
    const evidence = { stopped: true, hash: state.hash, tradeId: state.tradeId,
      outcomes: state.pending.map(({ id }) => ({ id, proofId: 'proof-' + id,
        status: id !== 'A' || stage === 'reserved' ? 'not-sent' : committed ? 'committed' : 'rolled-back' })) };
    if (stage === 'before-finish') {
      assert.throws(() => singleTrade.sealPending(directory, clock, anchor, () => evidence), /EEXIST/);
      continue;
    }
    for (const invalid of [{ stopped: false }, { hash: 'stale' }, { tradeId: 'other' },
      { outcomes: evidence.outcomes.slice(1) }, { outcomes: evidence.outcomes.map(item => ({ ...item, status: 'unknown' })) }]) {
      assert.throws(() => singleTrade.sealPending(directory, clock, anchor, () => ({ ...evidence, ...invalid })),
        /incomplete review|unverified outcome/);
    }
    singleTrade.sealPending(directory, clock, anchor, () => evidence);
    const reviewed = singleTrade.readLedger(directory, anchor);
    assert.deepEqual(reviewed.entries, state.entries);
    assert.equal(reviewed.frozen, true);
    assert.deepEqual(reviewed.pending, []);
    await assert.rejects(run([b3], callback), /unknown outcome/);
    assert.throws(() => singleTrade.assertCleanup(directory, anchor, cleanupEvidence), /cleanup blocked/);
    if (committed) {
      const wrong = recovery('R');
      wrong.original.key = 'another';
      await assert.rejects(run([wrong], callback), /recovery requires/);
      const [result] = await run([recovery('R')], async (_, send) => {
        await send('read', () => 'original receipt');
        return 'known';
      });
      assert.equal(result.value, 'known');
      await run([recovery('R2')], async (_, send) => {
        await assert.rejects(send('write', callback), /read only/);
        return 'unknown';
      });
    } else await assert.rejects(run([recovery('R')], callback), /recovery requires/);
    assert.equal(callback.mock.callCount(), 0);
  }
});

test('FR00-114 cleanup requires the complete sequence, a stopped batch, approval and verified terminal evidence', async () => {
  const { directory, anchor, run } = fixture();
  const check = verify => singleTrade.assertCleanup(directory, anchor, verify);
  const unrelated = fixture();
  await unrelated.run([b3]);
  assert.throws(() => singleTrade.assertCleanup(unrelated.directory, unrelated.anchor, cleanupEvidence), /cleanup blocked/);
  await run(batch);
  assert.throws(() => check(cleanupEvidence), /cleanup blocked/);
  await run([b3]);
  for (const invalid of [{ stopped: false }, { approved: false }, { hash: 'stale' }, { tradeId: 'other' },
    { manifestId: '' }, { proofId: '' }, { outcomes: ['rejected', 'deferred', 'deferred', 'succeeded'] }]) {
    assert.throws(() => check(state => ({ ...cleanupEvidence(state), ...invalid })), /cleanup evidence missing/);
  }
  assert.equal(check(cleanupEvidence), anchor.read());
});

test('FR00-114 counts every precharge and send against the 20-row conditional budget', async () => {
  const { anchor, run } = fixture();
  let sent = 0;
  const dispatch = () => sent++;
  const consume = async (entry, send) => {
    await send('start', dispatch);
    for (let i = 0; i < (entry.kind === 'read' ? 14 : 126); i++) await send('read', dispatch);
    await send('commit', dispatch);
    return entry.id === 'A' ? 'unknown' : 'known';
  };
  for (const id of ['P1', 'P2', 'P3', 'P4']) await run([read(id)], consume);
  await run(batch, consume);
  await run([recovery('R1')], consume);
  await run([recovery('R2')], consume);
  assert.equal(sent, 480);
  assert.deepEqual(anchor.counts, { reads: 14 + 9 + 480, writes: 15 });
  const split = fixture();
  sent = 0;
  for (const id of ['P1', 'P2', 'P3', 'P4']) await split.run([read(id)], consume);
  for (const entry of [write('B1'), write('B2'), b3, a, recovery('R1'), recovery('R2')]) {
    await split.run([entry], consume);
  }
  assert.equal(sent, 608);
  assert.deepEqual(split.anchor.counts, { reads: 20 + 10 + 608, writes: 21 });
  const fixed = projection();
  assert.deepEqual(fixed.counts, { create: 2, reserveAndFinish: 64, beforeEntry: 20, beforeSend: 1216,
    identity: 10, platformEvidence: 10, cleanupRead: 2, cleanupEvidence: 4 });
  assert.deepEqual([fixed.extra, fixed.api, fixed.points.toFixed(5), fixed.estimate, fixed.blocked],
    [1328, 4454, '205.03480', 206, true]);
  const worst = projection(10);
  assert.deepEqual([worst.extra, worst.api, worst.points.toFixed(5), worst.estimate, worst.blocked],
    [1344, 4470, '205.19480', 206, true]);
  const incident = projection(10, true);
  assert.deepEqual([incident.extra, incident.api, incident.points.toFixed(5), incident.estimate, incident.blocked],
    [1352, 4478, '205.27480', 206, true]);
  assert.throws(requireCapacity, /exceeds/);
});

test('FR00-114 handoff preserves blocked approval and release boundaries', () => {
  const file = 'fr00-114-repair-single-trade-anchor.md';
  const doc = name => fs.readFileSync(join(__dirname, '../docs', name), 'utf8');
  const detail = doc(file);
  for (const phrase of ['4454', '4470', '4478', '206 点', '3184 次、193 点', '重试授权为 0',
    '实际费用上限未证', '新增现金批准额 ¥0', '隔离试跑继续阻塞', 'FR00/SP08 未通过',
    'FR01 未放行', 'A3-03 保持 HOLD', 'OPPO B 挂起', '12/31 检查点不变']) {
    assert.ok(detail.includes(phrase), phrase);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(doc(name).includes('[FR00-114](' + file + ')'));
  }
});
