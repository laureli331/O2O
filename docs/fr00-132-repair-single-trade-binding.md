# FR00-132 单笔维修双宿主与受限接收端绑定核对

基线 `caf1771`。按用户确认的方案 A，执行 [FR00-131 第一步](fr00-131-repair-single-trade-receiver-evidence.md#最少待补证据)。**第一步缺证停发。** 留档和控制台可见范围内均未找到可定位的维修双宿主及受限接收端绑定。

## 已核对的范围

- 历史目标为上海隔离环境 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`、AppID `wx2414399d423dfb65`、PG 实例 `postgres-72kxqvre`。复查本机 `.local/fr00-25-release` 的 10 份候选清单，全部标记 `deployable: false`、`cloudOperationsAuthorized: false`。其中 9 份列出 `fr00RepairApiGateway71`。部署与运行留档未提供该候选到现场资源的映射。 [候选与历史日志](fr00-131-repair-single-trade-receiver-evidence.md)
- [FR00-118 截图记录](fr00-118-repair-single-trade-readonly.md#用户截图核对) 只覆盖当时可见的 8 个函数，缺完整页头、分页及一行完整名称。无法据此认定两宿主或接收端的物理名。
- 2026-12-29 北京时间 20:24，执行端仅见 Edge 扩展，[目标环境登录方式页](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/identity/login-manage)跳至登录页。调度端通过已登录的内置浏览器核对，环境页头为 `o2o-f09-pg-test` 个人版，网址中的环境 ID 与目标一致。
- [云函数](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/scf) 共 8 条，每页 20 条，1 页。完整名称为 `sp09IdentityReceiptJob`、`sp09IdentityWithdrawal`、`sp09Sdk318Check`、`sp09WithdrawalEnvelopeCheck`、`sp09WithdrawalLive`、`sp09WithdrawalCheck`、`e03CleanupProbe`、`e03ReceiptProbe`。
- [云托管服务管理](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/platform-run) 显示启用云托管按钮和条款，未显示已部署服务。[HTTP 访问](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/env/http-access) 的域名管理及路由管理表均显示「暂无数据」。外部宿主和平台内部入口未核验。

恢复核对时，先取得同一时点的脱敏账号、AppID、地域、环境、实例、批次、构建摘要和固定时窗。逐项匹配两宿主、实际入口及最终接收端的物理名、版本、别名、运行角色和路由，并核对共享账本、独立摘要锚点、停流与计费记录的资源 ID 及绑定关系。上述字段仍缺证，未进入权限、恢复、审计或费用核对。

## 原工单 202612290245 追问稿

沿用 [FR00-118 后台核对](fr00-118-repair-single-trade-readonly.md#1229-后台核对) 和 [FR00-131 追问稿](fr00-131-repair-single-trade-receiver-evidence.md#原工单-202612290245-追问稿)。拟由用户本人提交，归档时尚未发送。

> 麻烦帮我按现有配置和记录再核实一下，不用做测试或改配置。上海隔离环境 o2o-f09-pg-test-d2fdhy2c3aaa4c3a 的实例 postgres-72kxqvre，用 Node SDK 3.18.7、数据库包 1.4.3 做 PG Document 手动事务时，最终由哪个入口受理？能否在每次受理时强制核对批次、身份、权限、最新停流状态、独立预扣记录和计费版本，同时持久保存受理凭据，确保停流或撤权后旧请求会被拒绝、两个宿主都不能绕过？请说明适用版本、权限限制和可查的审计字段，不支持或查不到也请直说。宿主联合读、独立记录比对、受理凭据写入、拒绝、审计、失败保留和收尾分别怎么计费？哪些已包含在原请求里，哪些另计？请给出单价、最多计几次、隐式重试和资源占段规则。小时汇总看不出具体的 5 分钟段，能否提供这台实例每段的起点、活动记录和结束后的计费延迟，或可核对的等价记录、涵盖后台活动的保守上限？最后请按同一个北京时间截止点，核对 pkg-vdoufyqt 的实际可抵扣余额、已计未抵扣、未计量待结、按量状态和新增现金上限，说明哪些用量已经扣过、哪些时段重叠，避免重复计数或扣减。

## 用户转述的简版问题回复

以下为用户转述的客服答复。简版问题与上方完整追问稿有别，未核实完整提交原文，也未确认上方草稿是否已提交。

- 两台机器可以共用一个 HTTP 网关和同一个云函数入口。网关和云函数本身不拦截重复提交。客服建议在函数内以维修单号为幂等键，建唯一索引并在事务中做条件更新，第二次提交会被拒绝，避免重复确认。
- 撤销某台机器的权限只影响后续新请求，不能中止已通过鉴权且正在执行的请求。撤权不能防止重复提交。
- 提交后未收到结果，可按 RequestId 和时间检索控制台云函数日志（客服称保留 7 天），也可在 CLS 按 requestId 串联网关与数据库操作。断网时客户端可能拿不到 RequestId。客服建议携带固定业务请求号并记入日志，或查询数据库中该维修单的确认记录状态。

## 与现有维修规则核对

- [PRD 费用规则](prd.md#L452)允许同一笔维修保留旧有效版本并提交改价。[审批单夹具](fr00-117-repair-single-trade-approval.md#L25)已有原费有效、改价待定的例子。仅以维修单号去重会误拦后续合法改价确认。客服建议适用于每单只允许一次确认的情形。
- [费用决定](../packages/shared/src/application/repair-fee.ts#L223)按确认人、费用对象、操作和原操作键定位回执。原键同内容返回原结果，原键改内容拒绝。新操作仍须校验待确认对象、状态和预期版本。客服所说的第二次拒绝与本项目的原结果重放有别。
- [PRD 请求字段](prd.md#L3893)区分单次追踪号与操作键。按[本批查回约束](fr00-116-repair-single-trade-send.md#L19)，仅在丢响应已结时由 R 按原主体、费用对象、操作、原请求号及原操作键只读查回。仅查维修单状态可能读到旧版确认。缺少可靠回执仍为未知，不能推定未受理或重发。

回复未核实现场部署、实际绑定、日志开通或留存。最终接收端逐次核验与持久受理凭据、双宿主防绕过、独立恢复、分段计费和预算上界仍待证。

## 审批状态

[FR00-117 第 03 项](fr00-117-repair-single-trade-approval.md#逐项待确认) 缺证停发。已批准试跑云操作 0 次，点数待批，新增现金批准额 ¥0。本次归档的云 API、云函数、数据库调用、云写、部署、清退、工单发送和推送均为 0。

隔离试跑继续阻塞。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12/31 检查点不变。
