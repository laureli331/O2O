const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('reuse candidates stay linked from dispatch and their development tasks', () => {
  const readDoc = name => fs.readFileSync(path.join(__dirname, '..', 'docs', name), 'utf8');
  const plan = readDoc('first-release-plan-20261123.md');
  const heading = '开源复用候选与验证';
  const section = plan.split(`### ${heading}`)[1]?.split(/^#{1,3} /m)[0];
  assert.ok(section);
  for (const repo of ['yudaocode/yudao-mall-uniapp', 'moodyawhvh/same-city-wall', 'mcdssssss/ddapp']) {
    assert.ok(section.includes(`https://github.com/${repo}`), repo);
  }
  assert.match(section, /实际运行和节省的工作量均待验证/);
  assert.match(section, /关键依赖、架构、费用或难回退的选择须先取得用户确认/);
  assert.match(plan, /后续交付保留闲置、其它业务、AI、优惠券/);
  const link = `first-release-plan-20261123.md#${heading}`;
  assert.ok(readDoc('fr00-dispatch-handoff.md').includes(link));
  const development = readDoc('v1-executable-development-plan-20261027.md');
  for (const id of ['SP18', 'SP25']) {
    const task = development.split(`### ${id} `)[1]?.split(/^#{1,3} /m)[0];
    assert.ok(task?.includes(link), id);
  }
});

test('FR00-126 reconciles the approval evidence, recovery stop and extra request limits', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-126-repair-single-trade-readiness.md';
  const doc = readDoc(filename);
  const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
  const { projection, fits } = require('../tools/fr00-116-repair-budget.cjs');
  const { entries, api, estimate } = require('../tools/fr00-99-repair-budget.cjs').model(true);
  const base = projection();
  const readyRequests = base.api + allowance;
  const readyPoints = base.points + allowance / 100;
  assert.equal(api - readyRequests, 1568);
  assert.equal((estimate - readyPoints).toFixed(5), '2.09520');
  const extraReads = entries + base.sdk;
  for (const [label, additional, extraPgSegments, allowed] of [
    ['现有模型', 0, 0, true], ['再加 209 次', 209, 0, true], ['再加 210 次', 210, 0, false],
    [`再加 ${extraReads} 次外部证据读`, extraReads, 0, false], ['再加 1 个 PG 段', 0, 1, false],
  ]) {
    const points = (readyPoints + additional / 100 + extraPgSegments * 14.25).toFixed(5);
    assert.ok(doc.includes(`| ${label} | ${readyRequests + additional} | ${points} |`));
    assert.equal(fits({ requests: allowance + additional, extraPgSegments, miniProgramCalls: 0,
      otherPoints: 0, cash: 0, retries: 0 }), allowed);
  }
  for (const evidence of ['两宿主与行权限', '恢复域外状态', '无法独立确认批次是否已消耗',
    '首次失败或确认丢失按已尝试计费', '已批准试跑云操作 0 次', '点数待批', '现金 ¥0']) {
    assert.ok(doc.includes(evidence), evidence);
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-125-repair-single-trade-approval.md']) {
    assert.ok(readDoc(name).includes(`[FR00-126](${filename})`), name);
  }
});

test('FR00-125 links preapproval, channel identity and the 193 point ceiling to the release gates', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-125-repair-single-trade-approval.md';
  const doc = readDoc(filename);
  const { allowance } = require('../tools/fr00-125-repair-launch.cjs');
  const base = require('../tools/fr00-116-repair-budget.cjs').projection();
  for (const requests of [allowance, allowance + 209, allowance + 210, allowance + 298]) {
    assert.ok(doc.includes(`| ${requests} | ${base.api + requests} | ${(base.points + requests / 100).toFixed(5)} |`));
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-124-repair-single-trade-launch.md']) {
    assert.ok(readDoc(name).includes(`[FR00-125](${filename})`), name);
  }
});

test('FR00-124 links the single startup authorization and cost ceiling to the release gates', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-124-repair-single-trade-launch.md';
  const doc = readDoc(filename);
  const { allowance } = require('../tools/fr00-124-repair-launch.cjs');
  const base = require('../tools/fr00-116-repair-budget.cjs').projection();
  for (const requests of [allowance, allowance + 213, allowance + 214, allowance + 298]) {
    assert.ok(doc.includes(`| ${requests} | ${base.api + requests} | ${(base.points + requests / 100).toFixed(5)} |`));
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-123-repair-single-trade-entry.md']) {
    assert.ok(readDoc(name).includes(`[FR00-124](${filename})`), name);
  }
});

test('FR00-123 links bounded startup and comparison costs to the release gates', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-123-repair-single-trade-entry.md';
  const doc = readDoc(filename);
  const { allowance } = require('../tools/fr00-123-repair-entry.cjs');
  const base = require('../tools/fr00-116-repair-budget.cjs').projection();
  for (const requests of [0, 10, allowance, allowance + 215, allowance + 216, allowance + 298]) {
    assert.ok(doc.includes(`| ${requests} | ${base.api + requests} | ${(base.points + requests / 100).toFixed(5)} |`));
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-122-repair-single-trade-authority.md']) {
    assert.ok(readDoc(name).includes(`[FR00-123](${filename})`), name);
  }
});

test('FR00-122 links conditional incident costs and the release gates', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-122-repair-single-trade-authority.md';
  const doc = readDoc(filename);
  const { projection } = require('../tools/fr00-116-repair-budget.cjs');
  const { stopAllowance } = require('../tools/fr00-121-repair-control.cjs');
  const base = projection();
  for (const requests of [0, 1, 3, stopAllowance, stopAllowance + 23, 248, 249]) {
    const points = (base.points + requests / 100).toFixed(5);
    assert.ok(doc.includes(`| ${requests} | ${base.api + requests} | ${points} |`));
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-121-repair-single-trade-control.md']) {
    assert.ok(readDoc(name).includes(`[FR00-122](${filename})`), name);
  }
});

test('FR00-121 counts both reads, attempted stop writes and the remaining hard stop', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-121-repair-single-trade-control.md';
  const doc = readDoc(filename);
  const { fits, projection } = require('../tools/fr00-116-repair-budget.cjs');
  const { model } = require('../tools/fr00-99-repair-budget.cjs');
  const base = projection();
  const checks = model(true).entries + base.sdk;
  assert.equal(checks, 298);
  for (const requests of [checks, checks * 2, checks * 2 + 1, checks * 2 + 3]) {
    const points = (base.points + requests / 100).toFixed(5);
    assert.ok(doc.includes(`| ${requests} | ${base.api + requests} | ${points} |`));
    assert.equal(fits({ requests, miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 }), false);
  }
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-120-repair-single-trade-window-ledger.md']) {
    assert.ok(readDoc(name).includes(`[FR00-121](${filename})`), name);
  }
});

test('FR00-120 links local window recovery and the outstanding release evidence', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-120-repair-single-trade-window-ledger.md';
  const doc = readDoc(filename);
  assert.match(doc, /288 SDK、1577 次、10 段、190\.51480 点/);
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-119-repair-single-trade-window.md']) {
    assert.ok(readDoc(name).includes(`[FR00-120](${filename})`), name);
  }
});

