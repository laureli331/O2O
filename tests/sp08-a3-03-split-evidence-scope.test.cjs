'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

test('R2.3 separates identity and admin evidence without relaxing A3-03 acceptance', () => {
  const plan = fs.readFileSync(path.join(
    root,
    'docs',
    'sp08-a3-03-cloudbase-isolated-validation-plan-20261108.md',
  ), 'utf8');

  assert.match(plan, /## 19\. R2\.3 范围修订：身份与数据库证据分轨/);
  assert.match(plan, /### 19\.2 轨道 A：小程序只读身份检查/);
  assert.match(plan, /### 19\.3 轨道 B：管理端数据库能力验证候选/);
  assert.match(plan, /`SOURCE` 只能作为渠道候选，不能解释为页面或 harness 身份/);
  assert.match(plan, /不得记为目标函数身份门禁通过/);
  assert.match(plan, /不得通过跳过、伪造或放宽该 guard 来运行写测试/);
  assert.match(plan, /唯一指定 runner、防止同一获准 runner 重放或绕过/);
  assert.match(plan, /函数调用 30、可见 SDK 操作 200、峰值测试文档 32、并发 4、控制面逻辑动作 17、CON-03 源码预算 22/);
  assert.match(plan, /`≥27\/200\/34\/≥20` 保持为旧入口基线/);
  assert.match(plan, /A3-03 继续 `HOLD`，`productAcceptancePassed=false`/);
  assert.match(plan, /只授权离线计划记录与本地文档验证/);
});
