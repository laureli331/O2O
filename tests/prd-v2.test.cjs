'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const read = p => new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(path.join(root, p)));
const records = JSON.parse(read('docs/module-specs/decisions.json'));
const prd = read('docs/prd.md');
const commissionTerms = { '跑腿': [3, '不封顶'], '维修': [5, '不封顶'], '闲置': [2, '每笔交易10元'], '其它': [2, '不封顶'] };
const archived = read(records.prdConsolidation.archive);
const normalize = s => s.replaceAll('二手', '闲置').replaceAll('承接者', '接单员').replaceAll('期望完成时间', '服务到期时间').replaceAll('第15.2节', '第12.2节');
const family = (text, prefix) => {
  const result = new Map();
  for (const m of text.matchAll(new RegExp('^\\| (' + prefix + '\\d{2}) \\|[^\\r\\n]+', 'gm'))) {
    assert(!result.has(m[1]), 'Duplicate identifier ' + m[1]); result.set(m[1], m[0]);
  }
  return result;
};
const section = (text, from, to) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert(start >= 0 && end > start, 'Missing policy section ' + from);
  return text.slice(start, end);
};
const terms = (text, expected, label) => { for (const term of expected) assert(text.includes(term), label + ': ' + term); };

function validateCurrent(text) {
  assert(text.startsWith('# 湘邻湘友微信小程序 PRD'));
  terms(text, ['版本：2.1', '2026-10-16', '没有产品实现', '正式收费标准、额度与交付细则仍待确认'], 'Current baseline');
  for (const [prefix, count] of [['M', 15], ['R', 8], ['F', 22], ['V', 23], ['T', 26], ['RT', 16], ['AT', 12], ['DT', 10], ['BX', 18], ['AI', 16], ['AM', 8], ['VP', 7]]) {
    const rows = family(text, prefix);
    assert.equal(rows.size, count, prefix + ' current coverage');
    for (let i = 1; i <= count; i++) assert(rows.has(prefix + String(i).padStart(2, '0')));
  }
  const modules = family(text, 'M'), fields = family(text, 'F');
  terms(modules.get('M02'), ['申请', '选1位', '分阶段', '到期'], 'Repair workflow');
  terms(modules.get('M13'), ['其它', '不强制细分类', '不接许可服务'], 'Other business');
  terms(modules.get('M14'), ['佣金', '月账单', '主动缴佣'], 'Commission scope');
  terms(modules.get('M15'), ['商家发现', '审核通过', '基础主页长期免费', '有效经营版'], 'Discovery scope');
  terms(fields.get('F08'), ['未定', '用户明确延后', '不得用旧'], 'Deferred Banner');
  assert(!text.includes('不停广告计时') && !text.includes('停止推广计时'), 'Old advertising clock is not an approved Banner policy');
  terms(fields.get('F06'), ['无完成上报/收到确认字段'], 'No completion buttons');
  terms(fields.get('F20'), ['可同名', '当前有效阶段版本', '1待确认费用方案'], 'Staged fees');
  terms(fields.get('F22'), ['1—9', '20个可见字符', '1,000个可见字符', '旧公开版'], 'Merchant post fields');
  terms(family(text, 'V').get('V22'), ['佣金账单', '异议', '注销'], 'Billing page group');
  terms(family(text, 'V').get('V23'), ['发现', '商家主帖', '审核'], 'Discovery page group');

  const time = section(text, '## 6.', '## 7.');
  terms(time, ['最多720小时', '最多延168小时', '严格晚于截止', '截止时刻服务端有效收到交付异议仍及时', '已过到期按条件结束，不再额外等72小时', '不再有接单员“提交完成/已办完”或客户“确认完成/收到”'], 'Expiry contract');
  const fees = section(text, '## 7.', '## 8.');
  terms(fees, ['服务费与材料/配件/商品等实际支出分开', '允许同名', '旧版本和待确认不重复加', '99,999.99元', '首份正式费用生效后留72小时', '窗口内改价不重置原截止', '不重开交易、不重锁费率/封顶、不二次封顶'], 'Fee contract');
  const commission = section(text, '## 8.', '## 9.');
  for (const [business, [rate, cap]] of Object.entries(commissionTerms)) {
    const row = commission.split('\n').find(l => l.startsWith('| ' + business + ' |'));
    assert(row, business + ' fee row'); assert.equal(row.split('|')[2].trim(), rate + '%', 'Rate ' + business);
    assert.equal(row.split('|')[3].trim(), cap, 'Cap ' + business);
  }
  terms(commission, ['不每阶段收费封顶', '减少计佣基数另需运营核验批准', '实际出账成功起连续72小时', '争议应缴余额再给72小时', '无争议部分原期限不变', '不直接清零、不强制放弃', '试运营期为30天', '正式开放交易且佣金账单可用时起算', '到期前分别复核', '正式费率、封顶和生效时间另行确认并提前告知', '到期本身不自动涨降费率、续期、停收或免佣', '旧交易用锁定快照'], 'Commission contract');
  const personal = section(text, '### 9.1', '### 9.2');
  terms(personal, ['仅累计本人作为跑腿接单员', '无有效交付异议', '不先扣佣金', '非到账金额', '未知不填0'], 'Personal income');
  terms(family(text, 'N').get('N04'), ['跑腿只在自动结束后通知双方一次', '到期前24小时'], 'Notification exception');
  terms(family(text, 'N').get('N10'), ['商家主帖审核结果', '服务', '不开放自由对话'], 'Discovery notification');
  terms(text, ['共用本人的一个管理账号', '不声称区分实际自然人操作者', '首版不包含', '不建设独立申请返修/质保流程', '8组被评角色分别汇总', '维修免费目录直接联系且没有四类正式交易记录时'], 'Roles and retained scope');
  const gates = new Map([...family(text, 'E'), ...family(text, 'QG'), ...family(text, 'AG'), ...family(text, 'DG')]);
  assert.deepEqual([...gates.keys()].sort(), ['AG01', 'DG01', 'E01', 'E02', 'E03', 'E04', 'E05', 'E06', 'QG01']);
  terms(gates.get('E04'), ['佣金', 'Banner'], 'Actual payment gate');
  terms(text, ['所有九项条件仍未验证通过', '旧开发计划48任务', '已完成当前M01—M15、F01—F22、V01—V23及82项验收的文档重映射'], 'Implementation boundary');
  for (const forbidden of ['平台不代收、不代结算、不抽跑腿佣金', '完成申请满24小时且无确认/异议才自动完成', '接单员提交完成，发布者确认后完成']) assert(!text.includes(forbidden), 'Obsolete operative rule: ' + forbidden);

  const expected = new Map(records.businessCloseoutQuestionInventory.questions.map(q => [q.id, q.recordedAnswer]));
  for (const q of records.exceptionFinanceDecisionBatches[0].questions) expected.set(q.id, q.selected);
  for (const q of records.sharedUnderstandingAudit.questions) expected.set(q.id, q.selected);
  const decisions = [...text.matchAll(/^\| DEC-((?:CQ|NE|UA|EA)\d{2}) \| ([A-Z]+) \|/gm)];
  assert.equal(decisions.length, 53, 'Decision trace count');
  assert.equal(new Set(decisions.map(m => m[1])).size, 53);
  for (const m of decisions) assert.equal(m[2], expected.get(m[1]), 'Actual choice ' + m[1]);
  return true;
}

