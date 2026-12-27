# FR00-102 隔离 SP09 定时器只读核验准备

基线 `c686d5e`。目标为 CloudBase 隔离环境 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a` 的 `sp09IdentityReceiptJob` 和 `sp09IdentityReceiptExpiry`。本轮核对公开文档和现有本地入口。未找到可用的腾讯云连接器或浏览器会话，PATH 和项目 bin 未检出 `tccli`、`tcb` 或 `cloudbase`，用户目录和环境变量亦未发现对应 CLI 配置或凭据入口。**未发出 ListTriggers 请求，无 RequestId。** SCF 账号关联、地域、命名空间、唯一绑定、原状态及原位变更权限均待证。云函数调用、云端写入、配置变更、部署及清理均为 0，新增现金批准额 ¥0。

[FR00-101 控制台和用量历史](fr00-101-receipt-timer-recovery.md)记录了 12/27 的读数。CloudBase 编辑器未见启停开关，国内 SCF 上海控制台也未定位目标。该次浏览无法判定目标资源是否存在于 SCF、托管资源是否可经 SCF 更新或当前身份是否具备权限。

## API Explorer 只读核对

已有授权的账号进入腾讯云 API Explorer 的 SCF `ListTriggers`。由 CloudBase 控制台或腾讯云支持先确认该 EnvID 对应的账号、SCF 地域和实际命名空间。只查看和保存脱敏证据。

| 参数 | 值 |
| --- | --- |
| `Action` / `Version` | `ListTriggers` / `2018-04-16` |
| `Region` | 已核实的地域，不能从先前浏览的上海页面推定 |
| `FunctionName` | `sp09IdentityReceiptJob` |
| `Namespace` | 已核实的 SCF 命名空间，须显式填写 |
| `Filters` | 可用 `Name=TriggerName`、`Values=[sp09IdentityReceiptExpiry]` 缩小结果，仍按回读精确匹配名称与 `Type=timer`。首查省略未知的 `Qualifier` 筛选，由回读取得 |
| `Offset` / `Limit` | 首查使用默认 0 / 20。对照 `TotalCount` 补全必要分页，避免使用返回空列表的 `Limit=0` |

记录查询时点、脱敏账号及身份、地域、命名空间、函数名和 `RequestId`。逐页回读 `TotalCount` 和 `Triggers`，要求精确匹配的定时器唯一。保留 `TriggerName`、`Type`、`Qualifier`、原始 `TriggerDesc`、`Enable`、`AvailableStatus`、`CustomArgument`、`Description`，以及可用的创建和修改时间。分别核对 `Enable` 的整数开关、`AvailableStatus` 的可用状态及 `Qualifier` 的版本或别名。SCF HTTP 列表示例与定时器创建示例展示 `BindStatus` 和 `ResourceId`，但 `ListTriggers` 的 `TriggerInfo` 字段表未保证返回两者。实际回包存在时保留原值。字段缺失时通过 CloudBase 归属证据或腾讯云支持补证。成功空集仅说明该次查询范围内未返回结果。权限错误、空响应、多个匹配或缺少关键字段时，保留现场并停止变更。 [SCF ListTriggers](https://cloud.tencent.com/document/api/583/44268) · [TriggerInfo 与 Filter](https://cloud.tencent.com/document/api/583/17244) · [SCF 创建触发器](https://cloud.tencent.com/document/product/583/18589)

## 权限、原位开关与回退

腾讯云 CAM 将 `scf:ListTriggers` 列为函数资源级读权限，将 `scf:UpdateTriggerStatus` 列为操作级写权限，资源项为 `*`，均可受 IP 条件限制。列表成功只证明当次读取，更新权限另用已有 CAM 有效策略或平台书面说明证明。核对拟执行身份实际生效的用户、组或角色策略、会话限制及显式拒绝，并单独确认 CloudBase 托管资源支持该入口。保留脱敏证据，禁止为探权限调用更新接口或变更授权。 [SCF CAM 授权表](https://cloud.tencent.com/document/product/598/70005)

有唯一绑定、原状态、现有权限、CloudBase 支持、当前费用与空集合证据后，另获用户授权才可用 `UpdateTriggerStatus` 原位暂停和恢复。原位方案使用已核实的地域、命名空间、函数、触发器名、`Type=timer` 和实际 `Qualifier`，只切换 `Enable=CLOSE` 或 `Enable=OPEN`，定时器可省略 `TriggerDesc` 入参。获批前须复查无回执、无在途及新增来源，并明确暂停时限、值守人、最晚恢复时间、回退和费用范围。取得写操作 `RequestId` 后，独立回读原绑定、配置和状态。暂停跨两个完整调度周期核对日志和在途执行。恢复原状态后核对两轮自然触发的时间、请求 ID、全零结果，复查集合、告警和账单。响应不明时停止写入并先独立回读。 [SCF UpdateTriggerStatus](https://cloud.tencent.com/document/product/583/89800) · [FR00-100 暂停影响](fr00-100-receipt-timer.md)

## 删除重建备选与费用

仅在原位入口经证实不可用时另审删除重建。先确认现有删除及创建权限与 CloudBase 托管支持，分别取得用户授权。保存原始配置、账号、环境、地域、命名空间、函数及版本、触发器名称和类型、绑定版本或别名、状态、描述、原始 `TriggerDesc`、表达式 `0 */5 * * * * *`、调度时区、自定义参数和依赖。待核字段不能用 `default`、`$LATEST` 或空值补齐。若独立回读核实原配置可完整重建，才按 FR00-101 的单目标流程审议。重点核查漏跑、重复或补发、在途任务、同名冲突、清理和积压告警中断、恢复积压与隔离函数 3 秒超时风险。恢复触发器无法找回已清理回执。 [FR00-101 恢复步骤](fr00-101-receipt-timer-recovery.md) · [SCF 删除触发器](https://cloud.tencent.com/document/product/583/18588) · [SCF 创建触发器](https://cloud.tencent.com/document/product/583/18589)

43 点是 FR00-101 的局部恢复模型，涵盖至多三个假定新增 PG 活跃段、两次自然触发示例和五次云开发 API 示例。12/27 显示可用 10000 点，待结抵扣和当前余额待核。管理面请求归类及抵扣、实际函数用量、日志、流量、PG 活跃与持续存储均待确认。公开 SCF 计费表分别列出函数执行资源、触发次数及关联服务费用，无法据此确认该 CloudBase 托管资源的实际账单。删除重建及原位启停均须单独核算预算上限，新增现金需要另获授权。 [CloudBase 价格](https://cloud.tencent.com/document/product/876/127357) · [微型 PG 计量](https://cloud.tencent.com/document/product/876/120713) · [SCF 计费项](https://cloud.tencent.com/document/product/583/63306)

## 本地验证

Node 20.19.3 运行引用首发计划或调度交接的测试及 `tests/sp09-identity-withdrawal.test.cjs`，164 项通过，含 FR00-102 新增的 3 项文档回归。本地测试核对取证门槛和交接状态，在线绑定、权限与账单待现场核验。

FR00/SP08 未通过，FR01 未放行，OPPO B 挂起，A3-03 保持 HOLD，2026-12-31 维修真机端到端修复检查点不变。
