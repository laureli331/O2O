'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { issuer, receive, allowance } = require('../tools/fr00-124-repair-launch.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { directory, launch } = require('./helpers/fr00-124-launch.cjs');

const clock = () => 1;
const scope = () => ({
  directory: directory(), gate: directory(), tradeId: 'trade', digest: 'a'.repeat(64), validUntil: 10,
  window: { batchId: 'batch', instanceId: 'pg', environmentId: 'env', buildDigest: 'b'.repeat(64),
    from: 0, through: 2_700_000, segmentOrigin: 0 },
});
const channel = () => Object.assign(new EventEmitter(), { connected: true });
const child = `
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const { issuer, receive } = require('./tools/fr00-124-repair-launch.cjs');
  const { root, bound, mode } = JSON.parse(process.argv[1]);
  const clock = () => 1;
  const write = fs.writeFileSync;
  fs.writeFileSync = (path, ...args) => {
    if (!path.endsWith('occupied')) return write(path, ...args);
    console.log('occupied');
    if (mode === 'exit') process.exit(17);
    if (mode !== 'failed') write(path, ...args);
    if (mode !== 'success') throw new Error('claim failed');
  };
  const denied = () => assert.fail('unexpected store or SDK call');
  const ledger = { directory: bound.directory, anchor: { read: denied, advance: denied }, control: { stop: denied } };
  (async () => {
    if (mode === 'restart') {
      const record = JSON.parse(fs.readFileSync(require('node:path').join(root, 'batch.issued'), 'utf8'));
      await assert.rejects(receive(process, record, clock, ledger), /LAUNCH/);
      return console.log('denied');
    }
    if (mode === 'issuer') {
      try {
        issuer(root, clock)(bound, () => console.log('delivered'));
      } catch (error) {
        assert.equal(error.code, 'EEXIST');
        console.log('denied');
      }
      return;
    }
    const start = receive(process, bound, clock, ledger);
    process.send('ready', () => {
      if (mode === 'disconnect') process.disconnect();
    });
    try {
      const result = await start;
      assert.equal(result.entry.allowance, 35);
      console.log('launched');
    } catch (error) {
      assert.match(error.message, /claim failed|LAUNCH/);
      console.log('denied');
    }
    await assert.rejects(receive(process, bound, clock, ledger), /LAUNCH/);
    if (process.connected) process.disconnect();
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;

function run(root, bound, mode, deliver) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['-e', child, JSON.stringify({ root, bound, mode })], {
      windowsHide: true, timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe', deliver ? 'ipc' : 'ignore'],
    });
    let output = '';
    let error = '';
    proc.stdout.on('data', data => { output += data; });
    proc.stderr.on('data', data => { error += data; });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code !== (mode === 'exit' ? 17 : 0)) reject(new Error(error));
      else resolve(output.trim());
    });
    if (deliver) proc.once('message', () => deliver(proc));
  });
}

test('FR00-124 only one of three independent issuers can deliver a startup', async () => {
  const root = directory();
  const bound = scope();
  const results = await Promise.all(Array.from({ length: 3 }, () => run(root, bound, 'issuer')));
  assert.deepEqual(results.sort(), ['delivered', 'denied', 'denied']);
});

test('FR00-124 first claim fails before persistence, loses its acknowledgement or exits, then restarts', async () => {
  for (const mode of ['failed', 'lost', 'exit', 'success']) {
    const root = directory();
    const bound = scope();
    const issue = issuer(root, clock);
    const trace = await run(root, bound, mode, proc => issue(bound, message => {
      assert.ok(fs.existsSync(join(root, 'batch.issued')));
      proc.send(message);
    }));
    assert.equal(trace, { failed: 'occupied\ndenied', lost: 'occupied\ndenied', exit: 'occupied',
      success: 'occupied\nlaunched' }[mode]);
    assert.equal(fs.existsSync(join(bound.gate, 'occupied')), ['lost', 'success'].includes(mode));
    assert.throws(() => issue(bound, assert.fail), /LAUNCH/);
    for (let i = 0; i < 3; i++) {
      assert.equal(await run(root, bound, 'restart'), 'denied');
      assert.equal(await run(root, bound, 'issuer'), 'denied');
    }
    assert.equal(fs.existsSync(join(bound.gate, 'occupied')), ['lost', 'success'].includes(mode));
  }
});

test('FR00-124 disconnection and wrong batch deny a real child before claiming', async () => {
  const root = directory();
  const bound = scope();
  assert.equal(await run(root, bound, 'disconnect', () => {}), 'denied');
  const wrong = { ...bound, window: { ...bound.window, batchId: 'other' } };
  assert.equal(await run(root, wrong, 'wrong', proc => issuer(directory(), clock)(bound, message => proc.send(message))), 'denied');
  assert.equal(fs.existsSync(join(bound.gate, 'occupied')), false);
});

test('FR00-124 one signal per channel, including invalid signals, replay, disconnection and expiry at receipt', async () => {
  const bound = scope();
  const ledger = { directory: bound.directory };
  for (const change of [null, { allowance: 33 }, { tradeId: 'other' }, { digest: 'f'.repeat(64) },
    { window: { ...bound.window, buildDigest: 'c'.repeat(64) } }, { gate: directory() },
    { directory: directory() }, { validUntil: 11 }]) {
    const pipe = channel();
    const pending = receive(pipe, bound, clock, ledger);
    issuer(directory(), clock)(bound, message => {
      pipe.emit('message', change && { ...message, ...change });
      pipe.emit('message', message);
    });
    await assert.rejects(pending, /LAUNCH/);
    await assert.rejects(receive(pipe, bound, clock, ledger), /LAUNCH/);
  }
  for (const disconnected of [true, false]) {
    const pipe = channel();
    let now = 1;
    const pending = receive(pipe, bound, () => now, ledger);
    issuer(directory(), clock)(bound, message => pipe.emit('message', message));
    if (disconnected) pipe.connected = false;
    else now = bound.validUntil;
    await assert.rejects(pending, /LAUNCH/);
  }
  assert.equal(fs.existsSync(join(bound.gate, 'occupied')), false);
});

test('FR00-124 issuer failure or acknowledgement loss consumes the attempt without redelivery', t => {
  const write = fs.writeFileSync;
  const bound = scope();
  for (const mode of ['failed', 'lost', 'delivery']) {
    const root = directory();
    const issue = issuer(root, clock);
    const calls = t.mock.fn(() => { throw new Error('delivery'); });
    const writes = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
      if (mode !== 'failed') write(path, ...args);
      if (mode !== 'delivery') throw new Error('issuance');
    });
    assert.throws(() => issue(bound, calls), /issuance|delivery/);
    assert.throws(() => issue(bound, calls), /LAUNCH/);
    assert.equal(writes.mock.callCount(), 1);
    writes.mock.restore();
    assert.equal(calls.mock.callCount(), mode === 'delivery' ? 1 : 0);
    assert.equal(fs.existsSync(join(root, 'batch.issued')), mode !== 'failed');
    if (mode !== 'failed') assert.throws(() => issuer(root, clock)(bound, calls), { code: 'EEXIST' });
  }
});

test('FR00-124 a missing issuance record cannot prove an earlier attempt to a fresh issuer', t => {
  const root = directory();
  const bound = scope();
  const writes = t.mock.method(fs, 'writeFileSync', () => { throw new Error('no record'); });
  assert.throws(() => issuer(root, clock)(bound, assert.fail), /no record/);
  writes.mock.restore();
  const delivery = t.mock.fn();
  issuer(root, clock)(bound, delivery);
  assert.equal(delivery.mock.callCount(), 1);
});

test('FR00-124 the first ledger read rejects a different window, trade or manifest before anchor access', async () => {
  const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
  for (const change of [{ window: { ...scope().window, batchId: 'other' } }, { tradeId: 'other' },
    { digest: 'c'.repeat(64) }]) {
    const bound = scope();
    const actual = { ...bound, ...change };
    const anchor = { advance: () => true, read: assert.fail };
    const rows = { digest: actual.digest, requestId: 'A' };
    singleTrade.createRowLedger(bound.directory, 0, actual.tradeId, anchor, rows, actual.window);
    const ledger = await launch({ directory: bound.directory, anchor }, bound, clock);
    await assert.rejects(ledger.entry.run(() => singleTrade.readLedger(bound.directory, ledger.anchor)), /ENTRY/);
    await assert.rejects(ledger.entry.run(assert.fail), /ENTRY/);
  }
});

test('FR00-124 issuance and delivery consume two more requests, including unsuccessful attempts', () => {
  const base = projection();
  assert.equal(allowance, 35);
  assert.equal(base.api + allowance, 1612);
  assert.equal((base.points + allowance / 100).toFixed(5), '190.86480');
  const check = extra => fits({ requests: allowance + extra, miniProgramCalls: 0, otherPoints: 0,
    extraPgSegments: 0, cash: 0, retries: 0 });
  assert.equal(check(213), true);
  assert.equal(check(214), false);
  assert.equal(check(298), false);
});
