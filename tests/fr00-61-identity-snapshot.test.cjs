'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

test('FR00-61 records local snapshot scope and outstanding platform gates', () => {
  const read = (name) => readFileSync(join(__dirname, '..', name), 'utf8');
  const doc = read('docs/fr00-61-identity-snapshot.md');
  for (const term of ['各读取一次', 'main 默认拒绝', '独立查询适配器', '3.18.7', '同实例', '禁止启动', 'HOLD', '12/31']) {
    assert.ok(doc.includes(term), term);
  }
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-61[\s\S]*?fr00-61-identity-snapshot\.md/);
});
