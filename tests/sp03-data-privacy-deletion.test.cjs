'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const jsonPath = path.join(root, 'docs', 'sp03-data-privacy-deletion-20261104.json');
const markdownPath = path.join(root, 'docs', 'sp03-data-privacy-deletion-20261104.md');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const load = () => JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

test('SP03 preparation deliverable is complete while product and evidence gates remain open', () => {
  const inventory = load();
  assert.equal(inventory.task, 'SP03');
  assert.equal(inventory.status, 'preparation-deliverable-complete');
  assert.equal(inventory.preparationCompletion.scope, 'task-preparation-only');
  assert.equal(inventory.preparationCompletion.date, '2026-11-04');
  assert.deepEqual(inventory.preparationCompletion.openGates, ['E03', 'AG01', 'DG01']);
  assert.equal(inventory.preparationCompletion.productAcceptancePassed, false);
  assert.equal(inventory.productAcceptancePassed, false);
  assert.equal(inventory.realPersonalDataProcessed, false);
  assert.equal(inventory.preparationCompletion.realAICallsEnabled, false);
  assert.equal(inventory.preparationCompletion.productionAnalyticsEnabled, false);
  assert.equal(inventory.preparationCompletion.cloudResourcesChanged, false);
  assert.equal(inventory.storageOrCloudChanged, false);
  assert.equal(inventory.retentionPeriodsInvented, false);
  assert.equal(inventory.sourceConflict.dependencyResolutionChanged, false);
  assert.deepEqual(inventory.sourceConflict.activeSP03Dependencies, ['SP01', 'SP02']);
  assert.equal(inventory.sourceConflict.legacyDP41BeforeDP03Preserved, true);
  assert.match(inventory.acceptanceBoundary.currentDeliverable, /准备阶段交付完成/);
});

test('SP03 inventory maps every PRD field group F01-F22 exactly once', () => {
  const ids = load().records.filter((record) => /^F\d{2}$/.test(record.id)).map((record) => record.id);
  assert.deepEqual(ids, Array.from({ length: 22 }, (_, index) => `F${String(index + 1).padStart(2, '0')}`));
});

test('every data class records purpose, visibility, lifecycle, deletion, necessary retention and open term', () => {
  for (const record of load().records) {
    for (const key of ['source', 'dataClasses', 'purpose', 'visibility', 'lifecycle', 'deletion', 'necessaryRetention', 'retention']) {
      assert.ok(record[key], `${record.id} missing ${key}`);
    }
    assert.ok(record.purpose.confirmed || record.purpose.proposed, `${record.id} purpose has no evidence status`);
    assert.ok(record.visibility.confirmed || record.visibility.proposed, `${record.id} visibility has no evidence status`);
    assert.equal(record.retention.period, null, `${record.id} must not invent a retention period`);
    assert.equal(record.retention.status, 'pending-evidence-or-confirmation');
    assert.ok(record.retention.trigger, `${record.id} missing retention trigger`);
    assert.ok(record.deletion.userAction || record.deletion.systemAction, `${record.id} missing deletion path`);
    assert.ok(record.necessaryRetention.rule, `${record.id} missing necessary-retention boundary`);
  }
});

test('sensitive identity, private data, AI payloads, logs and suppliers retain frozen safeguards and evidence gates', () => {
  const inventory = load();
  const records = new Map(inventory.records.map((record) => [record.id, record]));
  assert.match(records.get('F01').safeguards.join(' '), /不保存.*完整.*身份|完整姓名.*身份证/);
  assert.match(records.get('F02').safeguards.join(' '), /详细地址.*私密|私密.*详细地址/);
  assert.match(records.get('F09').safeguards.join(' '), /快照|编辑.*删除.*不.*篡改/);
  assert.match(records.get('F17').safeguards.join(' '), /图片|历史|私密/);
  assert.match(records.get('TECH-LOGS').safeguards.join(' '), /姓名|身份证/);
  assert.match(records.get('TECH-LOGS').safeguards.join(' '), /AI原文/);
  assert.ok(inventory.supplierProcessing.some((entry) => entry.gate === 'AG01'));
  assert.ok(inventory.analyticsAndAds.some((entry) => entry.gate === 'DG01'));
  assert.ok(inventory.confirmations.some((entry) => entry.gate === 'E03'));
});

