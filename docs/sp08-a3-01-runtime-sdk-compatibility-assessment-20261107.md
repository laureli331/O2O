# SP08-A3-01：运行环境与 SDK 兼容性核验报告

**核验日期：** 2026-11-07  
**范围：** 正式 CloudBase 云函数工程的 Node.js 运行环境与 `wx-server-sdk` 候选兼容性  
**结论状态：** 有条件建议；Node 精确版本和正式 SDK 版本均未定版

## 1. 核验范围与边界

本轮检查了当前 Git 基准、正式后端工程、临时探针文件和已留存的环境记录，并查阅 Node.js、CloudBase 与 `wx-server-sdk` 的公开资料。仅做只读检查；没有安装依赖、运行测试、登录或操作 CloudBase、部署函数、修改工程配置或提交 Git。

Git 复核结果：分支为 `codex/miniapp-planning`，HEAD 为 `2e741885a9ad2e85ad6baf2497ff84c069bd1b82`，与任务给出的基准一致。工作区开始时已有大量未提交修改、删除和未跟踪内容；本轮均予以保留。目标报告此前不存在，本文件是本轮唯一新增文件。

证据标签：

| 标签 | 含义 |
|---|---|
| `source-confirmed` | 本地源码、配置或记录中可直接核对 |
| `official-doc` | 官方公开资料描述；不等于目标环境实测 |
| `runtime-unverified` | 目标环境或精确 SDK 的实际运行行为尚无本轮验证 |
| `design-recommendation` | 基于现有证据给出的选型建议 |

## 2. 正式工程现状

### 2.1 `apps/cloud-functions`

**`source-confirmed`：** [apps/cloud-functions/package.json](../apps/cloud-functions/package.json) 是 SP08 服务端适配器工作区，说明中明确指出目前未启用可部署 CloudBase 函数。其 `engines.node` 为 `>=20.19.0 <21`，唯一脚本是本地 TypeScript 检查。它表达的是该本地工作区当前声明的 Node 范围，不能证明 CloudBase 部署运行时已选为 Node 20，也不能证明 Node 24/26 不可用。

[apps/cloud-functions/README.md](../apps/cloud-functions/README.md) 说明当前只有本地 SHA-256 适配器，不连接云环境；没有 CloudBase SDK 依赖、环境标识、秘密配置、可部署入口、部署脚本或生产配置。正式工程没有锁文件，也没有可核实的云函数运行时声明。

本机 `node --version` 为 `v24.18.0`，npm 为 `11.16.0`。这只是本地开发环境。它与正式工程的 `engines.node` 范围不一致：本机 Node 24.18 不满足当前包声明的 `<21`。本轮没有运行工程脚本，因此没有判断该差异对本地检查的实际影响；A3 需要先决定本地工具链范围与部署运行时如何分别声明。

### 2.2 临时探针和 QuickStart

**临时 `sp01IdentityProbe`：** [tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json) 声明精确依赖 `wx-server-sdk@4.0.2`。这是独立探针目录的依赖声明，不是正式工程的依赖选择，也不证明该包已在目标 Node 版本下正确部署和运行。

