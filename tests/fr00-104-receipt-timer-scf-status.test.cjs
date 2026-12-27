const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const reportName = 'fr00-104-receipt-timer-scf-status.md';
const readDoc = (name) => readFileSync(join(__dirname, '../docs', name), 'utf8');
const report = readDoc(reportName);

test('FR00-104 distinguishes SCF API support, caller evidence, the managed resource and service role', () => {
  assert.match(report, /SCF 通用能力[^\n]+`Type=timer`、`Enable=CLOSE` \/ `Enable=OPEN`[^\n]+未提供 dry-run 参数/);
  assert.match(report, /当前账号权限[^\n]+主账号默认拥有全部策略[^\n]+尚无该账号对这条托管记录实际可写的证据/);
  assert.match(report, /CloudBase 托管支持[^\n]+df999953-5354-4f65-88fe-63ca68c32ffe[^\n]+`Enable=1`、`AvailableStatus=Available`[^\n]+未确认该托管触发器可通过 SCF 接口原位修改/);
  assert.match(report, /SCF 服务角色[^\n]+`SCF_QcsRole` \/ `QcloudAccessForScfRole`[^\n]+尚不能判定提示会否影响 `UpdateTriggerStatus`/);
  assert.match(report, /禁止以调用更新接口探权限或修改当前授权/);
  assert.match(report, /可复制给腾讯云支持的问题如下，尚未发送/);
});

test('FR00-104 requires two natural scheduling windows after each approved state change', () => {
  assert.match(report, /执行前[^\n]+由用户确认暂停期限、值守人、预算、两个观察窗口、最晚恢复时间和异常回退授权/);
  assert.match(report, /暂停并验证两轮[^\n]+提交 `Enable=CLOSE` 并省略 `TriggerDesc`[^\n]+独立 `ListTriggers` 确认 `Enable=0`[^\n]+跨至少两个完整的五分钟自然调度点/);
  assert.match(report, /恢复并验证两轮[^\n]+取得恢复授权[^\n]+提交 `Enable=OPEN`[^\n]+回读确认 `Enable=1`[^\n]+核对连续两轮自然调度各一条请求[^\n]+`scanned=0`[^\n]+`alert=false`/);
  assert.match(report, /异常及回退[^\n]+状态未明时禁止盲目重试[^\n]+仅在当前状态明确且已获异常回退授权时切回 `CLOSE`/);
  assert.match(report, /43 点为条件估算，现金批准额仍为 ¥0/);
});

test('FR00-104 is linked from planning and dispatch with existing release gates', () => {
  for (const file of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(file);
    const entry = content.split('\n').find((line) => line.includes('[FR00-104]'));
    assert.ok(entry?.includes(`[FR00-104](${reportName})`));
    assert.match(entry, /CloudBase 托管记录可写性和历史 SCF 服务授权提示对更新接口的影响待平台确认/);
    assert.match(entry, /暂停、恢复和异常回退待批，现金批准额 ¥0/);
    assert.match(content, /FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
