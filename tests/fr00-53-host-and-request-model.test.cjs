'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sdk = require('@cloudbase/node-sdk');
const { calculate, sdkCalls } = require('../tools/fr00-53-request-model.cjs');

test('FR00-53 locked SDK parses supplied context without establishing its provenance', () => {
  assert.equal(sdk.version, '3.18.7');
  const parsed = sdk.parseContext({ request_id: 'synthetic-request', namespace: 'synthetic-namespace',
    function_name: 'synthetic-function', environment: JSON.stringify({ TEST_SOURCE: 'caller-supplied' }) });
  assert.equal(parsed.requestId, 'synthetic-request');
  assert.equal(parsed.namespace, 'synthetic-namespace');
  assert.equal(parsed.functionName, 'synthetic-function');
  assert.deepEqual(parsed.environment, { TEST_SOURCE: 'caller-supplied' });
  assert.deepEqual(sdk.parseContext({ environ: 'TEST_SOURCE=synthetic' }).environ, { TEST_SOURCE: 'synthetic' });
  assert.throws(() => sdk.parseContext(null));
});

test('FR00-53 conditional request model remains distinct from an execution cap', () => {
  assert.deepEqual(sdkCalls, { publish: 11, apply: 13, select: 26, query: 5 });
  const { rows, totals, createdBusinessDocuments } = calculate();
  assert.deepEqual(rows.map((row) => row.sdkCalls), [55, 218, 49, 62]);
  assert.deepEqual(totals, { publish: 3, apply: 6, select: 8, query: 13, sdkCalls: 384 });
  assert.equal(createdBusinessDocuments, 69);
  assert.equal((createdBusinessDocuments + 1) * 3, 210);
  assert.equal(342 * 0.5 * 5 / 60 * 7, 99.75);
});
