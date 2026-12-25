# FR00-63 维修平台取证与工单草稿

仅本地源码复核、合成测试与草稿。目标隔离 PG 为 `o2o-f09-pg-test-d2fdhy2c3aaa4c3a`，AppID 为 `wx2414399d423dfb65`。禁止启动、云写、部署、调用和外发。OPPO B 挂起，A3-03 保持 HOLD，12/31 维修检查点不变。

## 可信边界

- [FR00-62 候选包](../tools/fr00-25-release/candidate.ts) 有四条用户路由：写 `fr00Tx02Write29`、写查 `fr00Tx02WriteQuery62`、选人 `fr00Tx02Submit25`、选人查 `fr00Tx02Query25`。另有独立内部通知候选 `fr00Tx02Notice25`，不在业务验收授权范围。所有 main 默认拒绝。候选 binder 的注入事实不构成平台认证。
- [身份快照](../apps/cloud-functions/src/entrypoints/verified-invocation-identity.ts) 校验并冻结四个自有字段，来源须由宿主逐请求证明。须分别核实合法主体、无关主体、未登录、跨环境、管理/触发通道与暖实例 P/X/P。若不能可信关联平台请求 ID、时间与同实例，则相应项未通过。只留判定与受控关联，不记录原始身份或票据。
- [锁定 SDK 测试](../tests/fr00-53-host-and-request-model.test.cjs) 使用 Node SDK 3.18.7，合成 context 可被解析，不能证明字段真实来源。其环境回退与混合通道残留风险见 [FR00-53](fr00-53-trusted-host-and-budget-preflight.md) 和[实例说明](https://docs.cloudbase.net/cloud-function/instance)。[Web v3 parseContext](https://docs.cloudbase.net/api-reference/webv3/functions#parsecontext) 不是 Node 3.18.7 的逐请求保证。
- [既有工单记录](fr00-36-cloudbase-support-response.md) 来自用户转述。支持建议的 getWXContext 与版本未在目标 PG 的混合通道实证。登录方式启用、账号级关联和历史真机执行分别只证明各自观察，不能证明当前逐请求来源。支持声称的 Id=OpenID 已由官方 UUID 定义纠正。参考 [FR00-37](fr00-37-source-probe-approval-draft.md) 的关联边界。
- 审核由[共享版本规则](../packages/shared/src/application/repair-request-version.ts) 接受注入解析结果，校验审核状态及媒体匹配。真实解析器须绑定当前主体、精确内容、目录、图片授权及审核结果；本地合成解析器不是平台审核服务。需项目确定可信审核来源与语义，再以授权范围验证错配、待审、缺证拒绝。

## 权限与管理面取证

| 路径 | 候选所需能力 | 缺失证据 |
| --- | --- | --- |
| 写 | 读绑定、资格、控制、回执、需求及版本；事务写控制、需求/版本/轮次、私密、申请和回执 | 真实主体、审核、事务和最小运行权限 |
| 写查 | 只读绑定、原键回执 | 原账号与载荷隔离，读路径零写 |
| 选人 | 读归属、资格、需求、版本、轮次及申请；事务更新状态，写交易、授权、意图与回执 | 并发唯一、失败回滚、控制冲突及最小权限 |
| 选人查 | 只读绑定、需求归属和回执 | 非归属拒绝与零写 |
| 部署者 | 仅本轮获批对象的创建、核对、删除 | CAM 作用域、路由策略与清理授权未证 |

管理面先核目标 EnvID、目录及索引元数据、集合权限设置、角色和函数配置，保留时间与平台 RequestId，不读取业务行。官方 [DescribeTable](https://cloud.tencent.com/document/api/876/127966) 输入 EnvId、TableName，返回 IndexNum、Indexes 的 Name/Keys/Unique 和 RequestId，部分字段可能为空。[DescribeResourcePermission](https://cloud.tencent.com/document/api/876/132256) 可按 ResourceType=collection 和 Resources 查询 PermissionList 与 RequestId。须先核实这两个接口对目标 PG 类型的支持及返回完整性，不能把不支持或空值当不存在。公开[类型定义](https://cloud.tencent.com/document/api/876/34822)可核字段。

这些管理面查询无法证明运行 IAM、逐请求身份、客户端直连拒绝、事务隔离或审核授权。另核网关 OPA、pgdoc 基础权限、SQL RLS 与 CAM 的各自作用域。[PG 授权模型](https://docs.cloudbase.net/database/postgresql/authorization-model) · [OPA](https://docs.cloudbase.net/envconfig/authz-opa/intro)。微型规格不能新建用户角色，禁止用管理员替代最小权限或升配。管理面列表与配置不等于实际授权。

根 Agent 本轮只读观察目标 pgdoc_data 10 个集合，与 FR00-51 基线相同，未见维修候选。PG 索引视图显示 33 条索引数据行，仅见平台管理 schema，未见 sp08/fr00 名称。角色页仅见系统 anon/authenticated/service_role，暂无用户角色，新建角色按钮禁用。观察不能证明候选已部署或具有业务唯一约束，也未证明运行权限。未访问正式生产。

## 业务唯一性与映射

下表是逻辑要求和本地候选，正式物理映射尚待确认。既有隔离目录与历史 SP09 资源不属于本轮清理。源见 [FR00-58](fr00-58-repair-approval-reconciliation.md)、[PRD](prd.md#t-demandrevisions) 与[写适配器](../apps/cloud-functions/src/adapters/request-writes-cloudbase.ts)。

| 对象 | 候选名称或注入 | 唯一性及取证 |
| --- | --- | --- |
| 需求 | `sp08_tx02_local_demands` | _id；当前版本/轮次指针同事务 |
| 需求版本 | 显式注入 revisions | PRD demandId+revision |
| 轮次 | 显式注入 rounds | PRD demandId+roundNo |
| 私密需求 | 显式注入 demandPrivate，测试候选 `sp08_fr00_26_demand_private_candidate` | PRD revisionId |
| 申请 | `sp08_tx02_local_applications` | PRD roundId+applicantId；候选实际为 roundId+applicantAccountId，语义映射待定 |
| 私密申请 | 显式注入 applicationPrivate，测试候选 `sp08_fr00_26_application_private_candidate` | 候选 _id 绑定申请，正式约束待核 |
| 写回执 | 显式注入 idempotency，测试候选 `sp08_fr00_26_idempotency_candidate` | 账号、对象、操作、原键派生 _id，载荷摘要冲突拒绝 |
| 交易 | `sp08_selection_trades` | PRD roundId 唯一；候选 _id 按 objectId+round 派生，轮次映射须核 |
| 选人回执 | `sp08_selection_receipts` | 原账号、对象、操作、原键派生 _id |
| 授权 | `sp08_tx02_local_grants` | 候选 _id 按交易、查看者、范围派生 |
| 通知意图 | `sp08_tx02_local_outbox` | 候选 _id 按事件、收件者、通道派生 |

绑定、资格和控制另用 SP09 候选接口。通知收件记录 `sp08_tx02_local_notices` 及内部消费者不在上述十一集合业务写范围。现有字段、版本历史及 PRD 的 profileId、受保护主体等仍需正式映射核对。

本地 [合成测试](../tests/fr00-22-selection-sp09.test.cjs) 证明仅按 _id 唯一的桩中，同申请者同轮换 operationKey 可以写出两条申请。操作幂等键不等于 PRD 业务唯一键。PRD 要求复用申请主记录并保留版本，不能仅靠拒绝重复替代修改或重新申请流程。该候选缺陷须确认字段映射和修复方案后处理，不能将桩视为线上索引证据。四个旧索引探针未覆盖该约束，若追加真实探针需重新批准与计数。

## 取证与验收顺序

1. 先比对管理面返回与候选表，记录目标、时间、RequestId、索引键顺序与唯一标志、权限值。缺字段或无法支持时记未证。既有 FR00-58 目录与索引只读观察是历史快照，不能替代当前业务索引。
2. 核实真实角色、集合 ACL、直连与网关通道，区分平台网关放行和业务权限。必须能限制部署者与运行时，不扩大管理员权限。核实审核来源和主体映射。管理面不能证明这些时保留阻塞。
3. 后续若单独授权，才可用合成主体与对象验证逐请求身份、读写正负、同轮唯一及跨轮隔离、回滚、未知提交原键只读查回。不同 _id 的同业务键探针须有指定索引的数据库证据；通用错误不足以证明唯一冲突。
4. 异常终态或意外成功即停止。只清唯一归属且另获批准的本轮对象，逐项核对和回读，现存账号与资源保留。新增业务约束、路径或审核服务均须重算请求、资源与费用。FR00-62 的 88/742/1040–1046 为条件模型，非权限、硬上限或现金保证。

## 原工单后续问题草稿

仅供审阅，不发送，不附原始身份、票据或业务数据。

1. 对上述 EnvID 的 PG Document，哪个受支持的只读管理接口可核对业务唯一索引及集合权限？DescribeTable、DescribeResourcePermission 是否适用，空值或不支持如何区分？唯一索引冲突能否按平台 RequestId 定位指定索引，请给公开字段和作用域说明。
2. 当前锁定 Node SDK 3.18.7 时，PG 小程序原生调用中哪个受支持的逐请求字段或验证机制能区分来源、AppID、环境与主体？暖实例混合调用时如何防止陈旧身份，如何分别拒绝管理和触发通道？请说明版本及可验证边界。
3. 微型 PG 现有角色或受信用户路径能否对指定集合实施最小读写权限并支持跨集合事务？如何只读核对不同角色的运行身份与授权范围，如何区分 pgdoc、SQL RLS 和 CAM 的权限？
4. 平台有哪些受支持的审核结果及回调验证机制，能否绑定当前主体、内容和媒体，并验证回调来源与结果？若无该能力，请明确平台可证明的范围。项目内部的审核方案由项目自行决定。

不请求账号明细、扩大权限、升级规格或代为运行测试。任何真实调用、配置调整和数据验证均须独立核准。
