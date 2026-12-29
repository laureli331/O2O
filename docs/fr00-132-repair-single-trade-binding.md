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

沿用 [FR00-118 后台核对](fr00-118-repair-single-trade-readonly.md#1229-后台核对) 和 [FR00-131 追问稿](fr00-131-repair-single-trade-receiver-evidence.md#原工单-202612290245-追问稿)。由用户本人提交，尚未发送。

> 麻烦帮我按现有配置和记录再核实一下，不用做测试或改配置。上海隔离环境 o2o-f09-pg-test-d2fdhy2c3aaa4c3a 的实例 postgres-72kxqvre，用 Node SDK 3.18.7、数据库包 1.4.3 做 PG Document 手动事务时，最终由哪个入口受理？能否在每次受理时强制核对批次、身份、权限、最新停流状态、独立预扣记录和计费版本，同时持久保存受理凭据，确保停流或撤权后旧请求会被拒绝、两个宿主都不能绕过？请说明适用版本、权限限制和可查的审计字段，不支持或查不到也请直说。宿主联合读、独立记录比对、受理凭据写入、拒绝、审计、失败保留和收尾分别怎么计费？哪些已包含在原请求里，哪些另计？请给出单价、最多计几次、隐式重试和资源占段规则。小时汇总看不出具体的 5 分钟段，能否提供这台实例每段的起点、活动记录和结束后的计费延迟，或可核对的等价记录、涵盖后台活动的保守上限？最后请按同一个北京时间截止点，核对 pkg-vdoufyqt 的实际可抵扣余额、已计未抵扣、未计量待结、按量状态和新增现金上限，说明哪些用量已经扣过、哪些时段重叠，避免重复计数或扣减。

## 审批状态

[FR00-117 第 03 项](fr00-117-repair-single-trade-approval.md#逐项待确认) 缺证停发。已批准试跑云操作 0 次，点数待批，新增现金批准额 ¥0。云 API、云函数、数据库调用、云写、部署、清退、工单发送和推送均为 0。

隔离试跑继续阻塞。FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起，12/31 检查点不变。
