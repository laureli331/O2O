# SP08 F09 私人地址簿物理映射候选

日期：2026-11-10。状态：**来源映射已整理；物理设计未选择；运行时未验证**。

本记录把 PRD 已确认的 F09 字段、私有所有权、任务快照和现有 shared 合同整理为后续物理建模的输入。它不是已选集合/字段/索引/API 方案，不是数据库迁移，也不是 CloudBase 实测。`productAcceptancePassed=false`，`cloudMutationsPerformed=false`。

**物理字段名、类型、集合及索引均未选定。**本记录中的四字段任务快照只说明逻辑复制白名单，不表示物理存储位置已决定。

## 范围和复用

- 业务来源为 [PRD 第 13.1 节 F09](prd.md#L701)、第 3.2 节及 TOOL04；逻辑视图和任务归属沿用 [对象归属图](sp08-object-ownership-map-20261105.md) 中的 F09 与 `selected-address` 快照。
- 四字段任务快照的决策来源是[进度记录中的 F09 任务地址快照增量](sp08-data-request-contract-progress-20261105.md#L302)：沿用用户已确认的条件性 A2 设计基线。
- 字段形状复用 [`private-address-book.ts`](../packages/shared/src/contracts/private-address-book.ts)；命令形状复用 [`private-address-book-command-digest.ts`](../packages/shared/src/contracts/private-address-book-command-digest.ts)。这些 shared 类型和函数描述逻辑，不定义数据库字段名、存储类型、接口或授权。
- 数据库平台边界复用 [SP08 数据库能力映射](sp08-database-capability-map-20261105.md)：事务仅为服务端 Node SDK 能力，事务内使用文档引用操作且最长 10 秒；唯一索引虽有文档说明，但缺失字段按 `null` 处理。官方[事务说明](https://docs.cloudbase.net/database/transaction)和[索引说明](https://docs.cloudbase.net/database/data-index)于 2026-11-10 复核。这些通用能力不能证明 F09 索引存在或满足默认唯一性。
- 不新增 SDK 或第三方库，也不决定 CloudBase 资源、集合、索引、安全规则或事务方案。

## 来源支持的逻辑字段

下表中的 `logicalName` 沿用当前 shared 合同，便于追溯；它**不承诺**同名作为物理数据库字段。

| 逻辑字段 | 来源支持的规则 | 当前 shared 合同 | 物理字段/类型 |
|---|---|---|---|
| `contact` | 必填，去首尾空白后 1–20 个 Unicode 码点 | `validatePrivateAddressBookText('contact', input)` | 未选定 |
| `phone` | 必填，11 位 ASCII 数字；不证明号码控制权 | `validatePrivateAddressBookPhone(input)` | 未选定 |
| `community` | 必填、非空；没有已确认的最大长度或村/社区允许值目录 | `validatePrivateAddressBookText('community', input)` | 未选定 |
| `detailAddress` | 必填，去首尾空白后 1–200 个 Unicode 码点 | `validatePrivateAddressBookText('detailAddress', input)` | 未选定 |
| `remark` | 选填，0–100 个 Unicode 码点；shared draft parser 将缺省值规范为空字符串 | `validatePrivateAddressBookText('remark', input)` | 未选定；存空字符串或省略字段的物理策略未定 |

地址标识、owner 身份、持久版本和默认标记不是上述 PRD 地址文本字段。它们在逻辑命令/指针中有所表达，但当前映射不选择对应物理字段或类型。

## 逻辑所有权和访问路径要求

F09 地址簿归“私人工具”模块，后续产品责任卡为 SP14。逻辑规则是**仅本人管理**，地址簿本身没有公开视图；必要运营角色不会因此自动获得解码地址的权限。客户端提交的 owner/角色值不能作为授权事实，服务端必须从可信身份上下文取得操作者并限制每次读写。

| 逻辑操作 | 必须保留的边界 | 物理路径 |
|---|---|---|
| 本人创建、更新或删除地址 | 先核验可信操作者与地址所有权；更新/删除还要核对当前版本 | 未选定。接口名、数据库方法、查询条件和索引均未定义 |
| 为更新/删除读取地址 | 读取必须受同一可信 owner 范围约束，并核对当前版本；不能仅按客户端地址 ID 读取 | 未选定。owner 字段及归属查询能力未证明 |
| 为任务选址读取地址 | 按可信 owner 范围读取当前地址，再生成四字段快照；任务选址没有独立的版本比较要求 | 未选定。owner 字段及归属查询能力未证明 |
| 读取/修改默认地址意图 | shared 逻辑指针表达零个或一个非空地址 ID；指针是否指向现存且归属正确的地址仍须服务端核实 | 未选定。指针位置和并发唯一性机制未决定 |
| 选址并建立任务快照 | 只复制 `contact`、`phone`、`community`、`detailAddress`；不复制地址簿备注、地址簿 ID、owner 或默认标记 | 未选定。任务侧物理字段和访问策略仍须由具体任务合同确定 |

这些是从 PRD 操作与逻辑合同归纳出的**访问要求**，不是现存端点、SDK 签名、查询或已实施的服务端权限。更新/删除命令的 `expectedVersion` 已在 shared 层限制为大于等于 1 的安全整数；当前版本来自可信 owner-scoped 持久读取、持久字段如何递增及如何进行原子条件写均未证明。该版本前置条件不扩展到任务选址。`makeDefault` 是命令意图，不是已落实的数据库唯一约束。

## 四字段任务快照

确认的快照字段恰为四项：`contact`、`phone`、`community`、`detailAddress`。备注与地址簿元数据不进入任务快照；地址簿后续编辑或删除不得回写既有任务。现有 shared 投影只证明本地字段白名单与脱离引用的纯逻辑，不证明任务侧持久化、各方访问、结束后的撤权、留存或删除。

幂等请求 ID/载荷摘要另见 [F09 幂等物理持久化候选](sp08-idempotency-physical-mapping-20261106.md)。本记录不把“确定性文档 ID + `add`”接入地址记录、默认指针或任务事务，也不把它当成已验证的唯一性保证。

## 明确未选择的物理设计

- 集合名称、对象拆分、记录 ID 到 CloudBase `_id` 的映射、字段名与字段类型：未选择。
- owner 身份来源、owner 字段、服务器端安全规则和各读取/写入的强制授权路径：未选择或未证明。
- 地址簿读取、owner-scoped 单条读取、默认值解析的具体 SDK 调用、查询条件与索引：未选择；目标环境中的相关索引不存在已核验证据。
- 持久版本字段、初始值、递增规则、可信版本读取与并发条件写：未选择。
- 默认指针位置，以及并发设置/取消/删除时如何原子保证最多一个默认地址：未选择。
- 删除地址时的物理清理、历史任务快照关联策略及访问撤回实现：未选择。逻辑规则只要求不篡改既有任务快照。
- 地址、任务快照及相关个人信息的 E03 目的、保存期限、删除触发、注销处理与合法保留依据：未确认。
- 地址读写、默认指针、版本、幂等声明和原始结果之间的事务读写集与未知结果恢复：未设计或未实测。

详见配套 [JSON 记录](sp08-f09-address-book-physical-mapping-20261110.json) 的 `unresolved`。未决项不由“物理映射候选”一词推定为已解决。

## 验证方案与边界

配套专项回归检查以下内容：字段与 PRD/shared 合同相符；owner 归属与逻辑对象图一致；任务快照字段恰为四项；访问要求没有臆造接口、SDK 调用或索引；版本来源、默认并发唯一性、删除/清理及 E03 留存仍显式未决。配对 JSON/Markdown、shared 类型检查和工作区边界检查用于文档/代码一致性验证。

这些检查只验证本地来源映射与范围声明，不验证数据库权限、物理 schema、事务、并发、数据保留实施或产品行为。本次未访问或修改 CloudBase，不创建资源、不修改权限或预算。SP08 仍为 `in-progress`，A3-03 仍为 `HOLD`，SP09 仍为 `planned`，产品验收未通过。