test('current PRD formally consolidates approved rules with complete current coverage and actual decision provenance', () => assert.equal(validateCurrent(prd), true));

test('previous PRD remains byte-identical and preserves old decisions only as an explicit archive', () => {
  const meta = records.prdConsolidation;
  const hash = crypto.createHash('sha256').update(read(meta.archive).replace(/\r\n/g, '\n')).digest('hex').toUpperCase();
  assert.equal(hash, meta.archiveSha256LfNormalized);
  assert.match(meta.archiveSourceCommit, /^[0-9a-f]{40}$/);
  assert(archived.includes('版本：1.5'));
  assert(archived.includes('平台不代收、不代结算、不抽跑腿佣金'));
  assert(!prd.includes('平台不代收、不代结算、不抽跑腿佣金'));
  assert.equal(meta.sharedBusinessUnderstanding, true); assert.equal(meta.pendingIdentifiedBusinessChoices, 0);
  assert.equal(meta.productImplemented, false); assert.equal(meta.realServicesEnabled, false);
  assert.deepEqual(JSON.parse(read('assets/ui/development-handoff-20261009/decisions.json')).prdConsolidation, meta);
});

test('AI safeguards and metric definitions survive consolidation with the approved four-business scope', () => {
  for (const prefix of ['AI', 'AM']) {
    const prior = family(archived, prefix), current = family(prd, prefix);
    assert.deepEqual([...current.keys()], [...prior.keys()]);
    for (const [id, row] of prior) {
      if(id==='AI10'){terms(current.get(id), ['每自然月免费3次','20次／1.90元','180天','手动发布始终免费','真实支付未验证不售卖'], 'Approved resident AI commercial model');continue;}
      if(id==='AI01'){terms(current.get(id), ['四类发布表单均提供','未登录','受限账号'], 'Updated AI scope');continue;}
      if(id==='AI07'||id==='AI08'){assert.equal(current.get(id), normalize(row).replace('F03/F04','F02/F03/F04'), id+' four-business field mapping');continue;}
      assert.equal(current.get(id), normalize(row), id);
    }
  }
  terms(prd, ['明确的跑腿服务开始/到期时间', '原文不明确就留空', '维修/其它本轮开放标题、说明整理，时间仍由用户填写'], 'New accepted time extraction');
});

