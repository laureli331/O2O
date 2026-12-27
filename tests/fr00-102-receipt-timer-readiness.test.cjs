const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const readDoc = (name) => readFileSync(join(__dirname, '../docs', name), 'utf8');
const readiness = readDoc('fr00-102-receipt-timer-readiness.md');

test('FR00-102 records the missing readback and identifies a uniquely matched timer', () => {
  assert.match(readiness, /未发出 ListTriggers 请求，无 RequestId/);
  assert.match(readiness, /o2o-f09-pg-test-d2fdhy2c3aaa4c3a/);
  assert.match(readiness, /sp09IdentityReceiptJob/);
  assert.match(readiness, /sp09IdentityReceiptExpiry/);
  assert.match(readiness, /首查省略未知的 `Qualifier` 筛选，由回读取得/);
  assert.match(readiness, /逐页回读 `TotalCount` 和 `Triggers`，要求精确匹配的定时器唯一/);
  assert.match(readiness, /字段表未保证返回两者/);
  assert.match(readiness, /权限错误、空响应、多个匹配或缺少关键字段时，保留现场并停止变更/);
});

test('FR00-102 requires independent update permission, approval and a recovery snapshot', () => {
  assert.match(readiness, /`scf:ListTriggers` 列为函数资源级读权限/);
  assert.match(readiness, /`scf:UpdateTriggerStatus` 列为操作级写权限，资源项为 `\*`/);
  assert.match(readiness, /列表成功只证明当次读取，更新权限另用已有 CAM 有效策略或平台书面说明证明/);
  assert.match(readiness, /禁止为探权限调用更新接口或变更授权/);
  assert.match(readiness, /另获用户授权才可用 `UpdateTriggerStatus` 原位暂停和恢复/);
  assert.match(readiness, /响应不明时停止写入并先独立回读/);
  assert.match(readiness, /仅在原位入口经证实不可用时另审删除重建/);
  assert.match(readiness, /待核字段不能用 `default`、`\$LATEST` 或空值补齐/);
  assert.match(readiness, /43 点是 FR00-101 的局部恢复模型/);
});

test('FR00-102 is linked from both dispatch documents without advancing release or spending approval', () => {
  for (const file of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(file);
    const entry = content.split('\n').find((line) => line.includes('[FR00-102]'));
    assert.match(entry, /\[FR00-102\]\(fr00-102-receipt-timer-readiness\.md\)/);
    assert.match(entry, /现金批准额 ¥0/);
    assert.match(content, /FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
