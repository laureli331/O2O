'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
const { model, singleTradeProjection } = require('../tools/fr00-99-repair-budget.cjs');

const readDoc = name => readFileSync(join(__dirname, '..', 'docs', name), 'utf8');
const filename = 'fr00-134-repair-entry-approval.md';
const doc = readDoc(filename);
const rollback = doc.split('## 分步回滚与清退')[1];
const rollbackInFlight = rollback.split('**在途**')[1].split('**清退**')[0];

test('FR00-134 document contract preserves reservations and unknown in-flight outcomes', () => {
  const route = doc.split('## 路由和受理验收')[1].split('## 费用复算')[0];
  const inFlight = route.split('**在途保全。**')[1];
  assert.ok(inFlight);
  assert.match(inFlight, /受理先发生时，冻结新业务，保留整批预扣和受理凭据/);
  assert.match(inFlight, /按固定业务请求号关联.*原键终态/);
  assert.match(inFlight, /未结、缺回执或结果冲突保持 `unknown`，转人工复核/);
  assert.match(inFlight, /禁止补发、换键、退额、盲目回滚和自动清退/);
  assert.match(rollbackInFlight, /无法证明则保留未知，禁止追加 SDK/);
});

test('FR00-134 document contract limits R to approved original-identity original-key reads', () => {
  const route = doc.split('## 路由和受理验收')[1].split('## 费用复算')[0];
  const role = route.split('\n').find(line => line.startsWith('| R 独立只读 |'));
  assert.ok(role);
  assert.match(role, /仅 `operation.getResult`，绑定 A 原主体、费用对象、操作、原请求号和原键/);
  assert.match(role, /仅本人绑定、交易、费用、阶段及原回执，业务零写/);
  assert.match(route, /丢响应已结且能独立核实才允许已批 R 查回/);
  assert.match(rollbackInFlight, /R 仅在另批且满足原键查回条件下只读/);
});

test('FR00-134 document contract requires terminal and independent evidence before approved cleanup', () => {
  const cleanup = rollback.split('**清退**')[1].split('**核销**')[0];
  assert.match(cleanup, /^仅限已批且本批新建对象/);
  assert.match(cleanup, /停流、终态明确且独立证据封存后，逐项撤销/);
  assert.match(cleanup, /按稳定分页逐键核归属、删除、回读/);
  assert.match(cleanup, /缺键、多行、错批、未结、超时或删除结果未知即停/);
  assert.match(rollback, /控制资源和独立证据保留至终态、账单与审计核对完成，另批按清册清退/);
});