test('FR00-119 reserves the full closed control window and deduplicates overlapping segments', () => {
  const { capacityGuard } = require('../tools/fr00-117-repair-capacity.cjs');
  const segmentMs = 300_000;
  const maximum = /PG_SEGMENTS/;
  const start = 3_000_000;
  const now = start + 1_000;
  const snapshot = {
    tradeId: 'synthetic-trade', cutoff: now, reconciledThrough: now, validUntil: now + 10_000, segmentOrigin: 0,
    occupiedStarts: [start, start], businessThrough: now + 10_000,
    cleanupFrom: now + 10_000, cleanupThrough: now + 20_000,
    references: Object.fromEntries(['identity', 'rowPermissions', 'sharedReservation', 'independentDigest',
      'billingWindows', 'pendingUsage', 'extraCosts'].map(key => [key, 'synthetic-' + key])),
    charges: { requests: 0, miniProgramCalls: 0, otherPoints: 0, cash: 0, retries: 0 },
  };
  const verify = (minutes, origin, reserved = []) => capacityGuard(snapshot.tradeId)({
    ...snapshot, segmentOrigin: origin, occupiedStarts: origin === 0 ? snapshot.occupiedStarts : [],
    additionalWindows: [{ from: start, through: start + minutes * 60_000 },
      { from: now, through: now + segmentMs }, ...reserved],
  }, now);
  for (const [minutes, segments] of [[35, 8], [40, 9], [45, 10]]) {
    for (const origin of [0, 1, segmentMs / 2, segmentMs - 1]) {
      const first = Math.floor((start - origin) / segmentMs);
      const last = Math.floor((start + minutes * 60_000 - origin) / segmentMs);
      assert.equal(last - first + 1, segments);
      assert.doesNotThrow(() => verify(minutes, origin));
      assert.doesNotThrow(() => verify(minutes, origin, [{ from: origin + last * segmentMs,
        through: origin + last * segmentMs }]));
    }
  }
  assert.throws(() => verify(45, 0, [{ from: 6_000_000, through: 6_000_000 }]), maximum);
  assert.throws(() => verify(45, 1, [{ from: 5_700_001, through: 5_700_001 }]), maximum);
  assert.throws(() => verify(50, 0), maximum);
});

test('FR00-119 keeps the evidence, original limits and release blocks linked', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-119-repair-single-trade-window.md';
  const doc = readDoc(filename);
  assert.match(doc, /45 分钟 \| 10 \| 142\.50 点/);
  assert.match(doc, /288 SDK、1577 次、10 段满额 190\.51480 点.*3184 次、193 点、现金 ¥0、零重试/);
  assert.match(doc, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md', 'fr00-118-repair-single-trade-readonly.md']) {
    assert.ok(readDoc(name).includes(`[FR00-119](${filename})`), name);
  }
});

test('FR00-118 links the read-only evidence and retains the isolated trial ceilings', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-118-repair-single-trade-readonly.md';
  const evidence = readDoc(filename);
  const { fits, projection } = require('../tools/fr00-116-repair-budget.cjs');
  const { model } = require('../tools/fr00-99-repair-budget.cjs');
  const { approvedCashYuan, api: maxRequests, estimate: maxPoints } = model(true);
  const { sdk, api, pgSegments, points } = projection();
  for (const phrase of [
    `合计 ${sdk} SDK`, `合计 ${api} 次`, `合计 ${pgSegments} 段`, points.toFixed(5),
    `${maxRequests} 次、${maxPoints} 点硬停`, `新增现金批准额 ¥${approvedCashYuan}`,
    '另批实测或平台明细', '历史时点的条件预算', '实际用量须用实例级段证据',
  ]) {
    assert.ok(evidence.includes(phrase), phrase);
  }
  const charges = { miniProgramCalls: 0, otherPoints: 0, extraPgSegments: 0, cash: 0, retries: 0 };
  assert.equal(fits({ ...charges, requests: 0 }), true);
  assert.equal(fits({ ...charges, requests: 0, extraPgSegments: 1 }), false);
  assert.equal(fits({ ...charges, requests: 10 + sdk }), false);
  for (const name of ['first-release-plan-20261123.md', 'fr00-dispatch-handoff.md']) {
    assert.ok(readDoc(name).includes(`[FR00-118](${filename})`), name);
  }
  assert.match(evidence, /2026-12-16 00:00:00.*2027-01-15 23:59:59.*4\.47 万点.*130\.58 核时.*5\.57 GB·时.*按小时更新.*刷新频率.*粒度待核.*统计截止.*剩余.*5 分钟段均未显示/);
  assert.match(evidence, /¥160\.46.*现金支付.*正式 SP09 的 CLS.*未提供可归属隔离 PG 的账单证据.*待结和本批增量现金上界/);
  const packageRow = evidence.match(/pkg-vdoufyqt.*总量 (\d+) 点，已用 ([\d.]+) 点，差额 ([\d.]+) 点.*2026-12-27 18:10:49.*2027-12-27 23:59:59.*未见环境头和统计截止/);
  assert.ok(packageRow);
  const [, total, used, remaining] = packageRow.map(Number);
  assert.equal((total - used).toFixed(2), remaining.toFixed(2));
  const stressModel = evidence.match(/历史 48 小时压力模型.*\x60([\d.]+) - ([\d.]+) - (\d+) = (-[\d.]+)\x60.*实际待结和可抵扣额仍须对账/);
  assert.ok(stressModel);
  const [, scenarioBalance, scenarioUse, scenarioLimit, scenarioResult] = stressModel.map(Number);
  assert.equal(scenarioBalance, remaining);
  assert.equal(scenarioLimit, maxPoints);
  assert.equal((scenarioBalance - scenarioUse - scenarioLimit).toFixed(2), scenarioResult.toFixed(2));
  assert.match(evidence, /按目标资源筛选的 L3 明细.*2026-12.*未出账.*o2o-f09-pg-test-d2fdhy2c3aaa4c3a.*云开发个人版.*仅见 1 条包年包月续费.*¥29\.90.*待结、按量抵扣及未来增量现金仍待证/);
  assert.match(evidence, /PostgreSQL 实例.*postgres-72kxqvre.*运行中.*17\.11.*v17\.11_r1\.27.*微型.*20\.60 MB.*逐段计费对账/);
  assert.match(evidence, /PostgreSQL 全部角色视图.*URL 对应目标环境的角色页.*截图未显示环境头.*可见部分.*系统角色.*新建角色.*灰显.*4\/2048 活跃连接.*cloudbase_postgres_postgres_72kxqvre.*连接来源、执行主体、完整角色清单、实际授权和逐行权限均待证/);
  assert.match(evidence, /云函数列表.*可见 8 条.*6 条.*e03CleanupProbe.*e03ReceiptProbe.*Node\.js 20\.19.*第 4 行名称截断.*未见维修 A\/B\/R 候选.*未显示环境头或分页信息.*候选部署状态和物理绑定待证/);
  assert.match(evidence, /OPA 表格视图.*页面地址指向目标隔离环境.*暂无策略.*当前 Rego 语法无法全部解析.*拒绝优先.*QPS 显示 500.*有效规则及实际授权待证/);
  assert.match(evidence, /OPA 语法视图.*package authz\.user.*两条 Rego.*receipt cleanup is scheduled.*entrypoint_type.*tcbopenapi.*resource_type.*functions.*精确匹配.*\/v1\/functions\/sp09IdentityReceiptJob`.*startswith.*\/v1\/functions\/sp09IdentityReceiptJob\/`.*平台实际命中、生效版本和完整版本清单待证.*定时调度状态、维修 A\/B\/R 和存储层实际授权仍待核对/);
  assert.match(evidence, /PostgreSQL 自选区间用量.*2026-12-27 00:00:00.*2026-12-29 23:59:59.*7609\.95 点.*22\.25 核时.*920 MB·时.*按日.*12-29 悬停显示 5 核时（18000 核秒）.*按小时更新.*刷新频率.*未见统计截止及实例级 5 分钟段.*无法确定 12-29 的数据是否完整、实际计费段位置或待结用量/);
  assert.match(evidence, /资源包复查.*10000 点.*1676\.48 点.*8323\.52 点.*未见新的统计截止.*待结上界仍待证/);
  assert.match(evidence, /工单 202612290245 回复与只读补证/);
  assert.match(evidence, /明细最细为小时.*暂无 5 分钟明细接口.*同一实例同一计费窗口.*合并计量.*平台保活监控不计入使用.*B 类资源点加购包.*套餐资源点 → 资源包 → 按量计费/);
  assert.match(evidence, /凭证不足未查询该环境.*包绑定、可用余额及待结仍未核对.*小时汇总不足以定位实际 5 分钟段，10 段硬停继续按原逐段证据核验/);
  assert.match(evidence, /资源点视图.*数据库.*统计截止与时区/);
  assert.match(evidence, /保留.*pkg-vdoufyqt.*绑定和后台查询证据.*postgres-72kxqvre.*小时核秒、查询时点与统计截止/);
  assert.match(evidence, /48 小时压力情景按 576 窗满活跃、24 CU、8208 点.*8323\.52 - 8208 - 193 = -77\.48/);
  assert.equal((remaining - 24 * 342 - maxPoints).toFixed(2), '-77.48');
  assert.match(evidence, /PostgreSQL 资源点视图.*2026-12-16 00:00:00.*2027-01-15 23:59:59.*PG 周期消耗约 4\.97 万点.*CU 约 4\.97 万点.*存储 3\.09 点.*按日绘柱，按小时刷新.*12\/26–27 可见黄色按量归类.*12\/27–29 可见资源包归类.*历史归类无法核定当前按量开关、现金支付和具体包 ID 的抵扣归属/);
  const latestPackage = evidence.match(/资源包最新截图.*pkg-vdoufyqt.*总量 (\d+) 点、已用 ([\d.]+) 点、账面剩余 ([\d.]+) 点.*账面余额少 ([\d.]+) 点.*共同结算截止.*待结仍待证/);
  assert.ok(latestPackage);
  const [latestTotal, latestUsed, latestRemaining, latestDifference] = latestPackage.slice(1).map(Number);
  assert.equal((latestTotal - latestUsed).toFixed(2), latestRemaining.toFixed(2));
  assert.equal((remaining - latestRemaining).toFixed(2), latestDifference.toFixed(2));
  const latestScenario = (latestRemaining - 24 * 342 - maxPoints).toFixed(2);
  assert.equal(latestScenario, '-4998.47');
  assert.ok(evidence.includes(`${latestRemaining} - 8208 - ${maxPoints} = ${latestScenario}`));
  assert.match(evidence, /前次回复仍因没有临时凭证而未查后台.*3402\.53 点沿用资源包截图的账面余额.*最新一天的数据时间作为截止口径.*未提供后台精确截止.*转按量以开关开启为条件.*历史按量关闭截图/);
  assert.match(evidence, /日汇总，无需重截。.*开跑前按同一北京时间截止点刷新.*已计未抵扣、尚未计量待结及实际可抵扣余额.*各项是否重叠/);
  assert.match(evidence, /8208 点仅为微型 PG 在该假设下的未计量 CPU 示例，全部待结上界仍待核实。.*已计量或已抵扣的重叠用量不得重复扣除/);
  assert.match(evidence, /计量和抵扣.*2026-12-29 12:00.*12 点这一小时未结算.*12:12.*已计未抵扣为 0 点.*12:00–12:12 尚未计量.*客服粗估约 43 点.*尚未反映在所报余额中.*试跑时硬上界仍待证/);
  const backendSnapshot = evidence.match(/资源包和套餐.*12:12 后台余额 ([\d.]+) 点.*pkg-vdoufyqt.*唯一资源包.*o2o-f09-pg-test-d2fdhy2c3aaa4c3a.*总额 (\d+) 点、已扣 ([\d.]+) 点.*2027-12-27 23:59:59.*比后台多 ([\d.]+) 点.*约 2 小时滞后.*40000 点已用尽.*12\/28 起套餐点不参与抵扣/);
  assert.ok(backendSnapshot);
  const [backendBalance, backendTotal, backendUsed, snapshotDifference] = backendSnapshot.slice(1).map(Number);
  assert.equal((backendTotal - backendUsed).toFixed(2), backendBalance.toFixed(2));
  assert.equal((latestRemaining - backendBalance).toFixed(2), snapshotDifference.toFixed(2));
  assert.equal((backendBalance - 43 - maxPoints).toFixed(2), '2824.21');
  assert.match(evidence, /3060\.21 - 43 = 3017\.21.*3017\.21 - 193 = 2824\.21.*历史时点的条件预算.*8208 点压力示例不再叠加到已核对时点的待结/);
  assert.match(evidence, /3275\.15 点.*额度耗尽到资源包生效.*无实际现金支付.*未追扣资源包.*不计入最新扣除或试跑增量/);
  assert.match(evidence, /HourlyCU.*无法定位实际 5 分钟段.*12\/17–25 每天 43200 核秒.*171 点\/小时或 4090–4104 点\/天.*来源及未来是否持续仍待证/);
  assert.match(evidence, /10 段方案和逐段证据.*10 段框内是否覆盖背景活动并对重叠段去重.*10 段门槛继续适用/);
  assert.match(evidence, /隔离试跑继续阻塞。FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12\/31 检查点不变/);
});

