# FR00-129 单笔维修发送受理边界与独立记录复核

基线 `1bbd88e`。复核 [FR00-117 第 03 项](fr00-117-repair-single-trade-approval.md#逐项待确认)、[FR00-122 同次锚点核验](fr00-122-repair-single-trade-authority.md) 和 [FR00-128 双宿主及独立恢复](fr00-128-repair-single-trade-recovery-evidence.md)。证据来自仓库、公开资料与本地合成执行。账号和云 API 调用、云端写入、部署、清退与推送均为 0。

## 条件写和提交归属

| 证据 | 实际复核结果 | 现场放行所需 |
| --- | --- | --- |
| 当前仓库及本地精确包 | [候选依赖](../apps/cloud-functions/package.json) 和 [根锁](../package-lock.json) 固定 Node SDK `3.18.7`（MIT）及数据库包 `1.4.3`（ISC）。数据库包 `query.js` 的 `where().update()` 发 `database.modifyDocument`，使用 `WHERE`、过滤条件和 `upsert: false`，默认多条，可显式限制单条。成功形状从回包映射 `updated` 和 `requestId`。即使由 `transaction.collection()` 构造，该方法也不传 `transactionId`。[离线请求桩](../tests/fr00-129-single-trade.test.cjs) 对普通和事务对象复核这一差异。 | 目标路由须证明同一唯一批次键的旧世代、未消耗、未停流与其他约束一起判定和持久推进。实际竞争和失联时需确定影响行的语义、请求是否落盘以及调用者是否确为唯一获准方。桩中的 `updated: 1/0` 来自测试回包。 |
| 文档事务及终态 | `document.js` 的 `doc(id).update()` 携带 `transactionId`，查询条件只有 `_id`。`transaction/index.js` 的 `commit()` 发送该会话 ID，抛出带错误码的回包，成功形状原样返回。已有显式事务与 `retries: 0` 的本地回归。SDK `runTransaction` 有冲突重试，本处不采用。普通 `WHERE` 写没有会话 ID，后续 `commit()` 不能证明该写归属。 [事务限制](https://docs.cloudbase.net/database/transaction#事务限制) · [PG Document 事务](https://docs.cloudbase.net/database/postgresql/pg-doc-usage#事务) · [重试回归](../tests/fr00-99-repair-budget.test.cjs) | 实际受限主体、环境、物理对象、批次、SDK 请求 ID、数据库子请求 ID、会话 ID、条件判定、持久提交和明确归属须能串联。只收到 `updated: 1` 或普通成功回包、缺失提交响应、锁冲突、超时和终态不明均不能放行。未证明隐藏重试为 0 时继续停。 |
| 公开版本边界与历史留档 | 现行 PG 模式文档的数据面 HTTP SDK 路径列 Node SDK `4.2+`。传统文档型数据库事务限制写明仅支持 `doc`，PG Document 的示例也走 `doc`。Web v3 PG 文档描述的条件更新适用于其接口。SP09 留档在隔离 PG 的 `3.18.7` 探针观察到提交、回滚、到期扫描和合成记录清理，未覆盖本轮条件写竞争、受理联动和恢复权限。 [PG 模式概述](https://docs.cloudbase.net/quick-start/pg-overview#与传统模式的差异) · [Web v3 PG Document](https://docs.cloudbase.net/en/api-reference/webv3-pg/database#update-data) · [隔离兼容性留档](sp03-data-privacy-deletion-20261104.md) | provider 须确认目标环境实际锁定路径的有效支持范围。原生 PG `UPDATE … WHERE … RETURNING` 是语义参考，采用 SQL、迁移 SDK、切换存储或新增发送入口仍需用户确认。 [PostgreSQL UPDATE](https://www.postgresql.org/docs/17/sql-update.html) · [Read Committed](https://www.postgresql.org/docs/17/transaction-iso.html#XACT-READ-COMMITTED) |

## 独立记录的恢复权限

当前 [FR00-118 管理面留档](fr00-118-repair-single-trade-readonly.md) 只有历史 PG 实例及部分角色、函数、OPA 和费用画面。真实共享预扣位置、独立记录实体、受信读路径、运行与恢复角色、生效权限和恢复范围仍缺证。官方区分 PG Document 集合基础权限、HTTP 入口 OPA、管理面 CAM 和原生 SQL 角色及 GRANT/RLS。运行角色的 CAM 授权不会自动映射到同名 PG 角色，管理员 SQL 入口可绕过 RLS。 [CloudBase PG 环境授权](https://docs.cloudbase.net/database/postgresql/authorization-model) · [PostgreSQL 行级安全](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)

PG Document 的备份和恢复随 PG 数据库。控制台恢复至原实例时先创建恢复库，之后能迁回业务数据或切换业务连接的主体也能影响实际读取版本。同实例上的不同集合、schema、数据库角色或文件夹名称均不足以证明独立恢复域。需对照两宿主、主账本及独立记录的资源和备份目标，核对 A/B/R、预扣推进方、费用证据发布方、单向停流方、恢复和管理角色能否读写、删除、回档、改授权、换凭据或切换权威读路径，并纳入角色继承、委派、所有权和绕过。验收要求恢复宿主或主账本的主体无法回退独立记录，也无法把发送端引向旧记录。需用同一时点的脱敏策略、对象绑定、备份/回档和切换范围证明。 [CloudBase PG 备份与回档](https://docs.cloudbase.net/database/postgresql/backup#恢复操作)

## 最后核验与请求受理之间的合成验收

试验复用候选 [SDK 发送封装](../tools/fr00-25-release/single-trade-host.ts) 使用的 [本地预扣和发送闭包](../tools/fr00-99-repair-budget.cjs) 与原锚点容量守门，不改候选、依赖或 SDK 锁。实际 `startTransaction()` 在仅本地的 SDK requester 桩处暂停。到达该点时，原最后一次预扣、锚点与计费核验已通过，模拟接收方尚未受理。此时依次注入停止世代推进、权限撤销、接收方失去独立权威记录可用性，再释放受理。失联设在接收方与控制记录之间，SDK 本身仍可到达接收方。

| 顺序 | 本地模拟受理 | 本地账本 |
| --- | --- | --- |
| 最后核验 → 三种故障之一 → 直接受理 | 3 个单独反例各有 1 个合成 SDK 请求受理 | 各保留原 128 SDK 预扣并冻结。一条 SDK 轨迹不能据此推断回滚或提交 |
| 最后核验 → 三种故障之一 → 同操作条件受理 | 3 个单独用例均有 1 次尝试、0 次受理。接收方在同一同步操作内检查当前控制记录可用性、当前授权和快照世代后才登记受理 | 各保留原 128 SDK 预扣并冻结，后续批次无新增请求 |
| 事务开始与 `commit` 先受理 → 停流 → 提交响应丢失 | 已受理的提交保留为在途终态未知。只见一次开始和一次提交，无重发或附加回滚 | 保留原 128 SDK 预扣、未知编号及冻结状态 |

这组测试验证接收方同一操作内强制执行截止条件的必要性。只读权威锚点能复用来携带最新摘要、世代和费用证据，但应用侧再读一次仍留出到受理之间的间隙。接收端条件判定和受理均为单进程内模拟，未验证真实网络、跨机权限撤销、平台受理时点或云端持久性。FR00-128 原双进程回归继续验证两宿主只有一方消耗独立记录，以及宿主共同恢复后仍零追加发送、保留独立未结记录、预扣、计费版及已占段。隔离执行须有真实服务证据证明在同一个受理操作内检查已绑定的批次、独立记录可用性、最新世代、当前权限及费用证据，以及当前调用身份无法绕过该入口。停止生效点前已受理的操作按回执及独立终态归类，响应缺失继续待核。

Node 20.19.3 下，FR00-129 专项 9 项通过，FR00-99 与 FR00-110–129 相关预算、发送、权限、占用和恢复回归共 86 项通过。

## 费用复算

沿用 FR00-128 基线 1616 次请求、190.90480 点（含已有锚点读和 FR00-125 的 39 次）。硬停 **288 SDK / 10 PG 段 / 3184 次请求 / 193 点 / 现金 ¥0 / 零重试**。普通 API 按 0.01 点/次，额外 PG 段按上海微型既有模型 14.25 点/段。下表为所有未列增量费用取 0 的条件核算。 [计费概述](https://cloud.tencent.com/document/product/876/127357) · [计费能力项](https://cloud.tencent.com/document/product/876/120713)

| 方案或边界 | 新增普通请求 | 总请求 | 点数及判断 |
| --- | ---: | ---: | --- |
| 复用原锚点读，受理内部无新增可计费用 | 0 | 1616 | 190.90480，余 2.09520 点，需证同一权威响应和完整计费上界 |
| 复用原锚点读，另计条件和事件开销算例 | 31 | 1647 | 191.21480，余 1.78520 点。沿用 1 次条件消耗、20 次推进比较、3 次停流比较、2 次事故读、1 次失败争用、4 次清退操作 |
| 仅每次 SDK 补一次远端读 | 288 | 1904 | 193.78480，超限且仍有读后竞态 |
| 每入口及每次 SDK 各补一次远端读 | 298 | 1914 | 193.88480，超限 |
| 上项再计 31 次条件和事件开销 | 329 | 1945 | 194.19480，超限 |
| 可容纳的最大普通请求增量 | 209 | 1825 | 192.99480，余 0.00520 点。31 次已记入时余 178 次普通请求 |
| 多一个普通请求或多一个 PG 段 | 210 或 0 | 1826 或 1616 | 分别 193.00480 或 205.15480，均超限 |

锚点联合响应已在 [FR00-122 文件调用轨迹](../tests/fr00-122-single-trade.test.cjs) 验证可用，10 个入口和 288 次发送各复用既有读。FR00-128 独立恢复桩仍分别读取宿主锚点和独立记录。现场若不能一次取回两者或在同次受理内比较，需要把新增请求全数计入。内部比较、鉴权、拒发、审计、独立资源、失败留存与收尾均按实际类别计入。若每次受理内部也各计一次普通请求，仅此 288 次就超点数硬停。用同一统计截止核对抵扣、背景、待结、逐实例 5 分钟段、尾延迟及现金上界。历史余额与小时汇总未证明当前 10 段和 ¥0 条件。

隔离试跑继续阻塞。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12 月 31 日检查点照旧。实际云操作仍待另批确认。