test('FR00-134 the approval links preserve the stop and separate evidence from execution', () => {
  for (const name of ['fr00-117-repair-single-trade-approval.md', 'fr00-133-repair-fee-confirmation.md',
    'first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(readDoc(name).includes(`[FR00-134](${filename})`), name);
  }
  assert.match(doc, /第 03 项.*缺证停发。已批准试跑云操作 0 次，点数待批，新增现金批准额 ¥0/);
  assert.match(doc, /确认本单或询证均不授予执行权限/);
  assert.deepEqual([...doc.matchAll(/^\| (\d\d) \|/gm)].map(match => match[1]),
    ['01', '02', '03', '04', '05', '06', '07', '08']);
  assert.match(doc, /最终 SDK 受理.*受理、停流、撤权和独立状态变更必须同序/);
  assert.match(doc, /丢响应已结且能独立核实才允许已批 R 查回.*保持 `unknown`/);
  assert.match(doc, /4 写6读计数桩.*双端同一确认均为本地用例.*不得追加第二次 A/);
  assert.match(doc, /仅限已批且本批新建对象.*恰好 25 键/);
  assert.match(doc, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
});

test('FR00-134 preserves historical approval status and records the local assessment in handoff', () => {
  const approval = readDoc(filename);
  assert.match(approval, /第 01 项.*客服回复.*第 02–08 项未启动.*本地.*PG RPC.*原生 SQL.*可行性/);
  assert.match(approval, /第 03 项.*缺证停发/);
  const plan = readDoc('first-release-plan-20261123.md');
  assert.match(plan, /第 01 项.*客服回复.*已完成.*本地 PG RPC 验证.*B-1 合成验收.*第 02–08 项未启动.*第 03 项缺证停发/);
  const handoff = readDoc('fr00-dispatch-handoff.md').split('\n')
    .find(line => line.startsWith('- **单笔维修新建入口**。'));
  assert.ok(handoff);
  assert.match(handoff, /第 01 项已归档用户转述的客服回复/);
  assert.match(handoff, /用户已同意仅做本地可行性评估，已完成 .*FR00-130.*方案 B 的静态比较/);
  assert.match(handoff, /协议兼容、受理顺序、独立恢复、双机身份与权限、费用及回退/);
  assert.match(handoff, /FR00-129.*条件写与事务归属存在缺口/);
  assert.match(handoff, /单次 PG RPC 或原生 SQL 仍须证明受理与停流、撤权同序、独立恢复域、双机身份、费用上界及回退/);
  assert.match(handoff, /下一步另审，SDK 替换、架构变更和云端操作均须另批/);
  assert.match(handoff, /第 02–08 项未启动，试跑云操作批准 0 次，点数待批，新增现金批准额 ¥0/);
  assert.match(handoff, /第 03 项缺证停发/);
  assert.match(doc, /CloudBase 在数据库接手前不会复查叫停、权限和预扣.*平台撤权只影响后续请求/);
  assert.match(doc, /时间戳不足以证明共用顺序.*独立记录变更与费用版本同序/);
  assert.match(doc, /统一身份连库无法区分机器.*两宿主须分别有可信身份.*同库恢复不能替代独立恢复域/);
  assert.match(doc, /回滚后另写拒绝流水.*独立写入.*保留原预扣与未知终态/);
  assert.match(doc, /where\(\).update\(\).*不带 `transactionId`.*doc\(id\).update\(\).*仅按 `_id` 定位/);
  assert.match(doc, /自 2026-12-21 起云开发 API 50 点\/万次.*800 点\/GB.*0.03 元\/万次/);
  assert.match(doc, /同一物理请求内多条语句.*只计一次.*分开发送.*逐次计入/);
  assert.match(doc, /若通过 SDK 执行且超出原 288 次，立即停.*第 11 段即停/);
  assert.match(doc, /288 SDK、10 PG 段、3184 次总请求、193 点、现金 ¥0、零重试.*均为硬停/);
});

test('FR00-134 handoff records the approved local validation without granting trial authority', () => {
  const decisionName = 'fr00-134-local-next-decision.md';
  const validationName = 'fr00-134-rpc-local-validation.md';
  const proposal = readDoc(decisionName);
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(`(${validationName})`));
  assert.ok(proposal.includes(`用户已选择 A，执行范围为 [PG RPC 本地验证](${validationName})`));
  const validation = readDoc(validationName);
  assert.match(validation, /范围是协议映射和本地合成验证/);
  assert.match(validation, /停止「独立权威预读后只锁业务库」这条候选路径/);
  assert.match(validation, /第 02–08 项未启动，FR00-117 第 03 项缺证停发，试跑云操作批准 0 次/);
  assert.match(proposal, /第 02–08 项未启动，FR00-117 第 03 项缺证停发。试跑云操作批准 0 次，点数待批，新增现金批准额 ¥0/);
  assert.match(proposal, /A、B 均只提审本地验证。SDK 或驱动替换、架构变更及云端操作另批/);
  assert.match(proposal, /仅丢响应、终态已结且可独立核实，R 才能在另批后按原主体、原费用对象、原请求、原操作及原键只读查回/);
  assert.match(proposal, /未结、缺回执或证据冲突保持未知并转人工.*零盲目回滚、零自动清退/);
  assert.match(proposal, /停流已生效、终态明确且独立证据已封存后，模拟只清退已审批的本批新增对象/);
  assert.match(proposal, /288 SDK、10 PG 段、3184 次请求、193 点、新增现金 ¥0、零重试/);
  assert.match(proposal, /A3-03 保持 HOLD，FR01 暂不放行/);
});

test('FR00-134 dispatch records the written design without lifting gates', () => {
  const filename = 'fr00-134-ordered-acceptance-proposal.md';
  for (const source of ['fr00-dispatch-handoff.md', 'fr00-134-rpc-local-validation.md']) {
    assert.ok(readDoc(source).includes(`(${filename})`), source);
  }
  const design = readDoc(filename);
  assert.match(design, /第 02–08 项未启动/);
  assert.match(design, /FR00-117 第 03 项缺证停发/);
  assert.match(design, /试跑云操作批准 0 次，点数待批，新增现金批准额 ¥0/);
  assert.match(design, /以持久命令入账为最终受理属于业务和审批口径变更/);
  assert.match(design, /最终受理点必须是接收端不可绕过的不可分割动作/);
  assert.match(design, /停流已生效、终态明确且证据封存后，仅清退另批的本批新增对象/);
});

test('FR00-134 read-only handoff preserves the binding stop and billing evidence gap', () => {
  const evidenceName = 'fr00-134-ordered-acceptance-readonly.md';
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(`(${evidenceName})`));
  const evidence = readDoc(evidenceName);
  assert.match(evidence, /停点为实际接收端绑定缺证/);
  assert.match(evidence, /实际叠计、抵扣、预算和现金上界继续待证/);
  assert.match(evidence, /FR00-117 第 03 项缺证停发，试跑云操作批准 0 次/);
  assert.match(evidence, /A3-03 保持 HOLD，FR01 暂不放行/);
});

