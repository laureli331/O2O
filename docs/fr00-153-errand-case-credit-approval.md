# FR00-153 跑腿独立案件运营核准本地验收

## 入口与授权

依据 [PRD 8.2](prd.md#82-形成月份与更正)、[案件动作](prd.md#t-caseactions)、[后台访问权](prd.md#t-adminaccess) 和 [原操作查询](prd.md#op-operation-getresult)。现有 [12.09](prd.md#op-admin-caseaction) 覆盖回应和结案，[13.01](prd.md#op-admin-adjustcommission) 覆盖佣金更正。独立核准的正式路由与后台会话映射待确认。

[本地候选](../tools/fr00-25-release/candidate.ts)的 `bindLocalRuntime` 返回 `approveErrandCaseCredit(input, context)`。需配置跑腿计佣、生命周期、账务映射及显式 `errandBillingAdmin`。合成测试复用评价审核的 `readReviewer` 与 `appendAudit`。前者只提供已核实的会话账号，后者在同一事务中追加审计并确认写入。评价权限与核准权限分别判定。

[核准服务](../packages/shared/src/application/errand-case-credit-approval.ts)使用版本命令 `credit.approved`，对象为案件 ID，载荷只接收 `commissionId`、`amountFen`、`reason`。服务端按当前 `adminAccess` 校验有效的 `credit.approve` 与目标范围，核对案件版本、结案状态和目标佣金。缴佣账号取自已核实的主计佣。复用 [FR00-152](fr00-152-errand-case-credit.md) 的交易绑定、锁定费率、完整更正链和抵扣证据校验，按核准时的最终佣金限制金额。

## 事务与查回

沿用现有事务、账号写控制和确定性幂等文档 ID，使用仓库现有依赖。按案件生成唯一动作 ID，按审批账号、案件、操作及原键生成回执 ID。核准动作、审计、原结果和账号写控制在同一事务提交。案件保留结案状态。抵扣归集和分配由月度出账执行。

同键重放先核对当前权限和原回执，匹配原结果后直接返回。版本、目标、金额、理由或缴佣账号错配拒绝。只读 `getResult` 使用 `admin`、`credit.approved` 及原键，校验当前权限、审批人、目标与动作。查询保留新请求号，`value.original` 保留原请求号。原记录缺失返回 `unknown`。

## 合成验收

[网关回归](../tests/fr00-22-selection-sp09.test.cjs)覆盖用户 HTTP、云调用和微信入口拒绝，伪造身份、越权、撤权、目标错配、未结案、版本过期及同案更正拒绝。佣金原额 38 分，经核准更正降至零时拒绝 1 分，恢复至 38 分后允许足额核准。

两个本地实例以不同审批人和操作键竞争同一案件。先提交的一方丢失响应，另一方写冲突。最终只有一个动作、一条审计和一份回执，账号写控制递增一次。按原键只读查回，重放零新增写入。分别注入动作、回执和审计写入失败，核对整笔回滚。

核准时抵扣和分配记录数量保持原值。次月出账形成一笔 38 分抵扣，按到期顺序抵旧账 37 分及 1 分。重复出账查回同一结果，历史账单快照保留。

Node 20.19.3 下七个文件共 310 项通过，失败、跳过和取消均为 0。shared 与 cloud-functions 的 TypeScript 检查通过。

```text
node --test tests/fr00-22-selection-sp09.test.cjs tests/fr00-150-errand-billing.test.cjs tests/fr00-151-errand-billing.test.cjs tests/fr00-151-bill-credit-allocation.test.cjs tests/fr00-151-commission-adjustment-evidence.test.cjs tests/first-release-plan.test.cjs tests/fr00-25-release-candidate.test.cjs
node node_modules/typescript/bin/tsc --project packages/shared/tsconfig.json
node node_modules/typescript/bin/tsc --project apps/cloud-functions/tsconfig.json
```

正式集合、索引、后台会话、真实事务与并发撤权仍待核实。本轮仅使用本地合成数据，未执行云调用、写入或部署。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起。
