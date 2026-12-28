'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const script = require.resolve('../tools/fr00-99-repair-budget.cjs');
const full = require(script);
const single = full.singleTrade;

function trial() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fr00-108-'));
  single.createLedger(directory, 0, 'repair-1');
  return directory;
}

const read = id => ({ id, phase: 0, kind: 'read', tradeId: 'repair-1' });
const write = id => ({ ...read(id), phase: 1, kind: 'mutation', original: { subject: 'A', operation: 'confirm', key: id } });
const recover = (id, source) => ({ ...read(id), phase: 2, original: { id: source.id, ...source.original } });
const known = async () => 'known';
const lost = async () => 'unknown';
const atOne = () => 1;

test('single trial dispatches all 608 SDK attempts, then refuses each extra entry', async () => {
  const directory = trial();
  const dispatched = [];
  function sendToStub(request) {
    dispatched.push(request.id);
    return request.original?.key;
  }
  async function consume(request, send) {
    const isMutation = request.kind === 'mutation';
    await send('start', sendToStub);
    for (let i = 0; i < (isMutation ? 126 : 14); i++) await send(isMutation ? 'write' : 'read', sendToStub);
    assert.deepEqual(await send(isMutation ? 'rollback' : 'commit', sendToStub),
      { result: request.original?.key, remaining: 0 });
    return request.id === 'write4' ? 'unknown' : 'known';
  }
  let sequence = 0;
  for (const [factory, allowed] of [[read, 4], [write, 4]]) {
    for (let i = 1; i <= allowed; i++) {
      const item = factory(`${factory.name}${i}`);
      const [result] = await single.runSynthetic(directory, () => sequence, [item], consume);
      assert.equal(result.value, item.id === 'write4' ? 'unknown' : 'known');
      sequence++;
    }
    await assert.rejects(single.runSynthetic(directory, () => sequence, [factory('extra')], consume),
      /phase exhausted|unknown outcome/);
  }
  const source = write('write4');
  for (const id of ['lookup1', 'lookup2']) {
    const [result] = await single.runSynthetic(directory, () => sequence, [recover(id, source)], consume);
    assert.equal(result.value, 'known');
    sequence++;
  }
  await assert.rejects(single.runSynthetic(directory, () => sequence, [recover('extra', source)], consume), /phase exhausted/);
  const { entries, frozen } = single.readLedger(directory);
  assert.equal(frozen, true);
  assert.equal(entries.filter(entry => entry.kind === 'mutation').length, 4);
  assert.equal(entries.filter(entry => entry.kind === 'read').length, 6);
  assert.equal(entries.reduce((sum, entry) => sum + entry.sdk, 0), 608);
  assert.equal(dispatched.length, 608);
  for (const entry of entries) assert.equal(dispatched.filter(id => id === entry.id).length, entry.sdk);
});

test('single trial rejects a plan swap, a second trade and a batch overdraw before any callback', async t => {
  const directory = trial();
  assert.throws(() => full.readLedger(directory), /invalid ledger/);
  assert.throws(() => full.reserve(directory, 1, [read('full')]), /invalid ledger/);
  assert.throws(() => full.createLedger(directory, 1), /EEXIST/);
  assert.throws(() => single.createLedger(directory, 1, 'repair-2'), /EEXIST/);
  const fullDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'fr00-108-full-'));
  full.createLedger(fullDirectory, 0);
  await assert.rejects(single.runSynthetic(fullDirectory, atOne, [read('single')], known), /invalid ledger/);
  const callback = t.mock.fn(known);
  await assert.rejects(single.runSynthetic(directory, atOne, [{ ...write('other'), tradeId: 'repair-2' }], callback), /wrong trial trade/);
  for (const id of ['first', 'second', 'third']) await single.runSynthetic(directory, atOne, [write(id)], known);
  await assert.rejects(single.runSynthetic(directory, atOne, [write('a'), write('b')], callback), /phase exhausted/);
  assert.equal(callback.mock.callCount(), 0);
  assert.equal(single.readLedger(directory).entries.length, 3);
  await single.runSynthetic(directory, atOne, [write('a')], callback);
  await assert.rejects(single.runSynthetic(directory, atOne, [write('fifth')], callback), /phase exhausted/);
  assert.equal(callback.mock.callCount(), 1);
});