历史环境记录另有一项不同的探针：2026-10-28 的 `sp01EnvProbe` 在目标环境返回 Node `v20.19.3`、`@cloudbase/node-sdk` `3.18.7`，并完成当时探针覆盖范围内的事务测试。[docs/sp01-technical-environment-20261027.md:53](sp01-technical-environment-20261027.md#L53) [同文档:57-61](sp01-technical-environment-20261027.md#L57)。该证据属于历史临时探针，SDK 家族和版本均不同，不能替代 `wx-server-sdk@4.0.2` 的兼容性验证。该文档另记载，早期临时函数在 Node 16.13 部署实例上出现 `Cannot find module 'wx-server-sdk'`；这是当时函数包缺失依赖的证据，不能单独证明 SDK 与 Node 16/其他版本不兼容。

`miniprogram/cloudfunctions/quickstartFunctions` 是微信 QuickStart 样例，依赖 `wx-server-sdk ~2.4.0`。它不是正式后端工程，也不是本项目生产依赖决策依据。

## 3. Node.js 运行时核验

Node.js 生命周期与 CloudBase 平台可部署状态是两个独立问题。Node.js 官方建议生产使用 Active LTS 或 Maintenance LTS；EOL 版本不再获得常规安全更新。CloudBase 自己的运行时支持页面与 CLI 配置页面对版本状态标记不一致，因此不能只凭上游 LTS 或某一张 CloudBase 表就冻结版本。

| 候选 | Node.js 官方状态（截至 2026-11-07） | CloudBase 官方资料 | 目标环境控制台 | 本轮判断 |
|---|---|---|---|---|
| Node 26.x | Node 26 已进入 Active LTS；官方 26.13.0 于 2026-10-28 发布。 | Runtime Support 表列 26.x 为 `Current`；CLI Functions Config 页面没有列出 Node 26。 | 未查看当前目标环境下拉选项。 | 上游生命周期较新；CloudBase 稳定可部署状态及目标环境可选性未知。 |
| Node 24.11 | Node 24 处于 LTS 生命周期。 | Runtime Support 表把 24.11 标为 Active LTS/Recommended；CLI Functions Config 页面把 Nodejs24.11 标为 Public Beta。 | 未查看当前目标环境下拉选项。 | 两份官方页面对平台阶段的表述冲突；不能据此称为目标环境稳定版。 |
| Node 20.19 | Node 20 于 2026-03-24 EOL。 | Runtime Support 表仍列 20.19 为 Available；CLI Functions Config 页面则把 Nodejs20.19 标为 Recommended/default。 | 2026-10-28 历史截图及历史探针显示当时选择/运行过 Node 20.19；未核实 2026-11-07 当前选项。 | 不建议作为新生产方案默认版本；历史可运行证据不消除上游 EOL 风险。 |

**`official-doc`：** CloudBase Runtime Support 页面自称运行时支持状态的统一来源，并列出 26.x、24.11、22.21、20.19 等版本；但其 24.11/26.x 状态与 CLI 配置页存在上述差异。应将该冲突作为平台文档口径不一致记录，而不是自行选取有利的一页。

**`runtime-unverified`：** 本轮没有目标 CloudBase 控制台访问证据，当前环境中可选择哪些版本、各自是否标为稳定/公测，以及 26.x 是否可创建或更新函数均未知。历史截图仅说明 2026-10-28 当时某函数表单选择了 Node 20.19、Node 24.11/22.21 标为公测，不能代表当前状态。

## 4. `wx-server-sdk@4.0.2` 精确版本与依赖

### 4.1 包元数据

临时探针目录中可读到 `wx-server-sdk@4.0.2` 的包清单；与官方仓库 v4.0.2 对应的公开 `package.json` 一致：

| 项 | 核验结果 | 证据状态 |
|---|---|---|
| 精确版本 | `4.0.2` | `source-confirmed`；[临时探针 package.json:7-9](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json#L7) |
| 直接 CloudBase 依赖 | `@cloudbase/node-sdk` 精确为 `3.17.2` | `source-confirmed`；本地包清单 [wx-server-sdk/package.json:10-15](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/package.json#L10)；[官方 v4.0.2 package.json](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json) |
| 其他依赖 | `json-bigint ^1.0.0`、`protobufjs ^7.2.4`、`tslib ^1.9.3` | `source-confirmed`；同上 |
| `wx-server-sdk` 的 `engines` | 包清单没有该字段 | `source-confirmed`；缺少字段不是所有 Node 版本兼容的证明 |
| CloudBase Node SDK `engines` | 隔离目录中的 `@cloudbase/node-sdk@3.17.2` 声明 Node `>=12` | `source-confirmed`；[该包 package.json:20-22](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/@cloudbase/node-sdk/package.json#L20)；这只是一项最低版本声明，不证明 Node 26 上完整 SDK 行为 |

`wx-server-sdk@4.0.2` 的依赖树和 MIT 许可可从包清单核对。官方仓库当前主线含 beta 版本；本报告只评估用户指定的稳定精确版本 4.0.2，不把主线 beta 当作生产依据。

### 4.2 数据库、事务、add 与身份 API

以下是**类型声明/包装层静态证据**，不是目标云端运行结果：

| 能力 | 可核对的静态证据 | 尚不能证明 |
|---|---|---|
| 数据库入口 | `database()` 声明返回 `DB.Database`。[index.d.ts:100-107](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L100) | 目标环境初始化、权限及实际数据访问成功。 |
| 微信调用上下文 | 声明有 `getWXContext(): ICloud.WXContext`。[index.d.ts:107](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L107) | 真实调用时具体字段、调用身份来源及其与目标环境的映射。 |
| 事务入口 | 声明 `runTransaction` 与 `startTransaction`。[index.d.ts:288-291](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L288) | 精确版本在候选 Node/目标环境上的隔离级别、冲突检测、重试次数和异常形态。 |
| `add` 与自定义 `_id` | `IDocumentData` 有可选 `_id`，`add` 参数的 `data` 使用该类型，声明返回类型为 `Promise<IAddResult> \| void \| string`；`IAddResult` 含 `_id`。[index.d.ts:307](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L307) [index.d.ts:868-880](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L868) [index.d.ts:950-952](../tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/node_modules/wx-server-sdk/index.d.ts#L950) | CloudBase 后端是否接受该 `_id`、返回值是否固定为该形状、重复 `_id` 的真实错误码/错误对象。 |
| 错误处理 | 类型层暴露 Promise/非 Promise 的宽返回联合；SDK 包装代码将操作转交给底层 `@cloudbase/node-sdk`。 | 重复 ID、事务冲突、回滚、提交未知时的精确异常结构及请求 ID；这些必须在目标运行时验证。 |

CloudBase 官方事务指南描述服务端 Node SDK 的事务 API、事务支持的读写操作及事务限制，并解释其事务语义。这是平台通用文档，不等于 `wx-server-sdk@4.0.2` 在当前目标环境的精确实测，也不替代对重复 `_id`、异常码和提交未知恢复的测试。

## 5. 证据分层与兼容性判断

| 问题 | 已有证据 | 当前结论 |
|---|---|---|
| 正式工程是否安装 CloudBase SDK | 正式 package/README 无 SDK、锁文件和函数入口。 | 尚未安装、尚未形成可运行正式函数工程。 |
| 候选 SDK 的版本与依赖 | 临时探针声明 `wx-server-sdk@4.0.2`；其清单固定依赖 `@cloudbase/node-sdk@3.17.2`。 | 候选包身份可核实；不等于正式工程选择。 |
| Node 20.19 与 CloudBase | 2026-10-28 临时 `sp01EnvProbe` 实测 Node `v20.19.3` 与 `@cloudbase/node-sdk@3.18.7`。 | 仅证明当时不同 SDK 的探针在其覆盖范围内运行；不证明 `wx-server-sdk@4.0.2` 兼容性。 |
| Node 26/24.11 与 CloudBase | 官方页面列版本但状态标签冲突；目标环境当前运行时菜单未核实。 | 平台稳定状态/目标环境支持 `runtime-unverified`。 |
| Node 26/24.11 与精确 `wx-server-sdk@4.0.2` | `wx-server-sdk` 未声明 `engines`；底层包的最低 Node 声明不能充当端到端兼容性测试。 | `runtime-unverified`。 |
| 自定义 `_id`、重复 ID、事务并发/回滚 | 有类型声明、包装源码及 CloudBase 通用事务说明。 | 精确行为和错误形态 `runtime-unverified`。 |
| 身份上下文 | SDK 声明 `getWXContext`；此前另一探针曾取到目标 AppID 匹配结果。 | 方法存在；当前正式函数中的可信身份校验尚未实现/验证。 |

不得将 SDK 类型声明、API 文档、历史 `@cloudbase/node-sdk@3.18.7` 探针、SP01 文件权限探针或 QuickStart 样例混写成正式后端运行验证。

## 6. Node 与 SDK 候选比较及建议

| 组合候选 | 支持理由 | 主要风险/缺口 |
|---|---|---|
| Node 26.x + `wx-server-sdk@4.0.2` | Node 26 为 Active LTS；CloudBase runtime 表列 26.x。 | CloudBase CLI 页面未列 26；目标控制台当前选项未知；SDK 没有 Node engines 声明；没有精确组合实测。 |
| Node 24.11 + `wx-server-sdk@4.0.2` | Node 24 为 LTS；CloudBase runtime 表把 24.11 标作推荐。 | CloudBase CLI 页面称 24.11 为 Public Beta；控制台现状未知；精确 SDK 兼容无实测。 |
| Node 20.19 + `wx-server-sdk@4.0.2` | CloudBase CLI 页面仍称其推荐；历史目标函数运行过 Node 20.19。 | Node 20 已 EOL；历史函数用的是另一 SDK/临时探针。新生产采用会带来上游安全维护风险。 |

### 建议

**`design-recommendation`：当前不冻结 Node 精确版本，也不把 `wx-server-sdk@4.0.2` 定为正式依赖。**

若当前目标环境控制台把 Node 24.11 明确列为稳定可部署，建议优先把 **Node 24.11 + `wx-server-sdk@4.0.2`** 作为 A3-02 首个隔离验证组合；这避免选择已 EOL 的 Node 20，同时不在平台文档冲突未解决时直接押注 Node 26。若控制台只将 24.11 标为公测，而 Node 26 明确稳定可用，则以 Node 26 作为候选做同等隔离验证。若两者都无稳定标记，先暂停生产运行时定版，不能用 EOL Node 20 的“推荐”文案掩盖生命周期风险。

该建议不是兼容性通过结论。只有精确 SDK、精确运行时、目标云环境的隔离初始化与调用验证完成后，才可决定正式组合。项目当前 `engines.node` 仍写 Node 20.x，且与本机 Node 24.18 不匹配；在 A3-02 前应先由工程决策明确它描述本地工具链还是部署目标，再单独调整配置。此任务不修改该配置。

## 7. A3-02 准入条件

在用户审阅本报告并提供目标控制台当前运行时选项后，A3-02 才能准备隔离验证计划。建议验证只使用合成数据，并且每个组合精确锁定依赖及锁文件：

1. 先记录目标环境控制台中可选 Node 版本及稳定/公测标签；不要创建或部署函数来探测下拉框。
2. 在隔离工程中安装并锁定候选 `wx-server-sdk` 精确版本，记录完整依赖树及 Node 版本；不得直接把探针目录复制为正式工程配置。
3. 验证模块加载、SDK 初始化、受控调用及 `getWXContext` 返回结构；确认服务端身份来自可信调用上下文。
4. 用固定合成文档验证显式 `_id` 的 add、返回值和重复 `_id` 失败的确切异常形态。
5. 用合成数据验证事务提交、回滚、并发冲突、重试、未知提交结果对账，以及事务错误结构；分别记录请求/运行时版本和原始结构化结果。
6. 只有候选组合通过上述检查，才提出正式工程 SDK/运行时配置。此任务不涉及生产部署，也不批准生产数据写入。

本轮未创建 A3-02 云端操作授权，也未执行任何调用。A3-02 是否需要云端验证、所需数据范围和清理方式，应在开始前按具体测试步骤另行明确。

## 8. 需要人工提供的信息

为关闭目前唯一需要控制台直接核实的事实，请在目标小程序对应的 CloudBase 环境中只查看函数新建/配置表单的运行时列表，并发文字说明：

- Node 26 是否出现，页面标注稳定、Current 还是公测；
- Node 24.11 是否出现及其标注；
- Node 20.19 是否仍出现及其标注。

无需点击创建、保存或部署，也不要发送 AppSecret、云密钥、账号密码或含凭据的日志。如果当前无法查看，写“未能查看”即可；报告继续将其保留为未知。

## 9. 本轮结果与项目状态

- 报告范围内的本地文件和公开资料核对已完成；没有运行测试。
- 正式后端工程尚未安装 CloudBase SDK，也没有部署入口。
- `wx-server-sdk@4.0.2` 的包元数据和静态 API 可核对，但其 Node 24/26 兼容、指定 `_id`、重复 ID、事务冲突/回滚和错误形态尚未由目标运行时验证。
- Node 精确版本暂不定版；建议优先验证控制台明确稳定的 Node 24.11，否则验证稳定标记明确的 Node 26。
- SP08 保持 `in-progress`，SP09 保持 `planned`；产品验收及云端变更状态不变。本轮没有部署或云资源修改。
- 本轮只新增本报告；没有修改其他文件、运行测试或提交 Git。

### 资料来源

- [Node.js Releases](https://nodejs.org/en/about/previous-releases)；[Node.js EOL](https://nodejs.org/en/about/eol)；[Node.js v26.13.0 发布说明](https://nodejs.org/uk/blog/release/v26.13.0)
- [CloudBase Runtime Environment Support](https://docs.cloudbase.net/en/cloud-function/runtime-support)
- [CloudBase CLI v1 Function Configuration](https://docs.cloudbase.net/en/cli-v1/functions/configs)
- [CloudBase Transactions](https://docs.cloudbase.net/database/transaction)
- [`wx-server-sdk` v4.0.2 官方包清单](https://raw.githubusercontent.com/wechat-miniprogram/wx-server-sdk/v4.0.2/package.json)；[官方仓库](https://github.com/wechat-miniprogram/wx-server-sdk)
- 本地正式工程：`apps/cloud-functions/package.json`、`apps/cloud-functions/README.md`
- 本地临时探针：`tools/sp01-storage-probe/cloudfunctions/sp01IdentityProbe/package.json` 及其隔离 `node_modules/wx-server-sdk` 类型声明
- 历史环境证据：`docs/sp01-technical-environment-20261027.md`
