'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { on, once } = require('node:events');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { singleTrade } = require('../tools/fr00-99-repair-budget.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { controlledAnchor } = require('./helpers/fr00-114-anchor.cjs');
const { entry, evidence, guardedAnchor, head, rows, window } = require('./helpers/fr00-128-worker.cjs');

const worker = require.resolve('./helpers/fr00-128-worker.cjs');
const directory = () => fs.mkdtempSync(join(tmpdir(), 'fr00-128-'));

function fixture(recovery = controlledAnchor()) {
  const root = directory();
  const local = controlledAnchor();
  singleTrade.createRowLedger(root, 0, entry.tradeId, local, rows, window);
  local.publish(head, evidence);
  // With a supplied recovery record two separate host copies share the same initial digest.
  if (!fs.existsSync(join(recovery.directory, 'head'))) {
    assert.equal(recovery.advance(null, local.read()), true);
    recovery.publish(head, evidence);
  }
  const hostPaths = [join(root, 'trial.jsonl'), join(local.directory, 'head')];
  const backup = hostPaths.map(path => fs.readFileSync(path));
  return {
    root, local, recovery,
    restore() {
      for (const [index, path] of hostPaths.entries()) fs.writeFileSync(path, backup[index], { flush: true });
    },
    read() { return singleTrade.readLedger(root, local); },
  };
}

async function host(t, f, name, fault = 'none') {
  const child = fork(worker, [f.root, f.local.directory, f.recovery.directory, name, fault],
    { execArgv: [], timeout: 10_000 });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const messages = on(child, 'message', { close: ['exit'] });
  const exit = once(child, 'exit');
  const read = async () => {
    const next = await messages.next();
    assert.equal(next.done, false, 'worker exited before reporting its result');
    return next.value[0];
  };
  assert.deepEqual(await read(), { type: 'ready', host: name });
  return {
    tell: message => child.send(message),
    read,
    async finished() {
      assert.deepEqual(await exit, [0, null]);
      await messages.return();
    },
  };
}

function audit(f, hostName) {
  const record = f.recovery.read(window);
  assert.deepEqual(record.reservation, {
    host: hostName, tradeId: entry.tradeId, window, hash: record.hash, sdk: 128, generation: 1,
    billingVersion: 1, occupiedStarts: [0], status: 'pending',
  });
  return record;
}

async function deny(t, f, name, expected) {
  const process = await host(t, f, name);
  process.tell('race');
  const result = await process.read();
  assert.equal(result.type, 'denied');
  assert.match(result.message, expected);
  await process.finished();
}

test('FR00-128 only one process can consume the same shared reservation and attempt a synthetic send', async t => {
  const f = fixture();
  const workers = await Promise.all(['A', 'B'].map(id => host(t, f, id)));
  workers.forEach(host => host.tell('race'));
  const results = await Promise.all(workers.map(host => host.read()));
  assert.deepEqual(results.map(result => result.type).sort(), ['admitted', 'denied']);
  const winner = results.findIndex(result => result.type === 'admitted');
  const { host: name } = results[winner];
  audit(f, name);
  assert.deepEqual(f.read().pending.map(item => item.sdk), [128]);
  workers[winner].tell('attempt-send');
  assert.deepEqual(await workers[winner].read(), { type: 'sent', host: name });
  await Promise.all(workers.map(host => host.finished()));

  f.restore();
  assert.equal(f.read().entries.length, 0);
  assert.deepEqual(audit(f, name).reservation.occupiedStarts, [0]);
  await Promise.all(['A', 'B'].map(id => deny(t, f, id, /recovery head mismatch|EEXIST/)));
  assert.throws(() => singleTrade.assertCleanup(f.root, guardedAnchor(f.local, f.recovery),
    () => assert.fail('cleanup review should not run')), /recovery head mismatch/);
  audit(f, name);
});

test('FR00-128 a reader sees the previous recovery record until its replacement is complete', t => {
  const { recovery } = fixture();
  const before = recovery.read(window);
  const write = fs.writeFileSync;
  let observed;
  t.mock.method(fs, 'writeFileSync', (path, data, options) => {
    write(path, '', options);
    observed = recovery.read(window);
    write(path, data, { ...options, flag: 'w' });
  });
  recovery.revoke('synthetic-account');
  assert.deepEqual(observed, before);
  assert.deepEqual(recovery.read(window).revoked, ['synthetic-account']);
});