test('two local workers compete for the last A/B reservation and a fresh process cannot renew it', async () => {
  const directory = trial();
  await single.runSynthetic(directory, atOne, [write('first'), write('second')], known);
  const program = `
    const { singleTrade } = require(process.argv[1]);
    const [directory, worker] = process.argv.slice(2);
    process.once('message', async () => {
      const batch = ['A', 'B'].map(subject => ({ id: worker + subject, phase: 1, kind: 'mutation', tradeId: 'repair-1',
        original: { subject, operation: 'confirm', key: worker + subject } }));
      try {
        const outcomes = await singleTrade.runSynthetic(directory, () => 2, batch, async request => {
          const { pending } = singleTrade.readLedger(directory);
          if (pending.map(item => item.id).join() !== batch.map(item => item.id).join()) throw new Error('incomplete precharge');
          return 'known';
        });
        process.exit(outcomes.every(outcome => outcome.value === 'known') ? 0 : 2);
      } catch (error) {
        process.exit(/EEXIST|unresolved reservation|phase exhausted/.test(error.message) ? 1 : 2);
      }
    });
    process.send('ready');
  `;
  const workers = ['left', 'right'].map(worker => spawn(process.execPath, ['-e', program, script, directory, worker],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }));
  await Promise.all(workers.map(worker => once(worker, 'message')));
  const exits = workers.map(worker => once(worker, 'exit'));
  workers.forEach(worker => worker.send('start'));
  assert.deepEqual((await Promise.all(exits)).map(([code]) => code).sort(), [0, 1]);
  const { entries, pending } = single.readLedger(directory);
  assert.match(entries.slice(2).map(item => item.id).join(), /^(leftA,leftB|rightA,rightB)$/);
  assert.deepEqual(pending, []);
  const restart = spawnSync(process.execPath, ['-e', `
    const { singleTrade } = require(process.argv[1]);
    singleTrade.runSynthetic(process.argv[2], () => 3,
      [{ id: 'restart', phase: 1, kind: 'mutation', tradeId: 'repair-1', original: { subject: 'A', operation: 'confirm', key: 'restart' } }],
      () => { process.exit(2); }).catch(error => process.exit(error.message === 'phase exhausted' ? 0 : 3));
  `, script, directory]);
  assert.equal(restart.status, 0);
});

test('per-send overdraw leaves the last SDK attempt for rollback and closes the sender', async t => {
  const directory = trial();
  const dispatch = t.mock.fn();
  let leaked;
  const [result] = await single.runSynthetic(directory, atOne, [write('original')], async (_, send) => {
    leaked = send;
    await send('start', dispatch);
    for (let i = 0; i < 126; i++) await send('write', dispatch);
    await assert.rejects(send('write', dispatch), /sdk exhausted/);
    await assert.rejects(send('commit', dispatch), /batch stopped/);
    assert.equal((await send('rollback', dispatch)).remaining, 0);
    return 'known';
  });
  assert.equal(result.value, 'unknown');
  assert.equal(dispatch.mock.callCount(), 128);
  await assert.rejects(leaked('read', dispatch), /sender closed/);
  assert.equal(dispatch.mock.callCount(), 128);
});

test('unknown stops writes and protects two read-only slots for the matching subject, operation and key', async t => {
  const directory = trial();
  const source = write('uncertain');
  const prepared = recover('lookup', source);
  const callback = t.mock.fn(known);
  await assert.rejects(single.runSynthetic(directory, atOne, [prepared], callback), /recovery requires/);
  await single.runSynthetic(directory, atOne, [source], lost);
  await assert.rejects(single.runSynthetic(directory, atOne, [write('extra')], callback), /unknown outcome/);
  for (const field of ['id', 'subject', 'operation', 'key']) {
    await assert.rejects(single.runSynthetic(directory, atOne, [{ ...prepared, original: { ...prepared.original, [field]: 'wrong' } }],
      callback), /recovery requires/);
  }
  const dispatch = t.mock.fn();
  const [blocked] = await single.runSynthetic(directory, atOne, [prepared], (_, send) => send('write', dispatch));
  assert.match(blocked.reason.message, /read only/);
  assert.equal(dispatch.mock.callCount(), 0);
  await single.runSynthetic(directory, atOne, [recover('second', source)], async (_, send) => {
    for (let i = 0; i < 16; i++) await send('read', dispatch);
    await assert.rejects(send('read', dispatch), /sdk exhausted/);
    return 'known';
  });
  assert.equal(dispatch.mock.callCount(), 16);
  await assert.rejects(single.runSynthetic(directory, atOne, [recover('third', source)], callback), /phase exhausted/);
  assert.equal(callback.mock.callCount(), 0);
});