test('FR00-134 ticket followup distinguishes historical billing from authority to proceed', () => {
  const followupName = 'fr00-134-support-followup.md';
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(`(${followupName})`));
  const followup = readDoc(followupName);
  assert.match(followup, /202612290245.*北京时间 20:36:27 提交补问.*工单状态为「处理中」/);
  assert.match(followup, /北京时间 20:45:50 回复/);
  assert.match(followup, /方案 A 按当前 CloudBase 原生能力判定不通过/);
  assert.match(followup, /命令先入账时，须明确停流后哪些在途动作允许继续执行，哪些必须拒绝或冻结/);
  assert.match(followup, /12:12 后端余额为 3,060\.21 点.*无法证明当前余额/);
  assert.match(followup, /FR00-117 第 03 项缺证停发，试跑云操作批准 0 次/);
});

test('FR00-134 exhausted resources and a purchase quote do not grant trial authority', () => {
  const name = 'fr00-134-resource-package-exhaustion.md';
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(`(${name})`));
  const billing = readDoc(name);
  assert.match(billing, /按量开关关闭/);
  assert.match(billing, /10,000 点包.*¥10\.00/);
  assert.match(billing, /试跑云操作批准 0 次，新增现金批准额 ¥0/);
  assert.match(billing, /FR00-117 第 03 项缺证停发/);
});

test('FR00-134 command admission proposal is traceable from the handoff and support decision', () => {
  const name = 'fr00-134-command-admission-proposal.md';
  for (const source of ['fr00-dispatch-handoff.md', 'fr00-134-support-followup.md']) {
    assert.ok(readDoc(source).includes(`(${name})`), source);
  }
  const proposal = readDoc(name);
  assert.match(proposal, /FR00-117 第 03 项缺证停发/);
  assert.match(proposal, /A3-03 保持 HOLD/);
  assert.match(proposal, /FR01 暂不放行/);
  assert.match(proposal, /第一阶段记录阻止新增执行许可的生效序号。第二阶段.*确认在途已核清/);
  assert.match(proposal, /同一批次任一时刻至多一份终态未证的执行许可/);
  assert.match(proposal, /可证尚未发送且看到停流时，零首次发送/);
  assert.match(proposal, /免费方案先交付全部可复验证据.*才提交单独采购和试跑单/);
});

