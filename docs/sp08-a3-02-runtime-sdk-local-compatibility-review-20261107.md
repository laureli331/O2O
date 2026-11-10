# SP08-A3-02：运行时与 wx-server-sdk 本地兼容性核验报告

**报告日期：** 2026-11-07（文件编号沿用任务卡日期）
**本轮实际核验日期：** 2026-11-08
**范围：** 正式云函数工程现状、目标 CloudBase 运行时选择器、`wx-server-sdk@4.0.2` 精确包结构，以及不连接云端的本地模块加载检查
**结论：** 可以确定 A3-03 的优先隔离测试候选；目前不能冻结正式生产运行时或宣称精确组合兼容

## 1. 执行范围与 Git 基准

本轮确认：

- 分支：`codex/miniapp-planning`
- HEAD：`2e741885a9ad2e85ad6baf2497ff84c069bd1b82`
- 与任务指定基准一致。
- 目标报告开始时不存在。
- 工作区已有大量未提交修改、删除及未跟踪内容；均予以保留。本轮只新增本报告，没有覆盖、恢复或整理其他文件。

本轮没有执行 CloudBase 登录、创建/部署函数、初始化 SDK、身份查询、数据库请求或云端数据操作；没有安装依赖或 Node.js，没有运行项目测试，也没有提交 Git。

### 证据等级

| 标签 | 含义 |
|---|---|
| `source-confirmed` | 本地仓库源码、包清单、锁文件或用户提供的控制台核对结果明确显示 |
| `local-runtime-tested` | 本地隔离环境中实际执行并记录的结果；只对记录的本机版本和操作范围成立 |
| `runtime-unverified` | 精确 SDK 或 API 行为尚未在本轮运行环境验证 |
| `cloud-runtime-unverified` | 目标 CloudBase 运行时或云端执行行为尚未验证 |
| `implementation-pending` | 正式工程尚未实现或锁定相应内容 |

## 2. 正式云函数工程现状

| 检查项 | 实际事实 | 证据状态 |
|---|---|---|
| `apps/cloud-functions/package.json` | `engines.node` 为 `>=20.19.0 <21`；该限制是本地工程配置，不是 CloudBase 控制台的运行时证据。 | `source-confirmed` |
| 正式 CloudBase SDK | `apps/cloud-functions` 未安装 `wx-server-sdk` 或 `@cloudbase/node-sdk`。 | `source-confirmed` |
| 正式工程锁文件 | `apps/cloud-functions/package-lock.json` 不存在；该目录没有独立 npm 锁文件。 | `source-confirmed` |
| README 与入口 | README 将该目录说明为本地 SHA-256 适配器；没有正式可部署 CloudBase 函数入口、环境 ID、部署脚本或生产配置。 | `source-confirmed` |
| 临时 SP01 探针 | `tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json` 精确声明 `wx-server-sdk: 4.0.2`，并有自己的锁文件和隔离 `node_modules`。 | `source-confirmed` |
| 历史不同探针 | `sp01EnvProbe` 曾用 Node `20.19.3` 与 `@cloudbase/node-sdk@3.18.7`；它不是 `wx-server-sdk@4.0.2`，也不是正式后端。 | `source-confirmed`，见 [sp01-technical-environment-20261027.md](sp01-technical-environment-20261027.md) |
| 现有 `sp01IdentityProbe` 运行时 | 用户核对其当前为 Node `16.13`，且运行环境不能修改。本轮未操作该函数。 | 用户提供的环境事实；`cloud-runtime-unverified`（本轮未直接访问控制台） |
| 正式实现状态 | 正式工程尚未具备正式 SDK 依赖和可部署入口。 | `implementation-pending` |

因此，临时探针的 SDK 和历史 `sp01EnvProbe` 的 Node/SDK 组合只能作为各自范围的证据，不能合并推断为正式后端已具备兼容性。

## 3. 目标 CloudBase 运行时选择器

用户在目标 CloudBase `cloud1` 的新建函数运行时选择器中核对并提供了以下结果：

