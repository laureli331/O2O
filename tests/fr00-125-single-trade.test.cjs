'use strict';

const assert = require('node:assert/strict');
const { fork, spawnSync } = require('node:child_process');
const { generateKeyPairSync, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { join } = require('node:path');
const { finished } = require('node:stream/promises');
const test = require('node:test');
const { approve, receive, allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { grant } = require('../tools/fr00-124-repair-launch.cjs');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { directory } = require('./helpers/fr00-124-launch.cjs');

const worker = require.resolve('./helpers/fr00-125-worker.cjs');
const clock = () => 1;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const proof = publicKey.export({ type: 'spki', format: 'pem' });
const options = { execArgv: [], silent: true, timeout: 7_000 };

function fixture() {
  const root = directory();
  const scope = { directory: directory(), gate: directory(), tradeId: 'trade', digest: 'a'.repeat(64),
    validUntil: 10, window: { batchId: 'batch', instanceId: 'pg', environmentId: 'env', buildDigest: 'b'.repeat(64),
      from: 0, through: 2_700_000, segmentOrigin: 0 } };
  const config = join(directory(), 'deployment.json');
  fs.writeFileSync(config, JSON.stringify({ scope, publicKey: proof }));
  return { root, scope, config, arm: () => approve(root, scope, clock, privateKey, worker) };
}

async function output(child, exit = 0) {
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('exit', resolve);
  });
  const [code] = await Promise.all([exited, finished(child.stdout), finished(child.stderr)]);
  assert.equal(code, exit, stderr);
  return stdout.trim();
}

function restartAuthority(root, config) {
  const script = `
    const assert = require('node:assert/strict');
    const { generateKeyPairSync } = require('node:crypto');
    const { readFileSync } = require('node:fs');
    const { approve } = require('./tools/fr00-125-repair-launch.cjs');
    const [root, config, worker] = process.argv.slice(1);
    const { scope } = JSON.parse(readFileSync(config, 'utf8'));
    const { privateKey } = generateKeyPairSync('ed25519');
    assert.throws(() => approve(root, scope, () => 1, privateKey, worker), { code: 'EEXIST' });
  `;
  const result = spawnSync(process.execPath, ['-e', script, root, config, worker], { timeout: 7_000 });
  assert.equal(result.status, 0, result.stderr.toString());
}

test('FR00-125 a cold start cannot bootstrap an approval that failed to persist', async t => {
  const { root, arm, scope, config } = fixture();
  const mocked = t.mock.method(fs, 'writeFileSync', () => { throw new Error('approval write failed'); });
  assert.throws(arm, /approval write failed/);
  mocked.mock.restore();
  assert.equal(fs.existsSync(join(root, 'batch.approved')), false);
  const cold = fork(worker, ['success', config], options);
  cold.once('message', () => cold.disconnect());
  assert.equal(await output(cold), 'denied');
  assert.equal(fs.existsSync(join(scope.gate, 'occupied')), false);
  assert.equal(fs.readdirSync(root).length, 0);
});

test('FR00-125 a consumed approval cannot be reopened after claim or issuance write failure', async t => {
  for (const suffix of ['claimed', 'issued']) {
    for (const acknowledgementLost of [false, true]) {
      const { root, arm, scope, config } = fixture();
      const launch = arm();
      const write = fs.writeFileSync;
      const mocked = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
        if (!path.endsWith('.' + suffix)) return write(path, ...args);
        if (acknowledgementLost) write(path, ...args);
        throw new Error('injected write failure');
      });
      assert.throws(() => launch(['success', config]), /injected write failure/);
      assert.throws(() => launch(['success', config]), /AUTHORIZED_LAUNCH/);
      assert.equal(mocked.mock.calls.filter(call => call.arguments[0].endsWith('.' + suffix)).length, 1);
      mocked.mock.restore();
      assert.equal(fs.existsSync(join(root, 'batch.approved')), true);
      assert.equal(fs.existsSync(join(root, 'batch.issued')), suffix === 'issued' && acknowledgementLost);
      restartAuthority(root, config);
      const fresh = spawnSync(process.execPath, [worker, 'success', config], { timeout: 7_000 });
      assert.equal(fresh.status, 0, fresh.stderr.toString());
      assert.equal(fresh.stdout.toString().trim(), 'denied');
      assert.equal(fs.existsSync(join(scope.gate, 'occupied')), false);
    }
  }
});