test('identity verification maps PRD purposes and separates vendor support claims from project retention', () => {
  const inventory = load();
  const identity = inventory.identityVerification;
  const vendor = inventory.supplierProcessing.find((entry) => entry.supplierClass === '纯服务端 IdCardVerification（腾讯云）');
  const markdown = fs.readFileSync(markdownPath, 'utf8');

  assert.deepEqual(identity.providerRequestFields, ['Name', 'IdCard', 'Encryption (optional)']);
  assert.deepEqual(identity.providerResponseFields, ['Result', 'Description', 'RequestId']);
  assert.ok(identity.purposes.some((purpose) => purpose.includes('首次发布/接单')));
  assert.ok(identity.purposes.some((purpose) => purpose.includes('年满16岁')));
  assert.ok(identity.purposes.some((purpose) => purpose.includes('防止本人给本人评价')));
  assert.ok(identity.purposes.some((purpose) => purpose.includes('每自然月免费 AI 次数')));
  assert.match(identity.projectDataRules.rawIdentity, /禁止写入项目数据库.*普通日志/);
  assert.match(identity.projectDataRules.requestIdPersistence, /默认不持久保存 RequestId.*数据库、日志、分析记录及其备份.*先确认用途、保存期限和访问权限/);
  const withdrawal = identity.projectDataRules.withdrawalAndClosure;
  assert.match(withdrawal.trigger, /撤回生效或注销完成/);
  assert.match(withdrawal.qualification, /立即取消发布／接单资格并撤下公开核验标识/);
  assert.match(withdrawal.monthlyFreeAiDeduplication, /没有经核实的独立保留依据时清理身份去重标识.*同月重新注册并核验后可能无法识别已领次数/);
  assert.match(withdrawal.primaryDatabaseCommit, /同一次服务端主库提交.*确认提交成功后才显示完成.*重复处理不得恢复资格或标识/);
  assert.match(markdown, /本规则的待验收场景[^\n]*①[^\n]*②[^\n]*③[^\n]*④[^\n]*⑤/);
  assert.match(markdown, /主库提交的待验收场景[^\n]*提交失败[^\n]*没有部分提交[^\n]*重复重试[^\n]*撤回先提交[^\n]*业务先提交/);
  const prd = fs.readFileSync(path.join(path.dirname(markdownPath), 'prd.md'), 'utf8');
  assert.match(prd, /ID07／AI10 例外[^\n]*同月重新注册并核验后可能无法识别已领次数/);
  assert.match(prd, /主库同一次提交清理[^\n]*确认提交成功后才显示完成/);
  assert.match(markdown, /`sp09_wechat_bindings`[^\n]*`\(appId, openId\)` 组合唯一索引/);
  assert.match(markdown, /`sp09_identity_qualifications`[^\n]*实时派生核验标识，无独立公开集合/);
  assert.match(markdown, /`sp09_identity_cleanup_results`[^\n]*`operationId` 唯一索引和 `expiresAtMs` 清理索引/);
  assert.deepEqual(withdrawal.postUnbindingQuery.responseFields, ['status']);
  assert.equal(withdrawal.postUnbindingQuery.persistedCredential, 'digest-only');
  assert.equal(withdrawal.postUnbindingQuery.retentionCalendarDays, 7);
  assert.equal(withdrawal.postUnbindingQuery.retentionStartsAt, 'confirmed-cleanup-completion');
  assert.match(prd, /解绑后凭原操作编号[^\n]*自清理确认完成起保留 7 个自然日|解绑后凭原操作编号[^\n]*从清理确认完成起保留 7 个自然日/);
  assert.match(markdown, /五个集合拟设 \*\*无权限（ADMINONLY）\*\*，客户端直接读写均须拒绝/);
  assert.match(markdown, /`e03_ix_bind_probe` 和 `e03_ix_receipt_probe`[^\n]*`e03_bind_pair_unique` 拒绝[^\n]*返回六项通过/);
  assert.match(markdown, /非管理员测试账号[^\n]*`e03_ix_bind_probe` 和 `e03_ix_receipt_probe` 各直读[^\n]*各尝试新增[^\n]*四次操作均被拒绝[^\n]*`-502003`[^\n]*绑定集合仍为 1 条、回执集合仍为 2 条/);
  assert.match(markdown, /真实解绑入口、实际到期删除及生产恢复流程仍待验证/);
  assert.equal(identity.projectRetention.period, null);
  assert.equal(identity.projectRetention.status, 'pending-evidence-or-confirmation');
  assert.equal(identity.realPersonalDataProcessing, 'disabled-until-applicable-evidence-is-complete');
  assert.equal(identity.vendorSupportEvidence.contractualStatus, 'support-answer-only; not-contractual-SLA');
  assert.ok(identity.vendorSupportEvidence.claims.some((claim) => claim.includes('最长7天')));
  assert.ok(identity.vendorSupportEvidence.claims.some((claim) => claim.includes('近一年')));
  assert.ok(identity.vendorSupportEvidence.notEstablished.some((item) => item.includes('字段级脱敏')));
  assert.equal(vendor.status, 'support-response-received; formal-terms-unconfirmed');
  assert.match(markdown, /身份二要素核验专项映射（纯服务端 IdCardVerification）/);
  assert.match(markdown, /不进入项目数据库、普通日志、分析报表、草稿、分享/);
  assert.match(markdown, /不是合同 SLA/);
  assert.match(markdown, /腾讯云工单咨询内容[\s\S]*?最长保留期和起算点[\s\S]*?按 RequestId 申请删除/);
  assert.match(markdown, /工单编号 `\d{12}`[^\n]*截图显示「已建单」[^\n]*「腾讯云工程师小助手」/);
  assert.match(markdown, /截图未说明答复是否经产品工程师人工复核，条款适用范围仍待书面确认/);
  assert.match(markdown, /按单笔 RequestId 删除[^\n]*最长处理时限[^\n]*仍待确认/);
  assert.match(markdown, /业务日志字段为请求时间、请求 `RequestId`、调用账号信息、接口名称、计费类型、返回码和用量/);
  assert.match(markdown, /上述业务日志[^\n]*不支持申请删除，由系统自动删除[^\n]*最长保留一年，自每笔请求发起时起算/);
  assert.match(markdown, /仍未说明这组日志与前述脱敏排障日志、对账记录是否重叠/);
  assert.match(markdown, /无可提供的纯服务端接口专项数据处理说明或条款链接/);
  assert.match(markdown, /E03 仍开放。项目侧留存期限未定，真实证件调用继续关闭。/);
  assert.match(markdown, /用合成标记覆盖一致、不一致、超时和异常[\s\S]*?真实证件调用继续关闭/);
  assert.match(markdown, /模拟撤回、注销和回档[^\n]*合成 `RequestId` 不会随备份恢复出现/);
  assert.match(markdown, /云端合成预检通过[^\n]*`requestIdOmitted` 四项均为 `true`[^\n]*平台日志仍有自己的函数调用编号[^\n]*未验证[^\n]*PostgreSQL 实例回档/);
  assert.match(markdown, /用户确认清理后[^\n]*`e03QualificationProbe` 和集合 `e03_qualification_probe`（含三条合成记录）[^\n]*确认目标资源均已移除/);
  const externalEvidence = fs.readFileSync(path.join(path.dirname(markdownPath), 'external-evidence.md'), 'utf8');
  assert.match(externalEvidence, /「智能客服」[^\n]*由 AI 生成[^\n]*仍待人工确认或等效证据/);
});

