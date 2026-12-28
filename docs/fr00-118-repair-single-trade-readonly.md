# FR00-118 单笔维修隔离 PG 只读补证

基线 `090d718`。目标为上海隔离环境 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`、AppID `wx2414399d423dfb65`。按 [FR00-117 审批单](fr00-117-repair-single-trade-approval.md) 第 01 项复核仓库、腾讯云公开文档和本地合成测试。本次没有可用的已登录腾讯云会话，也未收到新截图。现场配置、执行证据和账单尚未刷新。云函数、业务数据库和云 API 调用、写入、部署及清退均为 0。已批准试跑云操作 0 次，点数待批，新增现金批准额 ¥0。

## 证据矩阵

| 项目 | 已核实 | 管理面截图可核实 | 另批实测或平台明细 |
| --- | --- | --- | --- |
| 账号、环境、版本 | FR00-34 曾见目标环境登记并启用该小程序的登录方式。FR00-37 记载用户确认主账号关联。FR00-110 记录当时的微型 PG 和存量对象。 | 同一账号的脱敏标识、环境及 AppID、上海地域、PG 实例与规格、已经存在的目标函数物理名、版本、别名及运行角色。没有已确认的函数物理清单时只记当前列表，逐项不存在证据待填。 | 关联登录配置之后仍需逐请求对上真实 AppID、环境、入口、执行主体、实例、版本及请求 ID。当前无实际连接或候选部署证据。 [FR00-34](fr00-34-source-readiness-artifact.md) · [FR00-37](fr00-37-source-probe-approval-draft.md) · [FR00-110](fr00-110-repair-single-trade-preflight.md) |
| 逐行权限 | 候选有按键业务读轨迹、本笔更新白名单与五键新增约束。FR00-110 历史仅见 `anon`、`authenticated`、`service_role`，新建角色禁用。PG Document 以集合基础权限和 `_openid` 判定归属。SQL 路径另查实际凭证、角色、GRANT 和 RLS。微型规格不支持专用用户角色或直连。 | 对已确认的对象留存生效策略、主体、角色继承和绕过属性。CAM 可核对函数及资源层授权。若候选对象尚未创建，记录配置缺失即可。 | 以最终 A、B、R 主体和同一条真实 SDK 事务路径验证允许的读增改、错主体/错交易/错角色、禁止写删、R 零写、冷暖实例和撤权后的拒绝。应用轨迹和广域管理员凭证均不能证明存储层逐行授权。仅能使用高权限角色时停止审批。 [PG Document](https://docs.cloudbase.net/database/postgresql/pg-doc-usage#权限管理) · [PG 环境授权模型](https://docs.cloudbase.net/database/postgresql/authorization-model) · [角色与权限](https://docs.cloudbase.net/database/postgresql/roles) |
| 跨机预扣 | 同一受信文件系统的本地多进程竞争、原子预扣、持久账本、预扣不退与重启拒发已验。候选以本地目录和临时许可绑定 SDK 发送。 | 若已知实际控制存储，则核对 A/B/R 共同入口、共享资源 ID、持久性、条件更新与角色范围。候选控制资源及绑定尚无现场证据。 | 两个有独立实例标识的真实宿主争同一批次，只有一方取得许可。重启和失联恢复后核对原预扣、未结冻结、直调拒绝、SDK 次数和物理请求 ID。将所有鉴权、共享存储和证据访问的成本纳入上界。 [FR00-113](fr00-113-repair-single-trade-host-budget.md) · [FR00-114](fr00-114-repair-single-trade-anchor.md) |
| 独立摘要与费用证据 | 本地双读拒绝截断、回退、重放和失联。`capacityGuard` 在候选宿主进程中记住读取过的段和截止，费用证据由测试注入。 | 若已知锚点及计费证据存储，则分别核对资源 ID、权限隔离、服务主体、条件写和审计。需有证据表明同一主体无法覆盖账本和独立锚点。 | 两宿主恢复同一批次、实例、段原点、已占段和统计截止。旧摘要、过期证据、截断、回退及依赖失联均拒发。重绑定、重启和换机不得丢段。独立锚点及持久费用源的实际访问次数和成本待证。 [本地费用闸](../tools/fr00-117-repair-capacity.cjs) · [候选宿主](../tools/fr00-25-release/single-trade-host.ts) |
| 实际计费段及现金 | 官方微型 PG CPU 规则为每实例每五分钟占用 0.5 核，上海费率 342 点/核时，折合 14.25 点/段。历史页面显示累计、资源包耗用 1331.62 点和剩余 8668.38 点，未取得计量截止和逐段数据。 | 账期、统计截止、更新时间、实例规格和实例标识、抵扣明细、按量配置、已出账的现金及页面可见待结。截图显示的读取时间单列。 | 实例级 5 分钟原点、边界、逐段起止/活动与请求归属、背景重叠、尾延迟、待结上界及费用归属需要平台明细或书面确认。试跑实际占段及归属需在另批执行后对账。以实例 ID 与段起点去重，仅有小时或日汇总时继续阻塞。 [计费能力项](https://cloud.tencent.com/document/product/876/120713) · [计费概述](https://cloud.tencent.com/document/product/876/127357) |

## 登录后按优先级取证

1. **先截用量及账单。** 用持有目标隔离环境的腾讯云账号登录，[套餐用量直达](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/env/package-usage/basic)。核对页头环境 ID。截套餐和资源包的已用/剩余、有效期、按量状态，再展开 PostgreSQL CPU/容量、API、函数、日志及流量用量。保留页面实际显示的粒度、统计截止与账期。再在[费用中心](https://console.cloud.tencent.com/expense/bill/overview)选择同一账期，经「账单查看 → 资源账单或 L3 明细账单」筛选云开发 CloudBase、上海及确能匹配的资源 ID，截已结、抵扣、现金和待结栏（如有）。仅见产品汇总时记明粒度，不把账号级汇总归给隔离环境。 [账单查看说明](https://cloud.tencent.com/document/product/555/96169)
2. **核对账号、AppID 和 PG 实例。** 在[云开发环境入口](https://console.cloud.tencent.com/tcb)选择目标环境，截概览的环境 ID、地域和账号脱敏标识。在[登录方式直达](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/identity/login-manage)查看「身份认证 → 登录方式 → 微信小程序登录」，保留 AppID 和启用状态。若该页只能核对登录方式而缺主账号归属，补[腾讯云账号中心](https://console.cloud.tencent.com/developer)的关联项并注明是否显示完整 AppID。在环境内进入「PostgreSQL」查看实例信息、角色列表及规格。仓库实测的 [PG 设置直达](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/db/postgres/realtime/settings) 可核对实时推送规格提示。 [微信小程序访问 PG](https://docs.cloudbase.net/quick-start/pg-in-miniprogram)
3. **先核对候选列表，再看确有绑定的对象。** 在同一环境打开「云函数」列表及 [OPA 列表](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/env/qps-limit?resourceType=OPAPolicy)。若 FR00-117 的 A/B/R 已有可核验的物理名和命名空间，再进入 [SCF](https://console.cloud.tencent.com/scf) → 上海 → 已核对的命名空间 → 对应函数，查看「函数配置」和版本/别名，留存角色、入口和触发方式。到 [CAM 角色](https://console.cloud.tencent.com/cam/role) → 对应角色 → 权限策略，查看全部相关关联及已生效策略的作用范围、条件和显式拒绝。若候选集合物理名已经确认，在目标环境的 PG Document 集合管理页只看集合权限配置。先提交候选列表、可见配置或空状态即可，免逐个查看既有集合。确有已命名的账本或锚点绑定时，再以其资源 ID 查看只读配置、写入条件和审计入口。没有物理绑定、只读页面无权限或字段缺失时，保留可见状态与发生时间。 [PG Document](https://docs.cloudbase.net/database/postgresql/pg-doc) · [CAM 授权粒度](https://cloud.tencent.com/document/product/598/98174)
4. **若只见汇总，再准备平台补证。** 复用 [腾讯云工单入口](https://console.cloud.tencent.com/workorder) 及 [FR00-105 工单交接](fr00-105-receipt-timer-support-ticket.md)。先查看已有工单及回复。拟新增/补交时另行确认。请平台针对目标实例和北京时间查询区间给出五分钟段原点、边界归段方式、实际段级明细或可对账等价源、统计截止、待结和抵扣归属，如涉及已有定时任务一并问是否与其他活动合并计量。只有官方通用费率回复或小时累计时，实际段栏继续待证。

截图保留读取时刻和时区、页面名称、目标环境或实例及统计截止。遮盖密钥、令牌、连接串、完整账号号与个人信息。本项限管理面查看，避开数据行查询、SQL 编辑器执行、API Explorer 在线调用、云函数测试、保存、改策略、升配、购买及部署。

## 预算复算和验收结论

| 核对项 | 条件模型 |
| --- | --- |
| 入口与 SDK | 10 次入口。A 128、B1 16、B2 16、B3 32、四个预检及两个原键查回槽各 16，合计 288 SDK。发送前双读 576 次，零重试授权。 |
| 请求与 PG 段 | 准备 241、业务及一次预留复核 1002、清退 334，合计 1577 次。准备 3 段、业务 2 段、清退 4 段、跨界 1 段，合计 10 段和 142.50 PG 点。预留复核须单独批准。 |
| 点数与硬停 | 142.50 PG 点 + 15.77 基础 API 点 + 32.24480 其他资源点 = 190.51480 点，向上 191 点。保留原 3184 次、193 点硬停。第 11 段为 204.76480 点，超限。 |
| 费率敏感性 | 仅计普通 API 可余 248 次，第 249 次为 193.00480 点。另有 4 次小程序 API 差价时余 244 次普通 API，第 245 次即超限。10 次入口与 288 次 SDK 若各多一个未预留的远端费用证据读取，达 193.49480 点，超限。 |

现行上海公开价中，普通云开发 API 每次 0.01 点，小程序 API 每次 0.02 点。费用统计最长延迟 2 天，先扣套餐、再扣适用资源包、最后按量。旧余额和按量关闭的历史状态不足以核定当前待结、可用余额和现金风险。实际用量须用实例级段证据及最新抵扣结算记录核对。 [计费概述](https://cloud.tencent.com/document/product/876/127357)

验证使用 Node 20.19.3。FR00-109 和 FR00-112–117 候选回归通过 36 项。独立预算、账本和首发计划回归通过 93 项，含本记录的预算、发布门槛和交接链接检查。

实际逐行权限、跨机原子预扣、独立锚点及费用证据持久化、实际计费段和现金上界仍待证。沿用 FR00-117 的硬停，隔离试跑继续阻塞。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12/31 检查点不变。
