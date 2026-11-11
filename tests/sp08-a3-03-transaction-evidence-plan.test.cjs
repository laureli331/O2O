'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

test('R2.2 records local commit-observer evidence without treating it as CloudBase acceptance', () => {
  const plan = fs.readFileSync(path.join(
    root,
    'docs',
    'sp08-a3-03-cloudbase-isolated-validation-plan-20261108.md',
  ), 'utf8');

  assert.match(plan, /本地模拟结果.*非 CloudBase 运行证据/s);
  assert.match(plan, /sp08-a3-03-transaction-commit-observer\.test\.cjs/);
  assert.match(plan, /3\/3/);
  assert.match(plan, /Db\.reqClass/);
  assert.match(plan, /不证明目标环境的实际冲突响应映射/);
  assert.match(plan, /没有证明任何真实 session 的服务端终态/);
  assert.match(plan, /CON-03 仍按最多 22 次可见 SDK 方法计/);
  assert.match(plan, /A3-03.*`HOLD`/);
});
