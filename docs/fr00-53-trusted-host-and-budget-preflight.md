# FR00-53 维修可信宿主与预算只读预检

目标隔离 PG `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，AppID `wx2414399d423dfb65`。本轮仅本地验证及根 Agent 的只读观察，业务调用、部署和云写入均为 0。OPPO B 来源探针挂起，A3-03 保持 HOLD，12/31 仍是维修修复检查点。

## 可验证宿主候选

- 锁定的 Node SDK 3.18.7 中，`dist/utils/tcbcontext.js` 的 `parseContext` 解析 handler context 的 requestId、functionName、namespace 和 environment 或 environ。离线测试证明合成输入可被解析，不证明字段来源真实。Node 返回形态与 [JS SDK 文档](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext) 分开核对。
- 同一 SDK 的 `getCloudbaseContext` 可回退至 `process.env`，`auth.getUserInfo()` 不接当前请求参数。不可用其返回值或 `getWXContext` 单独证明混合调用的逐请求身份。[实例复用说明](https://docs.cloudbase.net/cloud-function/instance) 提醒环境变量可能残留。namespace 也不能直接等同 EnvID。
- 候选从当前 handler context 获取经平台证明的来源、AppID、环境和身份，再映射至 `readVerifiedInvocation`。真实字段契约、平台可信边界和同实例正反例仍缺证，现有包 `main` 固定拒绝。[小程序登录说明](https://docs.cloudbase.net/authentication-v3/method/miniprogram-login) 的 `cloud.createNewInstance({user:{event,context}})` 是用户票据候选，要求 wx-server-sdk 至少 4.0.3-beta.2。示例不能证明本 PG 的可信来源、事务和最小权限。当前不变更 SDK，不读取或输出票据。
- 本地写适配器未持久化解析出的维修标题、描述、社区和类别。公开需求投影仅有状态、轮次、版本、时段及名单等字段。未核实其他权威内容写入路径前，不将发布候选当完整产品发布。参见 [写服务](../packages/shared/src/application/request-write-service.ts)、[维修解析](../packages/shared/src/contracts/repair-request-publication.ts) 和 [存储适配](../apps/cloud-functions/src/adapters/request-writes-cloudbase.ts)。

## 权限阻塞

目标设置页显示「当前微型规格实例暂不提供相关能力」，未点击升级。[目标设置页](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/db/postgres/realtime/settings) · [规格能力](https://cloud.tencent.com/document/product/876/120713)。官方规格表说明微型不支持新增及删除用户角色、内外网直连和备份回档。不能按新建专用 PG 角色授九集合的方案实施。现存角色或受信用户票据能否约束指定路径并支持所需事务尚未证明。CAM 的 InsertDocument 资源粒度到环境，不能替代集合隔离。[CAM](https://cloud.tencent.com/document/product/598/98174)。不使用默认管理员扩大权限，不升配。

P 是发布者，X/Y 是不同申请者，Z 是无关对照，均为本地合成标识。真实微信主体须另行授权、验证绑定和资格，并证明可用受限路径。不得从合成 ID 推定真实 UID，不使用 OPPO 探针授权。角色权限仍按 [FR00-52 矩阵](fr00-52-local-host-permission-audit.md) 核实，缺失任何一项即停止。

## 条件计数模型

运行 `node tools/fr00-53-request-model.cjs` 可复算。基于 FR00-52 的实际 SDK 桩轨迹，单次发布 11、申请 13、选择 26、查回 5 个 SDK 逻辑请求。选择模型假设每个需求最多 2 个不同有效申请者、无自动重试。真实实现未限制名单长度，必须先建立可执行边界。真实 SDK 网络重试、服务端鉴权、日志和计费请求可能不同。

| 阶段 | 发布 | 申请 | 选择 | 查回 | 模型 SDK 请求 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 基础 | 1 | 1 | 1 | 1 | 55 |
| 双顺序 | 2 | 4 | 4 | 8 | 218 |
| 跨轮 | 0 | 1 | 1 | 2 | 49 |
| 负例预留 | 0 | 0 | 2 | 2 | 62 |
| 合计 | 3 | 6 | 8 | 13 | 384 |

共 30 次业务入口拟议，负例按选择路径计。384 个 SDK 逻辑请求假设无重试，未含身份、平台、清理及重开操作。异常可用回滚替代提交，未知终态停止，不能自动重试。跨轮重开入口或隔离夹具尚未核实。按三个发布、六次申请、六次成功选择估算 69 条业务新增文档，未含身份、控制、负例意外写入及夹具。负例意外写入立即冻结，单独复核恢复范围，不自动删除。

九集合两身份读/新增为 36 次逻辑负例，更新/删除再加 36 次，共 72 次。索引探针拟 2 次不同 ID 新增、1 次核查、1 次删除、1 次回查，共 5 次逻辑操作。若九集合、三函数、一索引均新建，至少 13 项创建和 13 项删除。

正常模型下 69 条业务文档加 1 条索引探针文档，共 70 条。逐条归属读 1 次、删除 1 次、回读 1 次，共 210 次逻辑操作。索引探针的删除和回查已含在上述 5 次中，合并分类时不得重复计入。13 项资源删除的状态读取、分页与回读另计，控制行和身份清理也须另计。未知归属或终态时保留并隔离。管理、数据子请求及清理真实硬上限尚不可确定。

## 费用观察

[目标套餐页](https://tcb.cloud.tencent.com/dev?envId=o2o-f09-pg-test-d2fdhy2c3aaa4c3a#/env/package-usage/basic) 本轮只读显示 2.87 万 / 4 万点，舍入余额约 1.13 万点，资源包及按量均 0 点，按量付费未勾选，周期 2026-12-16 至 2027-01-15 23:59:59。统计有延迟，执行前须刷新。

本轮设置页已确认微型规格。按 [PG 计量](https://cloud.tencent.com/document/product/876/120713) 与 [价格](https://cloud.tencent.com/document/product/876/127357)，若 30 分钟窗口跨 7 个活跃五分钟段，CPU 单项模型为 7 × 14.25 = 99.75 点。窗口外清理另计，容量、函数、日志、流量和其他收费另算。按量关闭不能保证全部项目现金 ¥0。未证实际资源、调用硬上限、权限及费用前，审批单不可启动，不部署或调用。
