const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const readDoc = (name) => readFileSync(join(__dirname, '../docs', name), 'utf8');
const handoff = readDoc('fr00-103-receipt-timer-readonly-handoff.md');

test('FR00-103 distinguishes the confirmed query scope from independent CloudBase mapping evidence', () => {
  assert.match(handoff, /调度侧未自行发出云端请求/);
  assert.match(handoff, /https:\/\/console\.cloud\.tencent\.com\/api\/explorer\?Action=DescribeEnvs&Product=tcb&Version=2018-06-08/);
  assert.match(handoff, /只填 `EnvId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，`Region` 留空/);
  assert.match(handoff, /`Response\.EnvList` 中仅核对 `EnvId` 精确匹配的一条记录，摘录其 `Functions` 中的 `Namespace` 和 `Region`/);
  assert.match(handoff, /https:\/\/console\.cloud\.tencent\.com\/api\/explorer\?Action=ListTriggers&Product=scf&Version=2018-04-16/);
  assert.match(handoff, /`Region` \| 用户确认本次为上海 `ap-shanghai`/);
  assert.match(handoff, /`FunctionName` \| `sp09IdentityReceiptJob`/);
  assert.match(handoff, /`Namespace` \| 用户确认本次为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`/);
  assert.match(handoff, /本次请求的地域和命名空间与隔离目标匹配/);
  assert.match(handoff, /若审批需要独立的 CloudBase 到 SCF 归属凭证，再按下节补证/);
});

test('FR00-103 carries success and failure evidence while keeping CAM and credentials read-only', () => {
  assert.match(handoff, /按 `Offset` 补页并记录每页 `RequestId`，检查恰好一条 `TriggerName=sp09IdentityReceiptExpiry` 且 `Type=timer`/);
  assert.match(handoff, /空集仅说明本次查询范围无结果/);
  assert.match(handoff, /`Response\.Error\.Code`、脱敏 `Response\.Error\.Message` 和 `Response\.RequestId`/);
  assert.match(handoff, /`Enable` 的原始整数、`AvailableStatus` 的原值及版本或别名 `Qualifier`/);
  assert.match(handoff, /用户列表 → 目标身份 → 权限，查看直接关联和随组关联/);
  assert.match(handoff, /CAM 角色[^\n]+目标角色 → 权限 → 权限策略/);
  assert.match(handoff, /`Effect`、`Action`、`Resource`、`Condition`/);
  assert.match(handoff, /列表成功只证实当次读取，更新的 CAM 有效权限与 CloudBase 托管资源支持仍须分别证明/);
  assert.match(handoff, /不要试发写接口，也不要创建账号、开通服务、关联或修改策略/);
  assert.match(handoff, /勿贴 `SecretId`、`SecretKey`、`Token`、`Authorization`、Cookie/);
});

test('FR00-103 records the user-provided response while keeping ownership and update permission pending', () => {
  assert.match(handoff, /`RequestId` \| `df999953-5354-4f65-88fe-63ca68c32ffe`/);
  assert.match(handoff, /`Region`、`Namespace` \| 用户确认本次请求使用 `ap-shanghai`、`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`/);
  assert.match(handoff, /`TotalCount` \| `1`/);
  assert.match(handoff, /`TriggerName`、`Type` \| `sp09IdentityReceiptExpiry`、`timer`/);
  assert.match(handoff, /`Qualifier` \| `\$LATEST`/);
  assert.match(handoff, /`Enable`、`AvailableStatus` \| `1`、`Available`/);
  assert.match(handoff, /`TriggerDesc` \| `\{"cron":"0 \*\/5 \* \* \* \* \*"\}`/);
  assert.match(handoff, /`CustomArgument`、`Description`、`BoundResources` \| 均为空/);
  assert.match(handoff, /`AddTime` \| `2026-12-16 18:47:28`，时区未提供/);
  assert.match(handoff, /`ModTime` \| `2026-12-27 18:11:19`，时区未提供/);
  assert.match(handoff, /复用已有查询及其 `RequestId`/);
  assert.match(handoff, /待核实腾讯云账号和操作身份、`scf:UpdateTriggerStatus` 的有效 CAM 权限和 CloudBase 对托管触发器原位更新的支持/);
});

test('FR00-103 is linked from release planning and dispatch with existing approval gates', () => {
  for (const file of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    const content = readDoc(file);
    const entry = content.split('\n').find((line) => line.includes('[FR00-103]'));
    assert.match(entry, /\[FR00-103\]\(fr00-103-receipt-timer-readonly-handoff\.md\)/);
    assert.match(entry, /df999953-5354-4f65-88fe-63ca68c32ffe/);
    assert.match(entry, /上海 `ap-shanghai`、隔离命名空间 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`/);
    assert.match(entry, /账号身份、原位更新 CAM 权限及 CloudBase 托管资源支持待证/);
    assert.match(entry, /暂停、恢复及删除重建待批，现金批准额 ¥0/);
    assert.match(content, /FR01 未放行/);
    assert.match(content, /OPPO B (?:来源探针)?挂起/);
    assert.match(content, /A3-03 保持 HOLD/);
    assert.match(content, /12[/-]31[^\n]*维修真机端到端修复检查点/);
  }
});
