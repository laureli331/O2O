'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const doc = read('docs/fr00-49-repair-checkpoint.md');

test('FR00-49 distinguishes repository mappings from observed environment structure', () => {
  const records = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts');
  const effects = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-effects.ts');
  const submit = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-submit.ts');
  const identity = read('apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts');
  for (const [source, names] of [
    [records, ['sp08_tx02_local_demands', 'sp08_tx02_local_applications']],
    [effects, ['sp08_tx02_local_grants', 'sp08_tx02_local_outbox']],
    [submit, ['sp08_selection_trades', 'sp08_selection_receipts']],
    [identity, ['sp09_wechat_bindings', 'sp09_identity_qualifications', 'sp09_account_controls']],
  ]) {
    for (const name of names) {
      assert.ok(source.includes(name), name);
      assert.ok(doc.includes(name), name);
    }
  }
  assert.match(doc, /正式环境 `env-d9gvgjzzu8f34092e`/);
  assert.match(doc, /appId_openId_unique/);
  assert.match(doc, /CLI 不返回实时 ACL/);
  assert.match(doc, /不证明微信原生绑定、调用或运行成功/);
});

test('FR00-49 keeps live PG, permission and device acceptance pending', () => {
  const plan = read('docs/first-release-plan-20261123.md');
  assert.match(plan, /\[FR00-49 检查清单\]\(fr00-49-repair-checkpoint\.md\)/);
  assert.match(doc, /拟建 `\(objectId ASC, round ASC\)` 唯一索引/);
  assert.match(doc, /客户端直读写拒绝/);
  assert.match(doc, /未知终态停止写入/);
  assert.match(doc, /真机发布→申请→选择→查回/);
  assert.match(doc, /OPPO 验证挂起，A3-03 保持 HOLD/);
  assert.match(doc, /正式管理面只读观察/);
  assert.match(doc, /无云写入、业务云函数调用、部署或外发/);
  assert.match(doc, /条件授权仅限挂起的 OPPO B 来源探针，不覆盖维修真机/);
  assert.match(doc, /维修真实 PG 和真机验收须独立审批/);
  assert.equal(doc.includes('\\\\'), false, 'PowerShell paths use single separators');
});

