# FR00-152 跑腿独立案件抵扣本地验收

## 核准依据

依据 [PRD 第8.2节](prd.md#82-形成月份与更正)、[R03 抵扣来源](prd.md#t-credits)、[案件动作](prd.md#t-caseactions) 与 [TX12 出账](prd.md#op-job-issuebill)。复用 [FR00-151](fr00-151-errand-billing-adjustments.md) 的交易绑定、锁定费率、核准更正链、账号写控制和 [抵扣分配](../packages/shared/src/application/bill-credit-allocation.ts)。仅使用仓库现有依赖，按现有 TypeScript 配置验证。

[本地适配](../apps/cloud-functions/src/adapters/errand-billing-local.ts)按受益账号读取核准动作，按案件核对唯一动作及更正记录。[证据校验](../packages/shared/src/application/case-credit-evidence.ts)要求核查案已结案，目标为已核实的跑腿主计佣，受益人由缴佣账号确定。核准时刻不得早于结案或计佣形成时刻。单案金额为正整数分，上限取核准时已批准更正链的最终佣金。

合成证据使用 `credit.approved`、`credit.approve` 和授权目标列表 `commissionIds`，核对审批账号、理由、目标、金额与授权有效期。授权起点含当刻，撤回时刻起失效。已有更正记录、重复动作、缺证或账号与金额不一致拒绝。案件来源的确定性抵扣键只取来源类型和案件 ID，沿用原更正抵扣键。

## 归集与恢复

[月度事务](../packages/shared/src/application/errand-billing.ts)按核准时刻的北京时间归月。独立抵扣只记抵扣和分配，抵本期计入既有抵扣使用额。空账期按账号和月份保存独立回执，记录金额、抵扣与分配标识。回执随抵扣、历史应缴及分配一并提交。内部原键只读查询返回回执，重复作业核对来源后查回原结果。本人账单明细可追溯实际分配及余额。

## 本地验证

[网关回归](../tests/fr00-22-selection-sp09.test.cjs)覆盖结案前核准、越权、缺证、单案上限、同案重复、与更正冲突、账号错配和撤权边界。北京时间月末前 1 毫秒核准 38 分，先抵旧账 37 分再抵 1 分。次月零点核准的 37 分进入次月。注入抵扣、分配及回执写入失败，核对事务回滚。提交响应丢失后原键零写入查回，重复执行无新增分配，空账期无账单和新期限。

[账务回归](../tests/fr00-151-errand-billing.test.cjs)覆盖并发重复、暂缓跳过和跨月结转。核准 80 分抵历史应缴 50 分，结转 30 分。下月来源净额 40 分，实际应缴 10 分。历史快照和分配明细可核对。

```text
node --test tests/fr00-22-selection-sp09.test.cjs tests/fr00-150-errand-billing.test.cjs tests/fr00-151-errand-billing.test.cjs tests/fr00-151-bill-credit-allocation.test.cjs tests/fr00-151-commission-adjustment-evidence.test.cjs tests/first-release-plan.test.cjs
node node_modules/typescript/bin/tsc --project packages/shared/tsconfig.json
node node_modules/typescript/bin/tsc --project apps/cloud-functions/tsconfig.json
```

六个测试文件共 307 项通过，失败、跳过和取消均为 0。shared 与 cloud-functions 的 TypeScript 检查均通过。

本地合成映射和回执仅用于本轮验收。运营实际核准入口、正式集合和索引、真实事务冲突及调度恢复待核。未执行云调用、写入或部署。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起。