test('FR00-134 B-1 synthetic evidence stays within the approved local scope', () => {
  const name = 'fr00-134-command-admission-local-validation.md';
  const proposal = readDoc('fr00-134-command-admission-proposal.md');
  assert.ok(proposal.includes(`(${name})`));
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(`(${name})`));
  const validation = readDoc(name);
  assert.match(validation, /正式改变受理口径另批/);
  assert.match(validation, /B1、B2 各自零新增许可、零新增传输、零新增 PG 接手/);
  assert.match(validation, /原现场重叠验收仍缺证/);
  const overlap = validation.split('## 同一次执行的重叠反例')[1].split('## 需要独立证据的项目')[0];
  assert.match(overlap, /B1，A 受理提交前.*许可拒绝.*0 次.*10 次请求.*deferred/);
  assert.match(overlap, /B2，A 决定提交前.*许可拒绝.*0 次.*4 次请求.*deferred/);
  assert.match(overlap, /B3 被拒，计佣 0 条.*唯一主计佣.*2010 分，计佣 101 分/);
  assert.match(overlap, /现有 B-1 串行方案停止推进，原现场重叠验收保留/);
  assert.match(readDoc('fr00-dispatch-handoff.md'), /B-1 串行方案停止推进.*FR00-117 第 03 项缺证停发/);
  const readOnly = validation.split('## 单次只读扫描许可本地评估')[1].split('## 需要独立证据的项目')[0];
  assert.match(readOnly, /B1，A 受理提交前.*12 次 SDK 请求.*deferred.*零写/);
  assert.match(readOnly, /B2，A 决定提交前.*6 次 SDK 请求.*deferred.*零写/);
  assert.match(readOnly, /独立终态未确认.*B3 拒绝.*计佣 0 条/);
  assert.match(readOnly, /模拟独立确认 A 已提交.*唯一计佣.*101 分/);
  assert.match(readOnly, /原 B-1 串行方案停止推进.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
  assert.match(validation, /撤权先于 PG 接手时，旧请求须零受理/);
  assert.match(validation, /试跑云操作批准 0 次，新增现金批准额 ¥0/);
  assert.match(validation, /A3-03 保持 HOLD，FR01 暂不放行/);
});

test('FR00-134 read-only scan readiness preserves termination and billing gates', () => {
  const readiness = readDoc('fr00-134-command-admission-local-validation.md')
    .split('## 只读扫描许可现场准备')[1].split('## 需要独立证据的项目')[0];
  assert.match(readiness, /回滚也可能被拦截.*现有跨 SDK 请求只读事务缺证停发.*终态未知即冻结，零重试、零清理、B3 不得计佣/);
  assert.match(readiness, /直连会话的 `SHOW` 仅说明该会话的值/);
  assert.match(readiness, /未提供按 PGDoc 事务 ID 或请求 ID 查历史提交或回滚结果的接口/);
  assert.match(readiness, /丢响应、未发现收据或回滚未确认时均不能据此标记已回滚/);
  assert.match(readiness, /B1\/B2 在原重叠点实际判定并延后且零写.*丢响应时冻结.*本轮未采用新入口/);
  assert.match(readiness, /原主体、原键和同一载荷/);
  assert.match(readiness, /两次均延后且零写/);
  assert.match(readiness, /288 SDK、10 PG 段、3184 次总请求、193 点、现金 ¥0、零重试/);
  assert.match(readiness, /当前没有试跑授权/);
  for (const [checks, extraPgPoints] of [[12 + 6, 0], [16 + 16, 0], [16 + 16, 14.25]]) {
    const extra = 2 + 2 + checks;
    const points = (183.24799 + extra * 0.005 + extraPgPoints).toFixed(5);
    const result = extraPgPoints ? '（超限）' : '';
    assert.ok(readiness.includes(`| ${extra} | ${1703 + extra} | ${points}${result} |`));
  }
});

