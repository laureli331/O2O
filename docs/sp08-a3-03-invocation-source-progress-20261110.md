# SP08-A3-03 调用来源只读调查进度

日期：2026-11-15（本次补充）
范围：只读调查现有 SP01 隔离测试页、云函数入口、锁定的 `wx-server-sdk@4.0.2` 本地类型/实现及 CloudBase 官方公开资料；本次另记录用户提供的腾讯云客服书面答复。该答复不是公开文档或目标环境实测，本记录未独立核验工单编号；未设计 manifest，未运行 CloudBase 或进行任何云端操作。

## 结论

隔离测试页确实从微信小程序调用 `sp01IdentityProbe`，但当前实现没有让服务端证明请求来自这个特定页面，也不能拒绝同一获准身份从其他客户端或页面调用。精确锁定的 `wx-server-sdk@4.0.2` 类型声明包含可选 `ENV` 和 `SOURCE`；本地实现若发现 `WX_CONTEXT_KEYS` 不存在，会先返回空对象，只有继续执行后续路径时才将 `ENV` 设为 `TCB_ENV || SCF_NAMESPACE`，且仅在 `TCB_SOURCE` 存在时设置 `SOURCE`。CloudBase 官方资料说明 `TCB_ENV` 是环境 ID，通用云函数 context 含调用来源信息。这证明了本地 SDK 的条件性静态取值路径，但没有证明目标运行时每次请求都提供正确、当前、可信的值，也没有证明来源值能识别具体页面或 harness。现有 handler 仍未比较 EnvID。用户提供的腾讯云客服书面答复进一步确认：在目标 `cloud1` 文档数据库环境中，原生 `wx.cloud.callFunction` 不经过 OPA；函数级安全规则和 OPA 可限定是否允许调用，但不限定特定调用者；运行时/审计不提供不可伪造的指定 runner 身份或渠道证明。因此，指定 harness 来源硬门槛在该环境下属于客服答复确认的平台能力不支持，不能通过改用服务端 Node SDK/HTTP API 或管理端数据库验证来替代。A3-03 继续 HOLD。

## 证据与适用边界

