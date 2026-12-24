# FR00-36 CloudBase 支持答复记录（用户转述；本地未独立核验）

## FR00-44 后续关联与留存边界

用户转述客服「这里您是关联的」，客服无法查看账号记录。将其记为客服确认目标小程序关联，结合 FR00-37 的账号级关联和登录方式启用只读观察。真实原生请求路由仍待验证。

FR00-40 的历史只读快照显示 3 条已激活、仅 1 条有昵称。该快照不证明当前数量，本轮没有 B UUID 或可唯一关联的线索。暂不翻查全量目录，也不据此判定 B 无记录。

沿用 FR00-41 的候选范围为 B 原生调用最多 1 次、A 0 次，平台可能新增 0–1 条 `auth.users` 记录或更新登录状态，关闭 `traceUser` 不能消除此影响。保留全部现有行，昵称、时间和总数不能用于归属。只有可唯一确认的本轮新增记录且另获清理批准才可删除。无法可靠归属时，必须先明确批准接受留存，否则停止。临时函数仅清理本轮指定对象，仍须核实入口隔离、确切部署对象及费用，候选上限 1 函数、8 管理请求、30 分钟、¥0。本条仅供确认范围，尚未授权任何操作。A3-03 保持 HOLD。

来源：用户转述腾讯云工单 `202612220420`。本记录不是助手直接读取工单，也不表示已按建议升级或实测。

## 答复摘要与证据边界

- 控制台「身份认证 → 登录方式」的 AppID 启用只表示微信登录身份源；目标环境与小程序的独立关联尚未核验。既有页面观察不构成原生 `wx.cloud.callFunction` 路由证据。
- 支持建议原生 `wx-server-sdk >=5.0.1-beta.1` 的 handler 内读取 `getWXContext()`：`OPENID/APPID/UNIONID/ENV/SOURCE/CLIENTIP`，并称 `SOURCE=wx_client`。这些是工单转述；没有本项目 PG 环境与混合通道实测。支持同时提醒环境变量复用可能残留，所以混合通道不能把 `SOURCE/APPID/ENV` 同源值单独当唯一判据。
- `auth().getUserInfo()` 在 PG 未证；客户端 `data` 不能作为可信身份依据。`parseContext` 的 `request_id/namespace` 可用于日志关联，其中 `namespace` 与真实 EnvID 的语义仍需官方明确对照。客户端 `requestId` 是独立字段，不得互换。
- `traceUser:true` 会记录用户活动。验证提案默认省略/false；除非平台核实必要性并经另行批准，不开启。日志缺失或错误码只作诊断线索，不能证明来源拒绝/通过。
- 仓库继续锁定 Node SDK 3.18.7。支持建议版本不是本地验证或升级授权；需核准确版本、包作用域、PG runtime 支持范围，再由用户单独决定是否改依赖。

## 公开文档交叉核对（范围有限）