| 选择器选项 | 页面标注 | 证据状态 |
|---|---|---|
| Node.js 24.11 | 公测中 | `source-confirmed`（用户本轮提供的控制台核对结果；本轮未用 UI 自动化复查） |
| Node.js 22.21 | 公测中 | `source-confirmed`（用户本轮提供的控制台核对结果） |
| Node.js 20.19 | 未标注公测 | `source-confirmed`（用户本轮提供的控制台核对结果；未标注不等于生产稳定承诺） |
| Node.js 18.15 | 可选 | `source-confirmed`（用户本轮提供的控制台核对结果） |
| Node.js 16.13 | 可选 | `source-confirmed`（用户本轮提供的控制台核对结果） |
| Node.js 26.x | 未出现在当前选择器 | `source-confirmed`（用户本轮提供的控制台核对结果） |

这些记录说明目标环境当前表单中可见的选项及标签；它们不证明函数实际部署成功、服务级别、长期稳定性或精确 SDK 兼容性。现有 Node 16.13 的 SP01 函数保持原样。

## 4. Node.js 上游生命周期与 CloudBase 文档对照

核对日期为 2026-11-08。Node.js 官方生命周期与 CloudBase 平台可部署状态是两个不同维度。

| 版本 | Node.js 官方生命周期 | CloudBase 官方资料核对 | 目标 `cloud1` 选择器 | 本轮判断 |
|---|---|---|---|---|
| Node 26 | Active LTS | Runtime Support 页面列出 26.x 并标为 `Current`；CLI Functions Config 页面没有对应条目。 | 当前未出现。 | 上游生命周期良好，但不能在目标环境中据此推断可选或可部署。 |
| Node 24.11 | Node 24 系列为 Maintenance LTS | Runtime Support 页面称 24.11 为推荐/Active LTS；CLI 配置页面将其标为 Public Beta。 | 出现，标注“公测中”。 | 最适合作为 A3-03 首个测试候选，但仍是平台公测候选，不是生产稳定批准。 |
| Node 22.21 | Node 22 系列为 Maintenance LTS | Runtime Support 页面列为 Maintenance LTS；CLI 配置页面标为 Public Beta。 | 出现，标注“公测中”。 | 可作为 A3-03 备选测试候选；同样不能视为稳定生产运行时。 |
| Node 20.19 | Node 20 已于 2026-03-24 EOL | Runtime Support 页面仍列为可用；CLI 配置页面将其称为推荐/默认。 | 出现，未标注公测。 | 不推荐用于新生产后端；CloudBase 页面标签不能抵消上游停止维护的风险。 |
| Node 18.15 / 16.13 | 均已结束上游维护 | 仍可在目标选择器中选到。 | 可选。 | 选择器可见不等于适合新生产部署。现有 16.13 探针不得修改。 |

官方资料：