| 发现 | 证据 | 状态 |
|---|---|---|
| 测试页发起普通小程序云函数调用 | [页面调用代码](../tools/sp01-storage-probe/miniprogram/pages/index/index.js#L25-L28) 调用 `wx.cloud.callFunction({ name: 'sp01IdentityProbe', data: { nonce } })`。 | `source-confirmed`：证明现有页面代码的调用路径，不证明服务端可识别页面来源。 |
| 目标 EnvID 写在客户端初始化 | [小程序初始化](../tools/sp01-storage-probe/miniprogram/app.js#L3-L8) 从客户端常量传入 `wx.cloud.init({ env: TARGET_ENV_ID })`。这是客户端选定目标环境的证据，不是服务端对实际 EnvID 的核验。 | `source-confirmed` |
| 云函数使用部署环境，但未断言其 EnvID | [云函数入口](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/index.js#L7-L12) 使用 `cloud.DYNAMIC_CURRENT_ENV`，再读取 `getWXContext()`；没有固定目标 EnvID 比较。 | `source-confirmed`；实际部署位置仍为 `runtime-unverified`。 |
| 入口检查身份上下文和 AppID | [处理器](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/handler.js#L14-L27) 要求 OPENID、APPID 非空并比较目标 APPID，然后返回由身份与 nonce 计算的指纹。 | `source-confirmed`：AppID 检查不证明具体页面或客户端；代码没有测试人员 OPENID 白名单。 |
| 锁定 SDK 暴露 ENV/SOURCE | [锁文件](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package-lock.json#L1121-L1129) 锁定 `wx-server-sdk@4.0.2`；本地安装的[类型声明](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L114-L122) 声明可选 `ENV`、`SOURCE`；[本地实现](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.js#L2970-L2999) 在 `WX_CONTEXT_KEYS` 存在并进入后续路径时将 `ENV` 设为 `TCB_ENV || SCF_NAMESPACE`，仅在 `TCB_SOURCE` 存在时设置 `SOURCE`，否则 `getWXContext()` 先返回空对象。CloudBase [环境变量说明](https://docs.cloudbase.net/cloud-function/resource-integration/cloudbase) 说明云函数中的 `TCB_ENV` 可用于获取环境 ID；通用[普通云函数 context 文档](https://docs.cloudbase.net/cloud-function/how-coding) 列出“调用来源”信息。 | `local-static-source-confirmed`：SDK 声明与条件性读取路径已静态核查；`node_modules` 在本项目中被忽略，未纳入提交。未证明目标运行时的实际值、`WX_CONTEXT_KEYS`/来源变量是否每次请求设置、来源值新鲜度、`SOURCE` 的具体枚举/可信语义或页面级区分。 |
| nonce 只做格式检查 | [身份合同](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/identity-contract.js#L3-L8) 定义目标 AppID 和 nonce 正则；处理器未持久化 nonce，也没有单次消费或防重放逻辑。 | `source-confirmed` |
| README 限定预期调用方式 | [探针 README](../tools/sp01-storage-probe/README.md#L45-L55) 要求从目标小程序工程调用，且不要从控制台测试面板或 HTTP 入口调用。该说明是操作流程，不是服务端强制门禁。 | `source-confirmed` |
| 腾讯云客服对 `cloud1` 文档数据库调用来源能力的书面答复 | 用户提供的客服答复称：原生 `wx.cloud.callFunction` 不经过 OPA；函数级安全规则保留 `*` 通配规则并增加函数名条目可限定单函数，修改约 1–3 分钟生效；OPA 可按请求路径前缀限定，保存后立即生效。两种规则均可改回/删除撤销，但只控制是否允许调用，不限制调用者身份。运行时/审计不支持不可伪造的指定 runner 身份或渠道证明。客服同时明确，“只接受指定服务端调用身份并拒绝原生小程序调用”的组合不支持。 | `vendor-support-confirmed-user-provided`：作为用户转述的书面支持答复记录；未提供或核验工单编号，未独立核验目标环境策略，也不是公开规则或实测证据。它足以确认当前候选平台能力不能满足指定 harness 来源证明门槛；不授权更改门槛或执行云端操作。 |

CloudBase 官方说明 `getWXContext()` 的 OPENID/APPID 等上下文来自微信小程序云调用链路；但该身份信息只有在云函数始终仅由小程序端调用时才可按该说明信任。官方同时警告：混合小程序、Web、HTTP 等调用来源时，实例复用可能让非小程序请求读到残留身份环境变量。资料：[微信小程序调用云函数](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)、[云函数实例复用](https://docs.cloudbase.net/cloud-function/instance)（核对日期：2026-11-10）。SDK 的 `SOURCE` 同样来自进程环境变量；此处没有证据证明它在混合来源和实例复用场景下每次都代表当前请求。

上述 SDK 声明与实现来自当前工作区安装的 `wx-server-sdk@4.0.2`，包版本与已提交 package.json/package-lock 一致；该 `node_modules` 目录被忽略，不是仓库内可直接复核的跟踪文件。本次未重新安装依赖，故将其限定为本机锁定版本安装源码的静态检查，不作为目标云端运行证据。

这些官方说明和 SDK 静态源码都没有证明 `getWXContext().SOURCE` 能标识具体小程序页面、路由或某个 harness，也没有证明当前函数在平台侧禁止其他入口。当前 handler 没有账号白名单或单次授权记录；因此，同一 AppID、同一账号从另一个页面/客户端发起的有效调用没有可见的拒绝条件。对于混合来源请求，官方实例复用警告进一步意味着不能仅凭当前 `getWXContext()` 断言来源可信。客服答复另将结论限定到 `cloud1` 文档数据库环境：OPA 不覆盖原生小程序链路；服务端调用是另一种受支持调用方式，但当前没有证据证明它可排他绑定到指定 runner，也没有不可伪造的调用者/渠道证据。

## 已回答的问题

| 问题 | 结论 |
|---|---|
| 隔离测试页能否调用云函数？ | 能。现有页面代码明确使用 `wx.cloud.callFunction`。 |
| 服务端能否证明调用来自该特定测试页？ | **未证明。**当前 handler 没有页面来源声明、服务端可验证的页面证明或平台入口限制证据。 |
| 同一获准账号从其他客户端/页面能否被拒绝？ | **未证明，且当前代码没有实现该拒绝规则。**现有检查针对上下文存在和 APPID，不识别调用页面；没有测试人员白名单。 |
| 锁定 SDK 是否暴露 EnvID/调用来源字段？ | **静态源码已证明其条件性路径。**类型声明为可选字段；`WX_CONTEXT_KEYS` 不存在时返回空对象，存在时才设置 `ENV`；`SOURCE` 还要求 `TCB_SOURCE` 存在。官方资料将 `TCB_ENV` 说明为环境 ID。 |
| 服务端能否确认本次实际环境为目标 EnvID？ | **未证明。**当前 handler 没有 EnvID 比较；目标运行时的实际字段值及其与目标 EnvID 的匹配尚未实测。 |
| 已证明单次授权、防重放或 run/action 绑定吗？ | **没有。**nonce 仅检查格式，没有单次消费状态。 |
| `cloud1` 文档数据库环境能否通过安全规则/OPA证明请求来自指定服务端 runner？ | **不能。**用户提供的腾讯云客服书面答复称：原生 `wx.cloud.callFunction` 不经过 OPA；函数级规则和 OPA 只控制调用准入，不限定调用者；运行时/审计不支持不可伪造的指定 runner 身份或渠道证明。 |

## 未决证据与保持的门禁

1. **指定 harness 来源门槛：当前目标环境能力不支持。**腾讯云客服书面答复称，`cloud1` 文档数据库环境无法通过 OPA、安全规则、运行时或审计形成指定 runner 的不可伪造来源证明；服务端调用方式本身不满足该门槛。除非出现新的、可独立核实的平台能力证据，或用户明确调整验收门槛，否则不得继续声称此项仅是待实测或放行 A3-03。
2. 将 `getWXContext().ENV` 作为服务端 EnvID 候选有 SDK 类型、实现和官方 `TCB_ENV` 资料支持；仍需确认目标运行时实际返回值并证明与 `cloud1-d2gjahlq39bf141c7` 精确匹配，当前 handler 未实现比较，目标运行时也未验证。
3. 需要独立设计并验证测试账号白名单、精确 run/action 授权及持久化单次消费。此项属于门闸设计，本次未开展。
4. 后续负例验收仍需覆盖未授权账号、错误 AppID、错误 EnvID、缺失上下文和混合调用来源，并证明拒绝路径在任何数据库 SDK 操作之前退出；本次未运行这些测试。
5. R2.2 §18 中的函数调用、SDK 操作、文档及控制面预算缺口没有因本调查而改变；没有新增资源、权限或预算。

## 状态

- SP08：`in-progress`。
- A3-03：`HOLD`；指定 harness 来源证明在 `cloud1` 文档数据库环境被用户提供的腾讯云客服书面答复确认为不支持；SDK 的 `ENV`/`SOURCE` 运行时绑定、目标 EnvID、身份负例、持久化门闸、预算和事务终态等其他门禁也未关闭。
- SP09：`planned`。
- `productAcceptancePassed`：`false`。
- `cloudMutationsPerformed`：`false`。
- 本次仅做本地锁定 SDK 源码、现有 handler 与公开文档核对；未运行 harness、未调用 CloudBase、未创建或修改云资源。

本记录补充锁定 SDK 的静态字段证据及用户提供的腾讯云客服书面答复，不改变已审阅的 R2.2 验证方案、验收门槛或预算，不等于目标运行时实测、A3-03 执行获准或 SP08 验收通过。本次未编辑其它文件，未运行测试、harness 或 CloudBase，也未创建/修改云资源。
