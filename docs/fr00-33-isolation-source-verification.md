# FR00-33 A3-03 隔离来源验证方案（本地提案，待分轨授权）

## 目标与禁止外推

本方案只准备验证证据，不授权云端请求、部署、派发、采购、业务写入或解除 HOLD。2026-12-31 维修检查点保留。FR00-31/32 的本地模拟只证明离线状态机和输入拒绝；它们不能证明指定 runner 或真实微信请求的来源。两条轨道分别批准、执行和验收，任一轨通过不代表另一条轨通过。

## 轨道 A：指定 runner 的同一运行来源证据

### 必须证据

1. 保存同一 GitHub OIDC run 的标准 issuer、audience、repository、ref、workflow、run ID、attempt；由当前 JWKS 验签，并把 claim 与被审阅提交和批准窗口匹配。
2. CSR、私钥持有证明和签发/配置都绑定同一个 run。私钥不进入日志、聊天、环境报告或工件；只输出不可逆短指纹和验签布尔值。
3. 使用标准 TLS 实际握手证明目标名/地址、证书链、时间边界与一次性授权一致。只看本地证书文件、模拟 TLS 或静态配置不算实际 TLS 证据。
4. 在同一隔离入口记录脱敏的 `accepted/rejected`、run/attempt 引用、请求引用和阶段；不得记录 token、CSR 原文、私钥、JWKS 敏感载荷或 OpenID。普通拒绝试验必须证明错误 run、过期授权与重复使用都拒绝。
5. 轨道 A 目前没有经核实且获批的可复用 runner verifier。该轨道云端范围当前为 0 个资源、0 次运行、¥0；任何候选资源/运行都须先提交精确范围和独立授权，不重购、不重跑历史 TLS。

### 失败条件

不能把同一 run 的 OIDC、CSR/key possession、标准 TLS 和脱敏记录闭合关联；JWKS 无法验证；来源或环境歧义；一次性授权过期/复用后仍接受；或剩余授权窗口不足以完成检查，均为失败。GitHub OIDC 公开 claim 可核 `run_attempt`、`workflow_ref/sha` 等 run 级值，但不提供唯一物理 runner 身份证明。launcher 的配置下限 `window >= watch + 360000 ms` 是本地配置约束，不是 live 剩余时间证据。[GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc)

## 轨道 B：真实微信请求级来源

目标隔离环境标识为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，AppID 为 `wx2414399d423dfb65`；最新只读 preflight 未发现候选名 `fr00Tx02Source33`，这只排除名称冲突，不证明该环境不能承载隔离验证。轨道 B 仍缺 runtime/request-source 字段映射、账号/工程当前绑定确认和配额/费用核实。CloudBase PG 资料表明 `wx.cloud.callFunction` 支持 OPA；管理 API、定时器和数据库触发器可绕过客户端访问控制，因此探针只验证请求入口，不替代 DB ACL。[OPA overview](https://docs.cloudbase.net/envconfig/authz-opa/intro) · [function calls](https://docs.cloudbase.net/cloud-function/function-calls) · [security rules](https://docs.cloudbase.net/cloud-function/security-rules) · [function coding context](https://docs.cloudbase.net/cloud-function/how-coding)

CloudBase 实例复用文档指出混用调用通道时 `getWXContext` 可能保留旧身份，建议评估 request `parseContext`；公开 JS SDK 文档列 `function_name`, `namespace`, `request_id`, `environ`（环境变量对象），没有给出此 PG runtime 的 OpenID/AppID/source 字段映射。[instance reuse](https://docs.cloudbase.net/cloud-function/instance) · [JS SDK parseContext](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext)。在取得字段来源与通道矩阵前，不实现 probe、不加 SDK、不接受客户端声明字段。可向平台核实：每个字段是否由平台生成且不可伪造；原生小程序、普通函数、管理 API、定时器/触发器分别如何填充；warm instance 是否每请求重建可信上下文；哪些官方或隔离证据能独立验证这些事实。仅整理问题，不对外发送。

最小提案为一个临时 `SOURCE-ONLY` 函数候选 `fr00Tx02Source33`：Node 20；0 个新集合、0 个索引、无数据库读写；无第三方/日志服务输出身份；只返回脱敏的成功/拒绝布尔值和请求引用。对同账号 A/B/A 验证 A 的伪名一致、B 不同；对未登录/普通函数来源、错误 AppID、错误环境、缺失/不可信身份验证失败，且在同一 warm instance 先成功后仍失败。不得显示、记录或传输原始 OpenID。

### 轨道 B 候选上限（仍需单独授权；不代表技术或套餐限制）

- 条件候选为 1 个临时函数 `fr00Tx02Source33`、Node 20.19、256 MiB、10 秒；8 次管理请求、12 次运行调用、30 分钟绝对窗口、现金 ¥0。
- 200 点是继承的规划上限，不是技术或厂商配额。执行前刷新账户配额/价格；不能证明 ¥0 或预算越界即停止。
- 仅清理本轮已批准新建且 ID 已核验的资源；状态未知不自动删除。A 轨预算独立，当前 0 资源/0 运行/¥0。

此 SOURCE-ONLY 探针不验证 FR00-29 的业务集合 ACL、发布/申请事务、PGDoc 原子性、生产路由或完整产品功能；也不构成 runner 轨道 A 的来源证明。

## 两轨共同验收与审批门

| 阶段 | 需要的证据/决定 | 失败动作 |
|---|---|---|
| 0 本地 preflight | 复跑 FR00-31/32；真实代码、固定提交、脱敏核对与预算表 | 不触网、不排队 |
| 1 路由/资源只读核验 | 分别锁定 runner 入口与微信请求入口、账号、环境、路由；确认现有零增量隔离资源，或停下请求用户做成本/资源决定 | 不新建、不调用 |
| 2 独立授权 | 用户分别批准轨道 A/B 的目标、账号、固定 SHA、请求清单、窗口、预算、监控与清理对象；¥0 边界不得扩大 | 未分别批准的轨道不执行 |
| 3 证据运行 | 分轨按上述成功/拒绝矩阵采集脱敏证据；发生超时、歧义、成本变化或来源不符立即停止 | 不恢复重跑、不自动清理未知终态 |
| 4 验收/发布 | 用户审阅证据后另行决定；A3-03 HOLD 和 FR01 放行仍是独立决策 | 失败保持 HOLD |

当前未完成阶段 1 的来源字段映射与配额核实，因此本文件是计划，不是执行许可；未重新购买或重跑 TLS。既有只读核查不需额外用户介入；只有当字段映射/目标账号确认/预算明确后，才提交包含确切窗口、资源、调用数和清理范围的执行授权请求。

## 本地只读 preflight 记录

本轮同 AppID/目标环境的只读 CLI 列表显示 8 个函数、10 个集合；候选 `fr00Tx02Source33` 不存在，且无 `sp08` 集合。集合列表请求引用 `82c1a48c-7aa6-4f10-adca-558933fde8c7`。这没有读取凭据或数据行，也不能证明当前桌面/运行时连接状态。仅确认候选名无冲突；停止在来源字段和配额待核实处，不创建或调用函数。

同 AppID 的 `cloud_env_list` 只返回 `cloud1-d2gjahlq39bf141c7`；这不能证明目标 PG 管理元数据所属环境与当前小程序运行时绑定。下一步需由同一腾讯账号核对目标应用关联和预期原生运行环境，并独立核实请求来源字段；不得从 CLI 可见环境推断 runtime 连接。