- Node.js 官方 [Releases](https://nodejs.org/en/about/previous-releases) 和 [EOL](https://nodejs.org/en/about/eol) 页面分别记录支持阶段与 EOL 状态；EOL 版本不再获得常规安全维护。
- CloudBase [Runtime Environment Support](https://docs.cloudbase.net/en/cloud-function/runtime-support) 与 [CLI v1 Function Configuration](https://docs.cloudbase.net/en/cli-v1/functions/configs) 对平台版本阶段存在不同标记。前者称 Node 24.11 推荐、26.x Current；后者把 24.11/22.21 标为 Public Beta，并称 20.19 推荐。
- 目标控制台实际选择器结果与上述 CLI 页面关于 24.11/22.21 的公测标签一致；但选择器对 20.19 未标注公测只能记为页面事实，不能扩展解释成平台正式承诺。

结论：不得用“Node 上游 LTS”单独推断 CloudBase 稳定可部署，也不得用 CloudBase 控制台未标公测单独推断 EOL Node 适合新生产系统。

## 5. `wx-server-sdk@4.0.2` 精确版本与依赖

### 5.1 包清单和锁定依赖

临时探针包清单及其锁文件显示精确版本 `wx-server-sdk@4.0.2`。官方 v4.0.2 标签中的 [package.json](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json) 与本地包清单相符。

| 项目 | 精确证据 |
|---|---|
| SDK 版本 | `4.0.2` |
| CommonJS 入口 | `main: index.js`；清单没有 `type: module` 或 `exports` 字段。按 Node 包规则，该入口以 CommonJS 方式加载。 |
| 类型入口 | `types: index.d.ts` |
| `engines` | `wx-server-sdk@4.0.2` 清单没有 `engines` 字段；这不是“兼容所有 Node 版本”的声明。 |
| 直接依赖 | `@cloudbase/node-sdk: 3.17.2`；`json-bigint: ^1.0.0`；`protobufjs: ^7.2.4`；`tslib: ^1.9.3` |
| 本次探针锁文件解析的关键版本 | `@cloudbase/node-sdk 3.17.2`、`@cloudbase/database 1.4.3`、`@cloudbase/app 2.32.0`、`@cloudbase/signature-nodejs 2.2.0`、`@cloudbase/wx-cloud-client-sdk 1.7.1`、`json-bigint 1.0.0`、`protobufjs 7.6.6`、`tslib 1.14.1` |

本次读取的是临时探针的已锁依赖，不是正式工程依赖树，也没有重新安装或重新解析版本。底层 `@cloudbase/node-sdk@3.17.2` 本地包元数据声明 Node `>=12`；这仅是该包自己的最低版本声明，不代表 `wx-server-sdk` 全链路、Node 24.11/22.21 或 CloudBase 托管环境兼容已经得到验证。

### 5.2 Node.js 内置模块检查边界

对探针内 `wx-server-sdk` 和 `@cloudbase/node-sdk` 源码进行了有限静态搜索，没有检出常见 Node 内置模块的显式 `node:` 或裸模块导入命中。此搜索不覆盖所有传递依赖、动态导入、打包代码和运行期分支，故不能据此断言整个依赖树不使用 Node 特定能力，也不能替代目标运行时测试。证据状态：`source-confirmed`（有限搜索范围）与 `runtime-unverified`（完整依赖树运行表现）。

## 6. 必要 API 与实际证据边界

`wx-server-sdk@4.0.2` 的官方标签类型声明 [index.d.ts](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/index.d.ts) 及本地副本包含以下 API 形状。类型声明证明的是包接口表面，不是目标环境的运行语义。

| 能力 | 精确版本静态证据 | 未能由类型/文档证明的内容 |
|---|---|---|
| 初始化和环境 | 有 `init`、`DYNAMIC_CURRENT_ENV` 导出声明。 | 目标 CloudBase 环境中初始化是否成功、环境绑定是否正确：`cloud-runtime-unverified`。 |
| 身份上下文 | 有 `getWXContext()`，返回上下文类型。 | 真实微信调用时字段是否齐全、可信身份来源及目标 AppID 校验：`cloud-runtime-unverified`。本轮没有调用。 |
| 数据库入口 | 有 `database()`、集合、`doc()` 等声明。 | 真实连接与权限：`cloud-runtime-unverified`。 |
| `add` / `_id` | 集合 `add` 接收 `data`；数据类型允许可选 `_id`，结果类型含 `_id`。 | 显式 `_id` 是否被服务端接受、返回值具体形状、重复 `_id` 的错误码/异常结构：`runtime-unverified`。 |
| 读取和更新 | 有 `get`、`set`、`update`、`remove` 声明。 | 字段更新原子性、冲突检测、写入顺序及删除竞争行为：`runtime-unverified`。 |
| 事务 | 有 `runTransaction`、`startTransaction` 等声明；`runTransaction` 的声明签名较宽且包含 `any`。 | 目标数据库模式下的隔离级别、冲突检测规则、事务重试次数、回滚语义、未知提交结果恢复与错误形态：`runtime-unverified`。 |
| SDK 异常处理 | 类型及实现存在错误对象通路。 | 精确 4.0.2 在目标云函数中的异常字段、请求 ID 是否暴露及哪些错误可重试：`runtime-unverified`。 |

CloudBase 通用 [事务文档](https://docs.cloudbase.net/database/transaction) 说明平台事务使用方式，但不能替代 `wx-server-sdk@4.0.2` 在目标环境中的实际事务行为验证。`add` 文档或 `_id` 类型字段也不能直接证明重复 ID 的服务端返回细节。

## 7. 本地隔离模块加载测试

### 7.1 环境与方法

测试在临时探针目录及现有锁定依赖中进行，未改正式项目依赖；仅加载 CommonJS 模块、读取已安装包版本并检查导出类型。使用的诊断表达式为：

```powershell
$code = "const p=require('./node_modules/wx-server-sdk/package.json'); const sdk=require('wx-server-sdk'); console.log(JSON.stringify({node:process.version,sdk:p.version,init:typeof sdk.init,database:typeof sdk.database,getWXContext:typeof sdk.getWXContext,dynamicCurrentEnv:typeof sdk.DYNAMIC_CURRENT_ENV}));"
& '<本机 Node 可执行文件>' -e $code
```

没有调用 `init()`、`getWXContext()`、数据库或网络，也没有提供云凭据。

| 本机 Node 可执行文件 | 实际版本 | 结果 |
|---|---|---|
| `C:\Program Files\nodejs\node.exe` | `v24.18.0` | `require('wx-server-sdk')` 成功；包版本为 `4.0.2`；`init`、`database`、`getWXContext` 为函数；`DYNAMIC_CURRENT_ENV` 为 Symbol。 |
| `C:\Users\laureli\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe` | `v24.22.1` | 同上，加载成功并识别所列导出。 |

证据状态：`local-runtime-tested`，仅限两台本机 Node 可执行文件及当前临时探针已安装的 `wx-server-sdk@4.0.2` 依赖树。

### 7.2 未执行的本地测试

- 本机没有已确认的 Node 24.11 或 22.21 可执行文件，因此没有在这两个精确版本上运行加载测试；没有为此安装或升级 Node。
- 没有在 Node 20.19、Node 26 上执行本地加载测试。
- 没有运行项目测试套件；任务仅要求兼容性审查，且禁止修改正式工程依赖。
- 未执行真实 CloudBase 初始化、身份、数据库或事务请求。

本地 Node 24.18/24.22 加载成功仅表明模块在这两个本机版本上可被 CommonJS 加载；不能外推为 Node 24.11 或 22.21 兼容，更不能推断 CloudBase 托管运行成功。

## 8. 候选运行时比较与建议

| 候选 | 上游维护 | 目标平台状态 | 本地 4.0.2 加载证据 | A3-03 用途判断 |
|---|---|---|---|---|
| Node 24.11 | Node 24 为 Maintenance LTS | 目标选择器显示“公测中” | 未在精确 24.11 测试；仅 24.18/24.22 本地加载通过 | 优先做首个隔离云端测试组合；测试期间须接受 CloudBase 公测风险，不能据此批准生产使用。 |
| Node 22.21 | Node 22 为 Maintenance LTS | 目标选择器显示“公测中” | 未在精确 22.21 测试 | 备选隔离云端测试组合；同样处于平台公测。 |
| Node 20.19 | Node 20 于 2026-03-24 EOL | 选择器可见但未标公测 | 本机无该版本测试；既有 20.19.3 测试使用的是另一 SDK 家族 | 不推荐新生产后端；不作为首选测试运行时，除非为定位平台特有差异另有明确目的。 |
| Node 26 | Active LTS | 目标选择器未显示；官方 CloudBase 页面之间状态口径不一致 | 未测试 | 当前不能作为目标环境测试候选或生产候选。 |

### 结论

1. **生产运行时目前不能冻结。** Node 24.11/22.21 在目标选择器中为公测；Node 20.19 虽可选但上游已 EOL；Node 26 未出现在目标选择器中。`wx-server-sdk@4.0.2` 与目标托管运行时尚无直接实测。
2. **A3-03 首选测试版本：Node 24.11。** 它属于仍维护的 Node 24 LTS 系列，且目标环境可以选择。选择它是为了获得精确组合的测试证据，不是将公测版认定为生产稳定版。
3. **A3-03 备选：Node 22.21。** 如 24.11 的部署、加载或运行验证失败，可在单独的隔离函数中测试；不得把两个版本混装或同时变更现有函数。
4. **`wx-server-sdk@4.0.2` 仍是候选，不是正式工程依赖。** 当前包清单和本地加载结果足以支持继续做隔离验证，但不能单独定版。

## 9. 已确认、未知及实现待办

### 已确认

- `apps/cloud-functions` 尚无正式 CloudBase SDK、独立锁文件或可部署入口：`source-confirmed`。
- 目标运行时选择器当前显示的版本与公测标签如第 3 节：`source-confirmed`（用户提供的控制台核对结果）。
- 临时探针使用精确 `wx-server-sdk@4.0.2`，直接依赖 `@cloudbase/node-sdk@3.17.2`：`source-confirmed`。
- 本机 Node `24.18.0` 和 `24.22.1` 对该包执行了无云连接模块加载：`local-runtime-tested`。
- Node 20 上游 EOL，Node 24/22 为维护中的 LTS，Node 26 为 Active LTS：`source-confirmed`（Node.js 官方生命周期资料）。

### 未知 / 未验证

- `wx-server-sdk@4.0.2` 在 CloudBase Node 24.11、22.21 的加载与初始化兼容：`cloud-runtime-unverified`。
- 目标 CloudBase 中 `getWXContext()` 字段与可信身份校验：`cloud-runtime-unverified`。
- 指定 `_id` 的 `add`、重复 ID 的确切异常/错误码：`runtime-unverified`。
- 精确 SDK 事务提交、回滚、并发冲突、自动重试及未知提交恢复：`runtime-unverified`。
- SDK 与 CloudBase 运行时支持页面之间的稳定版/公测文档口径冲突：仍存在，需按目标环境实际部署证据处理。
- 正式后端应采用的精确 Node patch、SDK 精确版本及依赖锁定策略：`implementation-pending`。

## 10. A3-03 云端验证准入清单

A3-03 尚未开始。本报告不授权云端写操作。开始前应形成并单独确认具体操作范围。建议仅在独立临时函数和固定测试集合中使用合成数据，严禁修改现有 `sp01IdentityProbe` 或 QuickStart。

1. 记录核验日期、目标 AppID/EnvID、函数名、运行时标签和精确 SDK 锁文件；再次只读核对当前运行时选择器，防止页面状态变化。
2. 先用 Node 24.11 + 精确 `wx-server-sdk@4.0.2` 的隔离函数验证函数启动和模块加载；只输出去标识的运行时/SDK版本及 API 是否可调用，不打印令牌、完整身份对象或秘密。
3. 单独验证受控 `getWXContext()` 所需字段及目标 AppID 匹配，不将身份原文写日志。
4. 在单独授权的合成数据范围验证：显式 `_id` add 的实际结果、重复 `_id` 的实际错误结构、定点 get/update/remove 及清理确认。
5. 使用合成记录验证事务提交、显式回滚、并发冲突、失败重试、提交结果未知后的确定性 ID 对账；分别记录输入、预期、实际结果、错误码/请求 ID（如可用）及原始结构化证据。
6. 遇到费用提示、意外资源、非合成数据、未预期权限或无法判定归属时立即停止；不得扩大重试次数或改现有函数设置。
7. 先对 Node 24.11 完成一组隔离验证；只有遇到可复现兼容问题时才决定是否启用 Node 22.21 备选测试。Node 24/22 的 CloudBase 公测风险必须记录。
8. 测试后逐项确认临时函数、合成集合/记录已按授权清理；报告结果不得等同于生产部署或产品验收。

## 11. 需要人工提供或授权的信息

本轮 A3-02 已使用用户提供的运行时选择器核对结果，不需要补充信息。

A3-03 开始前仍需用户针对一份具体、可审阅的操作清单另行授权临时云端验证。授权需限定目标环境、临时函数/集合名称、合成数据、执行范围和清理方式；本轮没有创建该授权，也没有任何云端变更。

## 12. 项目状态与本轮变更

- SP08：`in-progress`
- SP09：`planned`
- `productAcceptancePassed`：`false`
- `cloudMutationsPerformed`：`false`
- 本轮云端操作：无
- 本轮正式工程修改：无
- 本轮运行测试：仅两次本地 CommonJS 模块加载诊断；没有运行项目测试套件
- 本轮文件变更：只新增本报告；未修改其他文件
- Git commit：未创建，符合本任务禁止提交的要求

### 主要来源

- 本地正式工程：`apps/cloud-functions/package.json`、`apps/cloud-functions/README.md`
- 本地临时探针：`tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json`、对应 `package-lock.json`、`node_modules/wx-server-sdk/package.json`、`index.d.ts`
- 历史环境记录：[docs/sp01-technical-environment-20261027.md](sp01-technical-environment-20261027.md)
- 前置核验：[docs/sp08-a3-01-runtime-sdk-compatibility-assessment-20261107.md](sp08-a3-01-runtime-sdk-compatibility-assessment-20261107.md)
- Node.js 官方：[Releases](https://nodejs.org/en/about/previous-releases)、[EOL](https://nodejs.org/en/about/eol)
- CloudBase 官方：[Runtime Environment Support](https://docs.cloudbase.net/en/cloud-function/runtime-support)、[CLI v1 Function Configuration](https://docs.cloudbase.net/en/cli-v1/functions/configs)、[Transactions](https://docs.cloudbase.net/database/transaction)
- SDK 精确标签：[wx-server-sdk v4.0.2 package.json](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json)、[v4.0.2 index.d.ts](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/index.d.ts)

**停止条件已满足：** 本轮只新增审查报告，A3-03 未启动；等待人工审查。