test('F12 audit attribution follows the confirmed shared-account boundary', () => {
  const inventory = load();
  const f12 = inventory.records.find((record) => record.id === 'F12');
  const markdown = fs.readFileSync(markdownPath, 'utf8');
  const auditText = [
    ...f12.dataClasses,
    f12.visibility.confirmed,
    f12.visibility.proposed,
    ...f12.safeguards
  ].join(' ');

  assert.match(auditText, /共用管理账号/);
  assert.match(auditText, /只归账号/);
  assert.match(auditText, /不.*识别具体自然人操作者/);
  assert.doesNotMatch(auditText, /操作者级身份留痕|共享账号操作人识别方案/);
  assert.match(markdown, /F12[\s\S]*?管理日志只归账号[\s\S]*?不能据此识别具体自然人操作者/);
  assert.match(markdown, /不新增独立运营账号或双人复核/);
});

test('user-confirmed SP03 boundaries are recorded without closing open evidence gates', () => {
  const inventory = load();
  const markdown = fs.readFileSync(markdownPath, 'utf8');
  const confirmed = inventory.confirmedUserBoundaries;
  const records = new Map(inventory.records.map((record) => [record.id, record]));
  const e03 = inventory.confirmations.find((entry) => entry.gate === 'E03');

  assert.equal(confirmed.confirmedOn, '2026-11-04');
  assert.deepEqual(confirmed.rules.map((rule) => rule.id), ['UB01', 'UB02', 'UB03', 'UB04']);
  assert.match(confirmed.rules[0].rule, /业务必需字段.*优先保存核验结论/);
  assert.match(confirmed.rules[1].rule, /经授权.*当前任务/);
  assert.match(confirmed.rules[2].rule, /立即停止公开.*未结任务或争议.*最少数据/);
  assert.match(confirmed.rules[3].rule, /共用账号.*(?:不|不能)据此认定具体自然人操作者/);
  assert.equal(confirmed.operationalGates.realPersonalDataProcessing, 'disabled-until-applicable-evidence-is-complete');
  assert.equal(confirmed.operationalGates.realAICalls, 'disabled-until-AG01-and-E03-evidence-is-complete');
  assert.equal(confirmed.operationalGates.productionAnalyticsCollection, 'disabled-until-DG01-evidence-is-complete');
  assert.ok(confirmed.stillUnconfirmed.some((item) => item.includes('保存期限')));
  assert.ok(confirmed.stillUnconfirmed.some((item) => item.includes('备份')));

  assert.match(records.get('F01').purpose.confirmed, /用户已确认.*业务必需字段.*核验结论/);
  assert.match(records.get('F13').purpose.confirmed, /用户已确认.*业务必需字段.*核验结论/);
  assert.match(records.get('F02').deletion.systemAction, /撤回后立即停止公开.*未结任务.*最少数据/);
  assert.match(records.get('F04').deletion.systemAction, /撤回后立即停止公开.*未结任务.*最少数据/);
  assert.match(records.get('F04').visibility.confirmed, /附件发布前仅发布者可见.*正式选定后仅发布者和已选服务者可见.*未选候选不可见/);
  assert.match(records.get('F04').source, /用户确认的附件访问生命周期 2026-11-15/);
  assert.doesNotMatch(records.get('F02').source, /附件访问生命周期/);
  assert.match(records.get('F04').visibility.confirmed, /未结争议期间.*双方必要访问.*任务结束且无未结争议后.*立即撤销双方访问/);
  assert.match(records.get('F04').deletion.systemAction, /任务结束且无未结争议后.*立即撤销双方附件访问/);
  const deliveryRule = '撤权前已发出的字节可以在撤权后到达手机。撤权生效时仍未发出的附件字节必须拦下，包含已开始发送的响应中尚未发出的部分。';
  assert.ok(records.get('F04').deletion.systemAction.includes(deliveryRule));
  assert.ok(markdown.includes(deliveryRule));
  assert.match(records.get('F04').retention.evidenceNeeded, /具体保留\/删除期限.*仍未确认/);
  assert.match(records.get('F06').deletion.systemAction, /撤回后立即停止公开.*未结任务.*最少数据/);
  assert.match(records.get('F03').purpose.proposed, /联系渠道仅按发布者明确授权展示/);
  assert.match(e03.owner, /已由用户确认/);
  assert.ok(e03.questions.some((question) => question.includes('期限')));
  assert.ok(e03.questions.some((question) => question.includes('备份删除传播')));

  assert.match(markdown, /用户已确认的通用边界（2026-11-04）/);
  assert.match(markdown, /仅处理业务必需字段；优先保存核验结论/);
  assert.match(markdown, /撤回后立即停止公开展示\/读取/);
  assert.match(markdown, /(?:不|不能)据此认定具体自然人操作者/);
  assert.match(markdown, /具体保存期限.*仍无充分依据/);
  assert.equal(inventory.status, 'preparation-deliverable-complete');
  assert.deepEqual(inventory.preparationCompletion.openGates, ['E03', 'AG01', 'DG01']);
  assert.equal(inventory.productAcceptancePassed, false);
  assert.equal(inventory.realPersonalDataProcessed, false);
  for (const record of inventory.records) assert.equal(record.retention.period, null, `${record.id} must remain open`);
});

