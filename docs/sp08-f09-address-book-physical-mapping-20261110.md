# SP08 F09 私人地址簿物理映射候选

日期：2026-11-15。状态：**来源映射已整理；逻辑拓扑 B、三类物理文档结构及 Owner 控制文档 ID 本地候选已由用户接受；SDK/目标环境运行时未验证**。

本记录把 PRD 已确认的 F09 字段、私有所有权、任务快照和现有 shared 合同整理为物理设计基线。它不是数据库迁移或 CloudBase 实测。`productAcceptancePassed=false`，`cloudMutationsPerformed=false`。

**物理 schema 只作为本地设计基线记录，未创建 CloudBase 集合、字段或索引。**本记录中的四字段任务快照只说明逻辑复制白名单，不表示任务侧物理存储已经实现。

## 范围和复用

- 业务来源为 [PRD 第 13.1 节 F09](prd.md#L701)、第 3.2 节及 TOOL04；逻辑视图和任务归属沿用 [对象归属图](sp08-object-ownership-map-20261105.md) 中的 F09 与 `selected-address` 快照。
- 四字段任务快照的决策来源是[进度记录中的 F09 任务地址快照增量](sp08-data-request-contract-progress-20261105.md#L302)：沿用用户已确认的条件性 A2 设计基线。
- 字段形状复用 [`private-address-book.ts`](../packages/shared/src/contracts/private-address-book.ts)；命令形状复用 [`private-address-book-command-digest.ts`](../packages/shared/src/contracts/private-address-book-command-digest.ts)。这些 shared 类型和函数描述逻辑，不定义数据库字段名、存储类型、接口或授权。
- 数据库平台边界复用 [SP08 数据库能力映射](sp08-database-capability-map-20261105.md)：事务仅为服务端 Node SDK 能力，事务内使用文档引用操作且最长 10 秒；唯一索引虽有文档说明，但缺失字段按 `null` 处理。官方[事务说明](https://docs.cloudbase.net/database/transaction)和[索引说明](https://docs.cloudbase.net/database/data-index)于 2026-11-10 复核。这些通用能力不能证明 F09 索引存在或满足默认唯一性。
- 不新增 SDK 或第三方库，也不决定 CloudBase 资源、集合、索引、安全规则或事务方案。

## 来源支持的逻辑字段

下表中的 `logicalName` 沿用当前 shared 合同；用户已接受将它们作为地址文档字段名的本地候选，尚未在目标环境创建或验证。

| 逻辑字段 | 来源支持的规则 | 当前 shared 合同 | 物理字段/类型 |
|---|---|---|---|
| `contact` | 必填，去首尾空白后 1–20 个 Unicode 码点 | `validatePrivateAddressBookText('contact', input)` | `contact: string` 候选 |
| `phone` | 必填，11 位 ASCII 数字；不证明号码控制权 | `validatePrivateAddressBookPhone(input)` | `phone: string` 候选 |
| `community` | 必填、非空；没有已确认的最大长度或村/社区允许值目录 | `validatePrivateAddressBookText('community', input)` | `community: string` 候选 |
| `detailAddress` | 必填，去首尾空白后 1–200 个 Unicode 码点 | `validatePrivateAddressBookText('detailAddress', input)` | `detailAddress: string` 候选 |
| `remark` | 选填，0–100 个 Unicode 码点；shared draft parser 将缺省值规范为空字符串 | `validatePrivateAddressBookText('remark', input)` | `remark: string` 候选；缺省值按 shared 规范化为空字符串 |

地址标识、owner 身份、持久版本和默认标记不是上述 PRD 地址文本字段。已接受的本地候选分别使用 `_id`、`accountId`、`version` 和 Owner 控制文档中的指针字段；实际账号主键由 SP09 定义，目标 SDK/环境尚未验证。

## 逻辑所有权和访问路径要求

F09 地址簿归“私人工具”模块，后续产品责任卡为 SP14。逻辑规则是**仅本人管理**，地址簿本身没有公开视图；必要运营角色不会因此自动获得解码地址的权限。用户已确认逻辑 Owner 表达为**服务端解析的已认证账号主体**，具体账号主键与平台身份映射待 SP09 定义。客户端提交的 owner/角色值不能作为授权事实，服务端必须从可信身份上下文取得操作者并限制每次读写；当前项目尚无 F09 身份实现证据。

| 逻辑操作 | 必须保留的边界 | 物理路径 |
|---|---|---|
| 本人创建、更新或删除地址 | 先核验可信操作者与地址所有权；更新/删除还要核对当前版本 | 本地候选：事务内按文档 ID 读取；未定义产品 API，实际 owner 强制尚未验证 |
| 为更新/删除读取地址 | 读取必须受同一可信 owner 范围约束，并核对当前版本；不能仅按客户端地址 ID 读取 | 本地候选：读取 `f09_address_entries.doc(addressId)` 后核对 `accountId` 和 `version`；运行时未验证 |
| 为任务选址读取地址 | 按可信 owner 范围读取当前地址，再生成四字段快照；任务选址没有独立的版本比较要求 | 本地候选：按地址文档 ID 读取并核对归属；任务侧物理快照仍由责任模块确定 |
| 读取/修改默认地址意图 | 用户已选择 owner 级单指针候选；其逻辑值为无默认值或一个地址 ID。指针是否指向现存且归属正确的地址仍须服务端核实 | 本地候选：`f09_owner_controls.defaultAddressId/defaultPointerRevision`；写栅栏与原子性未验证 |
| 选址并建立任务快照 | 只复制 `contact`、`phone`、`community`、`detailAddress`；不复制地址簿备注、地址簿 ID、owner 或默认标记 | 未选定。任务侧物理字段和访问策略仍须由具体任务合同确定 |

这些是从 PRD 操作与逻辑合同归纳出的**访问要求和本地物理候选**，不是已部署端点、SDK 适配器或实测权限。更新/删除命令的 `expectedVersion` 已在 shared 层限制为大于等于 1 的安全整数；版本读取和比较范围不扩展到任务选址。可信 owner-scoped 当前版本读取及原子条件写仍未证明。`makeDefault` 是命令意图，owner 级单指针候选不等于已验证的数据库唯一约束。

## 用户已确认的策略候选

- **默认地址：**选择 owner 级单指针；本地物理候选把指针放在 `f09_owner_controls.defaultAddressId`。并发设置、取消、删除时与地址记录保持一致的事务方式仍未证明。删除当前默认地址时清空指针且不自动提升其它地址，物理提交仍需验证。
- **默认地址并发：**同一 Owner 并发将不同地址设为默认时，冲突命令失败并刷新重试；shared 已要求独立期望修订号。本地物理候选通过每次变更写 Owner 控制记录的 `writeFenceId` 形成共同写目标，实际冲突检测和原子提交仍未验证。
- **版本：**新建地址版本从 `1` 开始；每次成功提交的 `update` 命令将版本递增 `1`；`delete` 先将命令 `expectedVersion` 与当前持久版本比较，再删除，不递增被删记录。本地候选字段为 `f09_address_entries.version`；可信读取路径、原子比较与写入仍未验证。
- **E03：**用户已确认逻辑生命周期触发：删除地址簿条目或注销账号后，停止复用并清理活动地址簿数据；任务快照与地址簿分开，仅在履约或争议仍需要时按角色限制访问，相关目的结束后删除。具体期限、法定/合同保留依据、备份及日志副本的删除传播仍未确认；不填天数。证据补齐前不处理真实地址簿或任务地址快照数据。
- **Owner 身份：**逻辑主体为服务端解析的已认证账号主体；`accountId` 是本地物理字段候选，具体账号主键和平台身份映射留待 SP09 定义。没有 F09 服务端身份/授权实现证据。

这些选择先前仅收敛逻辑策略；2026-11-13 用户另行接受了本地物理设计基线，仍不构成 CloudBase 资源创建或并发实现通过证据。

## 已确认的并发逻辑规则与未选实现

- 默认指针维护 Owner 范围内的逻辑修订号；读取默认值时也须向调用方提供对应修订号，可能改变指针的命令以 `expectedDefaultPointerRevision` 携带读取时的期望修订号，由服务端在原子边界内比较。该字段为大于等于 0 的 JavaScript 安全整数。
- `create(makeDefault=true)`、全部 `update` 和全部 `delete` 携带读取时的期望修订号；`create(makeDefault=false)` 不需要默认指针修订前置条件。保守地要求全部更新/删除命令携带，是因为 `update(makeDefault=false)` 可能清除当前指针，删除命令也可能删除当前默认地址。
- 逻辑修订号从 `0` 开始；默认指针值实际改变时递增 `1`，指针值不变时不递增。期望修订号不匹配时命令失败并返回冲突，调用方刷新默认值后再提交；服务端不得把旧意图静默改为覆盖新默认值。
- 当期望修订号已是 `Number.MAX_SAFE_INTEGER` 且命令会改变指针时，服务端须拒绝该写入，不得回绕修订号。shared 命令解析器现要求适用命令携带该字段并校验其非负安全整数形状；载荷摘要也包含该字段。
- 以上是已确认的逻辑命令前置条件及本地 shared 输入合同，不是物理存储或事务实现的选择。读取结果表达、物理字段和文档位置、服务端比较与事务接线、冲突/未知结果处理以及 CloudBase 运行时行为仍未决定或证明；数据库原子性仍未验证。

## 已接受的逻辑存储拓扑候选（2026-11-11）

用户接受候选 B 作为后续设计基线：地址簿条目按地址独立存储，并为每个逻辑 Owner 设置一条控制记录，用于表达默认地址 ID（或无默认值）及默认指针逻辑修订号。此决定只收敛记录拓扑候选，**不等于物理 schema 已选择或可实施**。

选择该候选的理由是它保留每条地址独立管理，同时让 Owner 级默认指针和已确认的修订号语义有单一逻辑归属；相较于把所有地址嵌入一个 Owner 文档，它不要求现在假定地址数量上限。相应代价是涉及地址与控制记录的写入需要验证跨记录原子性，并评估 Owner 控制记录成为并发冲突点的行为。

其它已比较的逻辑形态：

- **候选 A：Owner 聚合文档。**地址条目和默认指针放在同一 Owner 聚合中，状态聚合较直接；但 PRD 没有地址数量上限，聚合增长和集中写竞争尚无依据可评估，因此不作为当前基线。
- **候选 C：地址记录上的默认标记加唯一索引。**未采用。CloudBase 官方索引文档说明唯一索引对缺失字段按 `null` 处理；目前没有证据支持以未确认的空值/稀疏唯一行为实现“至多一个默认地址”。

该段描述的是逻辑拓扑候选在 2026-11-11 的范围；其后用户接受了本地物理字段、文档结构及 Owner 控制 ID 候选。SP09 账号主键映射及 E03 期限/依据继续未决；真实数据仍不得处理。实际 SDK、目标环境冲突结果、原子提交和访问授权均未验证。

## 已接受的物理文档设计基线（2026-11-13）

用户接受三类物理文档结构作为 SP08 的本地设计基线。以下集合名、字段名和事务路径是待实现候选，不代表资源已创建、SDK 接入已完成或线上行为已证明。

| 候选集合 | 每条文档的字段 | `_id` 候选与用途 |
| --- | --- | --- |
| `f09_address_entries` | `_id`、`accountId`、`version`、`createdAt`、`contact`、`phone`、`community`、`detailAddress`、`remark` | `_id` 是 ASCII 安全 `addressId`，字符集 `[A-Za-z0-9_-]+`；本地 Node adapter 默认使用 `crypto.randomUUID()` 生成 UUID v4，测试仍可注入确定 ID。CloudBase 文档 ID 的目标环境接受性及实际云函数运行时绑定未验证。`accountId` 是逻辑 Owner 字段，实际账号主键及可信映射归 SP09；`createdAt` 本地候选为服务端 Unix 毫秒时间。 |
| `f09_owner_controls` | `_id`、`accountId`、`defaultAddressId`、`defaultPointerRevision`、`writeFenceId` | 一 Owner 一文档；本地默认候选为 `owner_v1_` + 对字节序列 `F09 + NUL + owner-control + NUL + ${accountId}` 精确 UTF-8 编码后计算的小写 SHA-256 十六进制摘要。前缀加摘要固定为 73 个 ASCII 字符。 |
| `f09_command_idempotency` | `_id`、`payloadDigest`、`originalResult` | `_id` 复用现有版本化确定性幂等 ID 候选；不把地址草稿或 operationKey 明文放入记录字段。保留期仍待 E03。 |

`accountId`、地址 ID 和控制文档 ID 都不是授权凭证；服务端仍须从可信身份解析逻辑 Owner，并在每条目标文档读取后核验归属。地址列表在事务外按 `accountId` 查询；事务内仍只按已知 `_id` 使用 `doc` 读取。用户已确认的列表逻辑候选为：当前默认地址单独置顶，其余地址按 `createdAt` 降序，再按 ASCII 安全 `addressId` 降序打破同毫秒并列；分页使用 `(createdAt, addressId)` 键集游标。ID 字符集候选为 `[A-Za-z0-9_-]+`，shared 字符串比较在该 ASCII 子集上与 ASCII 顺序一致；CloudBase 官方说明系统 `_id` 字符串按 ASCII 顺序排序，但目标环境对自定义 ID 的接受性仍未运行时验证。`createdAt` 当前本地候选为服务端生成的非负安全整数 Unix 毫秒值，更新时保持不变。候选复合索引为 `accountId ASC, createdAt DESC, _id DESC`。本地 Node SDK 查询表达式已有适配器和专项测试；目标环境接受性、索引可用性与执行计划仍未验证。shared 排序 helper 与列表编排校验逻辑不自行执行数据库查询或授权。

### Owner 控制文档 ID 本地候选（2026-11-15）

用户接受在本地适配器中默认使用 `owner_v1_` + 小写 SHA-256 十六进制摘要，摘要输入是精确 UTF-8 字节序列 `F09 + NUL + owner-control + NUL + ${accountId}`。实现拒绝空白字符串；对其余 `accountId` 不做 trim 或 Unicode 归一化后再哈希。候选固定 73 个 ASCII 字符。摘要提供计算上的碰撞抵抗，不代表数学上绝无碰撞；该可重复、可关联的伪名 ID 不是匿名化结果，也不是授权凭证。

命令适配器和列表适配器默认调用同一 helper，仍保留可注入覆盖以便测试。专项测试覆盖固定摘要向量、同一输入稳定、不同样例输入不同、空值拒绝及两处适配器共用映射。SP09 尚未确定实际 `accountId` 主键/映射；CloudBase 对该候选 ID 的接受性、部署运行时绑定和实际服务端效果仍未验证，因此不得据此创建资源或宣称运行通过。

列表页读取 Owner 默认指针并单独解析置顶地址；后续游标包含读取时的默认指针修订号。续页查询前若修订号已变化，返回 `stale-cursor` 并要求刷新；每次地址页查询后再读取一次 Owner 控制记录，若修订号变化，同样丢弃整页并返回 `stale-cursor`，第一页也适用。成功查询因此增加一次控制记录读取。此为本地 shared 编排的乐观前后复核：它依赖所有默认指针变化都递增修订号及存储读取一致性；不构成数据库快照或 CloudBase 并发一致性的证明。

### F09 命令事务候选路径

CloudBase 官方事务资料说明事务仅面向服务端 Node SDK，事务内可用 `get/add/delete/update/set`，但文档读取限 `doc`、不支持 `where`，事务最长 10 秒。基于此约束，候选读写顺序为：

1. 事务内处理确定性幂等文档：若已存在，校验载荷摘要并返回已存原结果；若不存在，按现有 `add` 候选争取唯一声明。`add` 并发竞争、重复 ID 错误映射及原结果回放仍需目标版本实测。
2. 按可信 Owner 派生的控制文档 `_id` 读取 `f09_owner_controls`；控制记录存在且默认指针非空时，再按指针 ID 读取并核验目标地址存在、格式有效且属于同一 `accountId`。后续 `update/delete` 若目标地址就是该指针目标，复用同一事务中已校验的读取结果；否则按命令地址 `_id` 独立读取。首次创建可在同一事务建立默认指针 `null`、修订号 `0` 的控制记录。并发首次创建的冲突/重入行为未证明。
3. `update/delete` 对命令目标核对 `accountId` 和持久 `version`；`create` 使用调用事务前生成且在事务回调重试间保持稳定的地址 ID。
4. 调用 shared 纯 mutation planner；在同一事务写地址文档、Owner 控制文档和幂等原结果。删除不级联改写既有任务快照；具体关联快照的授权与清理由任务所属模块处理。
5. 每条地址变更都更新控制文档的 `writeFenceId`，即使默认指针逻辑值未变也写控制文档，以候选方式使同一 Owner 的竞争命令相交于同一文档。该字段不改变 `defaultPointerRevision`：只有默认地址 ID 变化时，逻辑修订号才递增。`writeFenceId` 由服务端在事务前生成并在重入回调间复用；实际写锁冲突与重试结果仍未验证。

所有事务内的步骤须使用同一 transaction/session，禁止把外部调用放入可能重入的事务回调。上述是候选读写集，不替代 R2.2 对所有 SDK Promise/session 终态的证据要求；冲突事务终态不明时不得读回、对账、清理或重发。

### 本地纯文档 codec（无数据库调用）

已按接受的字段基线新增 shared 记录类型和云函数适配器纯函数：shared 类型位于 `packages/shared/src/contracts/private-address-book-physical-documents.ts`，编码/解析位于 `apps/cloud-functions/src/adapters/private-address-book-documents.ts`。地址记录包含 `createdAt` 候选，校验为非负安全整数 Unix 毫秒；create 由注入的服务端时钟候选产生，更新 patch 不覆盖该值。codec 规范化地址草稿，并对合成存储对象校验精确字段、版本/时间/修订号、幂等摘要及 F09 原结果白名单；成功结果只接受地址 ID、版本和默认指针字段，错误只接受已确认的稳定映射，拒绝额外地址草稿等字段。不推导 Owner 控制文档 ID，不读取或写入数据库，不验证身份归属，不执行事务。对应测试只加载本地 TypeScript 并使用合成数据。

### SDK 中立地址列表编排与物理读取 seam（本地模拟）

新增 `packages/shared/src/contracts/private-address-book-list.ts`：在已经提供的记录集合上，将匹配默认 ID 的条目置顶，其余按 `createdAt DESC, addressId DESC` 排序；提供严格游标形状解析和“游标之后”判定。`createdAt` 的 Unix 毫秒编码、ID 并列次序和 `(createdAt, addressId)` 游标是本地候选，不是已经确认的 CloudBase 字段类型或查询 API。该 helper 不取页、不读取默认指针、不验证 Owner，也不证明数据库查询排序。

现有 `packages/shared/src/application/private-address-book-list-service.ts` 提供 shared 列表编排，`apps/cloud-functions/src/adapters/private-address-book-address-list-store.ts` 提供本地物理文档映射。每页查询前读取 Owner 控制记录；续页修订不匹配时，在地址查询前返回 `stale-cursor`。查询端口接收可信解析出的 `accountId`、默认项排除 ID、键集边界和 `pageSize + 1` 上限。成功取得页面后再读控制记录复核修订号；变化时丢弃页面并返回 `stale-cursor`，第一页也适用，成功查询每页多一次控制记录读取。shared 服务还校验游标形状、返回条目的 ID/时间、严格顺序、重复与默认项泄漏，并生成下一页游标。物理适配器用现有精确 codec 校验控制文档及列表结果，拒绝格式错误或属于其它 Owner 的记录。

新增 `apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts`：将 `accountId`、可选默认 ID 排除和 `(createdAt, _id)` 键集边界组合为 CloudBase Node SDK `where` 条件，按 `createdAt DESC, _id DESC` 排序并使用端口传入的 limit；拒绝非法查询参数、缺失/非数组 data 和超出 limit 的结果。CloudBase 查询文档列出的 `limit` 上限为 1000（[查询数据](https://docs.cloudbase.net/api-reference/webv3/database/fetch)）；由于列表会多取一条判断是否有下一页，该适配器向 shared 入口提供最大 pageSize 999。shared 存储端口通过通用 `maxPageSize` 能力声明上限，shared service 在任何持久读取前拒绝超过该值的 pageSize，不把 CloudBase 常量写入 shared。该查询适配器不提供可信身份解析，也不证明目标数据库实际接受查询。

新增 `apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts`：将允许的三类 F09 集合与非空文档 ID 接到锁定 Node SDK 的 `collection(name).doc(id).get()`。本地锁定包源码 `@cloudbase/database@1.4.3` 显示非事务 `get()` 从 `res.data.list` 解析文档并返回 `data` 数组；官方[按文档 ID 查询说明](https://docs.cloudbase.net/api-reference/webv3/database/fetch)展示同一读取方式和数组结果。读取器将单元素数组映射为文档、空数组映射为 `null`，拒绝畸形或多元素结果，并原样传播 SDK 错误。该约定只用于列表读取 seam 的非事务调用；事务 session 的读取结果与终态规则仍按事务合同单独处理。合成测试验证以上映射和与列表查询适配器的组合调用次序，不发出 SDK 网络请求。

专项测试 `tests/sp08-f09-cloudbase-list-query-adapter.test.cjs` 使用锁定 SDK 的命令对象和合成集合，检查完整续页过滤条件及排序/limit 调用，并覆盖无效输入、畸形响应和超量响应。新增组合测试 `tests/sp08-f09-cloudbase-list-query-integration.test.cjs` 把查询端口和单文档读取适配器接入物理列表适配器，使用两页合成数据验证控制文档读取、默认地址读取、查询前后修订复核、默认地址置顶、lookahead 游标和超限 pageSize 在读取前被拒绝。另有 `tests/sp08-f09-cloudbase-document-reader.test.cjs` 覆盖 SDK 结果形状与错误传播。测试里的 `get()` 是假集合/文档方法，不触发 SDK 请求；另有序列化测试通过真实 SDK Query builder 但不调用 `.get()`。没有访问 CloudBase 或新增依赖。

这里的“SDK 中立”只表示读取由注入端口承接：**端口实现必须自行保证查询始终按 `accountId` 过滤、按游标过滤并返回正确排序**。查询前后的修订号相同仅在存储读取一致且每次指针变化均递增修订号时，为该区间提供乐观复核；不能替代数据库快照或目标 CloudBase 一致性证据。

新增 `tests/sp08-f09-address-list-sdk-query-serialization.test.cjs`，用锁定的 `@cloudbase/node-sdk@3.18.7` / `@cloudbase/database@1.4.3` 本地 Query builder 与 no-network request stub，核对首屏和续页过滤条件、`createdAt DESC, _id DESC` 与 `pageSize + 1`。续页游标 OR 的第二支将 `_id != defaultAddressId` 与 `_id < cursor.addressId` 编为同字段 `$and`；Unix 毫秒时间在 SDK EJSON 中编码为 `$numberLong`。测试不调用 `.get()`，不发起网络/数据库请求。它证明锁定本地 SDK 能构造并序列化候选请求形状，但不证明 CloudBase 服务端接受该组合、`$numberLong` 对应字段的存储/排序语义、索引命中、目标环境执行计划、授权隔离或并发一致性，也不构成产品验收证据。没有新增依赖。

复用调查：项目内没有 F09 列表查询合同或键集游标实现；复用现有 shared 合同、精确文档 codec、锁定 CloudBase SDK、TypeScript 与 `node:test`，未新增第三方依赖。官方资料展示跨字段游标 OR 与复合排序/索引的一般模式；本地专项测试核对锁定 Node SDK 的序列化表达及排序/limit builder 结果，并以合成集合验证适配器调用形状和拒绝路径。未发现 `startAfter` 游标方法，因此采用显式键集过滤条件。候选查询字段与方向仍非目标环境索引或执行计划证据；服务端行为保留未验证。

本轮已新增本地 CloudBase Node SDK 地址页查询适配器，但没有发出真实数据库请求，也没有改变 A3-03 HOLD。集合、索引、服务端查询接受性、权限、事务 session 与 Promise 终态、并发、提交结果、未知结果恢复和实际数据留存仍未验证。

### SDK 中立 F09 物理命令适配器（本地模拟）

已新增 `packages/shared/src/contracts/private-address-book-record-store.ts` 的事务存储 seam，以及 `apps/cloud-functions/src/adapters/private-address-book-command-store.ts` 适配器。适配器复用 shared 命令服务和 mutation planner，将幂等 claim/结果、Owner 控制记录、地址读取与 create/update/delete 映射到接受的三类集合；`accountId` 解析和事务读写能力通过依赖注入，Owner 控制 ID 默认使用共享的本地候选 helper，同时保留测试覆盖点。地址 ID 与 `writeFenceId` 提供 Node `crypto.randomUUID()` 默认生成器，同时保留确定性测试注入点。

`writeFenceId` 在进入事务前按命令生成一次；若事务回调在已确认前次 session 终止后重入，该命令复用同一个值。合成测试覆盖默认 UUID v4、注入生成失败时不进入事务，以及回调重入时只生成一次并复用。该本地生成与编排证据不证明目标 CloudBase 的冲突检测、session 终态或原子提交。

新增 `apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-document-reader.ts`，把一次受限集合的单文档读取委托给传入的事务对象 `transaction.collection(name).doc(id).get()`，并要求 `getTransactionId()` 返回非空值。锁定 `@cloudbase/database@1.4.3` 源码显示 `Transaction.collection()` 将事务 ID 传入文档引用，事务态 `DocumentReference.get()` 返回 `{ data: documentOrNull, requestId }`；CloudBase 官方[事务文档](https://docs.cloudbase.net/database/transaction)也使用此读取链并检查 `data`。适配器只把 `data` 中的对象或 `null` 映射为 shared 存储端口值，并传播读取异常。

新增 `apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts`，复用已有 `cloudbase-add-result.ts` 的单文档添加回执校验，并将 add/set/update/remove 映射为 shared 事务端口的 add/set/update/delete。整条 set 记录会先校验 `_id` 与目标一致，再从字段中剥离 `_id`；SDK 若以 fulfilled error-shaped result 返回、添加回执 ID 不匹配、set 未确认更新/目标 upsert、update/delete 数量不是 1，都会以稳定内部错误拒绝。CloudBase 官方[事务文档](https://docs.cloudbase.net/database/transaction)说明了事务内支持的文档操作；具体 SDK 调用和回执字段依据锁定 SDK 源码。合成测试及锁定 SDK 的本地请求桩验证调用/序列化；该 CRUD 适配器本身不实现事务生命周期，生命周期由独立 runner 注入；这些本地证据不能替代 A3-03 门禁。

`tests/sp08-f09-cloudbase-command-operations-integration.test.cjs` 将事务 CRUD、手动事务 runner 和 F09 命令适配器组合在内存事务门面上，覆盖创建默认地址的读写顺序、结果持久化、写回执异常时经 runner 回滚并丢弃局部写入，以及模拟 commit 已落地但响应丢失后只返回 unknown 且不再读取/重试。它只证明本地组件接线与本地事务模拟，不证明 CloudBase 原子性。

结果映射遵循既有 `CommandResult.status = unknown`：F09 CloudBase 物理命令适配器只把 runner 的稳定终态不明错误转换为 `{ kind: 'unknown', result: { status: 'unknown', requestId } }`。这不会宣称命令失败或成功，也不会查询原请求、重放、读回或清理；只完成未知结果的安全呈现。按 QI04/BA04 查询原请求的服务路径尚不存在，且仍须等待可证明的 session 终态与幂等记录一致性证据。

另核对锁定 `@cloudbase/database@1.4.3` 的 `transaction/index.js`：`runTransaction` 成功路径 `await callback` 后 `await commit`，然后返回回调值；当捕获到 `DATABASE_TRANSACTION_CONFLICT` 且尚有次数时，源码递归创建并初始化新的 Transaction 再调用回调。该分支在开始下一次尝试前没有显式调用前一事务的 `rollback()`；本地请求桩观察到新 transactionId，但没有 abort 请求。失败尝试对应的服务端 session 是否已因冲突终止，公开文档/SDK 本地实现不足以证明，所以 F09 不使用该自动重试 wrapper。

用户已选择手动 `startTransaction` / `commit` / `rollback`，不自动重试。新增 `private-address-book-cloudbase-transaction-runner.ts`，并作为物理命令适配器 `runAtomic` 依赖的可注入实现：每次只启动一个事务、回调只执行一次；回调拒绝时等待 rollback Promise，并同时要求 SDK 事务对象 `aborted` 标记和无错误码回执；成功路径等待 commit Promise，并同时要求 `commited` 标记和无错误码回执。启动、提交或回滚的结果不明时返回稳定 `CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN`；提交结果不明时不补发 rollback，任何不确定终态都不读回、不清理、不重试。无网络专项测试覆盖这些分支，并以锁定 SDK 的本地 request stub 核对 start/commit/abort 调用顺序。

上述判断使用锁定 SDK 的可观察 Promise 终态、事务对象状态标记及回执形状作为本地适配器约束。**这不证明目标 CloudBase 对每种网络断连、服务端冲突或响应丢失都能提供相同终态保证**；目标环境 session 终态、提交/回滚效果、事务并发与服务端冲突行为仍未实测。A3-03 继续 HOLD。

纯合成 in-memory 测试覆盖创建、更新、删除默认项时不提升其它地址、跨 Owner 隐藏为 not-found、拒绝缺失或跨 Owner 的默认指针目标、同键重放/载荷冲突、错误后不读回，以及回调重入时复用地址 ID 和 write-fence。回调重入用例只在合成夹具中显式模拟“前一事务已确认终止”，不构成任何真实 SDK session/Promise 终态证据。事务 runner 本地测试验证一次回调、手动提交/回滚、不自动重试，以及终态不明时停止；SDK request stub 只验证锁定 SDK 的本地 start/commit/abort 请求。**这些是本地编排和 SDK 源码形状证据，不是 CloudBase 原子性、冲突处理或目标 session 终态证据。**F09 Owner ID 的本地编码候选已于 2026-11-15 选定；可信身份来源、CloudBase 对候选 ID 的接受性、目标列表索引与同请求结果查询/恢复仍未证明；A3-03 保持 HOLD。

按当前源码逐个事务回调估算的**抽象存储端口调用数**如下，不含 `runAtomic` 事务控制操作、回调重入或 SDK 内部操作，也不是 CloudBase SDK 上界；F09 尚无单独数值预算：

| 路径 | 每次回调的端口调用数 | 说明 |
|---|---:|---|
| 已有幂等记录：重放或载荷不匹配 | 1 | 只读幂等记录 |
| 新建，当前默认指针为空 / 非空 | 6 / 7 | 非空时多读一次默认地址目标 |
| 更新或删除，指针为空 | 7 | 读取幂等、Owner 和命令目标，并执行三项写入 |
| 更新或删除，指针非空且目标相同 / 不同 | 7 / 8 | 相同则复用已验证读取；不同则分别读取 |
| 默认指针目标缺失或归属不符 | 5 | 保存失败结果，不写地址或 Owner 控制记录 |

以上是本地控制流估算。目标 SDK 的完整操作上界仍需具体接线并证明回调次数与事务终态。

## 四字段任务快照

确认的快照字段恰为四项：`contact`、`phone`、`community`、`detailAddress`。备注与地址簿元数据不进入任务快照；地址簿后续编辑或删除不得回写既有任务。现有 shared 投影只证明本地字段白名单与脱离引用的纯逻辑，不证明任务侧持久化、各方访问、结束后的撤权、留存或删除。

幂等请求 ID/载荷摘要另见 [F09 幂等物理持久化候选](sp08-idempotency-physical-mapping-20261106.md)。本地物理候选将确定性文档 ID + `add` 用于新建幂等声明，并把载荷摘要、原结果与地址/默认指针写入放入同一事务候选读写集；这不证明目标环境唯一性、冲突错误映射、原子性或恢复语义。

## 仍未定案或未验证的物理细节

- 集合名称 `f09_address_entries`、`f09_owner_controls`、`f09_command_idempotency` 及字段/类型仅是已接受的本地候选基线；线上资源未创建，schema 仍未在目标环境验证。
- 地址 ID 已由 Node `crypto.randomUUID()` 默认生成，并符合 ASCII 安全字符候选；`writeFenceId` 已有同一生成器的每命令默认值，并通过合成测试检查生成失败不进入事务、回调重入复用。Owner 控制文档 ID 已选定本地默认候选：版本化、域分隔 SHA-256；`accountId` 主键与可信平台映射由 SP09 定义。以上不证明 CloudBase ID 接受性、冲突行为或事务原子性。
- 逻辑 Owner 主体已确认；具体账号主键与平台身份映射待 SP09 定义。当前请求的可信身份上下文、物理 owner 字段、服务器端安全规则和各读取/写入的强制授权路径：未实现或未证明。
- 地址簿列表排序/键集语义和 `createdAt` 毫秒时间候选已记录；shared 编排、注入式物理读取 seam、锁定 Node SDK 查询适配器和按 ID 单文档读取适配器已在本地实现。复合索引候选为 `accountId ASC, createdAt DESC, _id DESC`。本地代码与测试已验证 trusted owner scope 到 `accountId` 的解析、Owner 控制/默认地址归属校验、查询中的 `accountId` 过滤与默认项排除、键集条件、降序排序和 `pageSize + 1`，以及返回行归属/顺序/游标边界校验。该证据只覆盖本地编排、合成集合和锁定 SDK 序列化形状；CloudBase 服务端接受性、时间字段实际存储与排序语义、目标环境索引和执行计划仍未验证。
- 持久版本的本地字段候选为 `f09_address_entries.version`；用户已确认新建从 1 开始、每次成功更新递增 1、删除前核对 `expectedVersion`。可信 Owner 范围读取、服务端原子比较/写入及目标 CloudBase 验证仍未完成。
- Owner 级单指针及 `expectedDefaultPointerRevision` 已由用户确认；本地候选将指针、修订号和 `writeFenceId` 放在 Owner 控制文档中。服务端冲突检测，以及并发设置/取消/删除时地址记录和指针如何原子一致仍未验证。
- 删除地址时的物理清理、历史任务快照关联策略及访问撤回实现：未选择。逻辑触发已确认，但不能证明实际删除或访问撤权。
- 地址簿条目删除/账号注销后停止复用并清理活动数据；任务快照在履约或争议仍需要时受限保留、目的结束后删除：逻辑触发已确认。具体期限、法定/合同保留依据及备份/日志删除传播仍未确认，不填天数。
- 地址读写、默认指针、版本、幂等声明和原始结果之间的候选事务读写集已列出；目标 SDK 的提交/重试/冲突终态、未知结果恢复和完整原子性仍未实测。

### 当前范围澄清

- **村/社区目录：**PRD F09 仅要求该字段必填，没有规定允许值目录、权威来源或最大长度。当前按必填文本处理，不增加目录约束；这不是 F09 阻塞项。只有 PRD 变更时才重新评估。
- **联系电话控制权：**PRD F09 明确该字段不声称已验证控制权。当前按 11 位数字处理，不增加短信验证码流程，也不宣称号码已验证；这不是 F09 阻塞项。只有 PRD 变更时才重新评估。

详见配套 [JSON 记录](sp08-f09-address-book-physical-mapping-20261110.json) 的 `scopeClarifications` 与 `unresolved`。未决项不由“物理映射候选”一词推定为已解决。

## 验证方案与边界

配套专项回归检查以下内容：字段与 PRD/shared 合同相符；Owner 归属与逻辑对象图一致；任务快照字段恰为四项；已接受的三类文档结构、Owner ID 摘要候选、`createdAt` 编码、地址 ID 与 writeFence 默认生成、生成失败与回调重入复用、列表排序/游标纯函数、锁定 SDK 查询/事务 CRUD 序列化和事务 runner 源码桩测、本地 CloudBase 查询/事务外文档/事务内文档读取及命令组合适配器、纯 codec、SDK 中立物理命令适配器和候选读写路径在 Markdown/JSON 一致；SP09 主键映射、CloudBase 对候选 ID/查询的接受性、索引存在性/命中、冲突后真实 session 终态、真实提交/回滚、版本/默认指针原子性和物理删除清理仍显式未验证；F09 逻辑删除触发须体现用户确认，具体期限、法定/合同保留依据与备份/日志删除传播继续未决且不填天数。配对 JSON/Markdown、合成排序/游标、SDK 序列化、适配器、codec 专项测试、shared/云函数类型检查和工作区边界检查用于本地验证。

这些检查验证本地来源映射、记录形状和纯函数行为，不验证数据库权限、目标环境 schema、事务、并发、数据保留实施或产品行为。本次未访问或修改 CloudBase，不创建资源、不修改权限或预算。SP08 仍为 `in-progress`，A3-03 仍为 `HOLD`，SP09 仍为 `planned`，产品验收未通过。
