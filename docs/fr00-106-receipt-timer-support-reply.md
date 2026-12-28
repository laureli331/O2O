# FR00-106 隔离 SP09 定时器工单答复、暂停验收与恢复

基线 `f07b844`，工单答复初稿见 `2fa2110`。答复来源为用户转述的腾讯云工单 202612278243，原问题见 [FR00-105](fr00-105-receipt-timer-support-ticket.md)。暂停与恢复各两轮验收通过，定时器保持运行。下文记录用户自行保存的云端变更及已有只读证据，本次补记仅更新本地记录。

## 答复与已有证据

- 据客服口径，SCF `UpdateTriggerStatus` 通用支持 `timer`，用于这条 CloudBase 托管定时器时会返回「未找到指定资源」。客服未实际读取该目标，也未给出针对该目标的实测错误回包。既有 `ListTriggers` 只读回包可定位目标，写接口的结果仍无实测证据。客服建议直接执行 `Enable=CLOSE` 试写。此操作会尝试修改状态，超出只读范围，未执行。CloudBase 同步行为待证。 [FR00-103 查询回包](fr00-103-receipt-timer-readonly-handoff.md) · [FR00-104 接口核查](fr00-104-receipt-timer-scf-status.md)
- 据客服口径，`SCF_QcsRole` 相关的旧 COS、CMQ、CLS、APIGW 授权提示不会拦截 `UpdateTriggerStatus`，CloudBase 依赖 `TCB_QcsRole`。本项目未实测该说法，未核验现有角色状态或 CloudBase 编辑权限，也未变更角色或策略。
- 客服给出的支持入口为 CloudBase 云函数的「编辑定时触发器」，暂停时移除目标触发器，恢复时按原配置添加。已有移除及恢复证据，管理面费用待核。 [FR00-101 现场记录](fr00-101-receipt-timer-recovery.md)

## 审批范围与暂停验收

目标锁定上海 `ap-shanghai` 的隔离环境及命名空间 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，云函数 `sp09IdentityReceiptJob`，唯一同名触发器 `sp09IdentityReceiptExpiry`，类型 `timer`，绑定 `$LATEST`，Cron 为 `0 */5 * * * * *`。既有 `ListTriggers` 请求 `df999953-5354-4f65-88fe-63ca68c32ffe` 显示 `Enable=1`、`AvailableStatus=Available`，自定义参数、描述和绑定资源为空。执行时以重新核对的现状为准。

用户确认单目标移除及按原配置恢复。移除前，经用户授权的 CLI 只读查询确认 `pgdoc_data.sp09_identity_cleanup_results` 总数为 0，RequestId `16aedb6a-6e66-4d98-820a-4cd9e7d15d73`。

2026-12-28 北京时间 12:21，用户在 CloudBase 编辑定时触发器，自行保存 `triggers: []`，保存后详情为空。复查目标函数最近一小时的日志，最后一条调用为北京时间 12:20:13，HTTP 200，请求 ID `80f09aa8-5cd3-47a6-8d21-6330a62ae557`，`scanned=0`、`deleted=0`、`failed=0`、`backlogMs=0`、`alert=false`。12:25 和 12:30 两个自然调度点均无新调用，暂停两轮验收通过。

## 恢复及两轮验收通过

恢复前，用户提供的 CloudBase 概览显示资源包剩余 8668.82 点、按量未开启。CLI 只读查询回执集合总数为 0，RequestId `fcb63a5a-1655-46a1-9f3b-d7e659ddac27`。2026-12-28 北京时间 12:48，用户在 CloudBase 按原配置保存，比 12/31 检查点提前完成恢复操作。

用户提供的日志截图覆盖以下北京时间的自然调度。前两轮均为 `$LATEST`、HTTP 200、`SP09_RECEIPT_CADENCE`，`scanned=0`、`deleted=0`、`failed=0`、`backlogMs=0`、`alert=false`。

| 时间 | 请求 ID | 结论 |
| --- | --- | --- |
| 12:55:07 | `16da813e-35e7-40cd-9563-030bf5e6daee` | 恢复验收第一轮通过 |
| 13:00:14 | `b04f9db2-6fcf-494f-83ce-7c362ca51ef1` | 恢复验收第二轮通过 |
| 13:05:07 | — | 额外一轮同样全零，`alert=false` |

12:50 不作判定。恢复后独立只读回查回执集合总数仍为 0，RequestId `9e47b058-9bfe-48f2-bb02-a69044f60cb3`。恢复两轮验收通过，定时器保持运行。

## 费用与发布门槛

沿用 43 点局部模型，假设三个新增 PG 活跃段 42.75 点、两轮自然触发 0.16928 点及五次云开发 API 0.05 点，共 42.96928 点，向上取整。CloudBase 编辑定时触发器的管理面费用及抵扣归属待证。额外查询、日志、存储、流量和观察时间变化须另核。现金批准额 ¥0。 [FR00-101 计费模型](fr00-101-receipt-timer-recovery.md#点数与现金)

用户提供的历史套餐用量截图显示资源包用量 1331.18 点、按量用量 3275.15 点。按同一万点包推算剩余 8668.82 点，与恢复前概览的余额一致。按量未开启仅为恢复前页面所示状态，恢复后的实际用量、扣点及现金费用未复核。

FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。