const mutations = [
  ['restoring manual completion', '无完成上报/收到确认字段', '必须确认完成/收到', /No completion buttons/],
  ['extending the initial horizon', '最多720小时', '最多1440小时', /Expiry contract/],
  ['extending each extension', '最多延168小时', '最多延336小时', /Expiry contract/],
  ['reintroducing a completion grace', '已过到期按条件结束，不再额外等72小时', '已过到期还要额外等72小时', /Expiry contract/],
  ['changing the runner rate', '| 跑腿 | 3% | 不封顶 |', '| 跑腿 | 5% | 不封顶 |', /Rate 跑腿/],
  ['changing the repair cap', '| 维修 | 5% | 不封顶 |', '| 维修 | 5% | 同次服务30元 |', /Cap 维修/],
  ['merging duplicate stage names', '允许同名', '同名合并', /Fee contract/],
  ['using the schedule as payment start', '实际出账成功起连续72小时', '计划出账时间起连续72小时', /Commission contract/],
  ['automatically reducing commission', '减少计佣基数另需运营核验批准', '双方改价就自动减少计佣基数', /Commission contract/],
  ['starting the trial before billing is ready', '正式开放交易且佣金账单可用时起算', '正式开放交易时起算', /Commission contract/],
  ['automatically raising the rate at expiry', '到期本身不自动涨降费率、续期、停收或免佣', '到期自动提高费率', /Commission contract/],
  ['netting commissions from income', '不先扣佣金', '先扣佣金', /Personal income/],
  ['adding an errand pre-expiry notice', '跑腿只在自动结束后通知双方一次', '跑腿到期前后都通知双方', /Notification exception/],
  ['dropping the other module', /^\| M13 \|[^\r\n]+\r?\n/m, '', /M current coverage/],
  ['dropping commission page coverage', /^\| V22 \|[^\r\n]+\r?\n/m, '', /V current coverage/],
  ['dropping discovery module', /^\| M15 \|[^\r\n]+\r?\n/m, '', /M current coverage/],
];
for (const [name, from, to, error] of mutations) test(name + ' is rejected by current PRD validation', () => {
  const changed = prd.replace(from, to); assert.notEqual(changed, prd, 'Mutation changed the fixture');
  assert.throws(() => validateCurrent(changed), error);
});

test('current and archived documents retain valid links, UTF-8, table widths and paired fences', () => {
  for (const f of ['docs/prd.md', records.prdConsolidation.archive]) {
    const text = read(f); assert.equal((text.match(/^```/gm) || []).length % 2, 0);
    for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^(https?:\/\/|#)/.test(m[1])) continue;
      assert(fs.existsSync(path.resolve(root, path.dirname(f), m[1].split('#')[0])), f + ': ' + m[1]);
    }
    let width = 0;
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('|')) { width = 0; continue; }
      const count = (line.match(/\|/g) || []).length;
      if (width) assert.equal(count, width, f + ' table: ' + line);
      width = count;
    }
  }
});

test('PRD technical chapters retain source inventory and resolvable links', () => {
  const technical = prd.slice(prd.indexOf('<a id="prd-technical-guide"></a>')).replaceAll('\r\n', '\n');
  const headings = [...technical.matchAll(/^## (\d+)\. /gm)].map(match => Number(match[1]));
  assert.deepEqual(headings, [17, 18, 19, 20, 21]);

  const anchors = [...technical.matchAll(/<a id="([^"\n]+)"><\/a>/g)].map(match => match[1]);
  const distinctAnchors = new Set(anchors);
  assert.equal(distinctAnchors.size, anchors.length);
  for (const [prefix, count] of [['t-', 82], ['op-', 174], ['dto-', 72]]) {
    assert.equal(anchors.filter(anchor => anchor.startsWith(prefix)).length, count, prefix);
  }

  const zones = [
    ['prd-database-design', 'prd-api-design', [8, 9, 5, 8, 8, 5, 5, 6, 4, 7, 10, 7]],
    ['prd-api-design', 'prd-source-tree', [9, 13, 16, 17, 11, 12, 9, 6, 12, 9, 15, 18, 8, 6, 13]],
  ];
  for (const [start, end, expected] of zones) {
    const chapter = section(technical, `<a id="${start}">`, `<a id="${end}">`);
    const groups = expected.map(() => 0);
    for (const entry of chapter.matchAll(/^#### (\d{2})\.\d{2} .+ · `/gm)) groups[Number(entry[1]) - 1]++;
    assert.deepEqual(groups, expected, start);
  }

  for (const match of prd.matchAll(/\]\(#((?:prd-|t-|op-|dto-)[^\s)]+)\)/g)) {
    assert(distinctAnchors.has(match[1]), `Missing document anchor ${match[1]}`);
  }
  const diagrams = ['architecture', 'errand', ...Array.from({ length: 13 }, (_, i) => `ER-${String(i).padStart(2, '0')}`)];
  for (const name of diagrams) {
    assert.match(read(`docs/prd-technical-diagrams/${name}.svg`), /<svg\b/);
    assert(prd.includes(`](prd-technical-diagrams/${name}.svg)`), `Missing diagram link for ${name}`);
  }
  assert.equal(new Set([...technical.matchAll(/\]\(prd-technical-diagrams\/([^)]+)\)/g)].map(match => match[1])).size, diagrams.length);
  assert.match(technical, /TX01[\s\S]+TX12/);
  assert.match(technical, /O2O\/\n[\s\S]+└── tsconfig\.json/);
});

