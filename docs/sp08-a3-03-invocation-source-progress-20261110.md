# SP08-A3-03 调用来源只读调查进度

日期：2026-11-10
范围：仅调查现有 SP01 隔离测试页、对应云函数入口及 CloudBase 官方公开资料；未设计 manifest，未执行测试或 CloudBase 操作。

## 结论

隔离测试页确实从微信小程序调用 `sp01IdentityProbe`，但当前实现没有让服务端证明请求来自这个特定页面，也不能拒绝同一获准身份从其他客户端或页面调用。目标 EnvID 目前由客户端初始化配置指定，云函数没有将实际运行环境与目标 EnvID 做服务端比较。因此，本次调查没有证明调用来源隔离或目标环境绑定；A3-03 继续 HOLD。

## 证据与适用边界

| 发现 | 证据 | 状态 |
|---|---|---|
| 测试页发起普通小程序云函数调用 | [页面调用代码](../tools/sp01-storage-probe/miniprogram/pages/index/index.js#L25-L28) 调用 `wx.cloud.callFunction({ name: 'sp01IdentityProbe', data: { nonce } })`。 | `source-confirmed`：证明现有页面代码的调用路径，不证明服务端可识别页面来源。 |
| 目标 EnvID 写在客户端初始化 | [小程序初始化](../tools/sp01-storage-probe/miniprogram/app.js#L3-L8) 从客户端常量传入 `wx.cloud.init({ env: TARGET_ENV_ID })`。这是客户端选定目标环境的证据，不是服务端对实际 EnvID 的核验。 | `source-confirmed` |
| 云函数使用部署环境，但未断言其 EnvID | [云函数入口](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/index.js#L7-L12) 使用 `cloud.DYNAMIC_CURRENT_ENV`，再读取 `getWXContext()`；没有固定目标 EnvID 比较。 | `source-confirmed`；实际部署位置仍为 `runtime-unverified`。 |
| 入口检查身份上下文和 AppID | [处理器](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/handler.js#L14-L27) 要求 OPENID、APPID 非空并比较目标 APPID，然后返回由身份与 nonce 计算的指纹。 | `source-confirmed`：AppID 检查不证明具体页面或客户端；代码没有测试人员 OPENID 白名单。 |
| nonce 只做格式检查 | [身份合同](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/identity-contract.js#L3-L8) 定义目标 AppID 和 nonce 正则；处理器未持久化 nonce，也没有单次消费或防重放逻辑。 | `source-confirmed` |
| README 限定预期调用方式 | [探针 README](../tools/sp01-storage-probe/README.md#L45-L55) 要求从目标小程序工程调用，且不要从控制台测试面板或 HTTP 入口调用。该说明是操作流程，不是服务端强制门禁。 | `source-confirmed` |

CloudBase 官方说明 `getWXContext()` 的 OPENID/APPID 等上下文来自微信小程序云调用链路；但该身份信息只有在云函数始终仅由小程序端调用时才可按该说明信任。官方同时警告：混合小程序、Web、HTTP 等调用来源时，实例复用可能让非小程序请求读到残留身份环境变量。资料：[微信小程序调用云函数](https://docs.cloudbase.net/recipes/add-cloud-function-wechat-miniprogram)、[云函数实例复用](https://docs.cloudbase.net/cloud-function/instance)（核对日期：2026-11-10）。

这些官方说明没有证明 `getWXContext()` 能标识具体小程序页面、路由或某个 harness，也没有证明当前函数在平台侧禁止其他入口。当前 handler 没有账号白名单或单次授权记录；因此，同一 AppID、同一账号从另一个页面/客户端发起的有效调用没有可见的拒绝条件。对于混合来源请求，官方实例复用警告进一步意味着不能仅凭当前 `getWXContext()` 断言来源可信。

## 已回答的问题

| 问题 | 结论 |
|---|---|
| 隔离测试页能否调用云函数？ | 能。现有页面代码明确使用 `wx.cloud.callFunction`。 |
| 服务端能否证明调用来自该特定测试页？ | **未证明。**当前 handler 没有页面来源声明、服务端可验证的页面证明或平台入口限制证据。 |
| 同一获准账号从其他客户端/页面能否被拒绝？ | **未证明，且当前代码没有实现该拒绝规则。**现有检查针对上下文存在和 APPID，不识别调用页面；没有测试人员白名单。 |
| 服务端能否确认实际环境为目标 EnvID？ | **未证明。**客户端常量选择目标环境；云函数代码只使用当前部署环境，没有固定 EnvID 断言。 |
| 已证明单次授权、防重放或 run/action 绑定吗？ | **没有。**nonce 仅检查格式，没有单次消费状态。 |

## 未决证据与保持的门禁

1. 需要可核实的平台或服务端证据，证明可信调用来源及其边界；不能把“预期只从小程序调用”的 README 文字当作强制限制。
2. 需要确认目标运行时是否提供可依赖的实际 EnvID 服务端标识，以及如何与 `cloud1-d2gjahlq39bf141c7` 比较；当前静态代码未实现此检查。
3. 需要独立设计并验证测试账号白名单、精确 run/action 授权及持久化单次消费。此项属于门闸设计，本次未开展。
4. 后续负例验收仍需覆盖未授权账号、错误 AppID、错误 EnvID、缺失上下文和混合调用来源，并证明拒绝路径在任何数据库 SDK 操作之前退出；本次未运行这些测试。
5. R2.2 §18 中的函数调用、SDK 操作、文档及控制面预算缺口没有因本调查而改变；没有新增资源、权限或预算。

## 状态

- SP08：`in-progress`。
- A3-03：`HOLD`；调用来源、EnvID 绑定及持久化门闸均未证明。
- SP09：`planned`。
- `productAcceptancePassed`：`false`。
- `cloudMutationsPerformed`：`false`。
- 本次仅做本地源码与公开文档核对；未运行测试、未调用 CloudBase、未创建或修改云资源。

本记录只补充调用来源调查结果，不改变已审阅的 R2.2 验证方案，不等于 A3-03 获准执行或 SP08 验收通过。
