# FR00-151 跑腿核准更正与抵扣归集本地候选

## 范围与依据

依据 [PRD 8.1—8.6](prd.md#8-计佣月账单缴纳与注销)、[账务模型](prd.md#t-commissionadjustments)、[TX12](prd.md#物理实现注意事项)、[job.issueBill](prd.md#op-job-issuebill) 和用户确认的实际分配口径。复用 [FR00-150](fr00-150-errand-billing.md) 的账号写控制、事务、签名游标及本人账单读取。继续使用原锁定标准的 [计佣计算](../packages/shared/src/contracts/commission-policy.ts)，不新增依赖。

本地适配读取完整更正链、案件、核准动作及运营权限，逐次核对旧基数、最终额、新基数和差额。核准动作须绑定本次更正及新旧基数。动作字段和集合名称属于显式合成证据映射，正式映射待核。按批准时刻的北京时间归月，保留已发布账单。拒绝、待核和缺证更正不产生可用抵扣。

## 归集与分配

负差额作为有符号来源项，且只生成一笔同源抵扣。按同账号应缴到期时间顺序分配，跳过暂缓与已清段，余额结转。已用抵扣与分配明细逐笔核对。出账快照记录正项、既有抵扣抵本期、本期负差额抵本期及历史、未分配结转。本人明细返回相关抵扣与实际分配。历史账单快照保持，历史应缴和本人当前状态随分配更新。

已确认示例为历史未缴80分、本期正项60分、负差额100分。来源净额−40分，抵历史80分、抵本期20分，本期应缴40分。后续月份使用结转时只扣实际分配额。

## 验证与限制

专项测试覆盖封顶重算、正负差额链、缺失或错误批准证据、同账号到期优先、暂缓跳过、余额结转、零应缴、跨账号拒绝、并发重复、失败回滚与丢响应后原键只读查询。网关回归覆盖本地集合读取、账号权限、签名分页、历史快照和实际分配。执行以下命令并检查 shared 与 cloud-functions 的 TypeScript。

```text
node --test tests/fr00-22-selection-sp09.test.cjs tests/fr00-150-errand-billing.test.cjs tests/fr00-151-errand-billing.test.cjs tests/fr00-151-bill-credit-allocation.test.cjs tests/fr00-151-commission-adjustment-evidence.test.cjs tests/first-release-plan.test.cjs
```

R03 允许经核准的处置案件作为独立抵扣来源，其金额与授权证据映射尚未确定，本候选对此拒绝。未接运营核准入口、真实收款、退款、注销及外部支付。正式集合、索引、跨宿主事务冲突与真实调度恢复仍待授权验证。未执行云调用、部署或正式集合调整。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起。