CloudBase PG 小程序专页指定 PG EnvID；PG overview 的 `wx-server-sdk` 最低版本要求针对函数访问 PG 资源，不证明 `getWXContext` 的字段在此环境可用。[PG in miniprogram](https://docs.cloudbase.net/quick-start/pg-in-miniprogram) · [PG overview](https://docs.cloudbase.net/quick-start/pg-overview)。`parseContext.namespace` 的公共定义是命名空间，不应直接当真实 EnvID，需平台说明/实测。小程序云函数示例对 `traceUser` 说明会收集 OpenID/最近活跃，故本提案默认不启用。[parseContext API](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext) · [traceUser example](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)

### `auth.users` 副作用授权门

原生小程序首次 `callFunction` 自动登录可能写入 PG `auth.users`；关闭 `traceUser` 不会消除此登录副作用。正式候选运行前，优先由用户指定且确认可用的两个既有测试身份，核对调用前后仅与这两个身份相关的记录/副作用，不查看或输出原始身份。不允许扩大到真实用户、其他表或业务记录。

若不能限定为既有测试身份或不能确认前后副作用，执行停止。任何新增 auth 用户都须在调用前单独批准：测试身份数量、目标环境、留存时长、可验证清理方法及失败回滚；cleanup 只针对经批准且本轮明确 ID 的新增测试记录。不得因函数删除推断 auth.users 已清理，不自动删既有身份。当前未验证该副作用，也未取得上述批准。

官方原生小程序登录说明 `callFunction` 自动登录，首次调用可能在 PG `auth.users` 创建记录；即使 probe 不访问数据库且不启用 `traceUser`，仍可能发生平台自动写入。[miniprogram login](https://docs.cloudbase.net/authentication-v3/method/miniprogram-login)。执行前须优先核对两个既有测试身份及副作用；若不能证明零新增用户记录，必须将可能写入 `auth.users`、留存范围和清理方式单列审批，不能以“只删函数”代替数据副作用审批。页面提及按当前 event/context 创建新实例并下发登录票据的候选机制；不读取/打印票据，不据示例推定能证明微信直连或同实例，优先向平台确认其可信边界。

## 公开文档交叉核对（范围有限）

CloudBase PG 小程序专页指定 PG EnvID；PG overview 的 `wx-server-sdk` 最低版本要求针对函数访问 PG 资源，不证明 `getWXContext` 的字段在此环境可用。[PG in miniprogram](https://docs.cloudbase.net/quick-start/pg-in-miniprogram) · [PG overview](https://docs.cloudbase.net/quick-start/pg-overview)。`parseContext.namespace` 的公共定义是命名空间，不应直接当真实 EnvID，需平台说明/实测。小程序云函数示例对 `traceUser` 说明会收集 OpenID/最近活跃，故本提案默认不启用。[parseContext API](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext) · [traceUser example](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)

## 后续核实清单

1. 在目标 PG 管理端核对「小程序与环境独立关联」的确切设置位置、同账号 AppID/EnvID 的权威读证据及它与登录方式启用的差别。
2. 取得 PG runtime 对逐请求可信字段的版本/类型/不可伪造语义；证明可以阻断管理 API、定时器、数据库触发器和其他非原生通道，并解释 warm instance 混用后如何刷新身份。
3. 对照 `parseContext.request_id/namespace/environ` 与 `getWXContext` 的作用域，确认 namespace 是否对应真实 EnvID；使用非敏感状态和平台请求 ID 做同一实例 A/B/A 证据，不记录原始身份。
4. 确认最小部署/删除权限、函数运行时准确版本、执行和清理回执，以及执行前套餐与费用。FR00-34 的 8 管理请求/12 调用/30 分钟/¥0 仍只是待刷新、待授权候选。

## 工单后续（用户转述，尚待独立核验）

用户转述支持后续承认此前因缺少授权凭证，关联查询没有实际发出；AppID/目标环境关联仍未核实。主账号关联和目标环境登录设置已分别按 FR00-37 记录为只读页面观察，不用工单答复替代。支持称 PG `auth.users.id` 即 OpenID；官方文档核对后已纠正：CloudBase AuthUser 的 `Id` 是用户 UUID，登录说明中的 `auth.users.id` 对应 JWT `sub`，微信 OpenID 由 `getWXContext` 的 `OPENID` 读取，二者不等同。[AuthUser schema](https://cloud.tencent.com/document/api/876/34822#AuthUser) · [miniprogram login](https://docs.cloudbase.net/authentication-v3/method/miniprogram-login)。`DescribeAuthUsers` 必填 `EnvId`，可选 `PageNumber` 和 `PageSize`（1–1000），并返回总数，不提供 OpenID 过滤；全量差分只生成候选，不能证明 B 归属。[DescribeAuthUsers](https://cloud.tencent.com/document/product/876/142134)。若已有已知且获授权的用户 UUID，优先用官方 `DescribeAuthUser`（EnvId + Id，返回单个 User）；当前 B UUID 未知，不能以昵称/OpenID 代替。[DescribeAuthUser](https://cloud.tencent.com/document/api/876/142135)。零新增差分也不能反推 B 已有记录。关闭身份源自动注册可能影响登录，未核实前不得改。不得关闭注册、跑 SQL/云调用、改依赖或外发咨询。

当前没有发送工单答复、升级 SDK、创建资源、调用云函数或变更 HOLD。即使无 probe 自身 DB 操作，也须把平台自动 `auth.users` 写入作为可能副作用另行核准。FR00-33 两轨仍独立，A3-03 保持 HOLD，FR01 不放行。

## FR00-43 只读定位与人工复核

- `DescribeAuthUsers` 的可选 `Filter` 仅模糊匹配邮箱或用户资料全名。两个测试昵称可能相同，并无经过核验的 B UUID；调用列表接口不会解决归属，现有记录保持未确认。[DescribeAuthUsers](https://cloud.tencent.com/document/product/876/142134)
- 历史 `sp09WithdrawalEnvelopeCheck` 运行的是合成登记、撤回准备、提交和回执查询；已有导出可以佐证历史到达，不能据此认定该历史业务函数是可安全复用的无写入探针。[历史记录](fr00-39-historical-device-call-linkage.md)
- 下一项可请用户批准在原工单 `202612220420` 转人工，仅核对精确 EnvID/AppID 的关联和 B 账号安全只读核对方式。无需新工单、服务角色或原始身份。尚未转人工；FR00-41 的部署与调用审批条件继续适用。
