# FR00-139 跑腿名单与选人本地候选

## 范围与验证

复用 [FR00-138](fr00-138-errand-application-uniqueness.md) 的申请、撤回、重申和 [FR00-72](fr00-72-public-repair-gateway.md) 的公开命令、事务及原键查询。依据 [PRD 04.07、04.09](prd.md#op-application-list)，名单按当前有效申请的成功时间和 ID 升序，发布者读取本轮，申请人只读取本人。无关账号和无法解析身份的请求拒绝。私密垫付字段只向发布者和申请人本人投影，地址及联系方式不进入名单。

本地新发布在原事务内创建已有 rounds 集合中的轮次记录，使用已有派生轮次 ID。名单游标绑定账号、轮次、需求版本与有效申请版本序列。撤回从名单移除，重申使用新成功时间，补确认保留原排序时间。有效名单变化后旧游标拒绝。旧记录缺少轮次或版本证据时拒绝新入口，不自动迁移。已有原键查询保留原有边界。

计佣知悉由申请人通过 `application/ackPolicy` 明确确认。选人通过 `trade.selectApplicant` 重读当前申请、资格、资料、时间、服务费和标准修订，复用 TX02 唯一选择、授权与通知事务。有效服务费及垫付条件锁入条款，3% 不封顶仅按服务费计佣。旧内部选人路由在启用公开候选网关时拒绝跑腿，避免绕过确认。回执只返回协议白名单字段，查询不写业务数据。

## 复用与限制

直接复用 [版本与派生键](../packages/shared/src/application/repair-application-version.ts)、[选人事务](../packages/shared/src/application/request-selection-service.ts)、[事务记录适配](../apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts)、[授权和通知](../apps/cloud-functions/src/adapters/request-selection-cloudbase-effects.ts) 和 [账号游标](../apps/cloud-functions/src/adapters/notification-inbox-cloudbase.ts)。局部适配跑腿名单、政策确认及条款投影，无新增依赖或正式集合、索引调整。现有 CloudBase SDK 3.18.7 和 TypeScript 5.9.3 的项目锁定版本保持不变，许可沿用既有依赖记录。

本地验证通过真实候选路由及合成 SDK 事务，覆盖发布、申请、撤回、重申、分页、微信入口名单、政策确认、选人、提交响应丢失和原键查回。验证跨账号、旧游标、旧申请、旧轮次、旧政策、重复选人、故障回滚及白名单投影。维修回归与类型检查见本次提交验证。名单目前从需求中的申请 ID 逐条读取后分页，真实规模下的读次数与性能待验。

Node.js 20.19.3 下相关完整套件 297 项通过，最终变更后 FR00-139、138、137、72 定向检查 28 项通过。shared 与 cloud-functions 类型检查、工作区边界检查通过。

本次没有云调用、部署、云写入或费用。实际可信身份、正式映射与索引、云事务隔离、真实权限、计费与真机仍待验。F04 独立发布入口与本地 TX02 候选之间的正式接线未验收。A3-03 继续 HOLD，OPPO B 挂起，FR01 未放行。
