# O2O 项目交接状态

更新时间：2026-11-17（Asia/Shanghai）  
用途：供下一位 Codex/agent 接手时快速了解目标、当前证据和未关闭门槛。本文是导航摘要；需求、验收标准和详细实现记录以引用的项目文档及 Git 历史为准。

## 项目目标与状态

- 项目总目标仍按 `docs/v1-executable-development-plan-20261027.md`、配套 JSON、`docs/v1-quality-acceptance-20261027.md`、配套 JSON及后端架构合同逐阶段执行：完成前置核验、实现小程序与后台、执行适用测试并按仓库规则提交。不得因计划或字段合同工作提前宣称产品验收通过。
- SP08：`in-progress`；SP09：`planned`；SP08-A3-03：`HOLD`；`productAcceptancePassed=false`。
- Web 与小程序的 React/React-DOM 版本锁定 18.3.1、TypeScript 锁定 5.9.3；小程序使用 Taro。业务规则、流程、状态及自有接口合同归 `packages/shared`；云端必须自行执行可信身份、权限、状态、版本、幂等和事务要求。

## 当前数据库目标和开发边界

- 当前 F09/CloudBase 目标是文档数据库环境 `cloud1-d2gjahlq39bf141c7`。
- 用户创建过个人版 PostgreSQL 环境 `o2o-f09-pg-test`，但已明确继续以 `cloud1` 文档数据库为目标。不要把 PostgreSQL 环境切换成 SP08/F09 的实现目标，除非用户另行改变决策。
- 既有授权只覆盖已明确的本地工作范围。本文更新没有授权 CloudBase 操作、部署、云端调用、资源/权限/预算变更或 A3-03 执行；这些保持未授权/HOLD。
- 本次交接只更新本地文档与对应测试；未操作 CloudBase、未部署、未调用云函数、未读写云端数据库，未修改预算或验收合同。

## F09 当前实现进度

- `packages/shared` 已有 F09 私人地址簿字段与命令解析、载荷摘要、预期版本比较、默认指针逻辑、任务地址快照及幂等结果决策等本地纯逻辑。相关范围、测试及限制见 `docs/sp08-data-request-contract-progress-20261105.md` 和配套 JSON。
- `apps/cloud-functions/src/entrypoints/f09-test-function-url.ts` 是**本地合成测试入口候选**：只接收规定的 POST 路径/字段，内部固定合成 Owner 身份，不信任请求体身份；`POST /query` 只查询原命令结果，`POST /` 处理命令。入口本身没有身份认证，源码明确要求未经平台侧 CAM 门禁验证不得暴露。
- 最近提交 `4fc1d42feb98d485c92c4f3e8211f64ffa348b5d`（`Add local F09 Function URL roundtrip test`）为 CloudBase Function URL 组合增加了本地 create→query 往返用例。相关本地 handler/composition/main wiring 均不是生产端点、部署成功或平台鉴权的证据。
- F09 尚未证明真实认证主体解析与 Owner 映射、物理数据归属/私密读取、版本 CAS、默认指针并发原子性、幂等 claim 与业务写入的事务边界、未知结果恢复、真实 CloudBase 行为和端到端产品流程。不得把本地测试称为云端验收。

## A3-03 与调用来源门槛

- R2.4 将 GitHub Actions OIDC → STS/CAM → SCF Function URL（CAM 鉴权）记录为满足指定 harness 来源证明的候选路径；它仍只是方案候选。`.github` workflow/environment、CAM OIDC 身份提供商/角色/策略、SCF Function URL、线上制品对应关系和审计链尚未在目标环境验证。
- `F09-test-function-url` handler 没有自己的身份认证。只有外部 CAM 鉴权链及其目标函数资源范围经核实后，才可评估是否允许任何部署/调用；调用参数、页面标识或 run ID 不能代替来源凭据。
- 用户提供的腾讯云书面答复称：在 `cloud1` 文档数据库环境，原生 `wx.cloud.callFunction` 不经 OPA；函数级安全规则/OPA 仅控制允许与否，不能证明指定调用者；平台运行时/审计也不能给出不可伪造的指定 runner 身份/渠道。该答复未核验工单编号，也不是目标环境实测。详细来源审查见 `docs/sp08-a3-03-invocation-source-progress-20261110.md`。
- 详细候选方案、授权边界和证据矩阵见 `docs/sp08-a3-03-cloudbase-isolated-validation-plan-20261108.md` §19.6。A3-03 保持 `HOLD`，不可因本地测试、客服答复或文档齐全而放行。

## 预算复核结论