test('inventory cites repository sources, official privacy baseline and downstream acceptance ownership', () => {
  const inventory = load();
  for (const source of inventory.sources) {
    assert.ok(fs.existsSync(path.join(root, source.path)), `missing source ${source.path}`);
  }
  assert.ok(inventory.legalBaseline.sources.some((source) => source.url === 'https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm'));
  assert.ok(inventory.downstreamRequirements.some((item) => item.criterion === 'QS09' && item.owner.includes('SP35')));
  assert.ok(inventory.downstreamRequirements.some((item) => item.criterion === 'QR08' && item.owner.includes('SP28')));
  assert.ok(inventory.downstreamRequirements.some((item) => item.criterion === 'QS10' && item.owner.includes('SP31')));
  assert.ok(inventory.confirmations.length > 0);
});

test('CloudBase backup evidence is scoped to console observations, not a deletion or recovery pass', () => {
  const inventory = load();
  const cloudBase = inventory.supplierProcessing.find((entry) => entry.supplierClass === 'CloudBase云数据库/云函数/云存储');
  assert.equal(cloudBase.status, 'console-observed; terms-and-retention-unconfirmed');
  assert.deepEqual(cloudBase.evidence, [
    'docs/evidence/sp03-cloudbase-plan-20261104.png',
    'docs/evidence/sp03-cloudbase-backup-20261104.png'
  ]);
  for (const evidencePath of cloudBase.evidence) {
    assert.ok(fs.existsSync(path.join(root, evidencePath)), `missing evidence ${evidencePath}`);
  }
  assert.ok(cloudBase.observations.some((item) => item.includes('微信体验版')));
  assert.ok(cloudBase.observations.some((item) => item.includes('自动开启数据库备份')));
  assert.ok(cloudBase.observations.some((item) => item.includes('暂无数据')));
  assert.ok(cloudBase.observations.some((item) => item.includes('保留期口径差异')));
  assert.ok(cloudBase.observations.some((item) => item.includes('JSON 导出/导入往返') && item.includes('有限替代流程')));
  assert.ok(cloudBase.observations.some((item) => item.includes('docs/sp01-e06-closeout-20261104.md')));
  assert.ok(cloudBase.notVerified.some((item) => item.includes('保留时长')));
  assert.ok(cloudBase.notVerified.some((item) => item.includes('实际回档')));
  assert.ok(cloudBase.notVerified.some((item) => item.includes('索引、权限、跨集合关系')));
  assert.deepEqual(cloudBase.officialSources, inventory.externalSources.map((source) => source.url));
  assert.match(inventory.documentationConflict.accountPlanMapping, /未确认/);
  assert.match(inventory.documentationConflict.effect, /不据此推定/);
  assert.deepEqual(inventory.documentationConflict.claims, [
    'CloudBase 通用产品文档：每日备份，最多14天。',
    '官方控制台指南：免费版每日备份、最多7天；升配后最多14天。'
  ]);
  for (const record of inventory.records) {
    if (record.retention && Object.hasOwn(record.retention, 'period')) {
      assert.equal(record.retention.period, null, `${record.id} must not infer a plan retention period`);
    }
  }
});