test('PRD technical navigation points to existing release, privacy and business decisions', () => {
  const guide = section(prd, '<a id="prd-technical-guide">', '<a id="prd-backend-design">');
  terms(guide, [
    '首批跑腿 3% 与维修 5% 均不封顶', '每笔封顶 10 元', '为 0.36 元',
    '商家首批免费试用基础展示', '99 元／30 天', 'F04 首发已确认暂缓附件上传和下载',
    'sp08_selection_trades', 'sp08_selection_receipts', '云写仍待审批',
    '积压告警送达', '候选设计评审',
  ], 'Technical adoption');
  for (const reference of ['first-release-plan-20261123.md', 'sp03-data-privacy-deletion-20261104.md', 'merchant-commerce-preview-confirmed-20261211.md']) {
    assert(guide.includes(`](${reference})`), reference);
  }
});

test('PRD integrates product journeys, launch scope, operations and commercial boundaries', () => {
  const scope = section(prd, '### 2.4 ', '## 3.');
  terms(scope, ['维修和跑腿', '跑腿附件上传和下载首发暂缓', '免费试用基础展示', '付费经营版、续购、券、Banner', '到期继续免费展示获准内容', '多收退款'], 'First launch scope');

  const journeys = section(prd, '### 4.1 ', '### 4.2 ');
  terms(journeys, ['首页浏览居民需求', '发现浏览商家内容', '一个有效轮次最多一位承接人', '断网后查原结果', '闲置买卖与其它服务（延后）', '争议暂缓'], 'Product journeys');

  const operations = section(prd, '### 9.4 ', '## 10.');
  terms(operations, ['当前候选版本', '首次回应', '独立渠道付款事实', '分别看维修、跑腿', '新标准适用于生效后新确认的交易'], 'Operations handoff');

  const merchant = section(prd, '### 11.4 ', '## 12.');
  terms(merchant, ['免费试用不生成付款、付费有效期或自动续费', '99元／30天', '权益实际开通后起算', '保留合规旧主页和旧帖', '标准制作与广告位费用、交付和退款独立'], 'Merchant milestones');

  const launch = section(prd, '### 14.6 ', '## 15.');
  for (const stage of ['FR00', 'FR01', 'FR02', 'FR03', 'FR04', 'FR05', 'FR06', 'FR07']) assert(launch.includes(stage), stage);
  terms(launch, ['真实闭环', '查单、分次缴纳与退款', '真机、交接与上线', '原型、契约测试、隔离环境和真机入口各自记录'], 'Launch evidence');
  const acceptance = section(prd, '### 14.1 ', '### 14.2 ');
  terms(family(acceptance, 'T').get('T12'), ['跑腿3%', '维修5%', '闲置2%每笔封顶10元', '其它2%不封顶'], 'Current rates in acceptance');
  terms(family(acceptance, 'T').get('T21'), ['首批验免费基础展示', '新增营销主帖送审核对有效经营版'], 'Current merchant scope in acceptance');
});