test('FR00-128 separate local locks still contend on the one independent recovery record', async t => {
  const a = fixture();
  const b = fixture(a.recovery);
  const workers = await Promise.all([host(t, a, 'A'), host(t, b, 'B')]);
  workers.forEach(host => host.tell('race'));
  const results = await Promise.all(workers.map(host => host.read()));
  assert.deepEqual(results.map(result => result.type).sort(), ['admitted', 'denied']);
  const winner = results.findIndex(result => result.type === 'admitted');
  assert.match(results[1 - winner].message, /recovery head mismatch|anchor advance failed|EEXIST/);
  workers[winner].tell('attempt-send');
  assert.deepEqual(await workers[winner].read(), { type: 'sent', host: results[winner].host });
  await Promise.all(workers.map(host => host.finished()));
  const record = audit(a, results[winner].host);
  a.restore();
  b.restore();
  await Promise.all([deny(t, a, 'A', /recovery head mismatch/), deny(t, b, 'B', /recovery head mismatch/)]);
  assert.deepEqual(audit(a, results[winner].host), record);
});

test('FR00-128 lost independent evidence stops the already-admitted sender and the other host', async t => {
  const f = fixture();
  const a = await host(t, f, 'A');
  a.tell('race');
  assert.deepEqual(await a.read(), { type: 'admitted', host: 'A' });
  const record = audit(f, 'A');
  const live = join(f.recovery.directory, 'head');
  const held = join(f.recovery.directory, 'held');
  fs.renameSync(live, held);
  try {
    a.tell('attempt-send');
    const result = await a.read();
    assert.equal(result.type, 'denied');
    assert.equal(result.code, 'ENOENT');
    await a.finished();
    await deny(t, f, 'B', /ENOENT/);
    assert.deepEqual(f.read().pending.map(item => item.sdk), [128]);
  } finally {
    fs.renameSync(held, live);
  }
  assert.deepEqual(audit(f, 'A'), record);
  await deny(t, f, 'A', /unresolved reservation/);
  await deny(t, f, 'B', /unresolved reservation/);
});

test('FR00-128 lost condition-write acknowledgement freezes even before the local debit append', async t => {
  const f = fixture();
  const a = await host(t, f, 'A', 'lost-ack');
  a.tell('race');
  const result = await a.read();
  assert.equal(result.type, 'denied');
  assert.match(result.message, /independent acknowledgement lost/);
  await a.finished();
  assert.equal(f.read().entries.length, 0);
  audit(f, 'A');
  await deny(t, f, 'A', /recovery head mismatch/);
  await deny(t, f, 'B', /recovery head mismatch/);
  audit(f, 'A');
});

test('FR00-128 a stop in the independent record denies both the existing sender and a new process', async t => {
  const f = fixture();
  const a = await host(t, f, 'A');
  a.tell('race');
  assert.deepEqual(await a.read(), { type: 'admitted', host: 'A' });
  const record = audit(f, 'A');
  assert.equal(f.recovery.stop(window, 1), true);
  a.tell('attempt-send');
  const result = await a.read();
  assert.equal(result.type, 'denied');
  assert.match(result.message, /recovery control mismatch/);
  await a.finished();
  await deny(t, f, 'B', /recovery control mismatch/);
  assert.deepEqual(f.recovery.read(window).reservation, record.reservation);
  assert.deepEqual(f.read().pending.map(item => item.sdk), [128]);
});

test('FR00-128 counts conditional writes, verification, failures and cleanup against the same envelope', () => {
  const launch = allowance;
  const base = projection();
  assert.equal(base.api + launch, 1616);
  assert.equal((base.points + launch / 100).toFixed(5), '190.90480');
  assert.equal(base.sdk, 288);
  assert.equal(base.pgSegments, 10);
  const options = { miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  const additional = {
    launchCondition: 1, advancementComparisons: 20, stopComparisons: 3,
    incidentReads: 2, failedContender: 1, cleanup: 4,
  };
  const example = Object.values(additional).reduce((total, operations) => total + operations, 0);
  for (const [requests, points, accepted] of [
    [example, '191.21480', true],
    [209, '192.99480', true],
    [210, '193.00480', false],
    [298, '193.88480', false],
    [298 + example, '194.19480', false],
  ]) {
    assert.equal((base.points + (launch + requests) / 100).toFixed(5), points);
    assert.equal(fits({ ...options, requests: launch + requests }), accepted);
  }
  assert.equal((base.points + launch / 100 + 14.25).toFixed(5), '205.15480');
  assert.equal(fits({ ...options, requests: launch, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...options, requests: launch, cash: 0.01 }), false);
  assert.equal(fits({ ...options, requests: launch, retries: 1 }), false);
});
