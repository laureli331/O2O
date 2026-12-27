# FR00-103 隔离 SP09 定时器只读取证交接

基线 `88455e1`，初次交接记录于 `b06f05a`。用户随后提供一份 `ListTriggers` 成功回包。本轮由用户操作 API Explorer，调度侧未自行发出云端请求。云函数调用、云端写入及配置变更均为 0，新增现金批准额 ¥0。

## 用户回传的 ListTriggers 回包

| 字段 | 回传值 |
| --- | --- |
| `RequestId` | `df999953-5354-4f65-88fe-63ca68c32ffe` |
| `Region`、`Namespace` | 用户确认本次请求使用 `ap-shanghai`、`o2o-f09-pg-test-d2fdhy2c3aaa4c3a` |
| `TotalCount` | `1` |
| `TriggerName`、`Type` | `sp09IdentityReceiptExpiry`、`timer` |
| `Qualifier` | `$LATEST` |
| `Enable`、`AvailableStatus` | `1`、`Available` |
| `TriggerDesc` | `{"cron":"0 */5 * * * * *"}` |
| `CustomArgument`、`Description`、`BoundResources` | 均为空 |
| `AddTime` | `2026-12-16 18:47:28`，时区未提供 |
| `ModTime` | `2026-12-27 18:11:19`，时区未提供 |

本次请求的地域和命名空间与隔离目标匹配。用户确认当前登录身份为腾讯云主账号。结合该账号的成功回包，确认当前账号能在精确命名空间读取目标定时器。回包显示该范围内恰好一条同名定时器，绑定 `$LATEST`，取证时处于启用且可用状态，cron 为每五分钟一次。复用已有查询及其 `RequestId`。若审批需要独立的 CloudBase 到 SCF 归属凭证，再按下节补证。

## 独立核对隔离环境和 SCF 归属

