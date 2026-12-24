'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('FR00-52 unit cost model remains conditional and excludes other charges', () => {
  const doc = readFileSync(join(__dirname, '..', 'docs/fr00-52-local-host-permission-audit.md'), 'utf8');
  assert.equal(342 * 0.5 * 5 / 60, 14.25);
  assert.match(doc, /仅在微型规格匹配时/);
  assert.match(doc, /14.25 点/);
  assert.match(doc, /次数 × GiB × 秒 × 0.11108/);
  assert.match(doc, /容量、流量和其他收费项另计/);
  assert.match(doc, /不能据此确认总价或现金支出/);
});
