const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const reportName = 'fr00-105-receipt-timer-support-ticket.md';
const readDoc = (name) => readFileSync(join(__dirname, '../docs', name), 'utf8');
const report = readDoc(reportName).replaceAll('\r\n', '\n');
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
  assert.match(reply, /用户自行保存的云端变更及已有只读证据，本次补记仅更新本地记录/);
});

test('FR00-106 records the authorized one-timer removal and two quiet windows', () => {
  assert.match(reply, /目标锁定上海 `ap-shanghai`[^\n]+`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`[^\n]+`sp09IdentityReceiptJob`[^\n]+`sp09IdentityReceiptExpiry`[^\n]+`\$LATEST`[^\n]+`0 \*\/5 \* \* \* \* \*`/);
  assert.match(reply, /用户确认单目标移除及按原配置恢复/);
  assert.match(reply, /CLI 只读查询确认 `pgdoc_data\.sp09_identity_cleanup_results` 总数为 0[^\n]+16aedb6a-6e66-4d98-820a-4cd9e7d15d73/);
  assert.match(reply, /2026-12-28 北京时间 12:21[^\n]+自行保存 `triggers: \[\]`，保存后详情为空/);
  assert.match(reply, /最近一小时的日志[^\n]+北京时间 12:20:13，HTTP 200[^\n]+80f09aa8-5cd3-47a6-8d21-6330a62ae557[^\n]+`scanned=0`、`deleted=0`、`failed=0`、`backlogMs=0`、`alert=false`/);
  assert.match(reply, /12:25 和 12:30 两个自然调度点均无新调用，暂停两轮验收通过/);
});

test('FR00-106 records restoration with before and after read-only evidence and two passing windows', () => {
  assert.match(reply, /恢复前[^\n]+资源包剩余 8668\.82 点、按量未开启[^\n]+集合总数为 0[^\n]+fcb63a5a-1655-46a1-9f3b-d7e659ddac27[^\n]+2026-12-28 北京时间 12:48[^\n]+按原配置保存/);
  assert.match(reply, /前两轮均为 `\$LATEST`、HTTP 200、`SP09_RECEIPT_CADENCE`[^\n]+`scanned=0`、`deleted=0`、`failed=0`、`backlogMs=0`、`alert=false`/);
  assert.match(reply, /12:55:07[^\n]+16da813e-35e7-40cd-9563-030bf5e6daee[^\n]+第一轮通过/);
  assert.match(reply, /13:00:14[^\n]+b04f9db2-6fcf-494f-83ce-7c362ca51ef1[^\n]+第二轮通过/);
  assert.match(reply, /13:05:07[^\n]+额外一轮同样全零/);
  assert.match(reply, /12:50 不作判定[^\n]+恢复后独立只读回查回执集合总数仍为 0[^\n]+9e47b058-9bfe-48f2-bb02-a69044f60cb3[^\n]+恢复两轮验收通过，定时器保持运行/);
  assert.match(reply, /43 点局部模型[^\n]+管理面费用及抵扣归属待证[^\n]+现金批准额 ¥0/);
  assert.equal((10000 - 1331.18).toFixed(2), '8668.82');
  assert.match(reply, /历史套餐用量截图[^\n]+资源包用量 1331\.18 点、按量用量 3275\.15 点[^\n]+按同一万点包推算剩余 8668\.82 点[^\n]+恢复后的实际用量、扣点及现金费用未复核/);
});

test('FR00-106 planning and dispatcher handoff record passing pause and restoration without a cost claim', () => {
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(name);
    assert.ok(content.includes(`[FR00-105](${reportName})`));
    assert.doesNotMatch(content, /待用户自行提交及腾讯云书面答复/);
    const entry = content.split('\n').find((line) => line.includes(`[FR00-106](${replyName})`));
    assert.ok(entry);
    assert.match(entry, /工单 202612278243 答复/);
    assert.match(entry, /客服未实读，项目未试写/);
    assert.match(entry, /12:25、12:30 无新调用，暂停两轮验收通过/);
    assert.match(entry, /恢复前确认集合为空、资源包剩余 8668\.82 点、按量未开启[^\n]+12:48 按原配置恢复[^\n]+12:55:07、13:00:14 两轮验收通过，定时器保持运行/);
    assert.match(entry, /43 点为局部模型，实际费用未复核，现金批准额 ¥0/);
  }

  for (const content of [reply, readDoc('first-release-plan-20261123.md'), readDoc('fr00-dispatch-handoff.md')]) {
    assert.match(content, /FR00\/SP08 未通过，FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