- 既有硬上限：函数请求 30、可见数据库 SDK 方法 200、峰值测试文档 32、并发参与者 4、控制面逻辑动作 17、CON-03 源码预算 22。
- R2.2 旧入口的已核算下界为至少 27 次函数请求、200 次 SDK 操作、34 条峰值文档、至少 20 项控制面动作；分别存在函数调用身份场景未闭合、SDK 无余量、文档超上限、控制面超上限等问题。这是旧 `wx.cloud.callFunction` 路径账本，R2.4 明确不自动转移到 OIDC/Function URL 新路径。
- 新路径需分别计 OIDC/STS 请求、Function URL HTTP 尝试、实际函数 invocation、数据库 SDK 方法、峰值文档、GitHub/CAM/SCF 配置与清理、审计/日志读取。拒绝/失败请求不得预先算作零；不假设 UI/API 动作可以合并。
- 离线预算提案建议保留全部验收项，按 R2.4 实际路径闭合逐项最坏次数后再提数值上限；目前不能给出完整新路径上界。尚未修改预算或验收合同，没有缩减测试范围。预算门槛未闭合前 A3-03 继续 HOLD。

## 仓库快照与协作规则

- 核对时分支为 `codex/miniapp-planning`，HEAD 为 `4fc1d42feb98d485c92c4f3e8211f64ffa348b5d`，本地分支显示领先 `origin/codex/miniapp-planning` 86 个提交。
- 工作区已有大量未提交修改、删除和未跟踪文件，涉及 previews、redbook、QuickStart/小程序文件、`.superpowers`、SP01 工具和证据等。以上均不是本次交接改动。**接手者须先重新检查 Git 状态，保留所有用户改动；不得清理、重置、批量暂存或提交无关文件。**本次只提交本文和对应测试。
- 仓库规则：每次文件改动须有对应 Git commit 并更新/运行相关测试。提交时只 stage 本次明确文件；不 push，除非用户另行要求。
- 本文为 2026-11-17 快照。后续执行前要重查分支、HEAD、工作区、计划与合同，不能把本文中的快照当成实时状态。

## 下一步建议

1. 接手者先读根 `AGENTS.md`、开发计划及 JSON、质量合同及 JSON、后端架构合同，再检查 `git status`、当前 HEAD 和本地 F09 代码/测试；不要假设工作区干净。
2. 如果继续 A3-03，先在离线工作中把 R2.4 每类验收场景对应的请求、SDK、文档峰值、控制面和日志读取次数闭合；未知项保持未证明。预算未闭合前不运行 harness、不部署、不调用、不写云数据。
3. 如选择推进不依赖 A3-03 的 SP08 本地工作，先按具体 SP 卡检查依赖和复用实现，不得启动 SP09 或宣称 SP08/产品验收通过。

## 建议技能

- `review`：接手时审阅当前差异和已有实现，避免覆盖工作区改动。
- `implement`：仅在明确选定并获准某张 SP 卡后，用于按计划实施。
- `codex-security:security-diff-scan`：当下一步涉及云函数鉴权、身份边界或相关差异审查时使用。

## 本次交接验证

- 新增交接一致性专项测试，检查阶段状态、目标 EnvID、当前 HEAD、来源门槛、预算未闭合、F09 本地入口边界及详细文档引用。
- `node --test tests/*.test.cjs`：全量测试通过。期间发现一条既有 A3-03 计划文本断言沿用旧措辞；仅将断言改为匹配当前 R2.4 原文，没有修改方案内容或验收门槛。
- `npm run check --workspace @xianglin/cloud-functions`：通过。
- `git diff --check`（本次文件）：通过。
- 本次没有运行 harness 或 CloudBase；本地验证不代表云端验证。

## SP08/A3-03 内网 Node 下载单元（2026-11-23）

- 任务：SP08/A3-03「上海无公网 CVM 下载 Node 并校验与回收」；状态：下载校验成功并完成资源清理。CVM `ins-f5c90v0h`，上海十区，创建时间 2026-11-23 19:00:19（Asia/Shanghai）；未创建第二台。
- TAT 结果标识：控制台结果“命令成功”、ExitCode `0`，开始/结束时间均显示 2026-11-23 19:12:13（Asia/Shanghai）。保留的对话/结果没有单独显示 TAT invocation/task ID，故不填造标识。
- 实测：`mirrors.tencentyun.com` DNS 唯一解析 `169.254.0.3`；下载 Node `v24.22.3` Linux x64 `.tar.xz`，`32064292` 字节；SHA-256 `4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb` 匹配。只下载并校验，未执行归档；上游签名未验证。
- 清理：CVM 已销毁；上海云硬盘库存为 0（本次系统盘已释放）；已撤回本次添加的 5 条出站规则，入站 0 条，安全组 `sg-1ruydxou` 保留且无规则。未配置公网 IP。自动销毁兜底为 2026-11-23 19:47:56（Asia/Shanghai），在兜底时间前已核实实例与云硬盘库存为空。
- 费用：本轮未读取账单，尚未结算；创建页显示的约 ¥0.22/小时只是页面报价，不是实收金额。
- 此验证仅为临时下载/完整性与清理实测，不解除 SP08-A3-03 `HOLD`，不构成 harness、CloudBase、部署或产品验收证据。

