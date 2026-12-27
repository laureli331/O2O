# FR00-103 隔离 SP09 定时器只读取证交接

基线 `88455e1`，初次交接记录于 `b06f05a`。用户随后提供一份 `ListTriggers` 成功回包。本轮由用户操作 API Explorer，调度侧未自行发出云端请求。云函数调用、云端写入及配置变更均为 0，新增现金批准额 ¥0。

## 用户回传的 ListTriggers 回包

| 字段 | 回传值 |
| --- | --- |
| `RequestId` | `df999953-5354-4f65-88fe-63ca68c32ffe` |
| `TotalCount` | `1` |
| `TriggerName`、`Type` | `sp09IdentityReceiptExpiry`、`timer` |
| `Qualifier` | `$LATEST` |
| `Enable`、`AvailableStatus` | `1`、`Available` |
| `TriggerDesc` | `{"cron":"0 */5 * * * * *"}` |
| `CustomArgument`、`Description`、`BoundResources` | 均为空 |
| `AddTime` | `2026-12-16 18:47:28`，时区未提供 |
| `ModTime` | `2026-12-27 18:11:19`，时区未提供 |

回包显示本次查询范围内恰好一条同名定时器，绑定 `$LATEST`，取证时处于启用且可用状态，cron 为每五分钟一次。用户尚未回传查询参数、登录身份或 CAM 策略。线上账号、请求的 `FunctionName`、`Region`、`Namespace` 及与目标隔离 EnvID 的归属仍需核实。`DescribeEnvs` 结果、`scf:UpdateTriggerStatus` 的有效权限和 CloudBase 托管资源对原位更新的支持也待证。

## 核对隔离环境和 SCF 归属

