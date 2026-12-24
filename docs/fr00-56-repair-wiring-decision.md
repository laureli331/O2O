# FR00-56 维修版本接线决策审计

本轮仅本地源码核对与测试。正式接口及架构变更须用户确认。OPPO B 挂起，A3-03 保持 HOLD，12/31 维修检查点不变。

| 逻辑对象 | 现有候选及消费 | 接线决策与未证项 |
| --- | --- | --- |
| 需求 | `sp08_tx02_local_demands` 供本地选择读取归属、轮次、版本、时段和名单 | 保留内部摘要与稳定键，拟加入生效版本及当前轮次指针。正式物理名、ACL 和版本一致性未证 |
| 内容版本 | PRD `demandRevisions`，`activeRevisionId` 指向版本；FR00-55 仅合成验证 | 按需求和版号唯一，首版与需求同事务创建。尚未找到正式版本写入或公开详情适配器，不假定物理集合 |
| 轮次 | PRD `rounds` 按 demandId+roundNo 唯一，本地选择使用需求内 round | 核对当前轮次指针及版本关联，重开保留旧轮。正式轮次写入、索引和权限未证 |
| 私密快照 | FR00-29 私密需求候选，现写口按需求 ID 写，FR00-55 合成按 revisionId 关联 | PRD 要求 revisionId 唯一，先确认正式映射及授权读路径。地址不进公开投影 |
| 申请与成交 | 本地申请候选按需求/轮次读取接受版本，`sp08_selection_trades` 和 `sp08_selection_receipts` 按原键处理 | 选择须核对生效版本、轮次和申请接受快照。现读取直接取需求字段，尚无版本/轮次联读接线。联合唯一索引和真实事务未证 |
| 幂等 | FR00-26 按账号、对象、操作、原键派生 ID 并核载荷摘要 | 保留 `JSON.stringify([accountId, objectId])` 可信范围。跨对象同键独立，同对象异分类或私密地址拒绝 |

[PRD 结构](prd.md#t-demandrevisions)、[现有写服务](../packages/shared/src/application/request-write-service.ts)、[写适配器](../apps/cloud-functions/src/adapters/request-writes-cloudbase.ts)、[选择读模型](../apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts) 和 [选择查回](../apps/cloud-functions/src/adapters/request-selection-cloudbase-query.ts) 均已核对。查回现只读需求归属与回执，不提供公开详情。仓库现有维修解析和 FR00-55 夹具可复用，未发现生产版本 CRUD 或公开详情接线。不得把夹具视为已存在的版本接口。

权限沿用 [FR00-52](fr00-52-local-host-permission-audit.md) 的最小逻辑矩阵。新增版本/轮次路径须分别确认写入权限、公开最小投影、私密受控读取和索引。微型 PG 角色及可信宿主缺口见 [FR00-53](fr00-53-trusted-host-and-budget-preflight.md)，不能扩大默认管理员权限。

## 请求量影响

FR00-53 的 384 SDK 逻辑请求和 69 业务文档仅适用于原摘要模型。若每次发布新增版本与轮次各一条，替代原私密关联方式，三个发布至少增加 6 条逻辑新增，相关清理至少增加 18 次归属读/删除/回读。公开详情至少需需求与版本两次读取，受控私密读取另计。选择版本一致性、目录/媒体校验、索引、权限、重开与失败分支的额外请求依赖具体接线，暂不能给出完整上限。以上条件模型不含网络重试或平台计费请求，须重新实测和审批。
