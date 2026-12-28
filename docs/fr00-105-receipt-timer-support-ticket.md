# FR00-105 隔离 SP09 定时器腾讯云工单交接

基线 `df91db6`。以下保留原工单稿。用户已转述腾讯云工单 202612278243 答复，详见 [FR00-106](fr00-106-receipt-timer-support-reply.md)。目标信息沿用 [FR00-103 查询回包](fr00-103-receipt-timer-readonly-handoff.md) 和 [FR00-104 核实记录](fr00-104-receipt-timer-scf-status.md)。本轮未提交工单、未发出云端请求，未变更触发器或服务授权。现金批准额 ¥0。

## 提交入口

用已关联该隔离环境的腾讯云主账号打开工单控制台，点击「提交工单」。优先搜索「云开发 CloudBase」，按页面实际可选类目填写。若找不到 CloudBase 类目，可选「云函数 SCF」下与 API 或触发器相符的问题，请支持团队必要时协调 CloudBase 核实。 [腾讯云工单控制台](https://console.cloud.tencent.com/workorder)

## 可复制工单

**标题**

CloudBase 隔离环境定时触发器能否经 SCF 原位停复及服务授权要求

**正文**

您好，请协助确认以下 CloudBase 管理的现有定时触发器是否支持通过 SCF API 原位关闭和恢复。

- CloudBase EnvID：`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`
- SCF Region：`ap-shanghai`（上海）
- SCF Namespace：`o2o-f09-pg-test-d2fdhy2c3aaa4c3a`
- FunctionName：`sp09IdentityReceiptJob`
- TriggerName：`sp09IdentityReceiptExpiry`
- Type：`timer`
- Qualifier：`$LATEST`
- `ListTriggers` 回包：仅一条触发器，`Enable=1`、`AvailableStatus=Available`，RequestId `df999953-5354-4f65-88fe-63ca68c32ffe`

2026-12-27 在 CloudBase 的触发器详情及编辑页未看到启停开关。在国内 SCF 上海控制台未定位到上述命名空间及触发器，当时页面提示账号未授权 SCF 访问 COS、CMQ、CLS、APIGW 等服务。随后用腾讯云主账号通过 SCF `ListTriggers` 成功读到上述记录。至今未调用 `UpdateTriggerStatus`，也未修改触发器或服务授权。

1. 这条 CloudBase 托管触发器是否支持调用 SCF `UpdateTriggerStatus`，在原有绑定上先设 `Enable=CLOSE`，再设 `Enable=OPEN`？能否保留原 cron、函数版本和绑定，状态是否会被 CloudBase 同步覆盖？若该接口不受支持，请告知官方支持的原位启停入口或流程。
2. 历史 SCF 服务授权提示是否会拦截主账号调用 `UpdateTriggerStatus` 更新此触发器？是否必须具备 `SCF_QcsRole`、`QcloudAccessForScfRole` 或其他角色、策略？如有前置条件，请提供准确名称和核查入口，并说明调用者 CAM 权限和 SCF 服务角色分别有哪些要求。

本工单用于确认支持范围与权限要求，请仅答复，勿代为变更资源或权限。谢谢。

## 待回执

工单号为 202612278243。用户转述的答复、客服未实读的证据边界及待批方案见 [FR00-106](fr00-106-receipt-timer-support-reply.md)。暂停、恢复和异常回退待批。FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。