test('source analysis is connected to current business rules for all API groups', () => {
  const reconciliation = section(prd, '### 17.2 ', '### 17.3 ');
  const groups = [...reconciliation.matchAll(/^\| (\d\d) [^|]+\|(.+) \|$/gm)];
  assert.deepEqual(groups.map(match => Number(match[1])), Array.from({ length: 15 }, (_, i) => i + 1));
  for (const [, group, rule] of groups) {
    assert.match(rule, /\]\(#(?:t-|op-)/, group);
  }
  terms(reconciliation, ['repair.publish', 'errand.publish', 'request.select', '金额改回同值', 'SP09', '七日最小回执', 'FR00-18、FR00-19'], 'Existing contracts and evidence');

  const decisions = section(prd, '### 17.3 ', '<a id="prd-historical-guide">');
  terms(decisions, ['1A｜商家免费试用起算', '2A｜到期继续免费展示', '3A｜佣金试运营到期复核', '是否延长', '4A｜后续 Banner 首投', '首轮全平台 3 个名额', '待取证的实施项', 'SP13 真实收退款能力'], 'Decisions and evidence');

  const api = section(prd, '<a id="prd-api-design">', '<a id="prd-source-tree">');
  terms(section(api, '<a id="op-admin-approveerrandcasecredit">', '### 14 AI'), [
    'POST /admin/v1/admin/approveErrandCaseCredit', 'POST /admin/v1/operation/getResult',
    'credit.approve', 'commissionIds', 'credit.approved', '原审批账号', 'HTTP 401', '403',
  ], 'Admin case credit');
  terms(section(api, '<a id="op-demand-publish">', '<a id="op-demand-update">'), ['普通需求不逐帖人工预审'], 'Resident publication');
  terms(section(api, '<a id="op-post-create">', '<a id="op-post-withdraw">'), ['可保存草稿', '须有效经营版'], 'Merchant API scope');
  terms(section(api, '<a id="op-admin-restrict">', '<a id="op-admin-liftrestriction">'), ['1／3／7／30天', '封禁须经运营核准解除'], 'Operations API scope');
  const snapshot = prd.match(/^\| 地址快照 \| .+$/m)?.[0];
  assert(snapshot);
  terms(snapshot, ['`contact:String`', '`phone:String`', '`community:String`', '`detailAddress:String`'], 'Task address snapshot');
  assert(!snapshot.includes('`remark'));

  terms(family(prd, 'T').get('T19'), ['标题下固定通知行', '返回原通知筛选和阅读位置'], 'Service notification navigation');
  terms(family(prd, 'N').get('N10'), ['标题下固定通知行'], 'Merchant notification navigation');
  terms(section(prd, '### 3.1 ', '### 3.2 '), ['撤回证件核验同意保留微信登录绑定', '7 个自然日'], 'Withdrawal scope');
});

test('confirmed merchant trial dates, visibility, commission review and Banner quota reach acceptance', () => {
  const merchant = section(prd, '#### 首批免费试用的起算与到期', '#### 后续 Banner 首投');
  terms(merchant, ['普通访客首次实际可见', '连续 30 天', '均不计时', '不重置起止时间', '原先获准的展示位置', '仍授权公开的联系方式', '撤回授权、违规和已下架', '付费经营版尚未可用和商家未购买', '届满只结束首批试用周期', '到期不自动扣款', '新增营销动态审核'], 'Confirmed trial and continued display');

  const commission = section(prd, '### 8.5 ', '### 8.6 ');
  terms(commission, ['按 3A 执行', '优先提交跑腿 3%、维修 5%', '正式费率、封顶及生效时间仍待试运营复核和审批'], 'Confirmed review, pending permanent rate');

  const banner = section(prd, '#### 后续 Banner 首投', '## 12.');
  terms(banner, ['首轮全平台共 3 个优惠名额', '额外补偿须经用户单独批准', '取消或核实超时未付款后释放', '支付未知时保留占用', '成功交付才消耗', '确认全额退款后恢复对应首投资格和名额', '重复事件只处理一次'], 'Confirmed Banner pilot');

  const acceptance = section(read('docs/v1-quality-acceptance-20261027.md'), '### 9.5.1 ', '### 9.6 ');
  terms(acceptance, ['在不同时间实际公开', '在截止前、截止时及截止后', '经营版未开放、商家未购买', '实际开通', '正式标准由试运营复核后另行批准', '四家符合条件的商家竞争三个优惠名额', '部分退款、退款未知及重复通知'], 'Acceptance scenarios');
});
