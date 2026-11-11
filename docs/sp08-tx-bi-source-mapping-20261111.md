# SP08 TX/BI 合同覆盖与物理映射状态

日期：2026-11-11
状态：合同条目已纳入索引；物理映射仍未完成。
来源合同：[后端架构合同](backend-architecture-contract-20261103.md) §5、§6。

## 边界

本索引完整列出后端合同的 TX01–TX12 和 BI01–BI10，并保留各项原有合同文本及 `not-executed` 产品结果。它只用于追踪合同覆盖状态，不是数据库设计或实施记录。

当前源码没有业务数据库访问层。已有的 F09 幂等构件是局部候选与纯逻辑辅助，不足以推导其他业务读写。F09 特定构件 does not define physical collections, fields, indexes, SDK calls, or transaction read/write sets。所有条目的 `physicalMappingStatus` 均为 `not-mapped`；物理读写集、约束均为空值。

本索引不选择物理集合、字段、索引或 SDK API，不推断事务读写集，也不提出云端试验步骤或调整验收预算。所有产品结果仍为 `not-executed`；产品验收未通过；没有操作 CloudBase。

## 事务覆盖

| ID | 合同场景 | 物理映射 | 产品结果 |
| --- | --- | --- | --- |
| TX01 | 接受任一副作用命令 | 未映射 | 未执行 |
| TX02 | 正式选人/闲置确认 | 未映射 | 未执行 |
| TX03 | 费用/内容/延期确认 | 未映射 | 未执行 |
| TX04 | 正常结束与异议/保护 | 未映射 | 未执行 |
| TX05 | 形成主计佣 | 未映射 | 未执行 |
| TX06 | 实收与抵付/多收 | 未映射 | 未执行 |
| TX07 | 退款申请与确认 | 未映射 | 未执行 |
| TX08 | 领券与核销 | 未映射 | 未执行 |
| TX09 | 广告区间占用/释放 | 未映射 | 未执行 |
| TX10 | 评价与修改/回应 | 未映射 | 未执行 |
| TX11 | 审核通知与入驻窗口 | 未映射 | 未执行 |
| TX12 | 实际成功出账 | 未映射 | 未执行 |

## 不变量覆盖

| ID | 合同不变量 | 物理映射 | 产品结果 |
| --- | --- | --- | --- |
| BI01 | 命令幂等 | 未映射 | 未执行 |
| BI02 | 正式承接 | 未映射 | 未执行 |
| BI03 | 主计佣 | 未映射 | 未执行 |
| BI04 | 账单 | 未映射 | 未执行 |
| BI05 | 付款/退款 | 未映射 | 未执行 |
| BI06 | 评价 | 未映射 | 未执行 |
| BI07 | 活动券 | 未映射 | 未执行 |
| BI08 | 广告 | 未映射 | 未执行 |
| BI09 | 通知 | 未映射 | 未执行 |
| BI10 | 权限关联 | 未映射 | 未执行 |

TX01 与 BI01 仅附注 F09 局部证据边界：确定性 ID、`add` 回执适配器和纯决策辅助不映射通用 TX01，也不证明 BI01 的可信范围、载荷绑定、原结果回放、事务原子性或端到端约束。

## 源码证据范围

- `apps/cloud-functions/src/adapters/cloudbase-add-result.ts`：校验 `add` 回执形状；未接入业务事务。
- `apps/cloud-functions/src/adapters/sha256-utf8.ts`：本地 Node SHA-256 UTF-8 适配器；不证明托管运行时或数据库行为。
- `apps/cloud-functions/src/application/private-address-book-idempotency.ts`：F09 纯决策辅助，不执行持久读取或写入。
- `apps/cloud-functions/README.md`：记录当前无 CloudBase SDK 依赖、可部署入口及生产配置。

这些源码与文档不能替代 CloudBase 目标环境的运行时证据。此索引本身不授权云端测试。

## 项目门禁

- SP08 仍为 `in-progress`；本索引不代表阶段完成。
- A3-03 remains HOLD；调用来源、备用拒绝机制、门闸预算和事务 session 终态等门禁未关闭。
- SP09 仍为 `planned`。
- 产品验收未通过。

下一步须先由 SP08 范围内的后续工作确定可审查的物理映射输入与实施授权边界；本索引不预先选择其 schema 或云端验证方案。