test('FR00-134 console evidence does not clear runtime or billing gates', () => {
  const evidence = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 隔离环境只读取证')[1].split('## 需要独立证据的项目')[0];
  assert.match(evidence, /登录登记已核对，原生调用实际路由及逐请求身份仍缺证/);
  assert.match(evidence, /未取得 B1\/B2 执行身份的实际连接.*专用 RPC 绑定/);
  const points = [...evidence.matchAll(/规格 ([\d,]+) 点，已用 ([\d,]+) 点，概览明确剩余 ([\d,]+) 点/g)];
  assert.equal(points.length, 1);
  const [total, used, remaining] = points[0].slice(1).map(value => Number(value.replaceAll(',', '')));
  assert.equal(total - used, remaining);
  assert.match(evidence, /页面数值未核对到账单扣款，后台用量和待结仍缺独立快照/);
  assert.match(evidence, /未部署、未执行 SQL、未调用云函数、未改动云资源和计费设置/);
  assert.match(evidence, /B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 support reply preserves the authorization and upgrade evidence gaps', () => {
  const evidence = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 微型 PG 权限补问与官方文档对照')[1].split('## 需要独立证据的项目')[0];
  assert.match(evidence, /工单 202701015086.*标注 AI 生成/);
  const escalation = evidence.split('### 人工核实进度')[1];
  assert.match(escalation, /19:33:32.*202701015086.*已升级人工服务.*处理中/);
  assert.match(escalation, /缺少有效 .*EXECUTE.*PUBLIC 和继承授权.*执行函数体前被拒绝.*错误码/);
  assert.match(escalation, /最低套餐、实例规格和连接方式.*待人工答复.*缺证停发/);
  const reply = escalation.split('### 人工答复与权限判定')[1];
  assert.match(reply, /网关不预检.*数据库在执行函数体前检查有效权限.*HTTP 403.*DATABASE_42501.*目标环境尚未实测/);
  assert.match(reply, /默认向 `PUBLIC` 授予 `EXECUTE`.*角色继承/);
  assert.match(reply, /独立服务端账号这一项仍无法满足.*微型方案按现行门槛停发.*标准独享 1 核 2 GiB/);
  assert.match(reply, /原现场重叠仍待验证.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
  assert.match(evidence, /不强制校验 `GRANT EXECUTE`.*身份具备 `EXECUTE`.*两者冲突.*待腾讯云人工核实/);
  assert.match(evidence, /运行期间持续计量.*无法调回微型.*规格调整和费用另审/);
  assert.match(evidence, /仅授权身份可执行指定 RPC、限定本笔交易、禁止直接读表和写表/);
  assert.match(evidence, /B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 separates the upgrade quote from recurring PG usage and keeps the trial blocked', () => {
  const pricing = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 标准独享 PG 只读核价')[1].split('## 需要独立证据的项目')[0];
  assert.match(pricing, /标准版，33 万点\/月，标价 ¥199\/月.*¥76\.37.*到期仍为 2027-01-15.*未下单、未调整实例/);
  const pointsPerHour = 342 + 20 * 0.5;
  assert.ok(pricing.includes(`每小时 ${pointsPerHour} 点`));
  for (const days of [30, 31]) {
    const points = (pointsPerHour * 24 * days).toLocaleString('en-US');
    assert.ok(pricing.includes(`${days} 天 ${points} 点`));
  }
  assert.match(pricing, /实际起配容量、实例调整报价及剩余账期可用额度待核/);
  assert.match(pricing, /剩余 8,943\.72 点.*不能支付升配差价.*约 25\.4 小时/);
  assert.match(pricing, /暂缓原地升级.*原现场重叠验收保留.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 requires separate proof of restricted login and recovery outside the business database', () => {
  const review = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 标准 PG 连接、权限与恢复评估')[1].split('## 需要独立证据的项目')[0];
  assert.match(review, /专用登录角色直连.*校验 CA 和目标地址.*待现场核实/);
  assert.match(review, /SECURITY DEFINER.*search_path.*PUBLIC.*直读写业务表.*撤权后调用均须拒绝/);
  assert.match(review, /原实例回档会新建数据库.*无法回退独立账本或改指旧副本/);
  assert.match(review, /已用许可.*旧执行者不得再发.*终态已结.*原键及完整绑定只读查回/);
  assert.match(review, /冻结，零重发、零退额、零自动清退/);
  assert.match(review, /暂缓升级.*原现场重叠验收保留.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 storage candidates preserve the separate recovery and single-winner requirements', () => {
  const review = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 独立存储只读选型')[1].split('## 需要独立证据的项目')[0];
  assert.match(review, /通用 COS 桶 0 个.*新增现金 ¥0.*未开通、下单、调整权限或试跑/);
  assert.match(review, /个人版单月 ¥29\.90.*微型缺少独立数据库账号及直连/);
  assert.match(review, /标准版单月 ¥199.*253,440 点.*76,560 点.*不能改写、回档或重定向账本/);
  assert.match(review, /版本控制开启时禁止同名覆盖的请求头无效.*仅作审计留档候选/);
  assert.match(review, /同一事务.*竞争只允许一个成功.*ExecutePGSql.*最终接手/);
  assert.match(review, /暂缓采购.*原现场重叠验收保留.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 distinguishes CloudBase environment authorization from standalone PG instance actions', () => {
  const review = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 原环境恢复权限核对')[1].split('## 需要独立证据的项目')[0];
  assert.match(review, /主账号能管理同账号下所有资源.*分属不同腾讯云账号/);
  assert.match(review, /未保存策略、创建账号、授权或发起备份恢复/);
  assert.match(review, /tcb:RestorePGInstance.*特定资源类型为 `env`.*不能按实例 ID.*个人版数据回档权益/);
  assert.match(review, /CreateDumpPGTask.*不能直接视为手动备份/);
  assert.match(review, /DescribeRestoreTask.*操作级.*不能按环境收窄.*postgres:CreateBaseBackup.*属另一产品.*暂不生成授权白名单/);
  assert.match(review, /ExecutePGSql.*连接配置改写.*COS 备份替换.*暂缓采购及试跑.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 shared PG backup limits keep the two environment decisions separate', () => {
  const reply = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 个人版微型 PG 备份与恢复结论')[1].split('## 需要独立证据的项目')[0];
  assert.match(reply, /个人版共享 PG 不支持手动备份、回档恢复.*标准版或以上并切换独享实例.*备份列表能否单独查询未明确答复/);
  assert.match(reply, /原环境升级与独立账本采购分开审批.*2027-01-15 到期.*历史报价算例/);
  assert.ok(reply.includes(`套餐合计 ¥${(76.37 + 199).toFixed(2)}`));
  assert.ok(reply.includes(`¥${199 * 2}/月`));
  assert.match(reply, /暂缓采购、升级和试跑.*原现场重叠验收保留.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
});

test('FR00-134 distinguishes direct SQL replay after restore from a fenced receiver', () => {
  const review = readDoc('fr00-134-command-admission-local-validation.md')
    .split('### 恢复后旧许可直达 PostgreSQL')[1].split('## 需要独立证据的项目')[0];
  assert.match(review, /直接恢复旧快照.*旧许可再次成功.*1、1、2、0/);
  assert.match(review, /关闭入口并将世代从 1 改为 2.*首条业务写入前被拒.*0、0、0、0/);
  assert.match(review, /只关闭恢复库.*预先 .*仍能提交/);
  assert.match(review, /首次关闭恢复库的事务中断.*旧许可在恢复库提交/);
  assert.match(review, /禁写顺序回归通过.*原库先.*恢复副本.*独立文件账本.*重新打开账本回读/);
  assert.match(review, /更新事务中断、缺少批准或批准指向原库时.*恢复库均保持禁写/);
  assert.match(review, /128 槽.*原交易保持未结.*新增发送和退额均为 0/);
  assert.match(review, /未证明可信身份或实际许可发放/);
  assert.match(review, /恢复后直接开放旧库不通过.*先隔离所有业务入口.*两个真实连接、在途事务、旧网络连接自动重连/);
  assert.match(review, /暂缓升级和采购.*原现场重叠验收保留.*B-1、A3-03 继续 HOLD，OPPO B 保持挂起，FR01 暂不放行/);
});

test('FR00-134 B-1 contract proposal is linked without authorizing a cloud trial', () => {
  for (const file of ['fr00-dispatch-handoff.md', 'first-release-plan-20261123.md']) {
    const record = readDoc(file);
    assert.match(record, /用户确认保留原现场重叠验收，B1\/B2 仍须实际进入业务路径并延后、零写/);
    assert.match(record, /B-1、A3-03 继续 HOLD，FR01 暂不放行/);
  }
  const name = 'fr00-134-b1-admission-contract.md';
  for (const source of ['fr00-dispatch-handoff.md', 'fr00-134-command-admission-local-validation.md']) {
    assert.ok(readDoc(source).includes(`(${name})`), source);
  }
  const proposal = readDoc(name);
  assert.match(proposal, /用户确认保留原现场重叠验收。B1\/B2 必须实际进入业务路径并延后、零写/);
  assert.match(proposal, /B-1 继续 HOLD，FR00-117 第 03 项缺证停发/);
  assert.ok(proposal.includes('(fr00-134-command-admission-local-validation.md)'));
  assert.match(proposal, /FR00-117 第 03 项缺证停发/);
  assert.match(proposal, /试跑云操作批准 0 次/);
  assert.match(proposal, /撤权沿用原门槛。用户授权或数据库权限撤销先于实际 PG 接手时，旧请求须零受理/);
  assert.match(proposal, /A3-03 保持 HOLD/);
  assert.match(proposal, /FR01 暂不放行/);
});

test('FR00-134 the gateway, management and incident scenarios retain all original reserves', () => {
  const base = projection();
  const limit = model(true);
  const { entries, points } = singleTradeProjection();
  assert.deepEqual([base.sdk, base.pgSegments, limit.api, limit.estimate], [288, 10, 3184, 193]);
  assert.equal((points.execution + points.invocation + points.storage + points.egress + points.logs).toFixed(5),
    '32.24480');
  assert.equal(base.api + allowance, 1616);
  assert.equal((base.points + allowance / 100).toFixed(5), '190.90480');
  const controls = 1 + 20 + 3 + 2 + 1 + 4;
  const management = 2 * 2 * (5 + 4);
  const gateway = entries * (0.003 + 1024 / 1e9 * 800);
  const rejected = 0.003 + 0.05 + (points.execution + points.invocation) / entries +
    1024 / 1e9 * (800 + 350 + 7 * 11.5);
  const ordinary = allowance + controls + entries + management;
  const scenarios = [
    [allowance + controls, 0, 0, 0, true],
    [allowance + controls, entries, gateway, 0, true],
    [ordinary, entries, gateway, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected + points.storage, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected + 2 * points.storage, 0, false],
    [ordinary + base.sdk, entries, gateway, 0, false],
    [ordinary + 2 * base.sdk, entries, gateway, 0, false],
    [ordinary, entries, gateway, 1, false],
  ];
  const [original, revised] = doc.split('### 第 01 项新价复算');
  const fixed = base.points - base.api / 100;
  function verifyRows(section, cases, rate) {
    const rows = section.split('\n').filter(line => /^\| .+ \| \d+ \| \d+\.\d+ \|/.test(line));
    assert.equal(rows.length, cases.length);
    for (const [index, [api, otherRequests, otherPoints, extraPgSegments, allowed]] of cases.entries()) {
      const requests = base.api + api + otherRequests;
      const total = fixed + (base.api + api) * rate + otherPoints + extraPgSegments * 14.25;
      assert.equal(requests <= limit.api && total <= limit.estimate, allowed);
      const result = allowed ? `余 ${(limit.estimate - total).toFixed(5)}` : '超限';
      const expected = `| ${requests} | ${total.toFixed(5)} | ${result} |`;
      assert.ok(rows[index].includes(expected), `${rows[index]} expected ${expected}`);
    }
  }
  verifyRows(original.split('## 费用复算')[1], scenarios, 0.01);
  const retained = gateway + rejected + 2 * points.storage;
  verifyRows(revised, [
    [ordinary, entries, gateway, 0, true],
    [ordinary + base.sdk, entries, gateway, 0, true],
    [ordinary + 2 * base.sdk, entries, gateway, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected, 0, true],
    [ordinary + 1, entries + 2, gateway + rejected + points.storage, 0, true],
    [ordinary + 1, entries + 2, retained, 0, true],
    [ordinary + 2, entries + 2, retained, 0, true],
    [ordinary + 1 + 2 * base.sdk, entries + 2, retained, 0, true],
    [ordinary, entries, gateway, 1, false],
  ], 0.005);
  assert.ok(revised.includes(`物理请求为 ${base.api + ordinary} 次`));
  for (const [api, otherRequests, otherPoints, extraPgSegments, allowed] of scenarios) {
    // fits prices every request at the ordinary API rate. Check non-API counts separately.
    assert.equal(base.api + api + otherRequests <= limit.api &&
      fits({ requests: api, otherPoints, extraPgSegments, miniProgramCalls: 0, cash: 0, retries: 0 }), allowed);
  }
  const extra = { requests: ordinary, otherPoints: gateway, extraPgSegments: 0, miniProgramCalls: 0 };
  assert.equal(fits({ ...extra, cash: 0, retries: 1 }), false);
  assert.equal(fits({ ...extra, cash: 0.01, retries: 0 }), false);
  assert.equal(fits({ ...extra, otherPoints: NaN, cash: 0, retries: 0 }), false);
  assert.ok(doc.includes((fixed + (base.api + allowance) * 0.005).toFixed(5)));
  assert.ok(doc.includes((fixed + (base.api + ordinary + base.sdk) * 0.005 + gateway).toFixed(5)));
});