test('维修调度交接保留验收边界和独立首项的两条路径', () => {
  const handoff = read('docs/fr00-dispatch-handoff.md');
  for (const [, target] of handoff.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    assert.ok(read('docs/' + target), target);
  }
  assert.match(handoff, /2026-12-31 是维修真机端到端修复检查点，非上线日期/);
  assert.match(handoff, /FR01 未放行，A3-03 保持 HOLD，OPPO B 来源探针挂起/);
  assert.match(handoff, /真实 PG 待验[\s\S]*真机待验/);
  assert.match(handoff, /真实 PG 与真机验收分别报用户确认/);
  assert.match(handoff, /FR00-81[^\n]*夹具提供的待定首项/);
  const completed = handoff.match(/独立首项本地通过[^\n]*/)?.[0];
  assert.ok(completed);
  assert.match(completed, /FR00-82\]\(fr00-82-repair-first-proposal\.md\)/);
  assert.match(completed, /trade\.proposeChange` → `fee\.propose` 和 `fee\.propose` → `trade\.proposeChange/);
  assert.match(completed, /首项独立提交并查回.*fee\.decide.*整笔回滚.*决定后首项原键恢复/);
  assert.match(handoff, /提案发起通知本地通过.*FR00-83\]\(fr00-83-repair-proposal-notices\.md\).*交易对方.*延迟消费.*双方费用结果通知保留/);
  assert.match(handoff, /独立撤回本地通过.*FR00-84\]\(fr00-84-repair-proposal-withdrawal\.md\).*trade\.withdrawChange.*fee\.withdraw.*清空待定指针后可重提.*已绑定两项拒绝单边撤回/);
  assert.match(handoff, /联动撤回映射已确认.*FR00-85\]\(fr00-85-repair-linked-withdrawal\.md\)/);
  assert.match(handoff, /联动撤回本地通过.*FR00-86\]\(fr00-86-repair-linked-withdrawal\.md\).*候选网关.*8 组撤回和 12 组交错提交.*原键查回.*历史按当前授权裁剪.*仅通知对方/);
  assert.match(handoff, /合成夹具.*正式可信撤权来源和失效链接待验/);
  assert.match(handoff, /凭据访问本地通过.*FR00-87\]\(fr00-87-repair-proof-access\.md\).*读中撤回.*生效版可重新签票并读取/);
  assert.match(handoff, /凭据上传本地通过.*FR00-88\]\(fr00-88-repair-proof-upload\.md\).*模拟检测.*双向授权.*联动撤回.*拒绝独立撤回/);
  assert.match(handoff, /独立待定凭据映射已确认.*FR00-89\]\(fr00-89-standalone-proof\.md\).*确认前的夹具试验/);
  assert.match(handoff, /独立待定凭据本地通过.*FR00-90\]\(fr00-90-standalone-proof\.md\).*候选网关.*4 组.*同步授权.*各自签票.*只撤本版授权.*重提须新文件.*绑定复用原授权.*两项同笔撤回.*独立决定事实.*见 FR00-92/);
  assert.match(handoff, /独立普通费用决定夹具试验通过.*FR00-91\]\(fr00-91-ordinary-decision\.md\).*64 组.*测试端口.*用户已确认三项映射/);
  assert.match(handoff, /独立普通费用决定本地通过.*FR00-92\]\(fr00-92-ordinary-decision\.md\).*候选网关验证 64 组竞争与 4 组内容先发.*同意替换旧版并撤旧授权.*原生效版原票保留.*回读错配回滚.*原键只读查回.*双方结果通知去重通过.*PG 并发及真机待验/);
  assert.match(handoff, /维修新阶段本地通过.*FR00-93\]\(fr00-93-new-stages\.md\).*同名独立编号.*保留编号与历史.*原键只读查回.*回读错配回滚.*通知去重通过/);
  assert.match(handoff, /首次补费夹具试验通过.*FR00-94\]\(fr00-94-supplement\.md\).*6 组竞争.*第 71 小时.*第 95 小时.*待用户确认.*正式持久化排序及候选接入待验/);
  assert.match(handoff, /首次补费本地候选通过.*FR00-95\]\(fr00-95-repair-supplement-candidate\.md\).*先持久化受理.*扫描等待.*只读查回及重放.*唯一主计佣.*独立绑定竞争及回滚通过.*正式持久化、真实 PG 并发和真机待验/);
  assert.match(handoff, /维修首次补费批量夹具试验通过.*FR00-96\]\(fr00-96-repair-supplement-batch\.md\).*首次受理尚未提交/);
  assert.match(handoff, /维修首次补费批量候选本地通过.*FR00-97\]\(fr00-97-repair-supplement-scan\.md\).*用户确认.*预算触顶.*单笔和批量缺证延后.*原键只读查回.*一条主计佣.*合成夹具注入.*PG 并发待验/);
  assert.match(handoff, /FR00-98\]\(fr00-98-repair-pg-acceptance\.md\).*48 次入口.*估算 165 点.*预留 200 点.*新增现金批准额 ¥0.*真实 PG 并发、持久化分页和原键查回待验/);
  assert.match(handoff, /隔离环境只读复核.*4 万点耗尽.*资源包显示可用 1 万点.*按量关闭.*隔离环境停服仅据用户通知.*复核环境恢复、余额与费用.*另行确认授权.*管理面状态不能证明运行时连通/);
  assert.match(handoff, /后续验收[\s\S]*正式受理和扫描的排序证据、重启恢复以及真实跨实例验收.*实际凭据、新阶段正式落库、地址和时限变更另行验收/);
});
