# SP08-A2-R-F-R：最终审查意见整合报告

> 归档日期：2026-11-07
> 目标环境：E:\O2O
> 本文件是设计审查报告，不是数据库实施记录；第 9 节记录的条件性 A2 基线确认不构成 SP08 验收或生产放行。

## 1. 范围、基准与工作区

本报告以用户本轮附带的完整原始报告为基础，保留其章节结构和有效内容，并将五项最终勘误合入对应章节。另保留原报告对 Node.js 生命周期及 CloudBase 运行时资料差异的核对。没有把尚未实现的设计写成代码事实。

执行前核对结果：

- 当前分支：`codex/miniapp-planning`。
- 当前 HEAD：`2e741885a9ad2e85ad6baf2497ff84c069bd1b82`，与指定基准一致。
- 本目标文件创建前不存在。
- 工作区已有未提交修改、删除及未跟踪文件；本轮没有覆盖、清理或重置它们。本轮只新增本报告。
- 本轮没有运行测试、操作 CloudBase、安装依赖或提交 Git。

本报告使用以下证据标签：

| 标签 | 含义 |
|---|---|
| `source-confirmed` | 当前源码或仓库合同明确记载；不等于云端运行时已经验证 |
| `design-approved` | 已确认的设计方向；不等于已实施 |
| `proposed` | 本报告提出、仍待审查的设计 |
| `runtime-unverified` | 目标运行时行为尚未验证 |
| `business-pending` | 等责任 SP 或产品规则确认 |
| `implementation-pending` | 设计尚未落实到代码 |

### 1.1 本报告所用主要证据

