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

const replyName = 'fr00-106-receipt-timer-support-reply.md';
const reply = readDoc(replyName);

test('FR00-106 preserves the evidence limits of the customer-relayed support reply', () => {
  assert.match(report, /用户已转述腾讯云工单 202612278243 答复/);
  assert.match(reply, /用户转述的腾讯云工单 202612278243/);
  assert.match(reply, /通用支持 `timer`[^\n]+CloudBase 托管定时器[^\n]+未找到指定资源[^\n]+客服未实际读取/);
  assert.match(reply, /`Enable=CLOSE` 试写[^\n]+超出只读范围，未执行/);
  assert.match(reply, /据客服口径[^\n]+`SCF_QcsRole`[^\n]+COS、CMQ、CLS、APIGW[^\n]+不会拦截[^\n]+`TCB_QcsRole`[^\n]+未实测/);
  assert.match(reply, /云查询、云函数调用、云端写入、部署、服务授权变更、工单发送和清理均为 0/);
});

test('FR00-106 limits the pending CloudBase plan to one timer and verifies both transitions', () => {
  assert.match(reply, /目标锁定上海 `ap-shanghai`[^\n]+`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`[^\n]+`sp09IdentityReceiptJob`[^\n]+`sp09IdentityReceiptExpiry`[^\n]+`\$LATEST`[^\n]+`0 \*\/5 \* \* \* \* \*`/);
  assert.match(reply, /用户须明确批准单目标移除、恢复、异常处理边界/);
  assert.match(reply, /仅在获批后，经 CloudBase 云函数编辑定时触发器移除指定项[^\n]+独立回读确认目标不存在[^\n]+两个完整的五分钟自然调度窗口[^\n]+均无新触发/);
  assert.match(reply, /恢复同名触发器[^\n]+原 Cron、版本及完整配置一致[^\n]+连续两个自然调度窗口应各有一条成功执行[^\n]+`scanned=0`[^\n]+`deleted=0`[^\n]+`failed=0`/);
  assert.match(reply, /失败即停[^\n]+停止追加写入[^\n]+状态不明时禁止重试/);
  assert.match(reply, /43 点局部模型[^\n]+管理面费用及抵扣归属待证[^\n]+现金批准额 ¥0/);
});

test('FR00-106 planning and dispatcher handoff reference the reply and keep the proposed write pending', () => {
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(name);
    assert.ok(content.includes(`[FR00-105](${reportName})`));
    assert.doesNotMatch(content, /待用户自行提交及腾讯云书面答复/);
    const entry = content.split('\n').find((line) => line.includes(`[FR00-106](${replyName})`));
    assert.ok(entry);
    assert.match(entry, /工单 202612278243 答复/);
    assert.match(entry, /客服未实读，项目未试写/);
    assert.match(entry, /待批[^\n]+单条触发器|单触发器[^\n]+待批/);
    assert.match(entry, /各验收两个自然调度窗口，失败即停/);
    assert.match(entry, /43 点为局部模型，管理面费用待证，现金批准额 ¥0/);
  }

  for (const content of [reply, readDoc('first-release-plan-20261123.md'), readDoc('fr00-dispatch-handoff.md')]) {
    assert.match(content, /FR00\/SP08 未通过，FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
