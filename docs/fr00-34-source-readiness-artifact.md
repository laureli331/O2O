# FR00-34 来源验证 readiness artifact（离线提案）

## 审核基线

- 仓库锁定 `@cloudbase/node-sdk` 3.18.7 (`apps/cloud-functions/package.json`)；该版本号不证明未来/当前服务运行时实际使用同版 SDK。
- 已审阅公开 JS SDK `parseContext`：字段为 `function_name`, `namespace`, `request_id`, `environ`（环境变量对象）；Node SDK 3.18.7 本地声明若不同需分别核对。未由此推断 AppID/OpenID/source 或将 `environ` 视为可信租户绑定。[parseContext](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext)
- 官方小程序示例含「环境配置 → 安全配置 → 小程序关联」和 `getWXContext`，但明确不适用已迁至独立 CloudBase 的场景且示例使用 wx-server-sdk 3.0.1；需平台确认本项目 PG 类型适用入口/版本，示例不证明本项目绑定。[CloudBase 接入示例](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)
- 三种证明必须分开：gate/invocation metadata（请求上下文字段）；AppID 到目标 PG 环境的控制台/账号关联；单次请求实际来源与用户身份。任一项不能替代另外两项。FR00-32 只验证注入值拒绝路径。
- SP09 的生产证据仅限历史部署/功能检查记录中的指定 identity、receipt/withdrawal 资源和当时的只读/调用结果；不提供 FR00-34 目标 PG 的 AppID 关联、运行时身份字段映射或 ACL 证明。见 FR00-29、SP09 runbook。此处不将历史证据外推到新来源探针。
- 最新只读 CLI 仅见 `cloud1-d2gjahlq39bf141c7`；另有目标 PG 管理元数据集合/函数清单。两者未能证明原生小程序当前连接目标 PG。需要同腾讯账号下的只读 AppID/目标环境关联核对及 runtime 字段文档/隔离证据。
- 目标 PG 控制台只读页面「身份认证 → 登录方式 → 微信小程序登录」显示 `湘邻湘友 已启用 微信云开发小程序（wx2414399d423dfb65）`：[登录方式页](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/identity/login-manage)。这只证明目标环境登记/启用了该登录方式关联，不证明原生 `wx.cloud.callFunction` 真机路由、函数实际运行环境或逐请求来源字段。
- 同环境「套餐用量」页面原样显示 `套餐资源点 2.17 万点 / 4 万点`、`资源包 0 点`、`按量计费 0 点`。这是本次观察值，不推算、不承诺未来 ¥0；执行前需刷新实际用量/价格并核对费用边界。

## 本地工作清单与停止条件

1. 记录固定 commit、Node 20.19.3、锁定 SDK 3.18.7、候选环境/AppID；只用脱敏请求引用。不得读取 token、PAT、私钥或原始 OpenID。
2. 先取得平台对以下询问的正式书面答复和可验证文档，再考虑 SOURCE-ONLY。字段缺失、仅由客户端填充、通道语义不确定或 warm instance 不能保证逐请求更新，立即停止并保持默认拒绝。
3. 分开证明 AppID→PG 环境管理关联、原生请求进入指定函数、单请求身份/来源。`parseContext.environ` 只作为待核对值，未经说明不作真实性证明。
4. 不访问数据库；不创建集合、索引、业务函数或环境；不做身份明文日志。没有精确 API/字段契约前不编写 probe。

## 可粘贴技术询问草稿（不发送）

主题：CloudBase PG Node.js 20.19 小程序请求的逐请求可信来源字段与环境绑定

我们项目固定 `@cloudbase/node-sdk` 3.18.7，候选运行时为 Node.js 20.19。请仅以公开文档或可复核的技术说明回答：

1. 在 Node.js 云函数中，原生微信小程序 `wx.cloud.callFunction` 的每次请求，平台提供的可信 AppID、OpenID、调用来源、环境字段的精确 API/属性名、类型和取值语义分别是什么？哪些字段是平台签名/可信上下文，哪些只是请求参数？
2. 普通云函数、管理 API、定时器、数据库触发器分别会得到什么上下文？如何可靠拒绝这些非原生来源？
3. 混合调用通道与 warm instance 下，如何保证身份按每个请求刷新，避免 `getWXContext` 复用旧身份？`parseContext` 各返回字段的真实性边界是什么？请提供对应 Node 运行时、SDK 版本和官方文档/示例。
4. 目标环境现显示小程序登录方式已启用，并登记 AppID `wx2414399d423dfb65`。该登记对原生 `wx.cloud.callFunction` 路由是否充分？原生小程序是否还需在另一环境配置/绑定？管理端已启用登记能否证明函数运行于该 PG 环境？请列出关联和路由各自的官方可核验证据。
5. 能否在一个临时 SOURCE-ONLY 函数验证逐请求字段，而不创建数据库资源、不输出身份原值？请说明隔离路由、最小权限、函数费用/配额与清理方式。

不提供账号、token、OpenID、私钥、签名请求或项目日志给咨询对象。确认可以公开答复后才由用户决定是否发送。

## 候选验证窗口（待批准，不是操作授权）

提案上限：Node 20.19、SDK 3.18.7、最多 1 个 SOURCE-ONLY 函数、管理面请求最多 8、调用最多 12、绝对 30 分钟；现金 ¥0 是拟议边界而非当前套餐观察的推论，200 点仅为规划上限而非技术/厂商配额。管理面 8 次含只读核验、创建、状态核验、删除和确认；提前用尽即停止。开始前刷新现价/配额和用量；不能验证 ¥0 则不开工。

| 编号 | 目标证据 | 上限/停止点 |
|---|---|---|
| M1-M2 | 同账号 AppID/PG 关联及空闲隔离目标只读核验 | 2 管理请求；关联/隔离不清楚即停止 |
| M3 | 创建经审批临时 SOURCE-ONLY 函数 | 1 管理请求；不得有 DB 权限 |
| R1-R6 | 原生账号 A、B、A；逐请求比较仅在函数内计算的一次性等值/布尔结果 | 6 调用；不返回/记录原 OpenID 或跨会话固定 hash |
| R7-R10 | 普通/管理来源、错误环境、缺失身份、warm-instance 连续请求拒绝矩阵 | 4 调用；任何不可信来源被接受即停止 |
| M4 | 核验本轮函数状态 | 1 管理请求 |
| M5 | 删除已批准且本轮 ID 已核验的函数 | 1 管理请求；未知终态不删 |
| M6 | 确认删除结果 | 1 管理请求 |
| M7-M8 | 应急预留 | 保留清理名额，不用于额外调用 |

R1-R10 是成功/拒绝矩阵，R11-R12 为预留；12 是共享绝对调用上限。仓库记录事件云函数可能自动记录 `event`/`returnValue`，所以只输出非敏感状态、受控请求关联和平台请求 ID，不输出原始身份/完整上下文。只读核验按既有授权继续；创建、调用、删除须用户另行批准。当前指定执行器验证仍为 0 资源/0 运行/¥0，尚无指定 runner 来源实证；详见 [FR00-33](fr00-33-isolation-source-verification.md)。成功 A/B/A 仅证明受限 probe 区分，不证明业务 DB ACL、SP09 权限或 runner OIDC/TLS。
