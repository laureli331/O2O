'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { buildSync } = require('esbuild');
const { controlledAnchor } = require('./fr00-114-anchor.cjs');

const input = JSON.parse(readFileSync(0, 'utf8'));
const { outputFiles: [bundle] } = buildSync({
  entryPoints: [join(__dirname, '../../tools/fr00-25-release/single-trade-host.ts')],
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const anchor = controlledAnchor(input.authority);
const receipts = controlledAnchor(input.receipts);
const reader = {};
const fail = () => assert.fail('lookup attempted a non-read operation');
const host = loaded.exports.singleTradeHost({ startTransaction: fail }, input.manifest, input.binding.environmentId, {
  directory: input.directory, anchor, rows: input.rows, clock: () => 1, control: { stop: fail },
  localScan: {
    executor: 'lookup-worker', generation: input.binding.generation + 1, canReceive: fail, send: fail, confirmDecision: fail,
    verifyReader: context => context === reader ? { subject: 'scheduler', role: 'R' } : null,
    readReceipt: binding => receipts.read({}).receipts.find(item => item.binding.requestId === binding.requestId),
  },
}, input.mapping);
process.stdout.write(JSON.stringify(host.lookupScan('B2', input.binding, reader)));
