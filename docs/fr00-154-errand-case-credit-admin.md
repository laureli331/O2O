# FR00-154 跑腿独立案件后台核准本地验收

## 后台入口

按 [PRD 13.08](prd.md#op-admin-approveerrandcasecredit) 和 [01.08](prd.md#op-operation-getresult) 接入两个 POST 路径。仅在[本地候选](../tools/fr00-25-release/candidate.ts)显式配置网页后台会话和账号读取端口时启用。[网关](../apps/cloud-functions/src/entrypoints/api-gateway-local.ts)校验路径、方法和正文操作，隔离用户 HTTP、云调用与微信入口。

- `/admin/v1/admin/approveErrandCaseCredit` 使用 `approveErrandCaseCredit`，以案件 ID、版本、操作键和核准载荷提交。
- `/admin/v1/operation/getResult` 使用 `getResult`，按 `admin`、`approveErrandCaseCredit` 和原键查询。查询使用新请求号，原结果保留原请求号。

[共享核准服务](../packages/shared/src/application/errand-case-credit-approval.ts)校验外部操作名后沿用 [FR00-153](fr00-153-errand-case-credit-approval.md) 的 `credit.approved`。原账号、案件、操作、键和回执摘要保持一致。旧候选核准的回执可直接查回或重放。沿用仓库既有依赖、事务、审计、账号写控制和权限校验。

## 责任边界

合成宿主以服务端持有的上下文引用定位会话，事务内读取会话和账号。网页主后台会话须有效且未过期，账号须属于后台且状态正常。伪造身份、值班会话、退出、过期或账号不可用返回 HTTP 401。核准、重放、查询均重新检查 `credit.approve`、授予及撤回时间和目标佣金范围。无权或越界返回 403。另一名获授权账号查原键只得到 `unknown`。

首次核准同时申领共用管理账号及缴佣账号的写控制，事务内写入动作、审计和原回执。合成撤权和退出事务在同一事务中推进该管理账号的控制版本。这个共同写入是并发保护的前提，单次快照读取不足以保证提交顺序。

## 合成验收

[FR00-154 网关测试](../tests/fr00-22-selection-sp09.test.cjs)使用两个本地实例和提交屏障，检查实际写集、控制版本及回执。

- 撤权先提交时，核准提交冲突并返回 `unknown`。核准动作、审计和原回执均未写入，缴佣账号版本保持原值。后续核准及查询返回 403。
- 核准先提交时，旧撤权事务提交冲突。核准动作、审计和回执各一份。另行提交撤权后，重放与查询返回 403，原记录保留。
- 退出和会话过期后重放与查询返回 401。角色权限不足、授权时间无效和范围错配返回 403。原键重放、查回及拒绝路径核对零新增写入。
- 分别注入动作、回执和审计写入失败，核对两侧控制版本及业务记录整笔回滚。已有 FR00-153 回执经新路径查回，原请求号保持一致。

Node 20.19.3 下八个文件共 336 项通过，失败、取消和跳过均为 0。补充角色和范围收回后的重放、查询断言，定向复验通过。shared 与 cloud-functions 类型检查通过。

```text
node --test tests/fr00-22-selection-sp09.test.cjs tests/fr00-150-errand-billing.test.cjs tests/fr00-151-errand-billing.test.cjs tests/fr00-151-bill-credit-allocation.test.cjs tests/fr00-151-commission-adjustment-evidence.test.cjs tests/first-release-plan.test.cjs tests/fr00-25-release-candidate.test.cjs tests/prd-v2.test.cjs
node node_modules/typescript/bin/tsc --project packages/shared/tsconfig.json
node node_modules/typescript/bin/tsc --project apps/cloud-functions/tsconfig.json
```

真实后台登录、退出、撤权写入和事务冲突规则仍待核实。当前 [Web 工程](../apps/admin-web/src/App.tsx)为占位页。正式接入须验证平台会话及账号状态，并确认退出、授权变更和账号停用都与核准共用管理账号写控制。本轮仅使用本地合成数据，未执行云调用、云写入、部署和正式集合或索引调整。

FR00/SP08 未通过，FR01 未放行，A3-03 保持 HOLD，OPPO B 挂起。
