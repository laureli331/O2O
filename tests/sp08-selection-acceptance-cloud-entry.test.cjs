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
  const db = {};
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
    async execute(receivedDb, receivedRunId) {
      assert.equal(receivedDb, db);
      assert.equal(receivedRunId, runId);
      calls.push(['run']);
      if (options.resultError) throw options.resultError;
      return { ok: true };
    },
  });
  return { main, calls };
}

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