1. 用已关联该微信小程序隔离环境的腾讯云账号登录 [云开发控制台](https://console.cloud.tencent.com/tcb)，只查看 EnvID `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，核对当前主账号及登录身份，记录脱敏标识。
2. 如果控制台无法核实对应的 SCF 地域和命名空间，可用已有权限打开 [API Explorer DescribeEnvs](https://console.cloud.tencent.com/api/explorer?Action=DescribeEnvs&Product=tcb&Version=2018-06-08)，只填 `EnvId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，`Region` 留空。选择「在线调用」→「发送请求」。在 `Response.EnvList` 中仅核对 `EnvId` 精确匹配的一条记录，摘录其 `Functions` 中的 `Namespace` 和 `Region` 及 `Response.RequestId`。无权限、无对应项或无法确认唯一归属时，保留结果并请腾讯云支持核实关联，不遍历其他账号、地域或环境。 [DescribeEnvs 参数](https://cloud.tencent.com/document/api/876/34820) · [CloudBase 命名空间说明](https://cloud.tencent.com/document/product/876/47057)

## 查询目标触发器

打开 [API Explorer ListTriggers](https://console.cloud.tencent.com/api/explorer?Action=ListTriggers&Product=scf&Version=2018-04-16)。用已有关联账号登录，保持默认 Endpoint。在线调用使用当前登录身份的临时凭证，无需填写 API 密钥。若出现登录或身份验证，由账号本人在腾讯云页面完成。 [ListTriggers 接口](https://cloud.tencent.com/document/api/583/44268) · [API Explorer 使用说明](https://cloud.tencent.com/document/product/1278/46697)

| 页面字段 | 填写内容 |
| --- | --- |
| 接口及版本 | 云函数 SCF `ListTriggers`，`2018-04-16` |
| `Region` | 已证实的 SCF 地域。候选为上海 `ap-shanghai` |
| `FunctionName` | `sp09IdentityReceiptJob` |
| `Namespace` | 显式填写已证实的 SCF 命名空间。候选为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a` |
| `Offset`、`Limit`、`Filters` | 首次留空，默认从 0 起取 20 条。展开可选参数可填写 `Namespace`，首查不筛选 `Qualifier` |

账号关联已核实、SCF 地域和命名空间尚缺证据时，可用表内候选值只读试一次。腾讯文档称 SCF 命名空间通常与 EnvID 相同，`ap-shanghai` 来自此前浏览的 SCF 控制台页面。二者均未证实为目标资源的实际取值。若已取得实际值，使用实际值。选择「在线调用」→「发送请求」，成功后保留 `Response.RequestId`、`TotalCount` 和 `Triggers`。在已核实范围内，若 `TotalCount` 超过已读数量，按 `Offset` 补页并记录每页 `RequestId`，检查恰好一条 `TriggerName=sp09IdentityReceiptExpiry` 且 `Type=timer` 的记录。

空集仅说明本次查询范围无结果。若候选试查为空、找不到函数、出现鉴权错误或返回多项匹配，保留 `Response.Error.Code`、脱敏 `Response.Error.Message` 和 `Response.RequestId`（以实际回包为准）。若没有回包，记录页面实际提示和无 `RequestId`，到此停止。候选命中时仍待 CloudBase 或腾讯云支持证实归属。 [TriggerInfo 字段](https://cloud.tencent.com/document/api/583/17244)

## 只读查看现有 CAM 权限

1. 子用户或协作者进入 [CAM 控制台](https://console.cloud.tencent.com/cam) → 用户 → 用户列表 → 目标身份 → 权限，查看直接关联和随组关联。当前为角色会话时，打开 [CAM 角色](https://console.cloud.tencent.com/cam/role) → 目标角色 → 权限 → 权限策略，核对所登录的角色和现有策略。若本人只有查询权限、无法读取策略，可由已有 CAM 查看权限的人提供针对同一身份的脱敏节选。 [腾讯云子用户权限说明](https://www.tencentcloud.com/zh/document/product/598/32650) · [角色权限界面](https://cloud.tencent.com/document/product/598/19389)
2. 打开相关现有策略详情，按 `Effect`、`Action`、`Resource`、`Condition` 核对匹配规则、通配符、显式拒绝、权限边界及角色会话限制。`scf:ListTriggers` 是函数资源级权限。`scf:UpdateTriggerStatus` 是操作级写权限，资源项为 `*`，可受 IP 条件限制。列表成功只证实当次读取，更新的 CAM 有效权限与 CloudBase 托管资源支持仍须分别证明。页面不可见或策略不全时将权限记为待证。不要试发写接口，也不要创建账号、开通服务、关联或修改策略。 [SCF CAM 授权表](https://cloud.tencent.com/document/product/598/70005) · [CAM 策略说明](https://cloud.tencent.com/document/product/598/38503)

## 补齐脱敏证据

可先从 API Explorer 调用历史打开已有 `RequestId` 的请求参数，摘录下列尚缺信息。能从本次记录补齐时，可复用已有回包。 [API Explorer 调用历史](https://cloud.tencent.com/document/product/1278/46697)

| 项目 | 摘录 |
| --- | --- |
| 身份与归属 | 查询时间及北京时间或实际时区、主账号脱敏标识、登录身份类型及脱敏标识、EnvID、`Region`、`Namespace`、归属来源及其 `RequestId`（如有） |
| 列表响应 | `FunctionName`、每页 `Offset`、`TotalCount`、`RequestId`、精确匹配条数。失败则贴错误码和脱敏提示 |
| 匹配定时器 | `TriggerName`、`Type`、`Qualifier`、`Enable`、`AvailableStatus`、`TriggerDesc`、`CustomArgument`、`Description`、`AddTime`、`ModTime`。`BindStatus`、`ResourceId` 按现场回包记录，可标缺失 |
| CAM | 核对的是哪个脱敏身份、直接/随组/角色策略的名称或脱敏标识、策略类型、相关动作及资源范围、允许或拒绝、适用条件和边界、看不到的项目 |

保留 `Enable` 的原始整数、`AvailableStatus` 的原值及版本或别名 `Qualifier`，并区分字段缺失、`null` 和空串。原始 `TriggerDesc` 与自定义参数留在受控位置，对话只贴相关脱敏字段。若配置含敏感值，保留 cron 表达式及非敏感键，其余标为已遮盖。勿贴 `SecretId`、`SecretKey`、`Token`、`Authorization`、Cookie、密码、登录二维码、验证码、会话链接、完整账号标识或其他环境数据。

按 [FR00-102 验收门槛](fr00-102-receipt-timer-readiness.md) 审核归属、唯一绑定和原状态，再分别审查原位入口、权限、恢复与费用证据。暂停、恢复和删除重建须另获用户授权。FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。

## 本地验证

Node 20.19.3 运行引用首发计划或调度交接的测试及 SP09 测试，共 164 项通过。回归覆盖记录回包、保留归属与权限待证状态及交接入口。
