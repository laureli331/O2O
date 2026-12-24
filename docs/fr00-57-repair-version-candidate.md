# FR00-57 维修版本候选接线验收

本轮仅本地候选。依据 [PRD](prd.md#t-demandrevisions) 与 [FR00-56 决策表](fr00-56-repair-wiring-decision.md)，沿既有发布、申请、选人事务接线。正式物理映射、权限、真实审核与宿主均未验证。OPPO B 挂起，A3-03 保持 HOLD，12/31 检查点不变。

## 边界

- 维修发布必须注入可信目录、图片授权和审核事实。缺失或图片不匹配即拒绝。当前只支持可信审核通过的候选路径，不提供真实审核服务。
- 同一事务新增需求指针、首版、首轮、私密版本关联和原键回执。私密地址仅进入私密记录。版本与轮次集合由调用方显式指定，未配置时拒绝维修写入及选人。保留原账号、对象、操作及原键的键域。
- 申请与选人核对生效版本、当前轮次、时间和申请接受快照。选人同时更新轮次及选中申请，交易记录保留轮次与需求版本关联。旧记录缺指针、未通过审核及版本错配均拒绝，不自动迁移。
- 详情只返回经验证的生效公开版本字段，私密地址、账号和名单不返回。原键查回经可信账号绑定执行只读查询，不重试写入；同键异载荷拒绝。选人成交后仍可查原回执。跑腿沿原路径。
- 生产目录、图片及审核服务、正式版本/轮次索引与权限、可信身份、真实事务冲突和清理方案仍需独立确认。合成时间为毫秒，地址仍为候选私密输入，正式地址快照和版本历史接口需另行接线。没有云部署或调用。

## 本地证据

SDK 请求桩验证维修发布、两位申请者竞争一次成交、未知提交原键只读查回、失败整笔回滚、旧数据拒绝及详情字段过滤。未证明真实 PG 唯一索引、事务隔离、ACL、真实用户或真机入口。

相对 FR00-53 历史摘要模型，当前本地单次维修发布增加 2 次插入，申请增加 2 次读取，选人增加 6 次读取和 1 次更新。测试桩计数为发布 13、申请 15、双申请者选人 33、选人查回 5 个 SDK 逻辑请求。数量随名单和分支变化，无法作为真实网络次数或计费上限。版本、轮次新增清理范围需重新审批。

使用 Node 20 执行 `node --test tests/fr00-26-request-writes.test.cjs tests/fr00-22-selection-sp09.test.cjs tests/fr00-55-repair-revision.test.cjs tests/fr00-25-release-candidate.test.cjs tests/fr00-53-host-and-request-model.test.cjs tests/fr00-52-host-permission-audit.test.cjs tests/fr00-51-repair-approval-sheet.test.cjs tests/sp08-selection-acceptance-probe.test.cjs tests/sp08-selection-acceptance-cloud-entry.test.cjs tests/first-release-plan.test.cjs`。113/113 通过。shared 与 cloud-functions 两套 TypeScript 无输出检查及工作区边界检查通过。
