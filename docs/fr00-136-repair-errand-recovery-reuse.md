# FR00-136 维修与跑腿原键查回复用复查

基线 `c6d5ddd4`。仅本地合成测试和验收记录。正式实现、依赖、集合及索引均未修改。

## 验证方案

按维修和跑腿分别走发布、申请、选择的本地入口，在选择事务提交后丢失响应。按原操作键查回，换键再次提交，并用另一账号查询。核对原请求号、交易、回执、授权和通知数量，核对查询无文档写入。另复跑维修费用决定的原键、改价及并发测试。

## 入口与复用结论

| 范围 | 依据与决定 |
| --- | --- |
| 共同选人 | [本地入口](../apps/cloud-functions/src/entrypoints/request-selection-local.ts)经[本地装配](../apps/cloud-functions/src/adapters/request-selection-sp09-local.ts)调用[共享服务](../packages/shared/src/application/request-selection-service.ts)。按账号、需求、操作和操作键定位回执并核对摘要；查询在同一只读视图核对绑定和需求归属。保留此实现，分别验证两种业务的事实和授权差异。 |
| 维修费用 | [费用规则](../packages/shared/src/application/repair-fee.ts)和[维修网关](../apps/cloud-functions/src/adapters/repair-public-cloudbase.ts)独立处理费用决定。沿用 [FR00-135](fr00-135-repair-fee-reuse-pilot.md) 的原键查回与事务处理。 |
| 跑腿费用 | [PRD F04/F05](prd.md#L798)要求申请者接受发布者服务费，垫付另计。[跑腿金额合同](../packages/shared/src/contracts/errand-service-fee.ts)仅解析正数金额。未发现与维修履约后费用决定对应的跑腿入口，不能将选人回归视为跑腿费用改价回归。 |
| 平台能力 | [CloudBase PG Document 官方指南](https://docs.cloudbase.net/database/postgresql/pg-doc-usage)提供手动事务和服务端自动事务。沿用已锁定 SDK 及[现有事务执行器](../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts)，保留未知终态处理。文档未证明跨宿主权限、独立恢复和停流顺序。无需引入第三方库。 |

选人共用规则与回执处理，业务事实和授权投影仍按业务区分。原键带原命令内容核对摘要，新键查不到原回执；已选后换键提交被版本与状态拒绝。现有选择入口为离线装配，尚无默认可信来源验证或正式云注册。维修费用的再次改价可以合法产生新版本，不能按交易号统一去重。

## 本地结果

[FR00-136 专项](../tests/fr00-22-selection-sp09.test.cjs)分别经本地入口执行维修和跑腿。提交响应丢失后原键返回原请求号和交易，换键查询未知，换键提交被拒绝，跨账号查询在读取回执前拒绝。各一笔交易、一条回执、三条通知意图，维修两条授权、跑腿三条授权。查回无文档写入，重复提交后业务快照不变。测试替身模拟提交成功及响应丢失，不能证明真实网络或 PG 隔离。

FR00-133/78 另验证维修费用确认的原键查回、并发、合法改价、跨账号拒绝与回滚。专项命令为 `node --test --test-name-pattern="FR00-136|FR00-133|FR00-78" tests/fr00-22-selection-sp09.test.cjs`。

## 维护与回退

直接复用现有事务、身份解析和回执服务，避免维护两套选人协议。不同费用语义留在现有业务模块。后续接入须独立验证真实来源、逐行授权、并发与未知恢复，费用和停流边界另审。本次仅增加测试与记录，回退为撤销对应提交。未执行云调用、云写入或部署。A3-03 保持 HOLD，OPPO B 挂起，FR01 未放行。