test('FR00-125 binds one launch to its selected child across first entry faults and restarts', async t => {
  for (const [mode, expected] of [['success', 'occupied\nlaunched'], ['claim-failed', 'occupied\ndenied'],
    ['claim-lost', 'occupied\ndenied'], ['exit', 'occupied'], ['disconnect', 'denied']]) {
    await t.test(mode, async () => {
      const { root, arm, scope, config } = fixture();
      const launch = arm();
      const child = launch([mode, config]);
      assert.throws(() => launch([mode, config]), /AUTHORIZED_LAUNCH/);
      assert.equal(await output(child, mode === 'exit' ? 17 : 0), expected);
      restartAuthority(root, config);
      const restarted = fork(worker, ['success', config], options);
      restarted.once('message', () => restarted.send(JSON.parse(fs.readFileSync(join(root, 'batch.issued'), 'utf8'))));
      assert.equal(await output(restarted), 'denied');
      assert.equal(fs.existsSync(join(scope.gate, 'occupied')), ['success', 'claim-lost'].includes(mode));
    });
  }
});

test('FR00-125 rejects a fake transport, an unrelated parent key and replay on fresh inherited IPC', async () => {
  const transport = Object.assign(new EventEmitter(), { connected: true, channel: {}, send: assert.fail });
  const { arm, config, scope } = fixture();
  await assert.rejects(receive.call(transport, scope, clock, { directory: scope.directory }, publicKey), /AUTHORIZED_LAUNCH/);
  const seen = await output(arm()(['transcript', config]));
  const [capture, attempted, status] = seen.split('\n');
  assert.match(capture, /^signature=[a-f0-9]{128}$/);
  assert.equal(attempted, 'occupied');
  assert.equal(status, 'launched');

  const replay = fork(worker, ['success', config], options);
  replay.once('message', () => replay.send(capture.slice('signature='.length)));
  assert.equal(await output(replay), 'denied');
  const fresh = fixture();
  const forged = fork(worker, ['success', fresh.config], options);
  const wrongKey = generateKeyPairSync('ed25519').privateKey;
  forged.once('message', challenge => forged.send(sign(null,
    Buffer.from(JSON.stringify(['FR00-125', grant(fresh.scope, clock, allowance), challenge])),
    wrongKey).toString('hex')));
  assert.equal(await output(forged), 'denied');
  const wrongScope = fork(worker, ['success', fresh.config], options);
  wrongScope.once('message', challenge => wrongScope.send(sign(null,
    Buffer.from(JSON.stringify(['FR00-125', grant({ ...fresh.scope, tradeId: 'other' }, clock, allowance), challenge])),
    privateKey).toString('hex')));
  assert.equal(await output(wrongScope), 'denied');
  assert.equal(fs.existsSync(join(fresh.scope.gate, 'occupied')), false);
});

test('FR00-125 retains 288 SDK and ten PG segments with a 193 point ceiling', () => {
  const base = projection();
  assert.equal(base.sdk, 288);
  assert.equal(base.pgSegments, 10);
  assert.equal(allowance, 39);
  assert.equal(base.api + allowance, 1616);
  assert.equal((base.points + allowance / 100).toFixed(5), '190.90480');
  const check = (extra, extraPgSegments = 0) => fits({ requests: allowance + extra,
    miniProgramCalls: 0, otherPoints: 0, extraPgSegments, cash: 0, retries: 0 });
  assert.equal(check(209), true);
  assert.equal(check(210), false);
  assert.equal(check(298), false);
  assert.equal(check(0, 1), false);
});
