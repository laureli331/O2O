const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const reportName = 'fr00-105-receipt-timer-support-ticket.md';
const readDoc = (name) => readFileSync(join(__dirname, '../docs', name), 'utf8');
const report = readDoc(reportName);
const ticket = report.split('## 可复制工单\n')[1]?.split('## 待回执\n')[0] ?? '';

test('FR00-105 ticket identifies the exact managed timer using the existing read evidence', () => {
  assert.match(ticket, /EnvID：`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`/);
  assert.match(ticket, /Region：`ap-shanghai`/);
  assert.match(ticket, /Namespace：`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`/);
  assert.match(ticket, /FunctionName：`sp09IdentityReceiptJob`/);
  assert.match(ticket, /TriggerName：`sp09IdentityReceiptExpiry`/);
  assert.match(ticket, /Type：`timer`/);
  assert.match(ticket, /Qualifier：`\$LATEST`/);
  assert.match(ticket, /`ListTriggers` 回包[^\n]+`Enable=1`、`AvailableStatus=Available`[^\n]+df999953-5354-4f65-88fe-63ca68c32ffe/);
  assert.match(ticket, /腾讯云主账号通过 SCF `ListTriggers` 成功读到/);
});

test('FR00-105 asks both support questions and requests a reply only', () => {
  assert.match(report, /\[腾讯云工单控制台\]\(https:\/\/console\.cloud\.tencent\.com\/workorder\)/);
  assert.match(ticket, /1\. [^\n]+`UpdateTriggerStatus`[^\n]+`Enable=CLOSE`[^\n]+`Enable=OPEN`[^\n]+CloudBase 同步覆盖[^\n]+官方支持的原位启停入口或流程/);
  assert.match(ticket, /2\. 历史 SCF 服务授权提示是否会拦截[^\n]+`UpdateTriggerStatus`[^\n]+`SCF_QcsRole`、`QcloudAccessForScfRole`/);
  assert.match(ticket, /未调用 `UpdateTriggerStatus`，也未修改触发器或服务授权/);
  assert.match(ticket, /请仅答复，勿代为变更资源或权限/);
});

test('FR00-105 planning and dispatcher handoff keep the support reply pending', () => {
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(name);
    const entry = content.split('\n').find((line) => line.includes(`[FR00-105](${reportName})`));
    assert.ok(entry);
    assert.match(entry, /待用户自行提交及腾讯云书面答复/);
    assert.match(entry, /未调用更新接口。暂停、恢复和异常回退待批，现金批准额 ¥0/);
    assert.match(content, /FR00\/SP08 未通过，FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