test('FR00-107 links the device and isolated PG gates to the FR00-99 single-trade model', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const filename = 'fr00-107-repair-device-checkpoint.md';
  const doc = readDoc(filename);
  const { model } = require('../tools/fr00-99-repair-budget.cjs');
  const budget = model(true);
  const rows = [...doc.matchAll(/^\| [^|]+ \| (\d+) (写|读) \| /gm)];
  const writes = rows.filter(([, , kind]) => kind === '写').reduce((count, [, n]) => count + Number(n), 0);
  const reads = rows.filter(([, , kind]) => kind === '读').reduce((count, [, n]) => count + Number(n), 0);
  const { limits } = require('../tools/fr00-98-repair-pg-budget.cjs');
  assert.deepEqual([writes, reads], [4, 6]);
  assert.equal(writes + reads, budget.entries);
  assert.equal(writes * limits.mutationSdk + reads * limits.readSdk, budget.sdk);
  const count = doc.match(/最多 (\d+) 次入口.*合计 (\d+) 次。.*合计 (\d+) 次。/);
  assert.deepEqual(count?.slice(1).map(Number), [budget.entries, budget.sdk, budget.api]);
  const cost = doc.match(/向上取整 (\d+) 点[\s\S]*?实际费用上限未证，点数额度待批，新增现金批准额 ¥(\d+)/);
  assert.deepEqual(cost?.slice(1).map(Number), [budget.estimate, budget.approvedCashYuan]);
  assert.match(doc, /各项均待现场验收[\s\S]*发布 → 申请 → 选择 → 查回[\s\S]*设备操作与证据/);
  assert.match(doc, /8668\.82 点.*12:48.*14\.25 点\/五分钟.*171 点\/小时.*4104 点\/天[\s\S]*账单差额不能单独归因于定时器/);
  for (const name of ['fr00-49-repair-checkpoint.md', 'fr00-dispatch-handoff.md', 'first-release-plan-20261123.md']) {
    assert.ok(readDoc(name).includes(`[FR00-107](${filename})`), name);
  }
  assert.match(doc, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 来源探针挂起/);
});

test('FR00-107 records four phone preview outcomes without granting business acceptance', () => {
  const readDoc = name => fs.readFileSync(path.join(root, 'docs', name), 'utf8');
  const publication = readDoc('fr00-repair-publication-local.md');
  const preview = publication.split('## 真机页面预览验收')[1]?.split('\n## ')[0];
  assert.ok(preview);
  assert.equal((preview.match(/\| 通过 \|/g) ?? []).length, 4);
  assert.match(preview, /发布服务保持禁用/);
  assert.match(preview, /回到原首页，重新进入维修页表单为空/);
  assert.match(publication, /FR00-117 第 03 项保持停发.*B-1、A3-03 继续 HOLD，FR01 暂不放行/);
  assert.match(readDoc('fr00-107-repair-device-checkpoint.md'), /维修发布预览四项通过[\s\S]*真实发布至查回.*PG 事务和终态继续待证/);
  assert.match(readDoc('fr00-dispatch-handoff.md'), /本地微信入口.*已接通发布、申请、计佣确认、选人、订单及原键查回.*保留真实业务验收/);
});