test('SP09 alert evidence records one isolated send, scoped cleanup, and the production log gate', () => {
  const markdown = fs.readFileSync(markdownPath, 'utf8');
  assert.match(markdown, /上海隔离环境[^\n]+上海专用 CLS 主题投递一条积压事件[^\n]+平台调用日志[^\n]+上线阻断/);
  assert.match(markdown, /通知发送成功，共发送 1 次，失败 0 次[^\n]+用户本人在腾讯云绑定的微信[^\n]+用户确认手机微信收到 1 条 SP09 测试告警[^\n]+停用了上海测试告警策略/);
  assert.match(markdown, /清理上海和广州的临时 CLS 告警策略、通知组、日志主题和日志集[^\n]+两地回查的日志主题和日志集列表均为空/);
  assert.match(markdown, /`sp09BacklogWechatOnce` 和 `e03_sp09_cadence_receipts` 中本轮剩余的 1 条合成记录已删除[^\n]+`sp09WithdrawalLive`、`sp09WithdrawalCheck` 仍在/);
  assert.match(markdown, /「已撤回身份核验同意」和「清理已完成」[^\n]+微信绑定仍处于启用状态[^\n]+查询凭据只存摘要[^\n]+604,800,000 毫秒/);
  assert.match(markdown, /历史记录只显示 `Report`[^\n]+测试返回和平台 `RetMsg` 均显示密文与认证标签[^\n]+真机调用的完整入参、回包和异常日志仍缺少平台回查证据/);
  assert.match(markdown, /`ListFunctions` 查到[^\n]+`GetFunctionLogs`[^\n]+`TotalCount: 0`[^\n]+`GetRequestStatus`[^\n]+也返回 0[^\n]+历史接口没有提供本批真机调用的入参、返回值或异常日志证据/);
  assert.match(markdown, /20 条日志属于 `sp09WithdrawalEnvelopeCheck` 的 4 个请求[^\n]+4 条 `Response` 均为 200[^\n]+`RetMsg` 均只包含密文、初始化向量和认证标签[^\n]+导出未包含请求正文或失败回包/);
  assert.match(markdown, /无效协议请求[^\n]+按请求编号匹配 6 条系统记录[^\n]+`ret_msg` 与平台 `RetMsg` 均为 `null`[^\n]+平台完整请求正文和运行时异常路径仍缺少实测证据/);
  assert.match(markdown, /按请求编号命中 6 条记录[^\n]+固定的异常拦截标记[^\n]+平台 `RetMsg` 为 `null`[^\n]+未发现该合成凭据原值[^\n]+导出仍未呈现请求正文[^\n]+SHA-256，与备份一致/);
  assert.match(markdown, /CloudBase 云函数指南提到可查看调用入参[^\n]+主动输出 `event`[^\n]+`RetMsg` 记录返回值[^\n]+另行记录请求正文[^\n]+等待腾讯云书面答复/);
  assert.match(markdown, /腾讯云书面回复确认[^\n]+系统日志与网关访问日志不含请求正文[^\n]+不可关闭的 `event` 与 `returnValue` 自动记录[^\n]+未直接看到单列的 `event` 自动记录/);
  assert.match(markdown, /明文日志阻断可关闭[^\n]+专用 CLS 主题的 1 天保留[^\n]+环境内置日志和正式部署的实际配置仍须分别回查/);
  assert.match(markdown, /内置日志默认 7 天[^\n]+个人版 2 小时[^\n]+均未给出 `o2o-f09-pg-test` 当前配置[^\n]+专用 CLS 主题的 1 天为此前回查的独立配置/);
  assert.match(markdown, /正式部署准备需先确认目标环境[^\n]+没有找到已启用的正式部署配置/);
  assert.match(markdown, /确认目标 EnvID、地域、绑定的小程序 AppID 和部署范围/);
  assert.match(markdown, /Node SDK 固定为 `3\.18\.7`[^\n]+隔离探针使用 `4\.2\.1`[^\n]+证明正式打包版本/);
  assert.match(markdown, /回滚时恢复到经验证的加密版本[^\n]+保留加密回执查询和受控清理能力/);
  assert.match(markdown, /环境内置日志的当前保存时长为 7 天[^\n]+专用 CLS 主题此前已核实为 1 天[^\n]+环境级采集开关未单独回查/);
  assert.match(markdown, /`sp09Sdk318Check` 完成[^\n]+SDK `3\.18\.7`、运行时 `v20\.19\.3`[^\n]+提交、回滚、到期扫描及合成记录清理均通过[^\n]+未获取 PostgreSQL 执行计划/);
  assert.match(markdown, /用户确认正式部署方案沿用 Node\.js 20\.19 和仓库锁定的 SDK 3\.18\.7[^\n]+内置日志 7 天、受限函数专用 CLS 1 天[^\n]+回滚时保留加密回执查询能力[^\n]+正式发布单独授权/);
  assert.match(markdown, /自定义 OPA 策略为空[^\n]+`sp09IdentityWithdrawal` 和 `sp09IdentityReceiptJob` 均为 `Active`[^\n]+SHA-256 与本地候选包相应文件一致[^\n]+实际客户端拒绝行为仍待真机验证/);
  assert.match(markdown, /`sp09_identity_cleanup_results` 为空[^\n]+`ADMINONLY`[^\n]+`operationId` 唯一升序索引和 `expiresAtMs` 非唯一升序索引[^\n]+非管理员测试账号[^\n]+「OPA 规则已命中」[^\n]+下一次调度删除数为 0/);
  assert.match(markdown, /18:50:12 `scanned=1`、`deleted=1`、`failed=0`[^\n]+18:55:07 `scanned=0`、`deleted=0`、`failed=0`/);
  assert.match(markdown, /`pgdoc_data\.sp09_identity_cleanup_results` 仅剩 1 条合成回执[^\n]+`0f0feeae6`[^\n]+`completed`[^\n]+相差 7 天[^\n]+隔离候选定时清理验收通过/);
  assert.match(markdown, /正式环境 `o2o-pg-prod`[^\n]+五个 SP09 集合均为 `ADMINONLY`[^\n]+非管理员测试微信[^\n]+「10\/10 项明确被权限拒绝」[^\n]+直读与直写[^\n]+仍待部署与验收/);
  assert.match(markdown, /正式环境已创建普通云函数 `sp09IdentityWithdrawal`[^\n]+`Active`[^\n]+Node\.js 20\.19[^\n]+SHA-256[^\n]+`3\.18\.7`[^\n]+`sp09IdentityReceiptJob` 等待先安装并回查限定拒绝规则/);
  assert.match(markdown, /OPA 语法视图回查[^\n]+`sp09IdentityReceiptJob`[^\n]+`Active`[^\n]+SHA-256[^\n]+`3\.18\.7`[^\n]+省略定时触发器配置/);
  assert.match(markdown, /正式环境 `o2o-pg-prod` 的清理函数权限预览[^\n]+非管理员测试微信真机直调 `sp09IdentityReceiptJob` 显示「OPA 规则已命中」[^\n]+定时触发、到期清理与微信告警送达仍待验收/);
  assert.match(markdown, /`SP09_ENV_ID=env-d9gvgjzzu8f34092e`[^\n]+内置日志保留期回查为 7 天[^\n]+`sp09-prod-receipt-cleanup`[^\n]+保留 1 天[^\n]+`UpdateFunctionConfiguration`[^\n]+`sp09IdentityReceiptExpiry`[^\n]+`0 \*\/5 \* \* \* \* \*`/);
  assert.match(markdown, /正式专用 CLS 回查北京时间 15:50、15:55、16:00 和 16:05[^\n]+删除 1 条到期回执[^\n]+仅保留未到期对照回执/);
  assert.match(markdown, /导入成功 101 条、失败 0 条[^\n]+删除 100 条[^\n]+记录 1 条 `SP09_RECEIPT_BACKLOG_OVER_10M`[^\n]+922049 毫秒[^\n]+16:31:23 触发通知成功，总发送 1 次、失败 0 次/);
  assert.match(markdown, /16:35:08 下一轮扫描并删除剩余 1 条[^\n]+正式回执集合为空[^\n]+恢复原 3 秒[^\n]+实测满批耗时超过 3 秒/);
  assert.match(markdown, /用户确认其绑定的微信实际收到 1 条「SP09 正式回执清理积压」告警，正式积压告警送达验收通过/);
  assert.match(markdown, /2026-12-18 正式环境回读[^\n]+超时为 30 秒[^\n]+单次导入 101 条/);
  assert.match(markdown, /18:00:14，扫描并删除 100 条，失败 0 条，运行耗时 6\.401 秒[^\n]+1 条积压事件/);
  assert.match(markdown, /18:05:09，扫描并删除剩余 1 条，失败 0 条，运行耗时 0\.367 秒[^\n]+集合回查为空/);
  assert.match(markdown, /仅记录 18:01:23 一次告警通知发送成功[^\n]+唯一接收渠道为用户绑定的微信/);
  assert.match(markdown, /本轮微信实收 1 条「SP09 正式回执清理积压」告警，30 秒配置下的单条告警送达复测通过/);
  assert.match(markdown, /微信公众平台截图显示无线上版本、无待审版本[^\n]+首发前需验证暂停新增撤回并保留加密回执查询/);
  assert.match(markdown, /sp09IdentityWithdrawal` 已保存并回读[^\n]+四项环境变量[^\n]+V05 真机预览码[^\n]+撤回、回执查询和发布仍待完成/);
  assert.match(markdown, /2026-12-19 正式环境复测前[^\n]+V05 查询到「清理已完成」[^\n]+三次成功调用/);
  assert.match(markdown, /身份资格已为 `expired`[^\n]+回执为 `completed`[^\n]+604,800,000 毫秒[^\n]+临时初始化入口已替换[^\n]+首发回退仍待验收/);
  assert.match(markdown, /正式 PG 集合对独立合成账号完成两种提交顺序[^\n]+两轮各有 17 项断言通过[^\n]+注入查询异常/);
  assert.match(markdown, /SP09_WITHDRAWAL_MODE=query-only[^\n]+已签发票据的提交均被拒绝[^\n]+正确凭据仍只返回 `completed` 状态/);
  assert.match(markdown, /sp09IdentityWithdrawal` 通过微信开发者工具 CLI 做了代码文件增量更新[^\n]+34d40c8f-fb6b-11f1-b255-52540037dd0c[^\n]+小程序尚未提审/);
});

