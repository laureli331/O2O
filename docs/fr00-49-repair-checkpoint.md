# FR00-49 维修链路 2026-12-31 检查清单

12/31 是真机修复检查点，非上线日期。OPPO 验证挂起，A3-03 保持 HOLD，FR01 未放行。本轮核对仓库、离线测试及正式管理面只读观察，无云写入、业务云函数调用、部署或外发。

## 映射与权限证据

| 对象 | 仓库事实或候选 | 目标环境需核实 |
| --- | --- | --- |
| 身份与控制 | 复用 `sp09_wechat_bindings`、`sp09_identity_qualifications`、`sp09_account_controls` 的本地适配 | FR00-27 已有目标环境只读资源清单，不能证明当前账号绑定、资格或函数权限。核对可信来源、有效绑定、资格与控制版本，不修改既有账号 |
| 需求与申请 | `sp08_tx02_local_demands`、`sp08_tx02_local_applications` 为本地候选。发布初始化 `applicationIds`，申请事务追加并确认更新一条 | 正式物理名、主键、有效申请唯一约束、字段与写入口、名单并发更新均待证 |
| 私密与幂等 | FR00-29 提议 `sp08_fr00_26_demand_private_candidate`、`sp08_fr00_26_application_private_candidate`、`sp08_fr00_26_idempotency_candidate`，由调用方注入 | 三者均未证为正式集合。幂等按账号、操作、对象、原键派生稳定文档 ID，核对载荷摘要。验证实际 create-only 和回执 |
| 成交与回执 | 仓库映射 `sp08_selection_trades`、`sp08_selection_receipts`。成交按对象与轮次稳定派生，拟建 `(objectId ASC, round ASC)` 唯一索引。回执按可信账号、需求、操作和原键派生 | 仓库映射不等于目标已部署。核实物理索引及竞争冲突、成交与状态/佣金/回执同事务 |
| 授权与通知 | `sp08_tx02_local_grants`、`sp08_tx02_local_outbox` 为本地候选。可选 `sp08_tx02_local_notices` 单独核准 | 正式名称、授权撤销、通知投递和索引待核实。不得把候选名当已部署资源 |
| 权限 | FR00-29 提议候选集合 `ADMINONLY`，公开返回最小投影，私密字段只经授权读取 | 既有 SP09 历史 ACL 不能外推。逐集合核对 ACL、客户端直读写拒绝、函数 IAM 与逐请求来源；集合 ACL 不证明仅指定函数可用 |

物理映射依据 [TX/BI 映射](sp08-tx-bi-source-mapping-20261111.md)、[FR00-29 授权单](fr00-29-repair-isolation-approval.md)。FR00-27 的隔离环境历史清单是 10 集合、8 函数，不能当作当前状态或上述候选已存在的证明。不得将其他环境的索引或权限外推。

正式环境 `env-d9gvgjzzu8f34092e` 的最新只读管理面结果为 5 个集合，分别是 `sp09_account_controls`、`sp09_free_ai_dedup_months`、`sp09_identity_cleanup_results`、`sp09_identity_qualifications`、`sp09_wechat_bindings`。listCollections 请求 ID 为 `ce2331fe-c8f5-4fe3-8eae-625dea1076b9`。listIndexes 请求 ID 为 `a09e3a49-421d-429c-9bd8-c73a04f3593a`，确认绑定集合的 `appId_openId_unique` 为 appId、openId 升序唯一索引。

函数清单共 4 个，只有 `sp09IdentityReceiptJob`、`sp09IdentityWithdrawal`、`sp09SyntheticEnrollmentNode20`、`sp09SyntheticEnrollmentOnce`。清单未见 TX02 正式集合或入口，CLI 不返回实时 ACL。此观察只证明指定环境管理面结构，不证明微信原生绑定、调用或运行成功。

## 检查点验收

现行真机待验、证据和审批边界见 [FR00-107](fr00-107-repair-device-checkpoint.md)。

- 本地已有 FR00-26 的写入组合、FR00-28 的名单衔接及 FR00-48 的维修发布、两人申请、竞争选人和原键查回回归。SDK 请求桩只证明本地编排。
- 待目标 PG 实证需求轮次唯一约束、同需求并发追加、两次选人竞争仅一笔成交、跨集合提交/回滚和回执终态。失败不得留下部分成交、授权、通知或回执。未知终态停止写入，用原键和原载荷由原授权主体只读查回，异载荷拒绝。
- 待核实真实入口、AppID/EnvID、可信逐请求来源、A/B 有效绑定与资格及第三账号拒绝。按授权范围验证真机发布→申请→选择→查回，核对对象、轮次、版本、脱敏请求 ID 与时间。未登录/第三账号直读写私密和幂等集合应拒绝。
- [FR00-41](fr00-41-two-stage-source-gates.md) 的条件授权仅限挂起的 OPPO B 来源探针，不覆盖维修真机。维修真实 PG 和真机验收须独立审批。未知状态停止，不自动重试或清理。清理仅限独立批准的本轮对象，既有记录不删。解除 HOLD 未完成。

## 本地复验

Node 20.19.3 下列七个测试文件共 99 项通过、0 失败。命令在仓库根目录执行。

```powershell
& '.\.codex-validation-node20.19.3\node-v20.19.3-win-x64\node.exe' --test tests/fr00-49-repair-checkpoint.test.cjs tests/fr00-26-request-writes.test.cjs tests/fr00-22-selection-sp09.test.cjs tests/fr00-25-release-candidate.test.cjs tests/sp08-selection-acceptance-probe.test.cjs tests/sp08-selection-acceptance-cloud-entry.test.cjs tests/first-release-plan.test.cjs
```