- 后端架构合同：BM02、BM04、BM05、BM11、BM14 的模块职责及事务约束，见[后端架构合同 `51-63、`103-108](backend-architecture-contract-20261103.md#L51)。
- 对象归属图：F02–F04、F09、F10、F12 的对象归属和隐私边界，见[对象归属图](sp08-object-ownership-map-20261105.md#L19)。
- SP 任务卡：SP11、SP12、SP14、SP15、SP18、SP19、SP20 的任务范围，见[开发计划 JSON](v1-executable-development-plan-20261027.json#L3577)、[SP12](v1-executable-development-plan-20261027.json#L3673)、[SP14](v1-executable-development-plan-20261027.json#L3864)、[SP15](v1-executable-development-plan-20261027.json#L3967)、[SP18](v1-executable-development-plan-20261027.json#L4260)、[SP19](v1-executable-development-plan-20261027.json#L4370)、[SP20](v1-executable-development-plan-20261027.json#L4466)。
- 地址簿共享契约：[private-address-book.ts](../packages/shared/src/contracts/private-address-book.ts#L124)、[命令摘要](../packages/shared/src/contracts/private-address-book-command-digest.ts#L195)、[canonical-json.ts](../packages/shared/src/contracts/canonical-json.ts#L108)、[idempotency.ts](../packages/shared/src/contracts/idempotency.ts#L30)。
- 当前云函数适配器状态：[apps/cloud-functions README](../apps/cloud-functions/README.md#L3)、[幂等应用逻辑](../apps/cloud-functions/src/application/private-address-book-idempotency.ts#L63)。

代码行号用于定位本次核对的源码位置。后续改动可能导致行号漂移，应在实施时重新核对。

## 2. 六项修订

### 2.1 默认地址状态与并发初始化

#### 已确认的设计方向

以下为 `design-approved`，是设计基线，不代表已实现：

- 删除全局 `mutationRevision`。
- 地址文档保留业务 `version`；默认状态文档保留独立 `revision`。
- 仅默认地址实际变化时递增默认状态 `revision`。
- 删除非默认地址不改变默认状态文档。
- 删除当前默认地址与清空默认指针必须在同一真实事务中提交。
- 重复设置当前默认地址为成功无操作，不递增 `revision`。
- 地址首次版本候选为 `version = 1`；其输入校验及递增规则见 `2.3`。

#### 并发初始化设计候选

以下为 `proposed`；并发行为须在 A3 使用合成数据验证。

1. **确定性状态文档 ID**：由可信用户身份经服务端确定性派生，不能把原始 OpenID 直接暴露在文档 ID 中。具体派生和防碰撞格式由 A3 定稿。
2. **初始状态**：`{ defaultAddressId: null, revision: 0 }`。
3. **首次创建**：首次地址文档、默认状态文档和幂等安全回执置于同一事务。只有当已确认的业务命令明确要求本次把新地址设为默认时，才在事务中设置指针并将 `revision` 从 0 增至 1。不能推断“第一条地址自动成为默认”。
4. **两个请求同时初始化**：两个事务可尝试对同一确定性状态 ID 使用 `add`，不得以 `set` 覆盖。失败方不得继续使用其事务中可能已写的本地推测；应中止事务，重新开启事务并读取胜出者已经提交的状态，再基于当前状态决定重试或返回业务冲突。
5. **重复 add**：重复 ID 的具体错误码、错误对象形状以及事务能否安全重读，在目标 `wx-server-sdk` 中尚未验证。
6. **明确失败**：地址、状态和幂等记录须整体回滚，不能留下部分创建。
7. **提交结果未知**：使用原幂等键和确定性 ID 对账。若地址、状态和安全回执均与该请求一致，重放原安全回执；若均不存在，按原幂等键重试；若仅部分存在或内容不一致，停止自动覆盖并进入受控诊断。
8. **首次地址自动设默认**：PRD/本轮证据没有确认该业务规则，标为 `business-pending`。

当前共享契约比较 expected/current version，但不初始化物理文档，也不执行数据库权限或事务。[地址簿版本比较](../packages/shared/src/contracts/private-address-book.ts#L124) 因此，初始化和事务恢复仍属于服务端实现工作（`implementation-pending`）。

**未验证前提：**同 ID 并发 `add` 的结果、事务失败后重读、冲突分类、提交未知后的对账以及有限重试行为均为 `runtime-unverified`。CloudBase 通用事务说明不能代替目标 SDK 的实测。

### 2.2 Node.js 与 wx-server-sdk

官方资料核对日期：**2026-11-07**。

| 维度 | 当前报告结论 | 证据状态 |
|---|---|---|
| Node.js 官方生命周期 | 截至核对日，Node 26 为 Active LTS；Node 24 为 Maintenance LTS；Node 20 已于 2026-03-24 EOL。上游生命周期标签不代表 CloudBase 可稳定部署。 | `source-confirmed`；[Node.js Releases](https://nodejs.org/en/about/previous-releases)、[Node.js EOL](https://nodejs.org/en/about/eol) |
| CloudBase 运行时总表 | 官方运行时总表列出 Node 26.x、24.11、22.21、20.19 等；该页面对 26.x 标为 Current，并对 24.11 给出推荐/稳定状态信息。 | `source-confirmed`；[CloudBase Runtime Environment Support](https://docs.cloudbase.net/en/cloud-function/runtime-support) |
| CloudBase CLI 函数配置页 | 另一官方配置页将 Node 24.11、22.21 标为 Public Beta，并将 Node 20.19 标为 Recommended。与运行时总表的稳定性口径不一致。 | `source-confirmed`；[CloudBase CLI v1 Function Configuration](https://docs.cloudbase.net/en/cli-v1/functions/configs) |
| 目标环境控制台实际可选版本 | 本轮没有重新检查控制台选项；不得据此声称 26 或 24.11 已在目标环境稳定可选。 | `runtime-unverified` |
| 精确 SDK 与 Node 兼容性 | 稳定版 `wx-server-sdk@4.0.2` 的包元数据依赖 `@cloudbase/node-sdk@3.17.2`，其包元数据未声明 `engines`；这不能证明其兼容 Node 26 或 24.11。 | 依赖关系 `source-confirmed`；兼容性 `runtime-unverified`；[v4.0.2 package.json](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json) |

本报告不冻结 Node 版本。Node 20 已 EOL，不作为新生产环境默认选择。Node 26 虽是上游 Active LTS，但 CloudBase 页面稳定性口径不一致；Node 24 已是上游 Maintenance LTS，但 CloudBase 页面仍存在公测/推荐标签差异。目标控制台与精确 SDK 的组合须由 A3 核实。

稳定版 `wx-server-sdk@4.0.2` 可作为 A3 候选；官方仓库主线含 beta 版本，不能以主线 beta 作为生产版本依据。[wx-server-sdk 官方仓库](https://github.com/wechat-miniprogram/wx-server-sdk)

当前 `apps/cloud-functions` 尚未安装 CloudBase SDK，也没有可部署云函数入口；其 README 将其说明为本地 SHA-256 适配器。[README `3-5](../apps/cloud-functions/README.md#L3) 因此，探针 SDK 不能替代正式 SDK 选型，也不构成正式云端事务证据。

### 2.3 HMAC 载荷规范化

#### 当前实现与未来设计的边界

当前代码实现的是 **SHA-256 载荷摘要**，不是 HMAC：

- 命令经过字段白名单解析，再对版本化命令元组执行 canonical JSON 和 SHA-256。[命令摘要实现](../packages/shared/src/contracts/private-address-book-command-digest.ts#L195)
- 幂等 ID 使用 `idem_v1_` 加版本化输入的 SHA-256。载荷不进入幂等 ID，因此相同键、不同载荷须由摘要比较拒绝。[幂等 ID 实现](../packages/shared/src/contracts/idempotency.ts#L30)
- canonical JSON 按对象键的 JavaScript 字符串字典序排序，不按 Schema 声明顺序；数组元素顺序保留。[键排序与序列化](../packages/shared/src/contracts/canonical-json.ts#L108)
- HMAC-SHA-256 是后续设计候选，尚未实现（`implementation-pending`）。

#### 规范化合同

| 输入类别 | 规范化规则 | 状态 |
|---|---|---|
| 对象字段 | 按当前 canonical JSON 的 JavaScript 字符串字典序排列；不得用接口声明顺序代替。 | `source-confirmed` |
| 字段缺失与 null | 必填字段缺失或显式 `null` 均拒绝，不自动互换。 | `source-confirmed` |
| F09 remark | 缺失转换为 `""`；显式 `null` 拒绝；显式空串规范为 `""`。因此在该可选字段语义内，缺失与空串等价。 | `source-confirmed`；[remark 解析](../packages/shared/src/contracts/private-address-book.ts#L194) |
| F09 文本 | `contact`、`community`、`detailAddress`、`remark` 按既有契约修剪首尾空格；内部空白不自动归一。 | `source-confirmed`；[文本解析](../packages/shared/src/contracts/private-address-book.ts#L185) |
| `addressId` | 用 trim 检查是否为空，但有效值保留原始字符串；`"A"` 与 `" A "` 不同。 | `source-confirmed`；[地址 ID 校验](../packages/shared/src/contracts/private-address-book-command-digest.ts#L76) |
| `operationKey` | 全空白键拒绝；有效键保留原始字符串，首尾空格差异保留。 | `source-confirmed`；[幂等键解析](../packages/shared/src/contracts/idempotency.ts#L47) |
| `expectedVersion` | 当前只检查有限数值并做相等比较，没有强制整数、安全整数或下限。 | `source-confirmed`；[当前版本检查](../packages/shared/src/contracts/private-address-book.ts#L124) |
| 地址版本建议 | 若地址初始 `version = 1`，`expectedVersion` 必须为大于等于 1 的安全整数，比较严格相等；成功修改递增 1；删除是终态，不能以旧版本恢复。 | `proposed`，实施前需更新共享校验 |
| 金额 | 对十进制输入做精确解析并转成人民币整数分；超过两位小数直接拒绝；不以 JavaScript 浮点数直接乘 100 作为精确换算，也不静默舍入。金额不是 F09 字段；具体金额命令仍由责任 SP 定义。 | `proposed` |
| 时间 | 绝对时刻建议规范为 UTC 毫秒精度；超过毫秒精度拒绝，不静默舍入。本地业务日期保留日期和时区语义，不转成任意绝对时刻。 | `proposed`；责任业务 SP 待确认 |
| 非业务字段 | 请求追踪 ID 等传输元数据不进入业务摘要；命令体中的未知字段拒绝，不静默忽略。 | 白名单解析 `source-confirmed`；跨命令统一规则 `proposed` |
| 数组 | 序列化保留数组顺序。有序列表按原序；只有具体 Schema 确认集合语义时才能去重/排序，通用序列化器不擅自重排。 | 序列化行为 `source-confirmed`；集合口径 `proposed` |

地址版本初始为 1、expectedVersion 大于等于 1 的规则消除旧设计中“初始版本 1、却允许 expectedVersion 为 0”的矛盾。当前代码尚未实施安全整数及下限检查；这是 `implementation-pending`，不是现状。

#### 幂等与 HMAC 版本字段

记录设计至少区分：

- 幂等 ID 算法版本：保持现有 `idem_v1_` 版本化 SHA-256 算法。
- 规范化版本：标识用于该请求的规范化规则。
- 摘要算法：拟采用 HMAC-SHA-256。
- 密钥版本：标识生成/验证摘要所用服务端密钥版本。
- 载荷摘要：按指定规范化版本和密钥版本计算。
- 安全回执：不含详细地址或其他不必要个人信息的结果回执。

**不得将 HMAC 混入幂等 ID。** 幂等 ID 算法保持既定版本化 SHA-256。

历史重放必须使用幂等记录所保存的原规范化版本和密钥版本重新计算摘要。若对应旧规则或密钥不可用，失败关闭；不降级为普通 SHA-256，不重新执行副作用。密钥放在服务端受控秘密配置或密钥服务，只授权业务运行身份访问；不得存入 shared 包、数据库明文、客户端、Git 或日志。密钥轮换时，新请求写入新密钥版本；仍需验证历史记录时继续保留对应旧密钥，直到记录按 E03 规则不再需要，再安全销毁。密钥服务、访问审计和保留期限尚未定；不自行规定天数（`proposed` / `business-pending`）。

当前应用层纯逻辑模型包含 `originalResult: unknown`；相同摘要重放会返回原结果，但该模型自身不负责数据库持久化和授权。[幂等纯逻辑与重放](../apps/cloud-functions/src/application/private-address-book-idempotency.ts#L16) [决策边界](../apps/cloud-functions/src/application/private-address-book-idempotency.ts#L63) 物理设计只保存安全回执。每次重放仍需重新认证和授权，再通过独立接口读取当前仍可见的业务详情。地址已删除时，旧回执不得恢复地址详情。保留期限归 E03。

#### 黄金测试合同（本轮只提出，不运行）

| # | 合成输入变化 | 预期 |
|---|---|---|
| 1 | JSON 对象字段顺序不同、业务值相同 | canonical 字节与摘要相同 |
| 2 | 必填字段缺失 vs 显式 `null` | 均拒绝，不产生摘要 |
| 3 | `remark` 缺失 vs `remark: ""` | 解析结果及摘要相同 |
| 4 | 联系人首尾空格变化 vs 内部空格变化 | 首尾空格等价；内部空格变化不等价 |
| 5 | `addressId: "A"` vs `" A "` | 各自有效时摘要不同 |
| 6 | 幂等键 `"k"` vs `" k "` | ID 不同；全空白键拒绝 |
| 7 | 金额 `10.0` vs `10.00` | 精确转为 1000 分，摘要相同 |
| 8 | 同一绝对时刻的不同偏移表示 | UTC 毫秒规范后相同；超毫秒精度拒绝 |
| 9 | 追踪元数据变化 / 命令加入未知字段 | 前者不影响摘要；后者拒绝 |
| 10 | 同 scope/operation/key，载荷不同 | 幂等 ID 相同、摘要不同，返回 payload mismatch，不执行第二次写入 |
| 11 | 有序数组改变元素顺序 | 默认摘要不同；只有 Schema 明确集合语义时才允许先规范排序 |
| 12 | `expectedVersion` 为 0、负值、小数、超过安全整数或有效整数 | 若初始版本为 1，前四类拒绝；合法整数只在与当前版本严格相等时继续 |

跨 Node 运行时的黄金 HMAC 值待规范化版本、密钥版本和固定合成密钥确定后生成；本轮未生成或运行。

### 2.4 TX11：审核、Inbox/Outbox 与时间一致性

#### 模块责任

- BM11 拥有商家审核事实和入驻窗口。
- BM14 拥有站内 Inbox 及通知发送事实。
- 后端合同规定：只有审核版本仍有效且站内通知成功持久化后，才启动 72 小时窗口；“已发送意图”不算成功。[后端合同 `60、`63、`103](backend-architecture-contract-20261103.md#L60)
- 相关任务责任：通知实现归 SP11；审核/入驻业务相关责任见 SP23/SP24 任务卡。模块（BM）与任务（SP）是不同维度，不应混为一谈。

#### 同事务路径 A

只有当 BM11 和 BM14 在同一服务端协调流程中使用**同一个真实数据库事务对象**，才可选择此路径。在该事务中：

1. BM14 写 Inbox。
2. BM11 写对应审核版本的入驻窗口及起算时间。
3. 整体提交或整体回滚。

不能先提交 Inbox，再由后续非原子步骤更新窗口，却称为“同事务保证”。独立云函数调用不构成共享事务证据。

#### 独立事务路径 B

如果无法共享事务，则采用持久化交接：

1. BM11 在审核事务中持久化待交接 Outbox 事件。
2. BM14 根据事件幂等创建 Inbox。
3. BM14 持久化确认事实。
4. BM11 根据确认事实幂等启动窗口。

交接事件至少包含 `eventId`、`merchantId`、`approvalVersion`、`eventType`；Inbox 使用确定性 `inboxId`。确认事实至少关联 `eventId`、`inboxId`、`approvalVersion` 和 `inboxCreatedAt`。 Outbox 的实体所有权和实际存储位置必须遵从各模块私有数据边界；不得让 BM11 直接写入 BM14 私有数据。若同一业务事实由两个模块重复拥有，应在 A3 物理映射前解决，而不能靠复制字段形成双重事实所有者。

项目没有已证实的消息队列。扫描触发方式、退避策略、长期失败处理和运行观察由后续实现设计确定，不得假定队列已存在。

#### 时间、重放与版本规则

- 将旧候选名 `inboxPersistedAt` 统一改为 `inboxCreatedAt`。
- `inboxCreatedAt` 由可信服务端生成并随 Inbox 持久化；它表示 Inbox 文档记录的创建时间，不冒充数据库实际提交时刻。
- 只有确认 Inbox 已成功提交后才允许启动窗口。若采用路径 A，二者在同一事务整体提交；若采用路径 B，BM11 必须收到并核实 BM14 的持久化确认后才能启动。
- 相同 `eventId` 重放返回原 Inbox，不创建新 Inbox、不重置 `inboxCreatedAt`。
- V1 通知延迟到 V2 后写入 Inbox 时，BM11 必须校验当前审核版本和状态；旧版本不能启动或覆盖新版本窗口。重复确认不能重复启动窗口。
- 未知提交结果通过确定性 `inboxId` / `eventId` 对账恢复。
- 外部微信发送失败不撤销已成功持久化的站内 Inbox。
- 平台是否提供权威数据库提交时间尚未证实。服务端生成时间与真实提交之间的误差、72 小时边界的可接受精度及其业务处理由责任方确认（`runtime-unverified` / `business-pending`）。

### 2.5 snapshotFence 与并发成本

`snapshotFence` 是条件性的技术协调候选（`design-approved`），不是已验证的锁或 CAS。

候选实现为地址文档上的独立技术计数器；地址创建时 `snapshotFence = 0`。任务快照创建及实际将某地址设为默认时执行真实技术写入/递增。该技术字段不得改变业务 `address.version` 或 `updatedAt`。普通地址内容修改必须局部更新；不得把旧 fence 值带入整文档覆盖。地址已删除时，设置默认不得使用 upsert 或 set 意外重新创建地址。

只有经过目标 SDK 验证，才能依赖具体的事务冲突语义。仅应用层先查再写、或者对字段写入相同值，都不能单独证明存在可靠竞争保护。

| 并发场景 | 事务操作与期望业务结果 | 尚缺证据 / 成本 |
|---|---|---|
| 设置默认 A 与删除 A | 实际切换默认时，setDefault(A) 写默认状态并对 A 建立真实技术写竞争；删除 A 删除地址文档，并在必要时原子清空默认状态。最终指针不得指向已删除地址。 | 是否因共同地址文档产生可检测事务冲突、失败事务如何重读，均为 `runtime-unverified`。 |
| 修改地址与创建任务快照 | 修改使用局部更新并递增业务 version；快照在读取地址后执行 fence 写入并嵌入四字段快照。事务序列化后，快照应对应某一完整版本，不得拼接不同版本字段。 | 更新与 fence 写之间的事务冲突和提交顺序待 A3 验证。 |
| 删除地址与创建任务快照 | 快照成功提交在先，则快照与源地址独立；删除在先则快照拒绝，不得读取/创建已删除地址快照。 | 删除与 fence 写的冲突、回滚行为待 A3 验证。 |
| 多任务同时使用同一地址 | 每笔快照在同一地址 fence 上进行真实技术写入；不同用途分别保存于父业务对象具名字段，不相互覆盖。 | 共享地址文档可能成为串行化热点；吞吐、冲突率、有限重试成本未知。 |
| fence 原子递增与事务冲突 | 递增不得丢失更新；冲突时回滚本次业务写入并按有限策略重读重试。 | 目标 SDK 是否提供所需原子递增及事务冲突语义，尚未验证。 |
| 提交未知后的幂等恢复 | 使用原幂等 key、原操作键及确定性结果资源 ID 查询/对账；不得为重试生成另一份快照或再次执行副作用。 | 幂等记录与快照原子性、请求结果未知对账路径须由 A3 合成验证。 |

此外，若删除非默认地址时不触碰默认状态文档，但并发 setDefault(A) 正在改变指针，则不能只靠“删除开始时 A 非默认”保证安全。设计候选要求实际 setDefault(A) 与删除通过 A 的地址文档形成竞争；若 SDK 无法证明该冲突，不能用前置查询声称安全不变量成立。删除当前默认地址仍须与默认状态清空原子提交。

在连续修改与快照重试时，每次事务重试都重新读取地址并按版本规则检查，但必须沿用相同幂等 key。冲突次数上限及超限返回由服务端实现合同确定；不得无限自动重试，也不得静默改用另一地址版本。

**A2 可以确认的设计不变量：**

- fence 是技术写竞争候选，不是锁、CAS 或运行时保证。
- 它不改变用户可见版本和业务更新时间。
- 实际 setDefault、地址删除与快照读取/写入必须在 A3 中证明有可用冲突边界。
- 普通地址修改使用局部更新。
- 失败、未知结果均不得产生悬空默认指针或重复业务结果。

**A3 必须验证：**同文档事务读写冲突、原子递增、删除与 fence 并发、setDefault 与 delete 并发、多个快照热点成本、冲突有限重试、提交未知后的幂等恢复。所有这些当前均为 `runtime-unverified`。如目标 SDK 不满足，须暂停该安全设计定版并比较可证明的替代方案；不得把候选当作已验证机制。

### 2.6 私密地址快照类型、F04 多用途结构与权限

#### 独立快照类型

`PrivateAddressBookTaskSnapshot` 为与地址簿条目分离的独立快照类型，只允许：

- `contact`
- `phone`
- `community`
- `detailAddress`

不含 `remark`、`addressId`、`ownerId`、`isDefault`。父业务对象通过具名结构区分用途；快照类型本身不加用途字段。每个已确认用途最多保存一份快照，不同用途不能相互覆盖。不新增独立快照集合，除非后续业务设计证明存在独立查询、权限或生命周期需求。

F04 的确切地址用途枚举由 SP15 对照 PRD 确认，当前为 `business-pending`。不得由本报告编造“取货/送达”等具体用途名称。

#### BM02/BM05 阶段边界

- BM02 管理需求阶段所属的地址快照。
- 进入交易后，由 BM05 管理履约阶段的地址快照。
- 从需求阶段进入交易的具体触发、哪些用途要在何时复制，以及父对象的精确字段，须结合 SP15、SP18 和真实对象生命周期核对后定稿。
- 快照属于各自父业务对象，地址簿删除不应改变仍有效的履约快照；BM04 不得直接修改 BM02/BM05 私有对象。
- 同一父对象内按经 SP15 确认的用途分别具名，每用途最多一份，防止不同用途覆盖。
- 当前 helper `createPrivateAddressBookTaskSnapshot` 仍会复制 `remark`，与四字段候选不一致；这是 `implementation-pending`，本轮只记录，不改代码。[helper 当前字段复制](../packages/shared/src/contracts/private-address-book.ts#L290)

#### 权限责任分配

| 权限/业务责任 | 任务归属 | 证据状态 |
|---|---|---|
| 地址簿与私人地址管理 | SP14 | `source-confirmed` |
| 需求发布与地址用途 | SP15 | `source-confirmed` |
| 正式选人、交易确认及授权 | SP18 | `source-confirmed` |
| 履约变更 | SP19 | `source-confirmed` |
| 取消、交付异议与权限回收 | SP20 | `source-confirmed` |
| 后台运营访问与审计 | SP12 | `source-confirmed` |
| 数据保留、删除及处理依据 | SP03 / E03 | `source-confirmed` 的责任归属；期限本身 `business-pending` |

不得将交易生命周期授权规则归给 SP02/SP05；BM02/BM05 是业务模块归属，相关状态和访问规则由上表的实际责任 SP 负责确认。每一规则以其责任 SP 任务卡为最终确认依据。

#### 角色与状态权限矩阵

“受限读取”只表示必须先经父业务模块执行可信服务端授权，不自动授予所有详情。未明确的具体状态可见期均为 `business-pending`。

| 角色/状态 | 详细地址、联系人、电话 | 修改快照 | 授权/撤销与负责 SP |
|---|---|---|---|
| 需求发布者 | 只能读取本人有权访问的需求/交易所需字段；结束、取消及争议后的精确可见范围待定 | 不直接修改已创建快照；更正流程待确认 | SP15 定义用途；SP18 授权；SP19/20 管理后续变化、取消和回收 |
| 正式选中的服务提供者 | 仅在正式选中且履约需要时，由服务端按任务授权读取 | 不直接修改已有快照；履约变更按业务命令处理 | SP18 授权；SP19 履约变更；SP20 取消/争议后的撤权规则 |
| 未选中的申请者 | 不可读取详细地址、联系人或电话 | 不可修改 | SP18 的选中与授权边界 |
| 已结束交易参与者 | 是否继续读取及保留多久未规定 | 不可修改 | SP20 业务状态规则；SP03/E03 保留与删除依据 |
| 存在有效交付异议的参与者 | 仅可读处理异议所必要字段；具体字段范围待确认 | 不可修改；纠错流程待确认 | SP20 交付异议与权限回收；SP03/E03 数据处理依据 |
| 已取消交易的参与者 | 默认不通过公开/通用接口返回；争议处理例外范围未规定 | 不可修改 | SP20；保存期限归 SP03/E03 |
| 运营人员 | 无常规浏览权；仅经个案授权读取最少必要字段 | 不直接修改快照 | SP12 定义后台访问和审计；每次访问至少可追溯人员、理由、对象、时间，具体审计 schema 待 SP12 确认 |

已确认的安全边界：

- 公开需求列表不得返回详细地址、联系人或电话。
- 分享接口不得返回私密地址快照。
- 未选中申请者不得读取私密地址。
- 所有读取/修改由所属父业务模块在服务端按可信身份授权。
- 后台操作按最小必要原则并记录审计。
- 地址簿删除不自动删除仍有效履约快照。
- 完成、取消、争议后的访问期限及删除/留存周期不得猜定；留待 SP20、SP03/E03 定稿。

## 3. A2 可正式确认的设计基线

以下可作为 **A2 设计基线候选**，不等于运行验证、代码实现或产品验收：

1. 不设置全局 `mutationRevision`；地址业务 `version` 与默认状态 `revision` 分离。实际版本校验采用统一初始值及比较规则，候选为从 1 开始并要求 expectedVersion 为大于等于 1 的安全整数。
2. 默认状态使用确定性文档 ID；首次状态初始化和首笔相关地址写入在同一事务，失败方不以 `set` 覆盖而是重新读取；首地址是否自动设默认未确认。
3. 任务快照由任务/交易对象所属模块拥有，嵌入父对象；F04 的每个经确认用途各有一份四字段快照，不含备注或地址簿身份字段。
4. 幂等 ID 继续使用既定 `idem_v1_` 版本化 SHA-256；当前载荷摘要仍是普通 SHA-256，未来 HMAC 需独立版本化。
5. HMAC 规范化由通用幂等模块统一处理；字段顺序、缺失/null、F09 修剪语义、金额精度、时间及数组规则不得由业务模块各自实现一套。
6. BM11 管审核事实和入驻窗口；BM14 管 Inbox 和通知发送事实。共享事务必须共享真实事务对象，否则走持久化交接和可对账恢复。
7. `inboxCreatedAt` 是随 Inbox 持久化的服务端创建时间，不代表数据库提交时刻；同 event 重放不重置时间；旧审核版本不能覆盖新版本窗口。
8. `snapshotFence` 仅是条件性技术写竞争候选，不宣称为锁或 CAS；地址创建从 0 初始化；需验证写冲突及热点成本。
9. 私密快照的具体生命周期和后台权限由实际 SP 负责；不设置未经 E03 确认的期限。

### 3.1 有限待决事项

以下事项仍须责任方确认或 A3 证据，不扩展为无限调查：

- SP15 确认 F04 的具体地址用途及父对象具名字段。
- SP18–SP20 确认正式选中、履约变化、完成、取消、争议后的访问与撤权规则。
- SP12 确认运营个案访问和审计字段。
- SP03/E03 确认数据处理依据、保存期限和删除要求；不得自行设置 TTL。
- 是否要求首条地址自动成为默认。
- `expectedVersion` 与地址初始版本 1 的一致性应落实到共享契约。
- setDefault(A)、删除 A 与快照操作是否通过地址文档技术写竞争，以及可接受的争用成本。
- HMAC 规范化版本、密钥服务、密钥轮换负责人和历史密钥保留期限。
- 时间精度及本地业务日期规范。
- TX11 选择共享事务还是独立 Outbox/Inbox 交接；`inboxCreatedAt` 与实际提交时间的误差及 72 小时边界规则。
- 目标运行时和精确稳定 SDK 版本组合。
- TX11 事件交接 Outbox 的物理所有者、存放边界与恢复触发方式，须避免模块越权及双重事实所有者。

## 4. 与 A2-R-F 的差异

| 项目 | A2-R-F 设计基线 | 本报告最终审查整合 |
|---|---|---|
| 默认状态 | 默认文档和 revision；设置/删除规则 | 补充确定性 ID、并发首次 add、失败方重读和未知提交对账；未确认首地址自动默认 |
| Node 运行时 | Node 26/24.11 候选 | 生命周期精确到 2026-11-07，并保留 CloudBase 官方页面稳定性口径冲突；目标控制台与 SDK 兼容未知 |
| 摘要 | HMAC-SHA-256 候选和密钥要求 | 区分当前 SHA-256 实现与未来 HMAC；补齐字典序、缺失/null、修剪、数组、版本、金额和黄金测试合同 |
| TX11 | BM11/BM14 所有权、同事务前提 | 明确共享事务整体提交/回滚或独立持久化交接；改用 inboxCreatedAt，补旧版本防覆盖与重放不重置时间 |
| snapshotFence | 条件性真实写入候选 | 补地址初始 fence=0、setDefault/delete/snapshot/partial update 约束、并发矩阵和热点成本 |
| F04 快照 | 四字段快照，嵌入父业务对象候选 | 补每用途一份、具名父结构、无用途字段和 SP15 用途确认 |
| 权限责任 | 角色权限和运营审计待确认 | 将责任准确分配给 SP14/15/18/19/20/12、SP03/E03；撤销与生命周期不再错误归给 SP02/SP05 |
| 当前 helper | 设计四字段类型 | 指出源码仍复制 remark，作为待实施整改，不宣称已修复 |

## 5. A3 准入条件与验证清单

进入 A3 前，应锁定字段级、可执行、仅用合成数据的验证清单，并为每个结果保留环境、SDK/运行时版本、角色、输入、预期、实际及失败复验：

1. **运行时与 SDK**：只读核对目标控制台实际可选 Node 版本；选择稳定版 `wx-server-sdk` 精确版本；验证与目标运行时组合。不得用主线 beta 作为生产依据。
2. **默认状态初始化**：并发首次 `add`、重复 ID 错误、失败方中止/重读、原子回滚、未知提交后的确定性对账。
3. **地址版本**：初始 version=1、expectedVersion 安全整数下限、严格相等、成功修改递增、删除终态及旧版本无法复活。
4. **默认地址并发**：设默认与删除同地址、删除默认并清指针、两个不同地址并发设默认、重复设置当前默认无 revision 变化。
5. **snapshotFence**：地址创建置 0；真实原子技术写、更新与 fence 冲突、删除与 fence 冲突、多个快照竞争、有限重试和热点成本。若冲突行为未证实，停止对该机制的安全定版。
6. **快照语义**：地址更新/删除与快照创建并发；快照只含四字段；后续地址簿编辑/删除不改变已提交的父对象快照；不同用途不覆盖；未知结果按同一幂等键恢复。
7. **幂等/HMAC**：锁定规范化版本、算法版本、密钥版本与黄金向量；跨运行时结果一致；旧密钥验证、密钥缺失失败关闭、载荷不一致不产生第二次副作用。不要把 HMAC 混入幂等 ID。
8. **TX11**：验证真实共享事务路径整体提交/回滚，或验证 Outbox→Inbox→确认→窗口的持久交接、确定性 ID、重放、未知结果对账、V1 延迟通知不能覆盖 V2。外部微信发送失败不能撤销 Inbox。
9. **私密权限**：测试发布者、正式选中者、未选申请者、已结束、异议、取消和运营角色的服务端读取矩阵；公开列表/分享不泄露；后台访问有审计。
10. **数据生命周期**：E03 保存期限未确定前不设置 TTL，不宣称删除和备份恢复生命周期已闭环。验证备份恢复后权限与已删除数据的处理须在相应阶段完成。
11. **代码整改**：共享快照类型和 helper 落实四字段；移除对 remark 的快照复制；实现后更新相关测试。
12. **正式测试阶段**：本报告不代替正式数据库事务、产品真机或上线验收。所有运行测试必须明确环境和证据类别，不能以文档、模拟测试或单次探针冒充云端/产品验收。

CloudBase 官方事务指南介绍服务端事务读写 API，但它不证明目标 `wx-server-sdk` 的并发冲突行为。[CloudBase Transactions](https://docs.cloudbase.net/database/transaction)

## 6. 状态与 Git 维护说明

当前项目状态保持：

- SP08：`in-progress`。
- SP09：`planned`。
- `productAcceptancePassed = false`。
- `cloudMutationsPerformed = false`。

本报告完成不等于 SP08 通过、A2 获批或冻结，也不代表生产环境已准备就绪。计划文件仍保留任务状态与依赖记录，见[SP08 计划记录](v1-executable-development-plan-20261027.json#L3340)和[SP09 计划记录](v1-executable-development-plan-20261027.json#L3421)。

此前 Git 后台自动整理曾报告损坏对象，但对应提交本身已成功，错误发生在后续自动维护。未先确认对象 ID、可达性并准备备份前直接修复或清理，可能删除仍可恢复的不可达对象或让恢复更困难；先保留现场是谨慎做法。当前任务不授权任何对象修复、`gc`、`prune` 或其他清理操作。当前 HEAD 与指定基准一致，本轮没有执行上述操作。

## 7. 本轮五项勘误记录

| 勘误 | 本报告中的修订 |
|---|---|
| 权限责任 SP | `2.6` 将地址簿、用途、交易授权、履约变更、取消/异议、后台审计和数据生命周期分别映射到 SP14、SP15、SP18、SP19、SP20、SP12、SP03/E03。 |
| F04 多地址快照 | `2.6` 定义无用途字段的四字段快照类型；父对象具名区分用途，每用途最多一份；需求阶段归 BM02，进入交易后履约快照归 BM05；用途枚举待 SP15 确认。 |
| TX11 原子性 | `2.4` 分列共享事务整体提交/回滚与独立 Outbox/Inbox 持久交接；统一为 inboxCreatedAt 并补重放、版本和未知结果恢复。 |
| snapshotFence | `2.5` 补初始值、真实技术写、局部更新、删除/默认/快照竞争矩阵及 A3 验证前提。 |
| HMAC、版本、金额 | `2.3` 统一 expectedVersion 下限、规范化和 HMAC 版本元数据、历史密钥处理、金额精确转换及不降级原则。 |

## 8. 仍未解决的问题

1. 目标 CloudBase 控制台中的稳定运行时选项与精确 SDK 兼容性。
2. 默认状态并发首次创建、事务冲突和未知提交对账的实际 SDK 行为。
3. snapshotFence 是否产生可靠文档级事务冲突，以及共享地址热点成本。
4. F04 具体用途及 BM02→BM05 快照迁移时机。
5. 交易参与者在履约、完成、取消和异议状态下的私密字段可见范围；责任 SP 为 SP18–SP20。
6. 后台个案授权与审计字段，责任 SP12。
7. E03 数据保留期限、删除处理依据及备份恢复后的删除语义，责任 SP03/E03。
8. TX11 选用共享事务或独立持久化交接、Outbox 实际所有者/存放边界和触发恢复机制。
9. 服务端生成 inboxCreatedAt 与实际数据库提交时间之间的误差、72 小时窗口边界容忍度。
10. HMAC 密钥服务、轮换责任、历史密钥保存时长和黄金向量。
11. 共享快照 helper 仍复制 remark；需在授权的实施阶段整改。

**建议下一步：**由人工审阅上述有限待决项并确定 A2 设计基线。之后再按新的明确授权和准入条件安排 A3。本轮到此停止，不启动 A3 或 SP09。

---

## 关键来源

- [PRD](prd.md)
- [后端架构合同](backend-architecture-contract-20261103.md)
- [后端架构合同 JSON](backend-architecture-contract-20261103.json)
- [SP08 对象归属图](sp08-object-ownership-map-20261105.md)
- [SP08 对象归属图 JSON](sp08-object-ownership-map-20261105.json)
- [SP08 数据请求合同进度](sp08-data-request-contract-progress-20261105.md)
- [SP08 幂等物理映射](sp08-idempotency-physical-mapping-20261106.md)
- [共享地址簿契约](../packages/shared/src/contracts/private-address-book.ts)
- [共享地址簿命令摘要](../packages/shared/src/contracts/private-address-book-command-digest.ts)
- [Canonical JSON](../packages/shared/src/contracts/canonical-json.ts)
- [幂等 ID](../packages/shared/src/contracts/idempotency.ts)
- [本地云函数适配器 README](../apps/cloud-functions/README.md)
- [Node.js Releases](https://nodejs.org/en/about/previous-releases)
- [Node.js EOL](https://nodejs.org/en/about/eol)
- [CloudBase Runtime Environment Support](https://docs.cloudbase.net/en/cloud-function/runtime-support)
- [CloudBase CLI v1 Function Configuration](https://docs.cloudbase.net/en/cli-v1/functions/configs)
- [wx-server-sdk v4.0.2 package.json](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json)
- [CloudBase Transactions](https://docs.cloudbase.net/database/transaction)

## 9. 用户确认记录（2026-11-10）

用户已确认按建议顺序确认 A2，并要求 A3 继续 HOLD：

- 确认本报告第 3 节作为**条件性 A2 设计基线**。该确认只冻结文中明确列出的设计方向，不证明 CloudBase 运行时、SDK、并发、权限、事务或恢复能力已通过验证。
- 第 3.1 节的有限待决事项继续开放，仍由文中指定责任任务或后续获准的运行时证据处理；未确认事项不推定为已批准，也不阻断与其无关的工作。
- A3-03 继续 `HOLD`。本确认不授权 A3-03 云端实测、A3-04、SP09、harness、云资源创建、权限或预算调整，也不表示产品验收或云端变更状态发生改变。
- 当前状态保持：SP08 `in-progress`；SP09 `planned`；`productAcceptancePassed=false`；`cloudMutationsPerformed=false`。
- A2 确认时，共享快照 helper 仍复制 `remark`，保持 `implementation-pending`；该确认记录本身没有修改产品代码，后续整改见第 10 节。

## 10. 四字段地址快照本地整改（2026-11-10）

- 根据已确认的 A2 基线，新增独立 `PrivateAddressBookTaskSnapshot` 类型，字段仅为 `contact`、`phone`、`community`、`detailAddress`；`createPrivateAddressBookTaskSnapshot` 不再复制地址簿 `remark`、ID、owner 或默认标记。
- 保持原有边界：这是 shared 层脱离式内存值投影，不证明持久化、权限、所有权、隐私或事务原子性；未操作 CloudBase。
- 回归测试核对四字段白名单、`remark` 不进入快照、来源对象备注保持不变和快照脱离引用。SP08 专项 96/96、全量测试 1779/1779 通过；`npm run check:shared` 与 `npm run check:boundaries` 通过。
- 验证环境为 Windows / Node v24.18.0；根 `package.json` 声明的 Node 范围为 `>=20.19.0 <21`，当前 PATH 未发现 Node 20，符合声明版本的复验仍未完成。以上本地检查不改变 A3-03 `HOLD`、SP08 `in-progress`、SP09 `planned` 或产品验收状态。
