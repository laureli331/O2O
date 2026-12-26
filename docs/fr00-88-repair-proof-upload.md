# FR00-88 维修费用凭据上传和授权

本文记录 FR00-88 当时的行为。独立首提授权、撤回及绑定复用已按[FR00-90](fr00-90-standalone-proof.md) 接入候选。

沿用 [FR00-87](fr00-87-repair-proof-access.md) 的访问边界、[FR00-86](fr00-86-repair-linked-withdrawal.md) 的联动撤回和 [FR00-83](fr00-83-repair-proposal-notices.md) 的站内通知。依据 [PRD 02.10](prd.md#op-file-prepare)、[02.11](prd.md#op-file-complete)、[02.12](prd.md#op-file-getaccess)、[06.02](prd.md#op-fee-propose)、[费用明细](prd.md#dto-feelineinput)、[7.3](prd.md#73-凭据和复制)、[files](prd.md#t-files)、[feeItems](prd.md#t-feeitems) 和 [contactGrants](prd.md#t-contactgrants)。

## 本地候选

| 入口 | 验证和结果 |
| --- | --- |
| `file.prepare` | HTTP 或云事件，操作键、对象 me、无预期版本。交易凭据须指定当前维修交易 `target`，类型 trades。按双方身份、选中申请、条款及轮次分配私有位置，限 JPEG/PNG、1 至 5 MiB。返回文件 ID、版本 1、上传短票及到期时间 |
| 宿主 `uploadRepairProof` | 校验身份、票据、时限、目标和字节数。可信存储端口保证私有位置只能创建一次。上传票仅限当前实例，60 秒为本地参数，服务截止后失效 |
| `file.complete` | 上传人按文件 ID、操作键、版本 1 和空载荷提交。限量读回，核实实际大小、检测端口识别的类型与内容摘要，同笔写入版本 2、待检状态及检测中标记，创建 `job.checkMedia` 任务 |
| 宿主 `checkRepairProof` | 可信内部任务校验环境、作业和文件 ID，检查任务与字节摘要。检测通过后升至版本 3，文件可用、仍私有。缺证、未知或拒绝时禁止绑定 |
| `fee.propose` | 既有阶段实际支出项可选 0–3 张，总方案内禁止重复引用。逐件核对上传人、交易、轮次、检测任务、用途和状态。按费用版本排他占用，文件版本 4、按对象授权 |
| `file.getAccess` 与 `readRepairProof` | 复用 FR00-87 双方短票与历史裁剪，逐次核对费用、文件和授权，读出字节时再核对内容摘要。撤回后旧票和新签发均拒绝 |

费用先发时首次提案占用文件，待内容绑定时复核明细摘要和文件占用。内容先发时第二项同笔占用文件。双向绑定完成才生成双方各一条当次凭据授权，限定同一费用版本及联系版本。绑定、凭据占用、授权、完整清单、提案回执和 N03 通知意图共用事务。联动撤回交叉核对明细、原费用回执摘要、文件清单与双向授权。缺项或清单改空整笔拒绝，保留 FR00-86 旧记录空清单兼容。

独立待定费用含凭据时沿用原拒读、拒绝独立撤回规则。联动撤回保留文件引用和历史，禁止另版复用。按原键查回及重放保留原请求号和版本，准备阶段仅在原文件仍可上传时重新授权。永久回执不存票据、存储位置或凭据明细，HTTP 票据响应禁止缓存。

## 合成验收

[候选回归](../tests/fr00-22-selection-sp09.test.cjs) 和 [上传场景](../tests/helpers/fr00-88-proof-upload.cjs) 使用 Node 20.19.3、SDK 3.18.7 请求桩、私有字节映射及模拟检测端口。检测桩核对 PNG 文件头和摘要，模拟安全结论。预置既有阶段和生效费用。上传、确认、检测、提案、授权和撤回均走候选入口，文件、明细绑定及授权由事务生成。

- 两种发起顺序与双方角色共 4 组，覆盖两个撤回入口。双方签票与读取、三张凭据、历史裁剪、旧票失效和重复引用拒绝通过。
- 过期票、跨账号、第三方、错误环境、跨交易、跨轮次、跨版本、缺少任务、未通过检测、上传内容变动及同长度替换拒绝。并发同位置仅一次上传成功。
- 准备、确认、首次提案、绑定及撤回写入失败回滚。确认提交响应丢失后原键查回，原载荷重放无重复写入，变更载荷冲突，同一文件再次绑定拒绝。

复用已有 [限量读取](../apps/cloud-functions/src/adapters/bounded-private-file-reader.ts)、[账户写控制](../packages/shared/src/application/claim-account-write-control.ts)、[事务](../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts) 和 Node 内置加密能力，无新增依赖。正式存储的原子创建、真实安全检测、任务消费、PG 并发、授权映射、旧链接失效和真机使用另验。F04 继续关闭，OPPO B 挂起，A3-03 保持 HOLD，12/31 检查点不变。