test('Markdown and JSON expose the completed preparation scope, source conflict, open gates and unresolved terms', () => {
  const inventory = load();
  const markdown = fs.readFileSync(markdownPath, 'utf8');
  assert.match(markdown, /SP03.*准备阶段交付|准备阶段交付.*SP03/);
  assert.match(markdown, /SP03.*草案|草案.*SP03/);
  assert.match(markdown, /E03/);
  assert.match(markdown, /AG01/);
  assert.match(markdown, /DG01/);
  assert.match(markdown, /DP41/);
  assert.match(markdown, /微信体验版/);
  assert.match(markdown, /暂无数据/);
  assert.match(markdown, /最多保留14天/);
  assert.match(markdown, /最多7天/);
  assert.match(markdown, /没有把控制台“微信体验版”映射/);
  assert.match(markdown, /JSON 导出\/导入往返/);
  assert.match(markdown, /不证明.*真实回档/);
  assert.match(markdown, /索引、权限、跨集合关系/);
  assert.match(markdown, /未确认|待确认/);
  assert.match(markdown, /不等于.*通过|未.*通过/);
  assert.equal(inventory.status, 'preparation-deliverable-complete');
  assert.deepEqual(inventory.sourceConflict.activeSP03Dependencies, ['SP01', 'SP02']);
  assert.equal(inventory.sourceConflict.legacyDP41BeforeDP03Preserved, true);
  assert.match(inventory.sourceConflict.effect, /不阻断准备清单交付/);
  for (const record of inventory.records) assert.ok(markdown.includes(record.id), `Markdown missing ${record.id}`);
  for (const source of inventory.sources) assert.ok(markdown.includes(source.path), `Markdown missing ${source.path}`);
});