test('FR00-98 separates proposed request ceilings, estimated billing and approved spending', () => {
  const { phases, limits, calculate } = require('../tools/fr00-98-repair-pg-budget.cjs');
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-98-repair-pg-acceptance.md'), 'utf8');
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-98[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /FR00-98\]\(fr00-98-repair-pg-acceptance\.md\).*真实 PG 并发、持久化分页和原键查回待验.*隔离验收须另审.*FR01 未放行.*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const rows = [...detail.matchAll(/^\| ([^|]+) \| (\d+) \| (\d+) \| /gm)]
    .map(([, name, mutation, read]) => ({ name, mutation: Number(mutation), read: Number(read) }));
  const totals = calculate();
  assert.deepEqual(rows, [...phases, { name: '合计', mutation: totals.mutation, read: totals.read }]);
  assert.deepEqual([totals.entries, totals.sdk, totals.api, totals.buckets], [48, 4352, 4400, 7]);
  assert.deepEqual([limits.mutationSdk, limits.readSdk], [128, 16]);
  assert.deepEqual([totals.points.postgres, totals.estimate, limits.reservePoints, limits.approvedCashYuan], [99.75, 165, 200, 0]);
  assert.match(detail, /完全空闲段 CPU 为 0.*171 点\/小时.*4104 点\/天/);
  assert.match(detail, /未知时冻结写入.*禁止自动重试或清理/);
  assert.match(detail, /无法确定清理上界及预留时禁止启动/);
});

test('FR00-97 records local scan recovery, injected evidence and release gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-97[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /FR00-97\]\(fr00-97-repair-supplement-scan\.md\).*用户确认.*job\.scanDue.*每轮 3 页和 60 笔.*单笔与批量缺证延后.*原键只读查回.*一条主计佣.*合成夹具注入.*真实 PG 并发.*待验.*FR01 未放行.*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-97-repair-supplement-scan.md'), 'utf8');
  assert.match(detail, /默认 20 笔，上限 50 笔.*首次派发 60 笔.*页内串行.*第 1、5、15 分钟.*只读复核/);
  assert.match(detail, /第 60 笔.*原轮停止.*恢复页首次派发为零.*第 61 笔.*跨轮不重派/);
  assert.match(detail, /夹具注入时钟、接收水位、交易顺序及提交冲突.*真实进程重启.*待验/);
});

test('FR00-96 records the batch experiment, unresolved ordering and release gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-96[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /FR00-96\]\(fr00-96-repair-supplement-batch\.md\).*同截止分页.*页中断恢复.*首次受理尚未提交.*待确认.*正式批量入口.*FR01 未放行.*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-96-repair-supplement-batch.md'), 'utf8');
  assert.match(detail, /固定可信发现时间.*每笔仍按可信当前处理时间/);
  assert.match(detail, /无法证明已覆盖该截止之前的受理，先延后/);
});

test('FR00-95 records the integrated deadline rules and keeps the release gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-95[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /FR00-95\]\(fr00-95-repair-supplement-candidate\.md\).*72 小时.*24 小时.*第 71 小时.*第 95 小时.*同笔持久化.*扫描等待.*唯一主计佣.*原键只读查回.*正式持久化、真实 PG 并发及真机待验.*FR01 未放行.*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const evidence = fs.readFileSync(path.join(root, 'docs/fr00-95-repair-supplement-candidate.md'), 'utf8');
  assert.match(evidence, /两个独立绑定同时扫描.*另一笔返回未知.*再次扫描无写入，返回同一主记录/);
});

test('FR00-94 records the synthetic deadline experiment and pending decisions', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-94[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /72 小时.*24 小时.*第 71 小时.*第 95 小时.*当时待用户确认.*6 组竞争.*原键只读查回.*候选接入.*PG 并发及真机是试验结束时的待验项.*FR00-94\]\(fr00-94-supplement\.md\).*后续确认及候选验收见 FR00-95.*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-94-supplement.md'), 'utf8');
  assert.match(detail, /第 72 小时 \+ 1 毫秒.*待定期间单独阻断主记录/);
  assert.match(detail, /第 95 小时 \+ 1 毫秒.*原价和历史.*51 分/);
  assert.match(detail, /晚提交的事务返回结果未知，原键查无成功回执/);
  assert.match(detail, /synthetic\.scan.*job\.scanDue.*job\.formCommission.*FR00\/SP08 未通过，FR01 未放行/);
});

test('FR00-93 records stage creation and the remaining release gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-93[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /同名独立编号.*保留编号与历史.*原键只读查回.*首次补费窗口.*PG 并发及真机待验.*FR00-93\]\(fr00-93-new-stages\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-93-new-stages.md'), 'utf8');
  assert.match(detail, /3 个阶段、5 个历史版本.*12 次阶段.*12 次费用/);
  assert.match(detail, /FR00\/SP08 未通过，FR01 未放行/);
});

test('FR00-92 records confirmed candidate decisions and remaining acceptance gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-92[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /用户已确认.*候选网关通过 64 组竞争测试及 4 组内容先发测试.*首提创建决定事实.*绑定转换.*撤回或决定关闭/);
  assert.match(section, /同意替换旧版并撤旧授权.*双方换票.*拒绝或撤回仅撤本版授权.*原生效版原票保留/);
  assert.match(section, /跨阶段累计.*原键只读查回.*通知去重通过.*PG 并发及真机待验.*FR00-92\]\(fr00-92-ordinary-decision\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-92-ordinary-decision.md'), 'utf8');
  assert.match(detail, /independent-ordinary.*linked-content/);
  assert.match(detail, /FR00\/SP08 未通过，FR01 未放行/);
});

test('FR00-91 keeps the historical synthetic decision experiment', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-91[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /64 组夹具试验.*新旧版凭据四种组合.*首提创建决定事实.*绑定转换.*撤回或决定关闭/);
  assert.match(section, /同意替换旧版并撤旧授权.*原票失效.*双方换票.*拒绝只撤本版.*旧生效版原票仍可读/);
  assert.match(section, /映射待用户确认，候选接入待验.*FR00-91\]\(fr00-91-ordinary-decision\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-91-ordinary-decision.md'), 'utf8');
  assert.match(detail, /FEE_FACTS_UNCONFIRMED/);
  assert.match(detail, /新旧版均有凭据[\s\S]*仅旧版有凭据[\s\S]*仅新版有凭据[\s\S]*新旧版均无凭据/);
});

test('FR00-90 records candidate authorization, withdrawal, binding and remaining acceptance gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-90[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /4 组通过.*首提同步双向授权.*各自签票.*历史按当前权限裁剪.*只撤本版授权.*重提须新文件.*绑定复用原授权.*双方换票.*两项同笔撤回/);
  assert.match(section, /整笔回滚、原键查回、重放和对方通知通过.*独立决定事实.*待验.*正式存储、安全检测、PG 并发和真机待验/);
  assert.match(section, /FR00-90\]\(fr00-90-standalone-proof\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
});

test('FR00-89 distinguishes standalone proof experiments from candidate behavior', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-89[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /4 组夹具试验.*提交即双向授权.*绑定复用授权并换票.*待确认.*候选仍拒绝独立读取、撤回.*决定事实.*待验/);
  assert.match(section, /FR00-89\]\(fr00-89-standalone-proof\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
});

test('FR00-88 records proof upload, binding and remaining acceptance gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-88[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /file\.prepare.*file\.complete.*4 组.*费用原子绑定、双向授权、短票读取和撤回/);
  assert.match(section, /正式存储、安全检测、PG 并发和真机待验.*FR00-88\]\(fr00-88-repair-proof-upload\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
});

test('FR00-87 records local proof access, withdrawal and remaining acceptance gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-87[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /file\.getAccess.*8 组联动撤回后旧票和新发放均拒绝.*生效版仍可重新签票并读取/);
  assert.match(section, /正式 PG、真实存储、传输和真机待验.*FR00-87\]\(fr00-87-repair-proof-access\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
});

test('FR00-86 records confirmed linked withdrawal through the candidate without releasing the gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-86[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /用户确认.*trade\.withdrawChange.*fee\.withdraw.*首项终版 3，第二项终版 2.*交易版本加一/);
  assert.match(section, /候选网关和投递作业通过 8 组撤回、12 组交错提交.*正式映射、真实 PG 并发和真机路径待验/);
  assert.match(section, /FR00-86\]\(fr00-86-repair-linked-withdrawal\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-86-repair-linked-withdrawal.md'), 'utf8');
  assert.match(detail, /完整授权清单.*清单缺失、缺行、范围错误或归属异常整笔拒绝/);
  assert.match(detail, /8 组通过[\s\S]*12 组通过[\s\S]*双方历史撤回后隐藏凭据[\s\S]*提交响应丢失后只读查回[\s\S]*逆序投递/);
});

