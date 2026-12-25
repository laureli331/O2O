# FR00-71 维修本地网关候选

基线 `030ccf1`。本轮仅验证本地构建和合成 SDK。没有云端写入、部署、调用、外发或推送。OPPO B 挂起，A3-03 保持 HOLD，12/31 检查点不变。

## 路由与边界

| 路径 | 本地验证范围 |
| --- | --- |
| `POST /api/v1/application/withdraw` | 按 PRD 正文 `operation=withdraw` 和 `objectId=applicationId`，转为既有 `application.withdraw`。本人、轮次和版本由事务复核。重放保留首次请求号。 |
| `POST /api/v1/operation/getResult` | `module=application`、`originalOperation=withdraw`，仅凭原对象和原键查回。重验账号、申请及历史撤回版，原结果保留原请求号，查询使用新请求号。旧回执缺原请求号或轮次时返回 unknown。无写入或重放。 |
| `__local/fr00-71/repair/*` 和 `repairCandidate`、`repairCandidateQuery` | 明确隔离的本地诊断入口，复用现有发布、申请、选人及原命令查询。查询仍需完整原命令以校验摘要。禁止将其作为正式 PRD 路由。 |
| 通知及其他模块 | 通知继续走 FR70 路由。投递由独立内部 worker 处理，用户网关不注册消费入口。未拥有的模块交原 fallback，保留原事件。 |

PRD 发布使用 `objectId=me` 和 `form`，申请使用 `roundId`、版本及资料与条款，选人使用 `trade.selectApplicant`、轮次及完整条件与计佣版本。候选内部发布使用需求 ID，申请和选人使用需求 ID、各自较窄的载荷。正式桥接仍缺经验证的轮次到需求解析、完整资料和政策校验、公开结果投影及各操作可按 PRD 查询的原回执。不能直接透传或丢弃字段。当前本地候选没有宣称这些正式路径已接通。

## 身份与权限

`fr00RepairApiGateway71` 的 `main` 默认拒绝。组合显式注入同一逐请求身份验证器，复用现有 SP09 绑定、资格和控制端口，检查版本、需求、申请、回执和 outbox 的候选映射一致。现有绑定表、修订版、轮次、私密记录和审核端口均需真实环境另证。合成身份与审核通过只证明本地规则。

[CloudBase 身份认证](https://docs.cloudbase.net/service/authentication)、[实例复用](https://docs.cloudbase.net/cloud-function/instance)及[小程序登录](https://docs.cloudbase.net/authentication-v3/method/miniprogram-login)提供平台能力信息。HTTP 网关认证或环境级密钥不能证明逐请求微信主体，混合调用时也不能单凭 getWXContext 的残留字段放行。运行身份、入口、ACL、IAM、审核与实际 PG 事务能力尚未验证。

## 合成轨迹与预算

测试使用锁定 SDK 形状的本地桩。单次轨迹中发布 13、发布查回 4、申请 17、申请查回 4、撤回 16、正式撤回查回 6、选人 33、选人查回 5、通知列表 12、已读 17、已读查回 12 个 SDK 操作。包含事务控制调用。撤回正式查回额外读取申请和历史版本，比原命令查回多 2 次读取。新增同事务回执字段不新增文档。新增一个本地构建包，原有 13 包保留。

以上是指定夹具的逻辑轨迹，包含模拟提交响应丢失。额外负例、重试、通知 worker、分页和清理需单独计入。真实网络请求、SDK 内部重试、费用、部署和清理上限未证，历史预算不可作为本轮云端授权。无云端资源创建或清理对象。

## 验证

使用 Node 20.19.3 执行 `tests/fr00-22-selection-sp09.test.cjs`、`tests/fr00-25-release-candidate.test.cjs`，以及全部 `fr00-*.test.cjs`、`sp08-*.test.cjs` 和 `tests/first-release-plan.test.cjs`。对 shared 与 cloud-functions 执行 TypeScript 检查及工作区边界检查。合成链路包括撤回后重申、旧版本拒绝、跨账号拒绝、未知提交原键只读查回、通知独立消费及已读查询。真实平台、权限和正式路由仍待验证。

实际结果为全组 590 通过、0 失败、0 跳过，三文件聚焦 113 通过。shared、cloud-functions 和 candidate.ts 严格类型检查及工作区边界检查均通过。candidate.ts 单独使用 `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --types node --skipLibCheck` 检查。