test('an ambiguous send stops the paired worker from dispatching new writes but permits rollback', async () => {
  const directory = trial();
  const trace = [];
  let siblingStarted;
  const started = new Promise(resolve => { siblingStarted = resolve; });
  let freezeObserved;
  const frozen = new Promise(resolve => { freezeObserved = resolve; });
  const [source, sibling] = await single.runSynthetic(directory, atOne, [write('A'), write('B')], async (request, send) => {
    if (request.id === 'A') {
      await started;
      await assert.rejects(send('write', () => { throw new Error('lost response'); }), /lost response/);
      freezeObserved();
      return 'unknown';
    }
    await send('start', () => trace.push('start'));
    siblingStarted();
    await frozen;
    await assert.rejects(send('write', () => trace.push('unexpected')), /batch stopped/);
    await send('rollback', () => trace.push('rollback'));
    return 'known';
  });
  assert.deepEqual([source.value, sibling.value], ['unknown', 'unknown']);
  assert.deepEqual(trace, ['start', 'rollback']);
  assert.equal(single.readLedger(directory).frozen, true);
});

test('single trial blocks late admissions and stops new sends at the persisted deadline', async t => {
  const directory = trial();
  let now = 290_001;
  const callback = t.mock.fn(known);
  const dispatch = t.mock.fn();
  await assert.rejects(single.runSynthetic(directory, () => now, [read('late')], callback), /window exhausted/);
  assert.equal(callback.mock.callCount(), 0);
  now = 290_000;
  const [result] = await single.runSynthetic(directory, () => now, [write('admitted')], async (_, send) => {
    await send('start', dispatch);
    now = 299_999;
    await send('write', dispatch);
    now++;
    await assert.rejects(send('rollback', dispatch), /send window exhausted/);
    return 'known';
  });
  assert.equal(result.value, 'unknown');
  assert.equal(dispatch.mock.callCount(), 2);
  assert.equal(single.readLedger(directory).startedAt, 0);
  await assert.rejects(single.runSynthetic(directory, () => now, [recover('expired', write('admitted'))], callback), /window exhausted/);

  const earlier = trial();
  now = 1;
  const [timedOut] = await single.runSynthetic(earlier, () => now, [read('sdk-timeout')], async (_, send) => {
    await send('read', () => { now = 10_001; });
    return 'known';
  });
  assert.equal(timedOut.value, 'unknown');
  assert.equal(single.readLedger(earlier).frozen, true);
});

test('a child exiting after precharge leaves pending debits for a restarted process', async () => {
  const directory = trial();
  const child = spawnSync(process.execPath, ['-e', `
    const { singleTrade } = require(process.argv[1]);
    singleTrade.runSynthetic(process.argv[2], () => 1, [{ id: 'pending', phase: 1, kind: 'mutation', tradeId: 'repair-1',
      original: { subject: 'A', operation: 'confirm', key: 'pending' } }], (_, send) => send('start', () => process.exit(9)));
  `, script, directory]);
  assert.equal(child.status, 9);
  const state = single.readLedger(directory);
  assert.equal(state.pending[0].sdk, 128);
  await assert.rejects(single.runSynthetic(directory, atOne, [write('restart')], known), /unresolved reservation/);
  await assert.rejects(single.runSynthetic(directory, atOne, [recover('lookup', write('pending'))], known), /unresolved reservation/);
});