const root = path.resolve(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const plan = readJson('docs/first-release-plan-20261123.json');
const original = readJson(plan.originalPlan);

test('FR00-57 records the local repair version evidence and remaining gates', () => {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  assert.match(read('docs/first-release-plan-20261123.md'), /FR00-57[\s\S]*?fr00-57-repair-version-candidate\.md/);
  const evidence = read('docs/fr00-57-repair-version-candidate.md');
  for (const term of ['HOLD', '12/31', '真实 PG', '原键', '逻辑请求', '未验证']) assert.ok(evidence.includes(term), term);
});

test('first release references existing cards in an executable dependency order', () => {
  const originalIds = new Set(original.tasks.map((task) => task.id));
  const visited = new Set();
  for (const task of plan.tasks) {
    assert.ok(!visited.has(task.id), `duplicate task ${task.id}`);
    assert.equal(task.status, 'planned');
    assert.ok(task.sourceCards.length > 0);
    for (const source of task.sourceCards) assert.ok(originalIds.has(source), source);
    for (const dependency of task.dependsOn) assert.ok(visited.has(dependency), dependency);
    visited.add(task.id);
  }
  assert.equal(visited.size, 8);
  assert.ok(fs.existsSync(path.join(root, plan.qualityContract)));
});

test('paid resident commission retains payment and correction before integration', () => {
  assert.equal(plan.residentCommission, 'time-limited-launch-trial');
  const foundation = plan.tasks.find((task) => task.id === 'FR01');
  const billing = plan.tasks.find((task) => task.id === 'FR04');
  const integration = plan.tasks.find((task) => task.id === 'FR06');
  assert.ok(foundation.sourceCards.includes('SP13'));
  assert.deepEqual(billing.sourceCards, ['SP29', 'SP30']);
  assert.ok(integration.dependsOn.includes(billing.id));
  assert.ok(integration.dependsOn.includes('FR05'));
});

test('the launch commission trial starts with live trading and billing and requires a manual transition', () => {
  assert.deepEqual(plan.commissionTrial, {
    policyVersion: '2026-12-11',
    businesses: ['repair', 'errand'],
    durationDays: 30,
    startRequires: ['public-trading-open', 'commission-billing-ready'],
    review: 'manual-before-end',
    extension: 'manual-approval-and-notice',
    successor: 'separate-approval-and-notice',
  });
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.match(document, /首批正式开放交易且佣金账单可用后才起算/);
  assert.match(document, /到期前人工复核，正式费率另行确认/);
  assert.match(document, /到期前明确决定是否延长并公示新截止日/);
});

test('FR00-29 approval sheet separates evidence, proposed resources, budget and cloud authorization', () => {
  const sheet = fs.readFileSync(path.join(root, 'docs/fr00-29-repair-isolation-approval.md'), 'utf8');
  assert.match(sheet, /2026-12-31.*不是上线日期/);
  assert.match(sheet, /sp08_fr00_26_demand_private_candidate/);
  assert.match(sheet, /e4f8d255-4b5c-4544-bde5-861015b5ddf2/);
  assert.match(sheet, /100 次业务\/探针入口调用/);
  assert.match(sheet, /A3-03 HOLD 与产品发布批准分开/);
  assert.match(sheet, /需另行批准部署上述最小入口/);
  assert.match(sheet, /fr00Tx02Write29/);
  assert.match(sheet, /ADMINONLY/);
  assert.match(sheet, /160\.65 点/);
  assert.match(sheet, /任何终态未知立即冻结流量/);
  assert.match(sheet, /CSR\/JWKS 到确切 run/);
});

test('confirmed phased scope keeps full product acceptance open and documents navigation', () => {
  assert.deepEqual(plan.includedBusinesses, ['repair', 'errand']);
  assert.equal(plan.merchantMode, 'free-trial-basic-display');
  assert.equal(plan.productAcceptancePassed, false);
  assert.equal(plan.targetIsCommitment, false);
  assert.equal(plan.executionModel, 'gpt-6-luna');
  for (const item of ['secondhand', 'other-services', 'ai', 'coupons', 'merchant-paid-membership', 'banner-production', 'advertising', 'advanced-analytics']) {
    assert.ok(plan.deferred.includes(item), item);
  }
  const navigation = fs.readFileSync(path.join(root, 'docs/v1-executable-development-plan-20261027.md'), 'utf8');
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.ok(navigation.includes('first-release-plan-20261123.md'));
  for (const task of plan.tasks) assert.ok(document.includes(task.id), task.id);
  assert.ok(document.includes('A3-03保持HOLD'));
  assert.ok(document.includes('连续14天稳定观察'));
});

test('FR05 records a per-shop public-display trial without expiring free basic display', () => {
  assert.deepEqual(plan.merchantTrial, {
    scope: 'per-merchant-profile',
    durationDays: 30,
    start: 'first-approved-homepage-publication-visible-to-ordinary-visitors',
    resetOnEditOrReapproval: false,
    afterExpiry: 'keep-authorized-compliant-basic-display-in-original-placements',
    retainedDisplay: ['homepage', 'approved-profile', 'approved-public-images-and-text', 'service-area', 'authorized-contact-details'],
    requiresPaidPlanForBasicDisplay: false,
    createsPaymentOrPaidTerm: false,
    autoRenews: false,
  });
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.match(document, /D01\/D02 已确认/);
  assert.match(document, /经营版未开放及商家未购买两种情形/);
  assert.match(document, /到期继续免费展示基础主页、已审核资料、原位置获准公开且仍合规的图文、服务区域及仍授权公开的联系方式/);
  assert.ok(plan.deferred.includes('advertising'));
});

test('FR00 maps first-release contracts to code, remaining evidence, and a gated next unit', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  for (const contract of ['BA01/03/04/11/15', 'E02/BA03', 'E03/BA10/BA11/BA13', 'BA09/TX11', 'BA05/13', 'E04/BA08/TX06/07', 'BA07/TX05', 'QG01/E03']) {
    assert.ok(document.includes(contract), `missing FR00 contract mapping ${contract}`);
  }
  for (const evidence of ['44751703864', '44740089494', '44740422789', '45001327119', '同一作业、一次性绑定']) {
    assert.ok(document.includes(evidence), `missing TLS evidence boundary ${evidence}`);
  }
  assert.ok(document.includes('A3-03 HOLD'));
  assert.match(document, /#### FR00-02 维修需求发布契约增量/);
  assert.match(document, /本地 shared 契约 `repair\.publish`/);
  assert.match(document, /本增量没有接云或证明物理原子性/);
  assert.match(document, /#### FR00-03 跑腿需求发布契约增量/);
  assert.match(document, /本地 shared 契约 `errand\.publish`/);
  assert.match(document, /不代表SP08产品验收或FR01放行/);
  assert.ok(document.includes('维修5%不封顶、跑腿3%不封顶'));
  assert.ok(document.includes('D03–D08候选不作全局前置'));
});

test('first-release recovery maps the four qualified request operations without claiming live acceptance', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### TX01 / BI01 维修与跑腿原请求结果查询')[1]
    ?.split('## 倒排目标与外部条件')[0];
  assert.ok(section);
  const operationRows = [...section.matchAll(/^\| `((?:repair|errand)\.(?:publish|apply))` \|/gm)];
  assert.deepEqual(operationRows.map((row) => row[1]).sort(), [
    'errand.apply', 'errand.publish', 'repair.apply', 'repair.publish',
  ]);
  assert.match(section, /查无记录仍为未知，不自动重发/);
  assert.match(section, /真实查询入口、持久结果与业务写入的原子性及目标环境故障恢复都待验收/);
});

test('SP09 reuses recorded SP01 client identity evidence while retaining the live acceptance gap', () => {
  const evidence = original.tasks.find((task) => task.id === 'SP01')
    .executionProgress.latest20261029ClientIdentityAndStorageEvidence;
  assert.equal(evidence.date, '2026-10-29');
  assert.equal(evidence.identityProbe.accountAResolution.identityCallSucceeded, true);
  assert.equal(evidence.identityProbe.accountAResolution.appIdMatched, true);
  assert.equal(evidence.accountB.identityDifferent, true);

  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.match(document, /可复用的真机身份通路证据[\s\S]*sp01-cloud-probe-runbook-20261028\.md/);
  assert.match(document, /SP01 的查验结果仅作为历史通路证据，当前未复测，SP09 云端事务验收仍待定/);
  assert.match(document, /管理端 API、定时触发器和数据库触发器不经过这套权限控制/);
  assert.match(document, /非 PG 环境原生 wx\.cloud\.callFunction 不经过 OPA/);
  assert.match(document, /`sp09_pg_609431ec136144e4a60df32cf4d6f808`[^\n]*`zero-updates`，回滚确认，事务外未读到旧业务见证，结论为 `inconclusive`[^\n]*重绑和业务先提交未执行/);
  assert.match(document, /2026-12-10[^\n]*`_run` 与 `_revoke_control` 两条记录[^\n]*`revision: 2`、`marker: "revoke"`，无 `_witness`[^\n]*`inconclusive`/);
  assert.match(document, /用户随后确认已在 `o2o-f09-pg-test` 删除临时函数 `sp09PgControlConflictProbe` 和测试集合 `sp09_pg_control_conflict_probe`，集合内两条合成记录一并清除/);
  assert.equal(plan.productAcceptancePassed, false);
});

test('F04 attachment acceptance verifies revocation of both new reads and prior links', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### F04 / SP10 私密附件读取与撤权验收')[1]
    ?.split('## 倒排目标与外部条件')[0];
  assert.ok(section);
  assert.match(section, /用户已确认 F04 首发暂缓附件上传和下载[^\n]*`errand-attachments-disabled`[^\n]*F04 争议可仅填写说明提交/);
  assert.match(section, /本地浏览器以 HTML 控件替代微信原生组件[^\n]*320px、375px 核对页未观察到横向溢出/);
  assert.match(section, /模拟器已验证[^\n]*原生任务类型和日期及时间选择器回填[^\n]*社区缺失提示/);
  assert.match(section, /OPPO 真机扫码预览版[^\n]*软键盘未遮挡送达地址输入框[^\n]*能进入核对页[^\n]*详细地址仅显示在私密区[^\n]*实际云端发布结果仍待验收/);
  assert.match(section, /OPPO 真机调用[^\n]*`stage: verify-rollback`[^\n]*事务外查询没有确认记录消失[^\n]*文档列表为 0 条[^\n]*完整发布与提交仍待验收/);
  assert.match(section, /用户确认在 `o2o-f09-pg-test` 删除了临时云函数 `f04PgPreflight20261206` 和空集合 `f04_pg_preflight_20261206`/);
  assert.match(section, /任务结束且没有未结争议时立即撤销双方附件访问/);
  assert.match(section, /此前取得的链接在撤权后无法继续获取内容/);
  assert.match(section, /附件属于本任务及当前授权轮次/);
  assert.match(section, /未调用文件 API 或调整存储权限/);
});

