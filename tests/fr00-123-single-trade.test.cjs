'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { supervisor, allowance } = require('../tools/fr00-123-repair-entry.cjs');
const { fits, projection } = require('../tools/fr00-116-repair-budget.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');

const directory = () => fs.mkdtempSync(join(tmpdir(), 'fr00-123-'));
const window = { batchId: 'batch', instanceId: 'pg', environmentId: 'env', buildDigest: 'b'.repeat(64),
  from: 0, through: 2_700_000, segmentOrigin: 0 };
const rows = { digest: 'a'.repeat(64), requestId: 'A' };
const worker = `
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const { supervisor } = require('./tools/fr00-123-repair-entry.cjs');
  const { singleTrade } = require('./tools/fr00-99-repair-budget.cjs');
  const { controlledCapacity } = require('./tools/fr00-121-repair-control.cjs');
  const { capacityGuard } = require('./tools/fr00-117-repair-capacity.cjs');
  const { controlledAnchor } = require('./tests/helpers/fr00-114-anchor.cjs');
  const { gate, directory, anchorDirectory, mode, rows } = JSON.parse(process.argv[1]);
  const anchor = controlledAnchor(anchorDirectory);
  const read = fs.readFileSync;
  fs.readFileSync = (path, ...args) => {
    if (String(path).endsWith('trial.jsonl')) console.log('ledger');
    return read(path, ...args);
  };
  const control = { stop(bound, generation) {
    console.log('stop');
    if (mode === 'exit') process.exit(17);
    return anchor.stop(bound, generation);
  }};
  const launch = supervisor(gate);
  let ledger;
  try {
    ledger = launch({ directory, anchor, control });
  } catch (error) {
    assert.equal(error.code, 'EEXIST');
    assert.equal(anchor.counts.reads, 0);
    assert.equal(anchor.counts.stops, 0);
    console.log('denied');
    process.exit(0);
  }
  console.log('claimed');
  if (mode === 'claimed') process.exit(16);
  anchor.failStop = mode === 'failure';
  anchor.loseStopAck = mode === 'lost';
  const { entry } = ledger;
  const verify = capacityGuard('trade');
  const run = () => entry.run(() => singleTrade.runSynthetic(directory, () => 1,
    [{ id: 'P1', kind: 'read', phase: 0, tradeId: 'trade' }], () => assert.fail('SDK'),
    ledger.anchor, rows, (bound, at, cutoff, occupied, previous, sending, authority) =>
      controlledCapacity({ allowance: entry.allowance, stop: (...args) => {
        entry.close();
        return ledger.control.stop(...args);
      } }, verify, authority, at, bound, () => 1, cutoff, occupied, previous, sending)));
  (async () => {
    await assert.rejects(run(), /CONTROL|acknowledgement lost/);
    await assert.rejects(run(), /ENTRY/);
    assert.equal(anchor.counts.reads, 1);
    assert.equal(anchor.counts.stops, 1);
    assert.equal(anchor.counts.comparisons, 1);
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;

function scenario(mode) {
  const ledger = directory();
  const gate = directory();
  const anchor = controlledAnchor();
  const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
  singleTrade.createRowLedger(ledger, 0, 'trade', anchor, rows, window);
  const snapshot = { source: 'source', version: 1, cutoff: 1, balance: 30_000_000, pending: 1_000_000,
    adjustment: 0, proof: 'proof', generation: 1 };
  anchor.publish({ window, snapshot, generation: 1, stopped: false, occupiedStarts: [] }, {
    tradeId: 'trade', window, snapshot, cutoff: 1, reconciledThrough: 1, validUntil: 10_000, segmentOrigin: 0,
    occupiedStarts: [0], businessThrough: 10_001, cleanupFrom: 10_001, cleanupThrough: 20_001,
    additionalWindows: [], tailThrough: 21_001,
    charges: { requests: 216, miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 },
    references: { identity: 'i', rowPermissions: 'r', sharedReservation: 's', independentDigest: 'd',
      billingWindows: 'b', pendingUsage: 'p', extraCosts: 'e' },
  });
  return { gate, anchor, args: ['-e', worker, JSON.stringify({ gate, directory: ledger, anchorDirectory: anchor.directory, mode, rows })] };
}

test('FR00-123 competing processes share a single durable claim and a single failed stop', async () => {
  const { args, anchor } = scenario('failure');
  const start = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { windowsHide: true });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error('worker exit ' + code)));
  });
  const traces = await Promise.all([start(), start(), start()]);
  assert.deepEqual(traces.sort(), ['claimed\nledger\nstop', 'denied', 'denied']);
  assert.equal(anchor.read(window).head.stopped, false);
});

test('FR00-123 restart after claim, exit during stop, failed write and lost acknowledgement never reads or retries', () => {
  for (const mode of ['claimed', 'exit', 'failure', 'lost']) {
    const { args, anchor, gate } = scenario(mode);
    const run = () => spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
    const owner = run();
    assert.equal(owner.status, { claimed: 16, exit: 17, failure: 0, lost: 0 }[mode], owner.stderr);
    assert.equal(owner.stdout.trim(), mode === 'claimed' ? 'claimed' : 'claimed\nledger\nstop');
    assert.match(fs.readFileSync(join(gate, 'occupied'), 'utf8'), /stop attempt reserved/);
    assert.equal(anchor.read(window).head.stopped, mode === 'lost');
    for (let i = 0; i < 3; i++) {
      const restart = run();
      assert.equal(restart.status, 0, restart.stderr);
      assert.equal(restart.stdout.trim(), 'denied');
    }
  }
});

test('FR00-123 supervisor consumes its launch capability before a failed write or missing acknowledgement', t => {
  const original = fs.writeFileSync;
  const writes = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
    if (path.endsWith('occupied') && path.includes('lost')) original(path, ...args);
    throw new Error('claim failed');
  });
  for (const kind of ['failed', 'lost']) {
    const gate = fs.mkdtempSync(join(tmpdir(), 'fr00-123-' + kind + '-'));
    const launch = supervisor(gate);
    assert.throws(() => launch({}), /claim failed/);
    assert.throws(() => launch({}), /ENTRY/);
    assert.equal(fs.existsSync(join(gate, 'occupied')), kind === 'lost');
  }
  assert.equal(writes.mock.callCount(), 2);
});

test('FR00-123 retains the earlier nine requests, one startup claim and 23 comparisons at the points boundary', () => {
  assert.equal(allowance, 33);
  const base = projection();
  assert.equal(base.api + allowance, 1610);
  assert.equal((base.points + allowance / 100).toFixed(5), '190.84480');
  const check = extra => fits({ requests: allowance + extra, miniProgramCalls: 0, otherPoints: 0,
    extraPgSegments: 0, cash: 0, retries: 0 });
  assert.equal(check(215), true);
  assert.equal(check(216), false);
  assert.equal(check(298), false);
});