1. 用已关联该微信小程序隔离环境的腾讯云账号登录 [云开发控制台](https://console.cloud.tencent.com/tcb)，只查看 EnvID `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，核对当前主账号及登录身份，记录脱敏标识。
2. 如果控制台无法核实对应的 SCF 地域和命名空间，可用已有权限打开 [API Explorer DescribeEnvs](https://console.cloud.tencent.com/api/explorer?Action=DescribeEnvs&Product=tcb&Version=2018-06-08)，只填 `EnvId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，`Region` 留空。选择「在线调用」→「发送请求」。在 `Response.EnvList` 中仅核对 `EnvId` 精确匹配的一条记录，摘录其 `Functions` 中的 `Namespace` 和 `Region` 及 `Response.RequestId`。无权限、无对应项或无法确认唯一归属时，保留结果并请腾讯云支持核实关联，不遍历其他账号、地域或环境。 [DescribeEnvs 参数](https://cloud.tencent.com/document/api/876/34820) · [CloudBase 命名空间说明](https://cloud.tencent.com/document/product/876/47057)

## 已用查询及后续回读入口

打开 [API Explorer ListTriggers](https://console.cloud.tencent.com/api/explorer?Action=ListTriggers&Product=scf&Version=2018-04-16)。用已有关联账号登录，保持默认 Endpoint。在线调用使用当前登录身份的临时凭证，无需填写 API 密钥。若出现登录或身份验证，由账号本人在腾讯云页面完成。 [ListTriggers 接口](https://cloud.tencent.com/document/api/583/44268) · [API Explorer 使用说明](https://cloud.tencent.com/document/product/1278/46697)

| 页面字段 | 填写内容 |
| --- | --- |
| 接口及版本 | 云函数 SCF `ListTriggers`，`2018-04-16` |
| `Region` | 用户确认本次为上海 `ap-shanghai` |
| `FunctionName` | `sp09IdentityReceiptJob` |
| `Namespace` | 用户确认本次为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a` |
| `Offset`、`Limit`、`Filters` | 首次留空，默认从 0 起取 20 条。展开可选参数可填写 `Namespace`，首查不筛选 `Qualifier` |

以后需要回读时，选择「在线调用」→「发送请求」，成功后保留 `Response.RequestId`、`TotalCount` 和 `Triggers`。若 `TotalCount` 超过已读数量，按 `Offset` 补页并记录每页 `RequestId`，检查恰好一条 `TriggerName=sp09IdentityReceiptExpiry` 且 `Type=timer` 的记录。

空集仅说明本次查询范围无结果。若回读为空、找不到函数、出现鉴权错误或返回多项匹配，保留 `Response.Error.Code`、脱敏 `Response.Error.Message` 和 `Response.RequestId`（以实际回包为准）。若没有回包，记录页面实际提示和无 `RequestId`，到此停止。 [TriggerInfo 字段](https://cloud.tencent.com/document/api/583/17244)

## 主账号权限与 CloudBase 托管支持

腾讯云 CAM 文档说明主账号默认拥有全部策略。子用户直接或随组关联策略的截图不适用于本次主账号身份。`scf:ListTriggers` 是函数资源级权限。`scf:UpdateTriggerStatus` 是操作级写权限，资源项为 `*`，可受 IP 条件限制。对这条 CloudBase 托管定时器能否通过 SCF 原位启停，仍待平台确认，尚未执行写验证。 [CAM 用户类型](https://cloud.tencent.com/document/product/598/13665) · [SCF CAM 授权表](https://cloud.tencent.com/document/product/598/70005)

[FR00-101 控制台记录](fr00-101-receipt-timer-recovery.md) 中，国内 SCF 上海控制台曾提示账号未授权 SCF 访问 COS、CMQ、CLS、APIGW 等服务。该服务授权提示与此次成功列表回包及目标定时器原位更新的关系待腾讯云解释。本轮维持只读，保留现有授权。

若今后拟执行者改为子用户、协作者或角色，由已有 CAM 查看权限的人核对该身份的现有策略和会话限制。用户列表 → 目标身份 → 权限，查看直接关联和随组关联。角色走 [CAM 角色](https://console.cloud.tencent.com/cam/role) → 目标角色 → 权限 → 权限策略。查看策略的 `Effect`、`Action`、`Resource`、`Condition`、显式拒绝及权限边界。 [CAM 控制台](https://console.cloud.tencent.com/cam) · [腾讯云子用户权限说明](https://www.tencentcloud.com/zh/document/product/598/32650) · [角色权限界面](https://cloud.tencent.com/document/product/598/19389)

## 补齐脱敏证据

本次主要补 CloudBase 托管支持及历史服务授权提示的解释。若需要审阅该次调用记录，可按已有 `RequestId` 查看 API Explorer 调用历史。 [API Explorer 调用历史](https://cloud.tencent.com/document/product/1278/46697)

| 项目 | 摘录 |
| --- | --- |
| 身份 | 用户已确认主账号。若拟执行操作的身份不同，另行记录脱敏标识和身份类型 |
| 独立归属 | 若审批要求独立凭证，补 CloudBase 或腾讯云支持对 EnvID 和 SCF 资源映射的确认 |
| CAM | 若拟执行者改为子用户、协作者或角色，补其已有策略、动作、资源范围、允许或拒绝、适用条件和边界 |
| 托管资源 | CloudBase 对通过 SCF 原位启停该托管触发器的官方说明或支持答复 |

保留 `Enable` 的原始整数、`AvailableStatus` 的原值及版本或别名 `Qualifier`，并区分字段缺失、`null` 和空串。原始 `TriggerDesc` 与自定义参数留在受控位置，对话只贴相关脱敏字段。若配置含敏感值，保留 cron 表达式及非敏感键，其余标为已遮盖。勿贴 `SecretId`、`SecretKey`、`Token`、`Authorization`、Cookie、密码、登录二维码、验证码、会话链接、完整账号标识或其他环境数据。

按 [FR00-102 验收门槛](fr00-102-receipt-timer-readiness.md) 审核归属、唯一绑定和原状态，再分别审查原位入口、权限、恢复与费用证据。暂停、恢复和删除重建须另获用户授权。FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。

## 本地验证

Node 20.19.3 运行引用首发计划或调度交接的测试及 SP09 测试，共 164 项通过。回归覆盖已确认身份和参数、原始回包、托管支持待证状态及交接入口。