test('F04 records the live synthetic publication and preserves product acceptance gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const evidence = document.split('\n').find((line) => line.startsWith('2026-12-07，OPPO 真机'));
  assert.ok(evidence);
  assert.match(evidence, /`o2o-f09-pg-test`[^\n]*`f04-request-d242e790`[^\n]*`succeeded`/);
  assert.match(evidence, /`public`、`private`、`result`、`audit` 各 1 条，`control\.revision` 为数字 `1`/);
  assert.match(evidence, /公开记录无取送地址，两个地址字段均保存在私密记录/);
  assert.match(evidence, /正式小程序页面到云端、真实资格与目录、附件和生产验收仍待验证/);
  assert.match(document, /用户确认已在 `o2o-f09-pg-test` 删除临时函数 `f04pgPuglishd242e790` 和五个测试集合 `f04_d242e790_control`、`f04_d242e790_public`、`f04_d242e790_private`、`f04_d242e790_result`、`f04_d242e790_audit`/);
  assert.equal(plan.productAcceptancePassed, false);
});

test('FR00-06 separates F04 publication recovery layers from SP09 withdrawal evidence', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### FR00-06 发布结果恢复证据与下一验收缺口')[1]
    ?.split('#### F04 / SP10 私密附件读取与撤权验收')[0];
  assert.ok(section);
  for (const commit of ['8ac12192', '98e2c98e', 'a12a62b3', '9c2afb66', 'd3b39cfb', '8b4be72a']) assert.ok(section.includes(commit));
  assert.match(section, /模拟绑定变化/);
  assert.match(section, /资格存储故障/);
  assert.match(section, /不证明 F04 需求对象授权、维修路径、选人并发或未知交易提交恢复/);
  assert.match(section, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD/);
  assert.match(section, /原稳定请求键查询/);
});

test('FR00-07 defines selection acceptance and preserves the formal evidence gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### FR00-07 维修／跑腿选人确认验收方案')[1]?.split('#### FR00-08')[0];
  assert.ok(section);
  assert.match(section, /非发布者、跨需求申请、失效申请及换绑后的旧结果查询均被拒绝/);
  assert.match(section, /两个请求从同一需求版本[^\n]+只有一笔成交[^\n]+通知意图只有一条/);
  assert.match(section, /原键走只读查询[^\n]+同键同载荷返回原结果，同键异载荷拒绝[^\n]+不自动重发/);
  assert.match(section, /尚缺正式选人处理器、物理唯一约束及可查询终态接线/);
  assert.match(section, /云端写入及 A3-03 解除 HOLD 需用户确认，FR01 未放行/);
});

test('FR00-08 keeps selection persistence and recovery open after the local wiring checks', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### FR00-08 选人执行接入核对')[1]?.split('#### FR00-09')[0];
  assert.ok(section);
  assert.match(section, /需求和当前服务轮次保证唯一承接/);
  assert.match(section, /有权账号、操作、原需求和原键读取正式终态/);
  assert.match(section, /FR00\/SP08 未通过，FR01 未放行，A3-03 保持 HOLD/);
});

test('FR00-09 keeps the unique round and the original result lookup independent', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### FR00-09 选人入口、唯一成交和原键恢复接入方案')[1]?.split('#### FR00-10')[0];
  assert.ok(section);
  assert.match(section, /需求编号和服务轮次建立联合唯一约束/);
  assert.match(section, /当前有权账号、原需求、`request.select` 与原键定位回执/);
  assert.match(section, /查回时不从需求当前轮次推导键/);
  assert.match(section, /A3-03 保持 HOLD，FR01 未放行，云端写入和解除 HOLD 需用户确认/);
});

test('F04 transport candidates preserve the client compatibility and live trust gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### F04 私密附件的小程序传输候选')[1]
    ?.split('## 倒排目标与外部条件')[0];
  assert.ok(section);
  assert.match(section, /callHTTPFunction[\s\S]*最低小程序基础库为 3\.15\.1/);
  assert.match(section, /2\.20\.1，该值不代表正式 Taro 小程序或目标真机/);
  assert.match(section, /不能用原始文件大小充当编码后包大小/);
  assert.match(section, /当前未选定正式路由/);
  assert.match(section, /模拟的 wx 对象验证它直接透传 wx\.cloud/);
  assert.match(section, /隔离设备探针的真机调试中，OPPO PLJ110 的微信基础库为 3\.18\.1，用户确认 callHTTPFunction 存在性检查返回 true/);
  assert.match(section, /真实调用中的可信身份、存储权限、二进制和缓存头仍待验证/);
});

