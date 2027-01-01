# FR00-37 SOURCE-ONLY 来源探针审批草案（证据未齐，不请求部署批准）

## 最新结论与本地验证

用户转述腾讯云工单 `202701015086` 确认，混合调用时平台不保证清除或覆盖 `TCB_SOURCE`。发布版 `wx-server-sdk@5.0.1-beta.1` 的 `getWXContext().SOURCE` 读取该进程环境变量。缺失或异常时拒绝，也挡不住旧值与旧微信身份一同残留。下方保留历史审批草案供追溯，原 SOURCE-ONLY 范围停止推进，样本通过不能用作放行证据。将诊断函数独立部署可以分开职责，管理端能否进入维修函数仍取决于调用权限及维修入口的逐请求验证。 [SDK 发布包](https://registry.npmjs.org/wx-server-sdk/-/wx-server-sdk-5.0.1-beta.1.tgz) · [实例复用](https://docs.cloudbase.net/cloud-function/instance) · [PG 权限模型](https://docs.cloudbase.net/database/postgresql/authorization-model)

| 项目 | 已核对 | 缺证与停止条件 |
| --- | --- | --- |
| 票据复用 | CloudBase 文档说明微信云开发模式自动登录。v3 Access Token 可通过环境固定的签发方和公钥验证，`aud` 对应环境，`sub` 对应 CloudBase 用户。项目复用现有 request-local 入口和 shared 的 AppID/OpenID 账号绑定。 | PG 目标运行时尚未证实存在能受支持地提取并验证的本次请求票据及可信小程序来源。文档通用 claims 没有 AppID。匿名 Access Token 也可能有真实 `sub`。仅通过 token 验签、存在用户 ID、请求体中的 AppID 或进程环境变量均不能生成现有 `wechat-mini-program` 来源事实。 |
| 账号与权限 | 本地以注入的合成宿主事实运行既有维修入口。A、B 分别进入自己的账号路径。无事实、名单外、错 AppID、错环境、仅带管理凭证或缺来源的登录结果均在事务前拒绝，残留的 A 上下文不参与判定。 | 合成测试只证明入口消费宿主事实的行为。两个真机账号需要从可信绑定建立 CloudBase 主体与已验证微信身份的对应，并按原业务角色执行业务授权。 |
| 来源与原键 | 保留原现场重叠验收。 | 有可信候选后，按同一实例的 A→管理端→B、A/B 并发、越权原键查回逐项验收。仅使用批准的目标、调用预算和清理范围。登录可能产生 `auth.users` 副作用，须另行批准。 |

下一步优先核实原生 `wx.cloud.callFunction` 在目标 PG 底座上的票据入口、AppID 绑定及调用来源语义。文档中的 `cloud.createNewInstance({ user: { event, context } })` 用于建立当前用户身份的云资源客户端。发布版入口把配置传给 Provider 初始化，单凭这一层源码无法确认票据如何校验，也无法证明管理端载荷不能替代用户上下文。若只证明用户登录，仍不能沿用当前「只接受小程序来源」的入口契约。候选 SDK 版本、锁文件、实际依赖兼容性及许可证需在选型决定后核对，本次没有引入依赖或实现验签器。B-1、A3-03 继续 HOLD，FR01 不放行。 [小程序登录](https://docs.cloudbase.net/authentication-v3/method/miniprogram-login) · [凭证与 JWT](https://docs.cloudbase.net/authentication-v3/credential) · [合成入口测试](../tests/fr00-26-request-writes.test.cjs)

### SDK 票据路径补查

- 读取 npm 发布包的 Node CommonJS 实现。`wx-server-sdk 5.0.1-beta.1` 依赖 Node SDK `4.2.0`，后者转发至 JS SDK `~3.10.2`；该区间已发布的 `3.10.2–3.10.4` 没找到后续版本的显式用户票据授权分支。`5.0.1-beta.2 → 4.2.2 → ~3.11.3`，已发布的 `3.11.3` 和 `3.11.4` 都有该分支。传入 `user` 后，该分支提取用户票据并为出站请求设置 Bearer 授权，缺票据时拒绝。官方文档也说明缺票据不回退管理员凭证。该结论只覆盖所查版本和分支，目标 PG 的运行时行为未验。 [beta.1](https://registry.npmjs.org/wx-server-sdk/5.0.1-beta.1) · [beta.2](https://registry.npmjs.org/wx-server-sdk/5.0.1-beta.2) · [JS SDK 3.11.4](https://registry.npmjs.org/@cloudbase/js-sdk/3.11.4) · [官方用户身份调用说明](https://docs.cloudbase.net/ai/model/wx-server-sdk-access#以用户身份调用大模型)
- SDK 会从本次调用参数的多个位置提取票据，其中包括事件数据。提取并转发只解决出站用户授权，不能据此生成「平台认证的本次小程序直调」事实。CloudBase 提供 `GET /auth/v1/user/me` 作为持有效用户票据时读取当前用户及绑定身份源的候选。待确认该方法能否在目标环境通过受支持的用户实例发起，以及是否有权威字段同时证明 AppID 与本次调用来源。用户绑定了某身份源也不等同于本次由该小程序发起。 [当前用户接口](https://docs.cloudbase.net/http-api/auth/user-me)
- 仅把 beta.2 列为本地选型候选。依赖锁、环境配置和验收门槛沿用现状。后续获批的验证优先选择能返回已验证主体的非业务写入接口。真机 A、B、管理端拒绝、同实例复用和越权查回仍待验证，原现场重叠验收保留。

## 当前只读观察

- FR00-35 已记录目标 PG 环境登录方式页显示小程序 AppID 已启用；这只证明登录身份源登记，不证明原生 callFunction 路由。
- 腾讯云账号中心「微信公众号（注册方式）」显示已关联脱敏名称 `湘**友`，不展示完整 AppID；用户此前确认该主账号关联 `wx2414399d423dfb65`。这是账号级关联证据，不等同于环境独立关联或真机路由。[账号中心](https://console.cloud.tencent.com/developer)
- 本次目标 PG 控制台只读查看「安全管控 → 环境设置 → 管理环境」卡片，未看到独立「小程序关联」的可核验证据。此观察仅为“尚未核实”，不是未绑定结论。
- 「身份认证 → 用户管理」当前页面显示 3 行。没有获授权的 A/B 测试身份与用户行映射；不得把任意现有行当测试账号。未查/输出原始身份，也未运行微信。

## 当前停止门

官方 PG 快速开始将同一主账号关联列为前提，并说明不走 IDE 环境转换；账号级关联已有只读证据，但不证明独立 PG 环境关联或真实路由。仍需按官方定义核实环境关联证据，不假定工单所述入口即代表路由成立。[PG create environment](https://docs.cloudbase.net/quick-start/create-env) · [PG mini-program](https://docs.cloudbase.net/quick-start/pg-in-miniprogram)。再由用户明确指定两个可用测试微信，并证明 A/B 身份能够区分、同一 warm instance A/B/A 的请求级行为。未满足前不请用户批准部署/调用，也不创建函数。

继续核实 PG runtime 的可信逐请求字段、普通/管理/定时/触发来源拒绝与实例复用隔离。不得把客户端字段、已有用户行、登录方式 enabled、`parseContext.environ` 或 support paraphrase 当作身份来源证明。

## 满足门槛后的候选范围（仍须单独执行授权）

- 仅 1 个临时函数 `fr00Tx02Source33`；无新增集合、索引或业务函数，不访问数据库。Node 20.19，SDK 3.18.7 不升级；`traceUser` 默认 false/省略。
- 最多 8 次管理请求、12 次调用、30 分钟绝对窗口；¥0 是拟议上限，开始前须刷新费用/配额。任一费用不确定或预计非零即停止。A/B/A 和拒绝矩阵共享 12 次上限，留有调用预留；管理清理核验/删除/确认必须留出名额，不因额外检查耗尽。
- 成功矩阵：两个用户均由用户指定并完成映射后，A/B/A 同一实例；只保存非敏感判定、随机测试引用与平台请求 ID，不输出 OpenID、完整 `event/returnValue`、token、登录票据或跨会话固定身份 hash。
- 拒绝矩阵：缺失/无效身份、错 AppID/环境、普通/管理/定时/触发通道；warm instance 连续混合请求不得沿用旧身份。
- 首次原生 callFunction 可能自动写 PG `auth.users`，即使 `traceUser=false` 且 probe 本身不查写 DB。调用前核对两个已指定测试身份现状；如不能证明不新增，须另行批准新增身份数量、留存和可核验清理。只清本轮指定临时函数及经另批的本轮新增测试身份记录；绝不清现存用户行。
- 证据需确认身份来源、请求关联、普通错误拒绝、调用预算、函数清理回执及经批准新增身份记录的留存/清理回执。unknown/歧义即停止，不重试、不扩大范围。

## 时间与状态

此草案不授权读取身份原值、云调用、创建/部署、数据写入/删除或支持工单外发。A3-03 继续 HOLD；FR01 不放行。2026-12-31 是维修真机链路修复检查点，不是上线日期。只有前置身份/环境关联证据齐备后，才准备具体独立审批单。