test('single trial cost and operational gates agree with the dispatch handoff', () => {
  const { setup, cleanup, rows, api, estimate, buckets, points, approvedCashYuan } = full.model(true);
  assert.deepEqual(setup, { management: 179, fixture: 64 });
  assert.deepEqual(cleanup, { management: 179, pages: 224, ownership: 640, deletion: 640, verify: 640 });
  assert.deepEqual([rows, api, estimate, buckets, approvedCashYuan], [640, 3184, 193, 9, 0]);
  assert.equal(Object.values(points).reduce((sum, amount) => sum + amount, 0).toFixed(5), '192.33480');
  const readDoc = name => fs.readFileSync(path.join(__dirname, '../docs', name), 'utf8');
  const detail = readDoc('fr00-108-repair-single-trade-budget.md');
  assert.match(detail, /4 写、6 读，共 10 次.*608/);
  assert.match(detail, /243 次.*618 次.*2323 次.*3184 次.*2\.59 次\/秒/);
  assert.match(detail, /193 点.*实际费用上限未证，点数额度待批，新增现金批准额 ¥0/);
  assert.match(detail, /两个真实宿主的共享原子性.*真实 SDK 发出位置待验/);
  assert.match(detail, /用户提供的上海隔离环境概览截图.*8668\.38 点.*套餐剩余 0 点.*按量计费未开启.*3275\.15 点/);
  assert.match(detail, /自动续费未开启.*2027-01-15.*8668\.82 点.*0\.44 点/);
  assert.match(detail, /概览截图缺少用量统计时间和 PG 明细.*4\.45 万点、130\.08 核时、5\.55 GB·时.*0 MB.*按小时更新.*按日展示.*未显示精确统计截止时刻/);
  const pgDelta = 342 * (130.08 - 126.21) + 0.5 * (5.55 - 5.39);
  assert.equal(pgDelta.toFixed(2), '1323.62');
  assert.match(detail, /126\.21 核时、5\.39 GB·时和约 4\.32 万点.*3\.87 核时和 0\.16 GB·时.*1323\.62 点.*1300 点/);
  assert.match(detail, /区间跨越定时器暂停及恢复.*无法将差额归因到 12\/28 12:48 恢复后.*不同口径.*未给出可对齐的统计区间.*现金明细仍待核对/);
  assert.match(detail, /FR00\/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-107-repair-device-checkpoint.md']) {
    assert.match(readDoc(name), /\[FR00-108[^\]]*\]\(fr00-108-repair-single-trade-budget\.md\)/);
  }
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.match(readDoc(name), /\[FR00-108\].*8668\.38 点.*按量未开启.*PG 明细.*隔离试跑/);
  }
});

test('FR00-109 preserves existing management read scope and keeps trial approvals pending', () => {
  const directory = path.join(__dirname, '../docs');
  const filename = 'fr00-109-repair-single-trade-approval.md';
  const detail = fs.readFileSync(path.join(directory, filename), 'utf8');
  const rows = detail.split(/\r?\n/).filter(line => /^\| \d+\. /.test(line));
  assert.equal(rows.length, 12);
  assert.match(rows[0], /管理面只读补证.*已有只读授权，入口及证据待补/);
  for (const row of rows.slice(1)) assert.match(row, /\| 待批 \|$/);
  assert.match(detail, /云操作次数为 \*\*0\*\*.*新增现金批准额 \*\*¥0\*\*/);
  assert.match(detail, /实际费用上限未证/);
  assert.match(detail, /物理名、索引\/函数配置与本轮归属尚待取证/);
  assert.match(detail, /实际吞吐、限流、尾部延迟和管理等待均未证/);

  const { estimate, cleanup } = full.model(true);
  const residual = 8668.38 - estimate;
  assert.ok(detail.includes(residual.toFixed(2)));
  assert.ok(detail.includes((residual / (14.25 * 12)).toFixed(2)));
  const totalCleanup = Object.values(cleanup).reduce((sum, count) => sum + count, 0);
  assert.equal(totalCleanup, 2323);
  assert.ok(detail.includes((totalCleanup / 900).toFixed(4)));
  const pgEstimate = (13008 * 342 + 555 * 0.5) / 100;
  assert.equal(Math.round(pgEstimate * 100) / 100, 44490.14);
  assert.ok(detail.includes('44490.14 点'));

  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-107-repair-device-checkpoint.md']) {
    assert.ok(fs.readFileSync(path.join(directory, name), 'utf8').includes('(' + filename + ')'));
  }
});
