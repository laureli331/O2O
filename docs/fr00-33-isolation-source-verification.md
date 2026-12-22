# FR00-33 A3-03 隔离来源验证方案（本地提案，待分轨授权）

## 目标与禁止外推

本方案只准备验证证据，不授权云端请求、部署、派发、采购、业务写入或解除 HOLD。2026-12-31 维修检查点保留。FR00-31/32 的本地模拟只证明离线状态机和输入拒绝；它们不能证明指定 runner 或真实微信请求的来源。两条轨道分别批准、执行和验收，任一轨通过不代表另一条轨通过。

## 轨道 A：指定 runner 的同一运行来源证据

### 必须证据

1. 保存同一 GitHub OIDC run 的标准 issuer、audience、repository、ref、workflow、run ID、attempt；由当前 JWKS 验签，并把 claim 与被审阅提交和批准窗口匹配。
2. CSR、私钥持有证明和签发/配置都绑定同一个 run。私钥不进入日志、聊天、环境报告或工件；只输出不可逆短指纹和验签布尔值。
3. 使用标准 TLS 实际握手证明目标名/地址、证书链、时间边界与一次性授权一致。只看本地证书文件、模拟 TLS 或静态配置不算实际 TLS 证据。
4. 在同一隔离入口记录脱敏的 `accepted/rejected`、run/attempt 引用、请求引用和阶段；不得记录 token、CSR 原文、私钥、JWKS 敏感载荷或 OpenID。普通拒绝试验必须证明错误 run、过期授权与重复使用都拒绝。
5. 先独立确认可复用资源当前未计费、未被其他任务占用且逻辑隔离。现有证据没有已批准且可复用的目标；不得假定旧资源还在，也不得重购作为默认路径。找不到符合条件的零增量资源时停止，先让用户决定是否允许提出有成本/资源变化的具体选项。

### 失败条件

不能把同一 run 的 OIDC、CSR/key possession、标准 TLS 和脱敏记录闭合关联；JWKS 无法验证；来源或环境歧义；一次性授权过期/复用后仍接受；或剩余授权窗口不足以完成检查，均为失败。GitHub OIDC 公开 claim 可核 `run_attempt`、`workflow_ref/sha` 等 run 级值，但不提供唯一物理 runner 身份证明。launcher 的配置下限 `window >= watch + 360000 ms` 是本地配置约束，不是 live 剩余时间证据。[GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc)

## 轨道 B：真实微信请求级来源

目标隔离环境为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，AppID 为 `wx2414399d423dfb65`；这只是目标标识，不证明当前账号/工程/运行时实际连接关系。CloudBase PG 资料表明 `wx.cloud.callFunction` 支持 OPA，而 PG 原生数据库调用不支持 OPA；安全规则页面说明管理 API、定时器和数据库触发器可绕过客户端访问控制。因此这条探针只可验证请求级入口，不可替代数据库 ACL。实例复用说明混用调用通道时 `getWXContext` 可能保留旧身份，并建议 `parseContext` 作为候选；公开 JS SDK v3 `parseContext` 文档只定义 namespace/function/request_id/environment，没有给出本 PG runtime 的 OpenID/AppID/source 映射。先要求可核实的平台字段映射与隔离证据；没有之前不实现探针、不引入 SDK、不把客户端字段/warm instance 状态作为证明。[CloudBase function call](https://docs.cloudbase.net/cloud-function/function-calls) · [CloudBase security rules](https://docs.cloudbase.net/database/security-rules) · [CloudBase instance reuse](https://docs.cloudbase.net/cloud-function/develop/instance-reuse) · [JS SDK parseContext](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext)

最小提案为一个临时 `SOURCE-ONLY` 函数候选 `fr00Tx02Source33`：Node 20；0 个新集合、0 个索引、无数据库读写；无第三方/日志服务输出身份；只返回脱敏的成功/拒绝布尔值和请求引用。对同账号 A/B/A 验证 A 的伪名一致、B 不同；对未登录/普通函数来源、错误 AppID、错误环境、缺失/不可信身份验证失败，且在同一 warm instance 先成功后仍失败。不得显示、记录或传输原始 OpenID。

### 建议硬上限（不含审批）

- 至多 1 个新增临时函数；管理面请求单独计数上限 8。
- 运行调用上限 12，绝对窗口 30 分钟；不得用 exhausted/unknown 结果自动重试。
- 现金上限 ¥0；不增加数据库/存储资源。当前套餐配额和函数是否免费尚未确认，超过 ¥0 或产生账单风险即停止。
- 只清理本轮经审批新建且已确认 ID 的资源；任何基线重名、状态不明或终态未知资源都不自动删除。

此 SOURCE-ONLY 探针不验证 FR00-29 的业务集合 ACL、发布/申请事务、PGDoc 原子性、生产路由或完整产品功能；也不构成 runner 轨道 A 的来源证明。

## 两轨共同验收与审批门

| 阶段 | 需要的证据/决定 | 失败动作 |
|---|---|---|
| 0 本地 preflight | 复跑 FR00-31/32；真实代码、固定提交、脱敏核对与预算表 | 不触网、不排队 |
| 1 路由/资源只读核验 | 分别锁定 runner 入口与微信请求入口、账号、环境、路由；确认现有零增量隔离资源，或停下请求用户做成本/资源决定 | 不新建、不调用 |
| 2 独立授权 | 用户分别批准轨道 A/B 的目标、账号、固定 SHA、请求清单、窗口、预算、监控与清理对象；¥0 边界不得扩大 | 未分别批准的轨道不执行 |
| 3 证据运行 | 分轨按上述成功/拒绝矩阵采集脱敏证据；发生超时、歧义、成本变化或来源不符立即停止 | 不恢复重跑、不自动清理未知终态 |
| 4 验收/发布 | 用户审阅证据后另行决定；A3-03 HOLD 和 FR01 放行仍是独立决策 | 失败保持 HOLD |

当前没有达到阶段 1 的资源和来源证明，因此本文件是计划，不是执行许可；没有重新购买或重跑 TLS。用户下一步只需先决定是否愿意在来源不明确时继续让团队核对现有授权/资源，以及是否愿意在没有零成本隔离资源时接收独立的成本/资源提案。

## 本地只读 preflight 记录

本轮同 AppID/目标环境的只读 CLI 列表显示 8 个函数、10 个集合；候选 `fr00Tx02Source33` 不存在，且无 `sp08` 集合。集合列表请求引用 `82c1a48c-7aa6-4f10-adca-558933fde8c7`。这没有读取凭据或数据行，也不能证明当前桌面/运行时连接状态。由于未找到零增量隔离目标，停止在阶段 1，不创建或调用函数。