### SP08/A3-03 Node 上游签名验证准备（2026-11-23）

- 本地未发现 `gpg`/`gpgv`；Windows WSL 命令存在，但未确认已安装的可信 Ubuntu 发行版或可用 gpgv 环境，不运行归档、不安装系统软件。未重复下载 Node 归档。
- 候选 `tools/sp08-node-signature-verify.sh` 与工作流 `.github/workflows/sp08-node-signature-verify.yml` 复用 Node.js 官方“验证二进制”流程：验 `SHASUMS256.txt.asc` 清签名清单并提取正文，再检查唯一归档行的 SHA-256。只请求 Node 官方清单/签名文本和 `nodejs/release-keys` 公钥环；未引入运行依赖。
- 官方文件已通过 HTTPS 实际读取：v24.22.3 `SHASUMS256.txt` 3171 字节、`.sig` 119 字节、`.asc` 3449 字节；唯一匹配行对应 `node-v24.22.3-linux-x64.tar.xz` 及已实测摘要 `4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb`。这只是清单行比对，因本机无 gpgv，尚未验签。
- 复用调查：项目内无 `.github` workflow 或既有验签器；Node.js 官方文档规定对分离 `.asc` 清单运行 gpgv 并使用 `nodejs/release-keys` keyring。本候选将上游仓库固定在提交 `481637f813e912c4aa3622d7964ab426c97b8e8d`，工作流使用已有官方 `actions/checkout` 固定 SHA 和 Ubuntu 24.04 runner。该仓库 README 描述了主密钥指纹并建议交叉核对 nodejs.org；信任来源为 Node.js 官方组织仓库和 TLS，不把同镜像自带密钥视作身份依据。未声称完成密钥指纹独立核验或真实签名验证。release-keys 仓库公开源码/密钥材料，无新增软件包；本地工作流依赖 GitHub-hosted runner 使用其预装 gpgv/curl。兼容性仅作候选判断，待运行作业证实。
- 作业仅对精确分支 `codex/sp08-node-signature-verify` 上三个必要文件的 push 触发，job 再限定仓库、分支、push 事件与首次运行；`contents: read`，无 OIDC、secret、云权限或部署步骤。正常 HTTPS 拉取官方清单/签名与固定提交 keyring。签名校验失败或清单摘要/唯一行不符则失败。测试只检查候选结构，不等价验签。
- 发布候选提交 `c2decf8c963996d72c8a1fc592cdf09eabe0ed6a` 以已发布 `origin/codex/miniapp-planning` SHA `2e741885a9ad2e85ad6baf2497ff84c069bd1b82` 为父提交，仅含上述 workflow、验签脚本和专项测试；不带入主工作分支领先远端的107个提交或本交接文档。仓库历史已有独立候选分支与受控 push→Ubuntu workflow 模式（如 `842620313433ed3c1dd0a6632cb9758ff15dfbf8` 的 `.github/workflows/sp08-a3-03-node24-ubuntu.yml`），本候选改为精确 push 触发，不依赖默认分支上的 `workflow_dispatch` 可见性。
- A3-03 仍 `HOLD`。预备的外部动作范围仅为：推送本地准备好的 `codex/sp08-node-signature-verify` 新分支一次，并观察该 push 触发的单个 verify job；不推主分支、不发PR、不重复运行、不创建云资源、不调用 CloudBase、不下载/执行 Node 归档。GitHub API 当前确认仓库 `laureli331/O2O` 为公开仓库，GitHub 官方计费说明及runner说明称公开仓库的标准托管runner免费；本工作流使用 `ubuntu-24.04` 标准runner，因此预计 Actions 执行无费用。
- 2026-11-23 发布后续：Git 默认传输连接重置；REST 可达且HTTP/1.1只读Git请求成功，使用命令级 `http.version=HTTP/1.1` 和低速超时后，授权精确 refspec push 成功。远端候选SHA `c2decf8c963996d72c8a1fc592cdf09eabe0ed6a` 只触发一次 workflow run `45170319648`，URL `https://github.com/laureli331/O2O/actions/runs/45170319648`，attempt 1，job `verify` 失败。实际日志显示清签名 `.asc` 验签为 `Good signature`，签名指纹 `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`（Antoine du Hamel）；随后脚本多做了一次 `.sig` 分离验签，gpgv 报 `not a detached signature` / `BAD signature`，导致退出码1，唯一归档摘要比较没有运行。该第二验签是候选错误，Node 官方流程只要求对 `.asc` 执行 gpgv 并检查提取的清单。修复脚本及测试已在本地独立候选提交 `d2b500b1aaecb97a34cd6db2a8880bbbf5957d1c`，本地专项测试通过，尚未推送、未触发第二次运行；必须保持 A3-03 `HOLD`，当前 run 已证明 `.asc` 签名有效但未完成摘要比对。
- 2026-11-23 修复版发布后续：远端分支仍为旧提交 `c2decf8c963996d72c8a1fc592cdf09eabe0ed6a`，修复SHA `d2b500b1aaecb97a34cd6db2a8880bbbf5957d1c` 对应 Actions run 数为0。HTTP/1.1 精确 push 首次因设定的20秒低速阈值中止，远端未改变；第二次扩大至60秒后 Git 报 `Failed to connect to github.com port 443 after 21072 ms: Could not connect to server`。随后 GitHub REST只读仍确认分支指向c2且d2无run。当前阻断是执行环境到 `github.com:443` 的Git HTTPS传输不可达/不稳定；REST插件可读，但可用 `github_create_commit` 不暴露 author/committer date 字段，官方 Create a commit 文档说明缺省采用当前身份与当前日期，因此不能保证保留候选SHA，按用户要求不走会产生不同commit SHA的替代路径。未改全局代理、TLS校验、凭证或系统。最小恢复条件：同一执行环境恢复到 `github.com:443` 的Git HTTPS可达后，再只推 `d2b500b1aaecb97a34cd6db2a8880bbbf5957d1c:refs/heads/codex/sp08-node-signature-verify`；当前不触发workflow、不构成再次授权要求。A3-03继续 `HOLD`。
- 2026-11-23 GitHub REST恢复替代验证（按用户指示）：本机 `gh 2.105.0` 已授权账户 `laureli331`，REST仓库读取成功。按官方 Git Database API 顺序只提交修复差异的两个 blob，并在父提交c2的tree上替换这两个路径；GitHub返回的两个blob SHA与本地完全相同，REST tree SHA `c5acf166384a07e0293dbc0ca1f01da9dc227626` 也与候选d2完全相同。调用 Create a commit 时提供原message、parent、tree、author/committer姓名邮箱及 `2026-11-23T20:03:28+08:00`；GitHub将日期规范化为 `2026-11-23T12:03:28Z`，返回commit SHA `fa45cf97df773e2e2453911e0daea77ce8205be1`，与本地d2 SHA不同；原本未被ref引用。用户随后明确授权发布该内容/tree/parent相同、仅时间规范化致SHA变化的commit。更新前再次核对远端ref仍为c2，fa无run、父/tree及两个blob与本地完全匹配；通过 GitHub REST Update Reference `force=false` 将同一独立分支指向fa，未覆盖任何非预期成果。
- 新SHA只触发一次新验签run：`45173961060`，URL `https://github.com/laureli331/O2O/actions/runs/45173961060`，attempt 1，event `push`，head SHA `fa45cf97df773e2e2453911e0daea77ce8205be1`，Ubuntu 24.04，job `verify` conclusion `success`。实际作业日志：gpgv `Good signature`，指纹 `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`（Antoine du Hamel）；脚本完成已签清单唯一归档行SHA比对并输出 `Signature valid; signed manifest matches the recorded archive SHA-256.`。对应被核对的唯一文件 `node-v24.22.3-linux-x64.tar.xz` 的 SHA-256 为 `4f2b175a6d53a5c617a80dba2676238a0688cef28c6da4eba35c7d844e66fcfb`，匹配此前32,064,292字节归档的本地实测摘要；归档未重新下载或执行。GitHub REST提交 `fa` 的父提交仍为c2，tree与本地修复d2相同。旧run `45170319648` 的失败记录保留。
- 验签证据只证明 Node 发布密钥签署的 v24.22.3 清单中对应归档名的摘要与此前实测值匹配；不证明临时CVM传输源身份，也不补齐A3-03同作业 OIDC/CSR/JWKS/TLS 双向认证、CloudBase可信身份/权限/事务/审计或业务端到端证据。A3-03继续 `HOLD`，SP08保持 `in-progress`，产品验收未通过。对应官方说明：[Create a commit](https://docs.github.com/en/rest/git/commits#create-a-commit)、[Create a tree](https://docs.github.com/en/rest/git/trees#create-a-tree)、[Create a blob](https://docs.github.com/en/rest/git/blobs#create-a-blob)、[Update a reference](https://docs.github.com/en/rest/git/refs#update-a-reference)。

