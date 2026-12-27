# FR00-104 隔离 SP09 定时器原位启停只读核实

基线 `e3c14b7`。**国内 SCF 接口支持定时触发器原位启停。目标 CloudBase 托管记录是否可通过该接口更新、历史服务授权提示是否拦截该操作，均待腾讯云确认。** 本轮复核公开资料和既有回包，未新增账号查询或发出云端请求。云函数调用、云端写入、部署、授权、清理和工单发送均为 0。新增现金批准额 ¥0。

## 证据与结论

| 核对项 | 已有证据 | 尚需确认 |
| --- | --- | --- |
| SCF 通用能力 | 国内 `UpdateTriggerStatus` 版本 `2018-04-16`，支持 `Type=timer`、`Enable=CLOSE` / `Enable=OPEN`。定时器可省略 `TriggerDesc`，文档输出仅列 `RequestId`。 [接口说明](https://cloud.tencent.com/document/product/583/89800) | 接口文档未提供 dry-run 参数，成功返回后仍需独立回读状态。 |
| 当前账号权限 | 用户确认是腾讯云主账号，CAM 文档说明主账号默认拥有全部策略。既有成功回包证明该身份读到了目标。`scf:ListTriggers` 是资源级读权限，`scf:UpdateTriggerStatus` 是操作级写权限，资源项 `*`，支持 IP 条件。 [CAM 用户类型](https://cloud.tencent.com/document/product/598/13665) · [SCF 授权表](https://cloud.tencent.com/document/product/598/70005) | 尚无该账号对这条托管记录实际可写的证据。接口列有 `UnauthorizedOperation.CAM` 和 `UnauthorizedOperation.UpdateTriggerStatus`，文档未给出用这两个错误区分托管限制与服务角色依赖的规则。 |
| CloudBase 托管支持 | 用户使用 `ap-shanghai` 和命名空间 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a` 读取 `sp09IdentityReceiptJob`，`RequestId=df999953-5354-4f65-88fe-63ca68c32ffe`。仅返回 `sp09IdentityReceiptExpiry`（`timer`），绑定 `$LATEST`，`Enable=1`、`AvailableStatus=Available`，原始 `TriggerDesc={"cron":"0 */5 * * * * *"}`，自定义参数、描述及绑定资源为空。CloudBase 文档可用 `DescribeEnvs.Functions` 核对环境与 SCF 命名空间映射。 [FR00-103 原始取证](fr00-103-receipt-timer-readonly-handoff.md) · [CloudBase 资源映射](https://cloud.tencent.com/document/product/876/47057) | 定位和读取已证，CloudBase 文档说明了定时器配置，也说明云函数 V1 基于 SCF。公开资料未确认该托管触发器可通过 SCF 接口原位修改，也未说明更改会否被 CloudBase 同步覆盖。 [CloudBase 定时触发器](https://docs.cloudbase.net/cloud-function/timer-trigger) · [云函数版本说明](https://docs.cloudbase.net/cloud-function/v2) |
| SCF 服务角色 | 12/27 国内 SCF 控制台提示授权 SCF 访问 COS、CMQ、CLS、APIGW 等。官方将 `SCF_QcsRole` / `QcloudAccessForScfRole` 用于 SCF 配置对接其他云资源，涵盖控制台首次使用授权。调用者的 CAM 策略另由 SCF 授权表描述。 [FR00-101 现场记录](fr00-101-receipt-timer-recovery.md) · [SCF 角色与策略](https://cloud.tencent.com/document/product/583/47933) | 后续已有 `ListTriggers` 成功回包，取证时角色状态未核对。公开资料未明确该托管 `timer` 切换状态时是否依赖此角色，尚不能判定提示会否影响 `UpdateTriggerStatus`。 |

本轮没有可用的已认证腾讯云只读入口或腾讯云支持答复。已有 `ListTriggers` 回包可复用。独立归属凭证如需补齐，沿用 FR00-103 的 `DescribeEnvs` 查看路径。仍需平台针对这条托管资源说明更新支持范围、服务角色前置条件及受支持的操作入口。禁止以调用更新接口探权限或修改当前授权。若平台确认不支持，保留当前绑定及状态。FR00-102 的删除重建仅为另审备选，须重新核对权限、配置、恢复方式和费用并取得明确授权。

可复制给腾讯云支持的问题如下，尚未发送。

> 上海 `ap-shanghai` 的 CloudBase 环境 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，主账号已用 SCF `ListTriggers` 读到 `sp09IdentityReceiptJob` 的 `sp09IdentityReceiptExpiry`（`timer`、`$LATEST`，请求 ID `df999953-5354-4f65-88fe-63ca68c32ffe`）。该托管定时器支持通过 SCF `UpdateTriggerStatus` 原位关闭并重新启用吗？历史 SCF 服务授权提示会拦截该接口吗，是否必须具备 `SCF_QcsRole`？如不支持，请给出受支持的原位启停入口。

## 获批后的暂停、恢复与回退

1. **执行前。** 平台确认支持及角色条件后，核对拟用主账号、隔离环境归属、当前部署版本、实际调度时区、账号及可用权限。刷新唯一绑定、`Enable=1`、`AvailableStatus` 和原始配置，保存脱敏快照和请求编号。再次确认 `pgdoc_data.sp09_identity_cleanup_results` 为空、无在途执行或写入、无新增回执来源、无隔离验收冲突，检查日志及监测可用。由用户确认暂停期限、值守人、预算、两个观察窗口、最晚恢复时间和异常回退授权。FR00-100 建议最迟在 12/31 检查点前完成恢复与核验，具体时间待批。发现配置、权限或基线变化时重新审议。
2. **暂停并验证两轮。** 单次 `UpdateTriggerStatus` 仅面向 `Region=ap-shanghai`、`Namespace=o2o-f09-pg-test-d2fdhy2c3aaa4c3a`、`FunctionName=sp09IdentityReceiptJob`、`TriggerName=sp09IdentityReceiptExpiry`、`Type=timer`、`Qualifier=$LATEST`，以现场复核结果为准。提交 `Enable=CLOSE` 并省略 `TriggerDesc`，记录时间、操作者及请求 ID。独立 `ListTriggers` 确认 `Enable=0`、仍为唯一绑定、原始 cron、版本及其他配置一致。待在途执行结束后，跨至少两个完整的五分钟自然调度点，核对目标函数日志与调度记录均无新触发，留足日志可见延迟。值守期间监测新回执和待结用量，记录查询自身带来的访问。
3. **恢复并验证两轮。** 取得恢复授权，复查状态、回执集合、在途情况、最新费用与恢复权限。发现积压、来源不明、隔离函数 3 秒超时风险或可能发生未批准的不可逆清理时，保全现场并重新审议。条件满足后，使用同一绑定和接口提交 `Enable=OPEN`，省略 `TriggerDesc`，回读确认 `Enable=1`、唯一绑定、可用状态与原配置。核对连续两轮自然调度各一条请求，留存请求 ID、时间、成功状态、`scanned=0`、`deleted=0`、`failed=0`、`backlogMs=0`、`alert=false`。独立复查集合、告警和用量。补发或重复执行在获批核验时以日志判定。
4. **异常及回退。** 鉴权失败、回包超时、无请求 ID、目标不一致或回读不明确时暂停写入，先保存操作时点、脱敏错误、现有请求 ID 和配置，独立回读原目标，状态未明时禁止盲目重试。暂停后出现异常，在已批准的回退范围内且满足恢复前置条件时才恢复原 `OPEN`。恢复后若出现重复触发、超时、异常删除或集合与日志不符，停止后续步骤，保全证据。若仍有继续异常执行的风险，仅在当前状态明确且已获异常回退授权时切回 `CLOSE` 并回读，随后重新审议恢复。开关回退无法找回已删除的回执。禁止用手工补扫、删建触发器或改表达式代替回退。 [FR00-100 暂停与恢复影响](fr00-100-receipt-timer.md) · [FR00-102 操作门槛](fr00-102-receipt-timer-readiness.md)

## 费用与验收

复用 FR00-101 的 43 点局部恢复模型（42.96928 向上取整），含三个假设新增的 PG 活跃段 42.75 点、两次自然触发 0.16928 点和五次云开发 API 示例 0.05 点。现有 10000 点是 12/27 页面读数。执行前须核对余额及待结抵扣，另计超出模型的观察时段、实际运行量、持续存储、日志、流量和额外查询。SCF 管理面请求的账单归属与抵扣待核。43 点为条件估算，现金批准额仍为 ¥0。 [FR00-101 费用模型](fr00-101-receipt-timer-recovery.md) · [CloudBase 计价及抵扣顺序](https://cloud.tencent.com/document/product/876/127357) · [PG 计量说明](https://cloud.tencent.com/document/product/876/120713)

Node 26.15.0 本地运行首发计划及调度交接相关回归、FR00-99 和 SP09 测试，共 171 项通过。复用现有预算和合成测试。两轮调度与账单验收留待用户授权后的实际运行。

FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。