test('F04 phone verification gates the same-address download and revocation check', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.split('#### F04 真机传输验证顺序')[1]
    ?.split('## 倒排目标与外部条件')[0];
  assert.ok(section);
  assert.match(section, /首选既有 cloud1 微信体验版[\s\S]*表单可见性尚未证明当前套餐可实际部署或运行 HTTP 云函数/);
  assert.match(section, /sp10F04HttpIdentityProbe，仅验证平台身份/);
  assert.match(section, /三次均返回 200 和 observed: true，A 两次摘要一致且与 B 不同/);
  assert.match(section, /可信身份边界、缺失身份拒绝以及私密存储和附件传输仍待云端验证/);
  assert.match(section, /已删除 sp10F04HttpIdentityProbe，刷新 cloud1 函数列表确认仅显示既有 sp01IdentityProbe/);
  assert.match(section, /自定义 OPA 列表为空；现行函数级通配规则要求客户端已认证且为非匿名登录/);
  assert.match(section, /基线返回 200，仅对临时函数增加具名调用拒绝后返回 403，移除该具名规则后恢复 200/);
  assert.match(section, /回查确认临时规则已移除；随后删除本轮临时函数，刷新列表仅显示既有 sp01IdentityProbe/);
  assert.match(section, /未添加微信身份字段的请求，探针返回 404 空体/);
  assert.match(section, /流式回调检查返回 200，但未取得字节或缓存头/);
  assert.match(section, /非流式 responseType: arraybuffer 后返回 200，ArrayBuffer 的六个字节逐个一致，并收到 Cache-Control: no-store, private/);
  assert.match(section, /存储桶选择「仅创建者及管理员可读写」[\s\S]*两个普通小程序账号均无法直接下载或获取可用链接/);
  assert.match(section, /账号 A 直接下载返回 200，并取得临时链接[\s\S]*用户随后确认账号 A 是该小程序管理员[\s\S]*普通账号隔离仍未验收/);
  assert.match(section, /平台记录的对象归属和账号 A 在存储校验中的具体角色仍未直接核实[\s\S]*刷新后存储列表为空/);
  assert.match(section, /华为账号同时拥有运营者、开发者及基础数据分析者权限[\s\S]*只有体验权限且没有云开发管理或存储管理权限/);
  assert.match(section, /OPPO 管理员与华为仅体验成员各自报告 `downloaded: true`、`downloadCode: 200`、`linkIssued: true`、`linkCode: 0`。F04 私密存储隔离未通过，业务附件上传继续关闭/);
  assert.match(section, /用户确认已删除 `cloud1` 根目录的 `sp10-f04-synthetic-3c590c740a5a4a24b13906aec67356f2\.bin`，并恢复华为原有的运营者、开发者、数据分析者（基础分析）权限/);
  assert.match(section, /用户随后确认已移除本轮新增的体验成员身份，原有三个项目角色保留/);
  assert.match(section, /「仅管理员可读写」对照通过[\s\S]*`bytes: 6`、`matches: true`[\s\S]*`downloadCode: -403003`、`linkIssued: false`、`linkCode: 1`[\s\S]*业务附件上传继续关闭/);
  assert.match(section, /用户确认本轮收尾完成。已删除合成对象与临时函数 `sp10F04StorageServerProbe`，桶权限恢复为「仅创建者及管理员可读写」，华为恢复原有三个项目角色并清理临时体验成员身份/);
  assert.match(section, /普通事件云函数身份检查通过。控制台用同一随机值调用返回 `IDENTITY_CONTEXT_MISSING`。真机按 OPPO、华为、OPPO 顺序调用，三次均返回 `ok: true`，两次 OPPO 摘要一致且与华为不同/);
  assert.match(section, /修正版已通过 OPPO 真机合成撤权对照[\s\S]*`ungranted` 返回业务码 404、`storageReads: 0`[\s\S]*`granted` 返回业务码 200、`storageReads: 1`[\s\S]*`revoked` 再次返回业务码 404、`storageReads: 0`/);
  assert.match(section, /OPPO 处于授权状态时，华为请求同一附件返回业务码 404、`storageReads: 0`、无字节。跨账号对照完成后再次核实测试记录为 `revoked`/);
  assert.match(section, /撤权实验收尾已回查[\s\S]*临时集合 `sp10_f04_revocation_probe` 和临时函数 `sp10F04EventRevocationProbe`、`sp10F04EventIdentityProbe`[\s\S]*「仅创建者及管理员可读写」，控制台回查实际选项已生效且根目录为空/);
  assert.match(section, /在途读取本地验证已补齐[\s\S]*首块进入读取流，暂停余下字节[\s\S]*业务码 404 且存储流未再次打开[\s\S]*业务码 404，响应无文件字节[\s\S]*最终复查结束后至响应交付的竞态/);
  assert.match(section, /最后一次授权读的快照与响应交付之间的缺口已在本地复现[\s\S]*新请求返回业务码 404 且不再次读取存储，原请求收到旧快照后仍返回 200 和字节[\s\S]*业务附件上传继续关闭/);
  assert.match(section, /撤权前已发出的字节可以在撤权后到达手机。撤权生效时仍未发出的附件字节必须拦下/);
  assert.match(section, /撤权先于首字节发送时，客户端收到零附件字节。撤权发生在部分字节发出之后时，剩余未发出的附件字节被拦下。撤权发生在全部字节已发出之后时，允许客户端随后完整收到/);
  assert.match(section, /客户端在收到首条后放行第二条[\s\S]*结果仅适用于该调用方式和帧格式/);
  assert.match(section, /未找到网关出站观测或撤回待发缓冲的接口[\s\S]*SSE 对照适合验证分帧接收，不能单独满足撤权验收/);
  assert.match(section, /腾讯云工程师于 2026-12-04 13:22（北京时间）在工单 `202612040627` 确认[^\n]*各版本和套餐均受此限制[^\n]*无法满足已确认的 F04 撤权要求，业务附件上传继续关闭/);
  assert.match(section, /错误 If-Match 后曾返回 206[\s\S]*HTTP 云函数的实际读取身份及限制仍待验证/);
  assert.match(section, /确认隔离环境 ID[\s\S]*身份缺失时拒绝，再接入私密附件读取/);
  assert.match(section, /获得授权前[\s\S]*404[\s\S]*获得授权后[\s\S]*200[\s\S]*逐字节相同/);
  assert.match(section, /同一账号和同一请求地址[\s\S]*404、空响应体且无存储读取/);
  assert.match(section, /核对清理结果/);
});

test('FR00-13 confirmed repository mapping preserves cloud-approval and conflict versus unknown-result gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  assert.equal(document.match(/^#### FR00-13\b/gm)?.length, 1);
  const section = document.match(/(#### FR00-13\b[\s\S]*?)(?=\n#### FR00-14\b)/)?.[1];
  assert.ok(section, 'FR00-13 must end before FR00-14');
  assert.match(section, /用户已确认仓库映射，隔离云写和解除 HOLD 待单独批准/);
  assert.match(section, /用户已确认仓库映射/);
  assert.match(section, /隔离云写及解除 HOLD 仍须单独批准/);
  assert.match(section, /`\(objectId ASC, round ASC\)`/);
  assert.match(document, /`requestId`、`digest`、`round`、`transactionId`/);
  assert.match(section, /明确唯一冲突或条件未命中且事务明确回滚后，先按原键只读查回/);
  assert.match(section, /不得自动重试或覆盖/);
  assert.match(section, /当前不创建集合\/索引、不写云/);
});

test('FR00-18 isolation acceptance card retains explicit approval, data isolation, and cleanup gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.match(/(#### FR00-18[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section, 'FR00-18 approval card must be present');
  assert.match(section, /不是云写授权/);
  assert.match(section, /`o2o-f09-pg-test` 仅为候选/);
  assert.match(section, /不得触碰正式数据/);
  assert.match(section, /不同 `_id` 绕过单文档冲突不能绕过/);
  assert.match(section, /同一有权发布者从两次请求分别选择两条不同合成申请/);
  assert.match(section, /两个申请方本人作为越权调用者/);
  assert.match(section, /具名 `sp08SelectionAcceptanceProbe`/);
  assert.match(section, /TX02 `physicalMappingStatus`/);
  assert.match(section, /未知提交状态不得自动重试或覆盖/);
  assert.match(section, /不批量删除/);
  assert.match(section, /正式需求、申请、授权、通知的集合\/字段\/索引映射/);
  assert.match(section, /不解除 A3-03 HOLD、不放行 FR01/);
});

test('FR00-19 records isolated environment snapshot limits and keeps cloud writes gated', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.match(/(#### FR00-19[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section, 'FR00-19 read-only preflight record must be present');
  assert.match(section, /o2o-f09-pg-test-d2fdhy2c3aaa4c3a/);
  assert.match(section, /2027-01-15 23:59:59/);
  assert.match(section, /不是全局穷举查询/);
  assert.match(section, /cloud1-d2gjahlq39bf141c7/);
  assert.match(section, /尚未批准，不执行/);
  assert.match(section, /不批量删除/);
  assert.match(section, /保持 A3-03 HOLD/);
});

test('FR00-20 keeps the accepted local evidence distinct from the cloud approval and release gates', () => {
  const document = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = document.match(/(#### FR00-20[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section, 'FR00-20 local preparation must be recorded');
  assert.match(section, /进程内模型/);
  assert.match(section, /非预期错误不能称作逻辑冲突/);
  assert.match(section, /停止后续读回、重试和清理/);
  assert.match(section, /逐条核对归属、删除回执和最终消失/);
  assert.match(section, /未纳入交付/);
  assert.match(section, /费用与可用性尚未复核/);
  assert.match(section, /A3-03 保持 HOLD，FR01 未放行，TX02 正式验收未执行/);
});

test('FR00-71 distinguishes local repair routes from unverified PRD mappings and cloud authorization', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-71[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-71\]\(fr00-71-repair-gateway\.md\)/);
  assert.match(section, /PRD 完整映射待验证/);
  assert.match(section, /A3-03 保持 HOLD/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-71-repair-gateway.md'), 'utf8');
  assert.match(detail, /旧回执缺原请求号或轮次时返回 unknown/);
  assert.match(detail, /撤回正式查回额外读取申请和历史版本/);
  assert.match(detail, /真实网络请求、SDK 内部重试、费用、部署和清理上限未证/);
});

test('FR00-72 records public repair routes and the local trust and budget limits', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-72[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-72\]\(fr00-72-public-repair-gateway\.md\)/);
  assert.match(section, /A3-03 保持 HOLD/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-72-public-repair-gateway.md'), 'utf8');
  assert.match(detail, /缺标准可申请/);
  assert.match(detail, /同一|共用事务/);
  assert.match(detail, /真实网络子请求、重试、费用及清理上限尚未证明/);
});

test('FR00-73 records the private snapshot and pending source and authorization checks', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-73[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-73\]\(fr00-73-repair-private-address\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-73-repair-private-address.md'), 'utf8');
  assert.match(detail, /仅变更有效备注时回放原结果/);
  assert.match(detail, /仍缺 `tradeTerms.initialSourceId`/);
  assert.match(detail, /无独立履约地址授权/);
});

test('FR00-74 records scoped trade contact reads and the current authorization limits', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-74[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-74\]\(fr00-74-repair-trade-contact\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-74-repair-trade-contact.md'), 'utf8');
  assert.match(detail, /履约地址只授权已选接单方/);
  assert.match(detail, /费用异议不延长权限/);
  assert.match(detail, /没有地址必要性证据时拒绝地址读取/);
});

test('FR00-75 records lifecycle authority, account scope and external proof limits', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-75[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-75\]\(fr00-75-repair-lifecycle\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-75-repair-lifecycle.md'), 'utf8');
  assert.match(detail, /严格超过有效截止/);
  assert.match(detail, /完整交易范围和所有当前有效的被查看方授权 ID/);
  assert.match(detail, /不能随数据库事务回滚/);
});

test('FR00-76 records the pending-fee evidence and state mapping boundary', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-76[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-76\]\(fr00-76-repair-cancellation-fee\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-76-repair-cancellation-fee.md'), 'utf8');
  assert.match(detail, /正式关闭映射.*待验/);
  assert.match(detail, /正常到期保留待处理费用/);
});

test('FR00-77 records fee-state options and the candidate verification boundary', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-77[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-77\]\(fr00-77-cancelled-fee-state-review\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-77-cancelled-fee-state-review.md'), 'utf8');
  assert.match(detail, /正式状态映射和历史展示待确认/);
  assert.match(detail, /实际候选尚无 `fee.decide` 和 `fee.history` 实现/);
});

test('FR00-78 records the approved closure label and scoped fee routes', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-78[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-78\]\(fr00-78-repair-fee\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-78-repair-fee.md'), 'utf8');
  assert.match(detail, /因交易取消关闭/);
  assert.match(detail, /游标绑定账号和阶段/);
  assert.match(detail, /首次补费或事实不足的请求拒绝/);
});

test('FR00-79 records fee notice provenance and the local verification limits', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-79[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-79\]\(fr00-79-repair-fee-notices\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-79-repair-fee-notices.md'), 'utf8');
  assert.match(detail, /投递与收件箱均无需读取费用原始明细、凭据或凭据授权/);
  assert.match(detail, /第一条意图和原回执同时回滚/);
});

test('FR00-80 records linked confirmation and independent notification scope', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-80[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-80\]\(fr00-80-repair-linked-content-fee\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-80-repair-linked-content-fee.md'), 'utf8');
  assert.match(detail, /拒绝时两项均拒绝/);
  assert.match(detail, /沿用单组费用结果通知/);
});

test('FR00-81 identifies the existing proposal source and linked scope', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-81[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-81\]\(fr00-81-repair-linked-proposal\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-81-repair-linked-proposal.md'), 'utf8');
  assert.match(detail, /首项由合成夹具提供/);
  assert.match(detail, /旧费用版本、缺少联动版本的单项确认/);
});

test('FR00-82 records independent proposal recovery and limits local evidence to synthetic transactions', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-82[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /FR00-82\]\(fr00-82-repair-first-proposal\.md\)/);
  assert.match(section, /正式映射、真实 PG 并发和真机路径待验/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-82-repair-first-proposal.md'), 'utf8');
  assert.match(detail, /决定前及拒绝后保留原条款、原费用指针和 50 分生效金额/);
  assert.match(detail, /首项在绑定和决定后均可恢复/);
  assert.match(detail, /真实 PG 并发和真机路径待验/);
});

test('FR00-83 records directional proposal notices and preserves the release gates', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-83[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /仅通知交易对方.*双方费用结果通知.*正式映射、真实 PG 并发和真机路径待验/);
  assert.match(section, /FR00-83\]\(fr00-83-repair-proposal-notices\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-83-repair-proposal-notices.md'), 'utf8');
  assert.match(detail, /首项和第二项的通知源版本均为 1.*不另发首项通知/);
  assert.match(detail, /原键只读查回.*同载荷重放不新增通知/);
});

test('FR00-84 records independent withdrawal and keeps linked closure and release gates pending', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-84[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.ok(section);
  assert.match(section, /清空待定指针.*保留原生效条款.*已绑定两项拒绝单边撤回.*联动关闭状态待核定/);
  assert.match(section, /正式映射、真实 PG 并发和真机路径待验.*FR00-84\]\(fr00-84-repair-proposal-withdrawal\.md\)/);
  assert.match(section, /OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-84-repair-proposal-withdrawal.md'), 'utf8');
  assert.match(detail, /费用撤回通知是本地沿用 N03 和 FR00-83 对方通知规则的选择/);
  assert.match(detail, /旧发起和撤回回执仍可恢复/);
});

test('FR00-85 records a test-only proposal pending confirmation', () => {
  const plan = fs.readFileSync(path.join(root, 'docs/first-release-plan-20261123.md'), 'utf8');
  const section = plan.match(/(#### FR00-85[^\n]*[\s\S]*?)(?=\n#### |$)/)?.[1];
  assert.match(section, /待用户确认.*仅测试夹具.*候选仍拒绝已绑定撤回.*正式映射、真实 PG 并发和真机路径待验/);
  assert.match(section, /FR00-85\]\(fr00-85-repair-linked-withdrawal\.md\).*OPPO B 挂起，A3-03 保持 HOLD，12\/31 检查点不变/);
  const detail = fs.readFileSync(path.join(root, 'docs/fr00-85-repair-linked-withdrawal.md'), 'utf8');
  assert.match(detail, /首项从绑定后的 2 升至 3，第二项从 1 升至 2/);
  assert.match(detail, /缺少完整清单、所列授权缺行、范围或归属异常时整笔拒绝/);
  assert.match(detail, /8 组通过[\s\S]*12 组通过[\s\S]*首项及绑定原始回执通过候选查回和重放/);
});
