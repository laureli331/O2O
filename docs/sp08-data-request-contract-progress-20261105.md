# SP08 增量进度：共享请求合同与部分对象字段校验

## F04 跑腿发布命令契约增量（2026-11-23）

- 依据：PRD F04/F19；`docs/ascii-design-prd-2.1.md` V04-D明确“沿原批准任务类型”并列出四类，以及代买与取送条件字段；`docs/v04-html-preview.md`说明任务类型取自已批准清单，具体字段行为是本地预览；`docs/structured-design.md` F04保留任务类型及条件字段要求。原SP08/SP15卡位于`docs/v1-executable-development-plan-20261027.json`，SP08要求来源可追溯的对象/权限/请求合同，SP15承担四类真实发布页面。
- 任务类型：取送物品、代买日用品/菜/饭、代打印送达、洗护/维修物品取送。拒绝预览范围之外的普通代排队/取号等任务；此解析器不替代后端动态合法选项配置。
- 实现：`packages/shared/src/contracts/errand-request-publication.ts`复用命令信封、服务费正数元转分、F19北京时间区间、文本、附件计数和私人地址簿11位ASCII电话号码校验。取送类要求私密取件及送达地址；代买要求购买内容和正数商品费用估算，不收取件地址；四类均要求送达地址。服务费与商品估算分开；公开投影包含任务类型/购买内容/商品估算，不含附件ID；附件ID随私密/受限投影保存，必须由既有`evaluateErrandAttachmentAccess`按服务端解析的参与角色、发布/结束/争议状态授权，未选申请人不能通过公开视图取得引用。联系人/电话/领取码选填；电话填写时须11位ASCII数字。所有可选/条件字段只允许缺省，不接受显式存在但为空白、类型错误或格式非法的值。初始化`open`、版本1。
- 本解析器只校验客户端数据形状并构造逻辑投影；不证明任务类型的服务端配置有效、资产归属/审核状态、发布者身份/年龄/资格、地址授权、真实时间仍未来、条件发布规则的后端执行或存储权限。服务端须从可信上下文检查owner/资格/任务类型合法配置/附件归属和可发布状态，并在同一原子边界创建owner、公开/私密隔离数据、时间、`open`/version=1、审计及幂等结果；同键同载荷回放结果，异载荷拒绝，未知结果只查不自动重发。通知/outbox仍归SP11事件职责。未选择物理集合、字段、索引、SDK或读写集；TX01真实原子性、并发、身份授权与恢复均未验证。
- 复用调查：项目既有维修发布解析器是命令解析与状态/version初始化的近邻；money、`parseErrandServiceFee`、`validateErrandAttachmentCount`、`validateBeijingServiceTimeRange`及F02文本校验均直接复用。没有适合这项业务合同的微信/CloudBase发布SDK（正式调用入口和物理模型仍未选择）；纯字段合同无需第三方依赖。新增模块仅适配跑腿字段与公开/私密投影，不增运行依赖。
- 新增专项测试覆盖四类类型、条件字段、公开/私密差异与附件引用不可公开、服务费/商品估算合法与非法金额、电话11位ASCII校验、可选字段有值/缺省/显式非法值、时间顺序、附件0/9/10边界、意外字段及信封不接受客户端actor/receivedAt。测试通过仅证明纯解析/投影，不是SP08产品验收或云端物理事务证据。

## 范围和状态

- 状态：进行中；本记录覆盖 SP08 的本地共享契约增量，不代表产品或云端验收。
- 本次没有运行产品 API、操作 CloudBase、部署函数或写入云端（`cloudMutationsPerformed: false`）。
- 本次新增共享层命令信封的通用结构校验：未知输入须为对象；协议版本、必需自有字段及字段基础类型需匹配；拒绝空白标识和信封白名单之外字段。
- 本次为后端适配器提供的可信上下文增加三字段运行时形状校验：actor ID 与 request ID 为非空白字符串，接收时间为有限数值，并拒绝额外字段。它只检查适配器输出形状，**不认证身份、不证明时间来源或准确性，也不把客户端输入变成可信事实**。
- 本次新增命令结果联合类型的运行时形状解析：只接受五种合同状态和各自声明字段；拒绝继承字段、额外字段、无效错误类别及错误/结果请求 ID 不一致；仅收窄响应形状，不把 `succeeded` 当作业务证据，也不替 `processing`/`unknown` 决定重试或恢复。
- 本次新增 PRD F09 私人地址簿文本字段的纯共享校验：联系人 1–20、详细地址 1–200、备注 0–100（可省略），普通文本先去首尾空白，再按已确认的 Unicode 码点计数；村/社区只校验必填非空，因为 PRD 未给最大长度或允许值目录。
- 本次新增 PRD F09 地址簿草稿载荷解析：只接受联系人、11 位电话、社区、详细地址和可选备注；复用上述字段校验并返回规范化后的五个字段，缺少必填项、字段无效或出现额外字段时拒绝。客户端不能随载荷声称 owner、地址 ID 或默认状态；身份、ID、默认指针及授权仍需由服务端生成/验证。
- 本次新增 F09 选中地址的脱离式任务数据快照：从已校验的草稿值中只复制联系人、电话、社区、详细地址和备注，不复制地址簿 ID、owner 或默认标记。它仅证明本地内存对象不共享引用，不证明任务已持久化、私密读范围或服务端原子性。
- 本次补充用户已确认的 F09 默认地址逻辑表示：每位用户以一个可空 `defaultAddressId` 指针表示零或一个默认地址；替换时指针指向新地址；删除当前默认地址时置空，不自动提升其它地址。解析器拒绝额外字段（包括客户端伪造的 owner 字段）；纯转换不核验地址归属/存在，也不证明删除与指针清理处于同一服务端事务。
- 本次新增 F02 维修/其它需求公开文本投影：标题、说明、主业务、村/社区必须是自有非空字符串；地标可省略，提供时须为字符串；去边缘空白并只复制 PRD 与对象映射标明的逻辑公开文本字段，丢弃详细地址、联系方式、owner 等其它输入。投影仍只负责字段裁剪；标题、说明和地标长度由独立字段校验器负责。
- 本次新增 F02 标题、说明和可选地标纯文本校验 `validateRepairOtherPublicText(field, unknown)`：执行标题 1–30、说明 1–1000、地标 0–50 的长度范围，先去首尾空白后按用户于 2026-11-05 确认的 Unicode 码点计数。地标可省略；该函数不处理主业务/村社区、业务资格或服务端约束。
- 本次新增 PRD F04 跑腿需求附件数量校验 `validateErrandAttachmentCount`：只接受整数 0–9。它与 F02/F03 图片数量共用纯整数边界 helper，但保留独立业务语义；不把附件解释成图片，也不推断媒体类型、公开范围或上传/读取权限。
- 本次新增 PRD F04 跑腿服务费校验 `parseErrandServiceFee(unknown)`：复用 `parseCnyFen` 精确解析十进制元字符串为整数分，并要求金额大于零；沿用全局最多两位小数和 99,999.99 元上限。它只校验发布者填写的费用字段，不实现申请者接受流程、金额版本快照、支付或服务端权限。
- 本次新增 PRD F05 跑腿申请垫付条款解析 `parseErrandAdvanceTerms(unknown)`：严格检查自有字段 `willingToAdvance`，愿意时要求正数 `advanceLimitYuan` 并复用 F04 服务费的精确元转分校验；不愿意时将金额上限规范为 `null`。它只收窄共享申请字段，不实现申请提交/修改/撤回、时间版本接受、服务端授权或资金操作。
- 本次新增 PRD F06 取消/交付异议与拒绝理由字段校验：按确认的 Unicode 码点口径去首尾空白后校验说明1–500、闲置不同意取消理由1–300、延期/解除不同意理由0–300，并验证取消/交付异议图片数为整数0–9。只验证字段，不执行订单状态流转、异议判定或服务端权限。
- 本次新增 PRD F07 接单资料展示名称与服务介绍的共享文本字段校验：去首尾空白后分别按 Unicode 码点计数校验 1–30 和 1–500；该计数口径由用户于 2026-11-05 确认沿用 F02/F03。它只校验两个文本字段，不实现接单资料页面、服务类别/社区、资格、联系信息、图片、执照、忙碌状态、公开视图或服务端权限；F07 接单资料功能仍归 SP14。
- 本次新增 F01/F07 可选营业执照图片数量校验：只接受整数 0–1，复用 `validateIntegerCountInRange`。它不验证清晰度、格式、大小、所有权、上传状态或读取权限；F01 身份/资格与证照核验归 SP09，F07 接单资料流程归 SP14。
- 本次新增 PRD F01 昵称与可选微信号共享文本校验 `validateAccountProfileText(field, unknown)`：去首尾空白后按用户已确认的 Unicode 码点口径检查昵称 1–20、微信号选填 1–50；缺省/空白微信号规范为空字符串。它不校验微信号格式、手机号验证、登录身份、实名/资格、执照真实性或页面流程；这些 F01 身份/资格事项仍归 SP09。
- 本次将 PRD F02 与 F03 的公开图片数量校验收敛为共享规则 `validatePublicImageCount`：只接受整数 0–9。F02 原有函数名保留为兼容别名；此规则不验证图片格式、大小、内容、所有权或上传状态。
- 本次新增 PRD F03 价格字段纯校验 `parseIdleListingPrice(unknown)`：只接受字面“面议”，或由既有 `parseCnyFen` 精确解析且大于零、上限 99,999.99 元的十进制字符串；零、非字符串、格式错误、超过两位小数及超上限分别拒绝。没有按 PRD 未说明的规则去空白，也不定义交易金额、物理字段或 API。
- 本次新增 PRD F03 标题、说明和可选地标纯文本校验 `validateIdleListingText(field, unknown)`：分别执行 1–30、1–1000、0–50 的码点边界；先去首尾空白，按用户确认口径使用 Unicode 码点计数，缺省地标按空值处理。该函数不校验类别、地点白名单、资格、交易，也不定义物理字段或 API。
- 本次新增 F03 分类、村/社区必填文本形状校验 `validateIdleListingRequiredText(field, unknown)`：只接受这两个字段的字符串，去首尾空白后拒绝空值；PRD 未提供类别允许值、社区覆盖目录或这两个字段的最大长度，因此不添加上述规则。该函数不验证服务范围、发布资格或服务端执行。
- 本次新增 PRD F14 评分分值字段校验 `validateRatingScore(field, unknown)`：态度、效率、沟通三个分项都只接受整数 1–5；不设置初始评分值。此字段检查不处理评分资格、自然人身份、经历归属、有效记录唯一性、统计或公开展示，这些仍由评价模块 SP21 按原任务验收。
- 联系电话校验只接受 11 位 ASCII 数字；不补前缀规则、不去空格、不验证号码控制权或联系同意。
- 这不是业务级完整校验：逻辑指针形状只能表达每位用户至多一个默认地址；地址存在/归属、并发设置及删除原子性、物理唯一性仍由实际业务模块在服务端落实和验收。村/社区没有来源支持的最大长度或允许值目录；操作枚举、载荷结构/金额规则、何种操作要求期望版本、版本范围及对象当前版本，仍由实际业务模块在服务端校验。
- 本增量新增 F01–F22 逻辑对象归属、角色视图和快照映射；不定义物理集合、API、SDK 调用或安全规则。
- SP08 的产品验收仍未通过。类型定义、单元测试及 SP01 临时探针都不能证明业务权限、事务隔离、幂等唯一性、物理索引或真实金额/状态规则。
- 本增量不创建业务端点、集合名、物理字段名或索引方案，不改 QuickStart。

## 复用调查

1. **项目内：**复用 `packages/shared/src/contracts/result.ts` 已有的五态结果/错误类型、`contracts/index.ts` 导出路径、严格 TypeScript 工作区和现有 `node:test` 模式；新函数只补未知输入的运行时收窄，不另造结果模型。
2. **平台官方：**CloudBase Node SDK 文档确认服务端 SDK 的初始化与数据库访问位置；CRUD 文档区分小程序、浏览器与 Node SDK。它们没有给出本项目业务 API、认证适配或具体模块数据模式。
   - [CloudBase Node.js 资源访问](https://docs.cloudbase.net/cloud-function/resource-integration/cloudbase)
   - [CloudBase 数据库 CRUD](https://docs.cloudbase.net/en/database/doc-crud)
   - [CloudBase 索引管理](https://docs.cloudbase.net/en/database/data-index)
3. **第三方：**本次不加第三方运行依赖。共享文本使用 ECMAScript `String.trim()` 与 `Array.from()` 完成去边缘空白和 Unicode 码点计数；不引入额外分词/国际化库。有限联合类型收窄无需额外 schema 依赖，Node 内置 `node:test` 已足够验证。
4. **临时探针：**`miniprogram/cloudfunctions/sp01EnvProbe` 与 `docs/sp01-cloud-probe-runbook-20261028.md` 仅提供当前环境 SDK 调用形状和一项已完成事务探针证据。它们不是正式服务，不复用为产品函数，也不据此宣称所有 CloudBase 约束已证实。
5. **默认地址：**复用既有 `packages/shared/src/contracts/private-address-book.ts` 与 `contracts/index.ts` 导出路径，不引入新运行依赖。逻辑指针让“最多一个”直接体现在每位用户仅有一个可空选择值；相较于地址对象逐条存储 `isDefault`，它不需要在共享逻辑中自行协调多条记录。是否采用对应物理结构、如何校验所有权和以何种事务/索引保证并发，留给 SP08 的具体数据访问路径和业务事务验收，不从本地类型推断。
6. **F09 草稿载荷：**复用同一模块已有的电话与文本验证函数，并沿用 `contracts/index.ts` 的既有导出链；项目内没有另一套地址簿载荷解析器。该功能是共享纯数据形状校验，没有平台 SDK 能替代业务字段白名单；不引入 Zod 等第三方 schema 运行依赖，因为单个固定小对象的显式解析足够且更容易逐字段审计。专项 `node:test` 验证正向规范化、必填/类型/字段白名单边界。
7. **F09 任务快照：**复用同一地址簿模块的 `PrivateAddressBookEntryDraft` 与共享导出链，显式投影已校验的五个字段为新对象；无 DOM、微信 API 或持久化行为。平台 SDK 不提供适用于共享层的纯值转换，成熟克隆库对五个字符串字段增加依赖却不增加所需保障，因此不引入第三方库。专项测试验证字段白名单和源对象后续修改不会改变快照。
8. **F02 公开文本投影：**复用 PRD F02 与 [SP08 对象归属映射](sp08-object-ownership-map-20261105.md)给出的逻辑字段白名单；项目中没有既有 F02 投影函数。CloudBase 官方 `field()` 可在数据库查询中指定返回字段，但它作用于具体 SDK 查询；当前尚未定义物理集合、字段或 API，因此不能替代 shared 纯投影，也不能单独证明服务端授权与访问控制，见 [CloudBase 数据库 API field 投影](https://docs.cloudbase.net/api-reference/webv3-pg/database) 和 [CloudBase CRUD/SDK 类型](https://docs.cloudbase.net/en/database/doc-crud)。五个固定文本字段显式复制比引入 schema/克隆依赖更小、可审阅、无运行依赖；专项测试覆盖白名单、私密字段丢弃、源对象不变、缺失/继承/空白/类型错误。本阶段不指定物理字段名或读 API。
9. **F02/F03 图片数量：**复用 PRD F02、F03 相同的 0–9 范围；项目已有 F02 校验，故将实现提取至 `public-image-count.ts` 并让旧 F02 名称委托到共享函数。平台 SDK 不定义 shared 字段范围，第三方依赖无必要，使用 `Number.isInteger` 与边界比较完成纯值校验，不引入依赖。专项测试覆盖 PRD 来源、0、1、9、非整数及越界输入。图片格式、大小、权限和真实上传由后续具体模块验证；F04 附件不在本次共享范围。
10. **F03 价格字段：**复用项目已有 `packages/shared/src/contracts/money.ts#parseCnyFen`，不再实现一套金额解析、不引入运行依赖。CloudBase SDK 和外部库不能替代此共享字段合同。薄层解析器只识别“面议”或要求解析后的整数分大于零；测试覆盖 PRD 来源、最小正值、最大值、两位精度、零、畸形与非字符串输入。该校验不证明交易双方确认金额、服务端收款/退款或订单金额一致性。
11. **F03 文本字段：**复用 `packages/shared/src/contracts/private-address-book.ts#validatePrivateAddressBookText` 中已验证的 `String.trim()` 与 `Array.from()` 码点计数模式；该模块不覆盖 F03 字段，故新增独立纯 validator 和 `contracts/index.ts` 导出。PRD F03 给出标题/说明/地标范围，用户确认沿用 Unicode 码点计数。原生 ECMAScript 足够，不新增依赖；专项测试覆盖补充平面 emoji、三字段上下界、空白裁剪、缺省可选地标、错误类型及纯函数边界。
12. **F02 文本字段：**复用 F03/F09 已验证的 `String.trim()` 与 `Array.from()` 码点计数方式；PRD F02 给出标题/说明/地标范围，用户确认与 F03 统一采用 Unicode 码点。项目现有 F02 投影器不做长度校验，因此新增独立 shared validator；平台 API 与第三方库没有替代这项纯文本规则的必要，使用 ECMAScript 原生实现，不增加依赖。专项 `node:test` 覆盖各字段上下界、补充平面 emoji、组合变音字符的码点计数、空白裁剪、可选地标及错误输入。
13. **F03 分类、村/社区必填文本：**复用项目既有普通文本校验模式 `String.trim()`；没有平台 SDK 或第三方库能替代这项共享字段形状规则，使用 ECMAScript 原生实现，无新增依赖。PRD 只要求这两个字段必填，没有给出允许类别、社区目录或最大长度，所以 validator 只校验字符串与裁剪后非空，不推断这些业务目录或长度。专项 `node:test` 覆盖规范化、空白/非字符串/未知字段拒绝，以及较长字符串仍不受未定义上限限制。
14. **F04 附件数量：**复用 F02/F03 图片计数实现中的整数校验和范围检查，抽取 `integer-count-range.ts` 供图片与附件各自的语义包装复用；项目没有另一套通用整数范围 helper。CloudBase/微信 SDK 不定义 shared 字段范围，第三方库对 `Number.isInteger` 和两个数值边界没有增益。专项 `node:test` 核对 PRD F04 的 0–9 原文以及 0/1/9、非整数和越界值。附件媒体类型、公开范围及上传/读取权限继续保持未决，不从数量规则推断。
15. **F04 跑腿服务费：**复用项目已有 `packages/shared/src/contracts/money.ts#parseCnyFen`，不复制金额格式、精度及上限逻辑，也不新增第三方运行依赖。PRD 全局金额规则明确最多两位小数、上限 99,999.99 元，F04/V03 明确要求发布者填写正数服务费；薄层解析器因此拒绝零，保留既有非字符串/格式/精度/范围错误分类，不裁剪未说明的空白。专项 `node:test` 核对 PRD 原文、0.01、最大值、零及非法输入。它不定义交易/申请 API、金额版本检查、付款结算或服务端执行。
16. **F05 跑腿申请垫付条款：**复用 `errand-service-fee.ts#parseErrandServiceFee` 的严格十进制转分、正数与金额上限规则，不新增金额解析或第三方依赖。PRD 明确申请者说明是否垫付，愿意垫付时提供正数上限；共享解析器只接受固定白名单字段、校验布尔意愿，并在愿意时要求金额，在不愿意时把上限归一为 `null`。专项 `node:test` 核对 F05 PRD 行、真假分支、缺字段、额外字段、继承字段和金额边界；不创建申请 API、状态/时间版本或服务端权限。
17. **F06 订单异议字段：**复用 `integer-count-range.ts#validateIntegerCountInRange` 验证 F06 图片数0–9，并复用 F02/F03 已确认的 `String.trim()` 与 `Array.from()` Unicode码点计数口径。项目没有覆盖 F06 字段名和限值的 validator；微信/CloudBase SDK 不负责 shared 文本长度规则，第三方库对这三项固定范围也无增益。新增独立纯函数和导出，不引入运行依赖；专项 `node:test` 覆盖 PRD 行、各字段空值/上下界、emoji、类型与图片数量边界。它不处理订单状态、权限、图片内容或上传。
18. **F07 接单资料文本字段：**复用 F02/F03/F09 已验证的 `String.trim()` 与 `Array.from()` 码点计数模式；F07 的展示名称和服务介绍范围来自 PRD，用户确认沿用 Unicode 码点口径。现有 shared 中没有覆盖这两个字段的校验器，因此新增独立纯校验并从 `contracts/index.ts` 导出。ECMAScript 原生实现和 `node:test` 已满足固定文本边界验证，不引入 SDK 或第三方依赖；专项测试覆盖上下界、补充平面字符、组合字符计数、去空白及无效类型。F07 业务页面和其它资料字段仍归 SP14。
19. **F01/F07 营业执照图片数量：**PRD 明确 F01 执照选填、最多 1 张，F07 执照选填 1 张；复用 `integer-count-range.ts#validateIntegerCountInRange`，新增独立语义包装并由 `contracts/index.ts` 导出。专项 `node:test` 核对两条 PRD 来源、0/1、负数/超限、非整数和无效类型。不引入 SDK 或第三方依赖；此函数不判定清晰度、文件格式/大小、执照真实性、所有权、上传或读取权限。F01 身份/资格及证照核验归 SP09，F07 接单资料流程归 SP14。
20. **F01 昵称与可选微信号文本：**复用 `provider-profile-text.ts` / `private-address-book.ts` 已有的 `String.trim()` 与 `Array.from()` 码点计数模式，并沿用 `contracts/index.ts` 导出；项目此前没有 F01 昵称/微信号校验器。PRD 第13.1节 F01 给出昵称必填1–20、微信号选填1–50，字符计数采用用户已确认的 Unicode 码点口径。原生 ECMAScript 与 `node:test` 足够，无需微信/CloudBase API 或第三方依赖；专项用例覆盖边界、emoji、空白、可选空值、错误类型、未知字段及纯 shared 限制。此实现不验证微信号格式或身份/资格，F01 页面与身份/资格核验仍归 SP09。
21. **F14 评价分值：**复用 `packages/shared/src/contracts/integer-count-range.ts#validateIntegerCountInRange` 与 `contracts/index.ts` 的共享导出模式；PRD 第13.1节规定态度、效率、沟通各为整数1–5，对象归属映射将评价归 SP21。项目内没有 F14 分项校验器，平台 SDK 与第三方库不能替代这一纯整数范围规则；只增加字段名白名单和 1–5 边界，不引入依赖。专项 `node:test` 覆盖三个分项的 1/5、0/6、非整数/非数值及未知字段。该函数不创建评分记录、不设初始分、不实施资格或权限判断。

## 本次交付

| 合同 | 交付内容 | 明确边界 |
|---|---|---|
| 命令信封 | 既有类型加 `parseCommandEnvelope(unknown)` 通用结构校验；必须字段须为自有字段，协议版本固定为 1，ID/操作/键为非空白字符串，载荷字段存在，期望版本（若提供）为有限数值；只接收白名单字段 | 不定义操作枚举、最大长度、操作级 payload/金额/授权/版本策略；可信身份、服务器时间和当前对象状态不能从客户端信封接受 |
| 命令结果 | `parseCommandResult(unknown)` 按既有五态结果联合类型验证字段、结果状态和错误类别，并只复制合同字段；错误内外 requestId 必须一致 | 仅做响应结构/追踪一致性检查；不证明服务端操作实际成功，不实现有权查询、重试、支付/事务恢复或业务错误码 |
| 可信上下文 | `TrustedCommandContext` 加 `parseTrustedCommandContext(unknown)`；检查 actor ID、服务端接收时刻和请求 ID 的字段类型、自有性、非空及白名单，并只复制这三个字段 | 解析器只能接收已由服务端组合层提供的值；不做身份认证、身份/经营归属核验、时钟来源/准确性验证，也不能被当作鉴权门禁 |
| 命令结果状态模型 | 成功、明确拒绝、明确失败、处理中、未知五态；安全错误类别与请求 ID | 没有定义业务错误码、重试策略或真实接口行为；未知结果的有权查询由实际模块实现 |
| 幂等重复请求决策 | 调用方已匹配可信幂等范围且完成操作载荷比较后，同载荷原样重放原结果；异载荷拒绝 | 不执行范围查找、载荷规范化/比较、持久化、并发占位、事务或同请求查询；不证明数据库唯一性/原子性 |
| CNY 分 | `unknown` 输入只接受十进制数字字符串（最多两位小数，允许并规范化前导零）；转为整数分；范围沿用 PRD 99,999.99 元上限；格式化保留两位小数 | 通用解析接受零；各业务操作的正数/零规则由对应模块按 PRD 单独执行 |
| F09 地址簿电话字段 | `validatePrivateAddressBookPhone(unknown)` 只接受长度为 11 的 ASCII 数字字符串并原样返回 | 只验证字段形状；不验证号码真实、归属或控制权，不代表已获联系同意；不负责联系人/地址/备注长度、默认唯一、授权或物理存储 |
| F09 地址簿文本字段 | `validatePrivateAddressBookText(field, unknown)` 去首尾空白并按 Unicode 码点计数；联系人 1–20、详细地址 1–200、备注 0–100（可省略）；社区必填但无来源支持的长度上限 | 社区值未做服务范围白名单；地址授权、对象级校验和物理存储未实现；码点口径不等于字素簇口径 |
| F09 地址簿草稿载荷 | `parsePrivateAddressBookEntryDraft(unknown)` 只接受联系人、电话、社区、详细地址和可选备注；复用字段校验并返回规范化字段，拒绝缺失必填字段与额外字段 | 只收窄居民提供的草稿形状；不接受客户端声明的 owner/ID/default，不负责服务端身份、归属、默认唯一、授权、社区白名单或物理写入 |
| F09 已选地址任务快照 | `createPrivateAddressBookTaskSnapshot(validatedDraft)` 显式复制上述五个已验证字段为新对象，不带地址簿标识、owner 或默认状态 | 只保证本地内存值分离；不证明任务持久化、读取权限、服务端所有权校验或与任务创建原子提交 |
| F09 默认地址逻辑指针 | `parsePrivateAddressBookDefaultPointer(unknown)` 只接受 `{ defaultAddressId: null | 非空地址ID }`；`clearPrivateAddressBookDefaultOnDelete(pointer, deletedAddressId)` 删除当前默认时清空，其它删除不变；不会自动提升 | 逻辑表示最多一个默认值，不定义物理字段/集合；不验证地址是否存在及归属，不实现设置默认/删除的服务端事务、并发控制或物理唯一性 |
| F02 维修/其它需求公开文本投影 | `parseRepairOtherPublicTextProjection(unknown)` 规范化标题、说明、主业务、村/社区及可选地标，并只返回五个允许公开的逻辑文本字段 | 仅是本地共享投影边界；长度校验由独立字段校验器执行；不定义物理字段/API，也不提供服务端访问控制 |
| F02 维修/其它需求公开文本长度 | `validateRepairOtherPublicText(field, unknown)` 对标题 1–30、说明 1–1000、地标 0–50 去边缘空白后按 Unicode 码点计数；地标可缺省 | 不校验主业务/村社区、其它业务规则或服务端权限；Unicode 码点不等于字素簇；不定义物理字段或 API |
| F02/F03 公开图片数量 | `validatePublicImageCount(unknown)` 仅接受整数 0–9；`validateRepairOtherPublicImageCount` 保留为旧名兼容委托 | 不验证图片格式、单张大小、内容、所有权、上传状态或真实存储 |
| F04 跑腿需求附件数量 | `validateErrandAttachmentCount(unknown)` 仅接受 PRD 范围内整数 0–9，共用 `validateIntegerCountInRange` 边界逻辑 | 不推断附件媒体类型、公开范围、上传/读取权限或真实存储；对象映射仍将附件可见范围列为未决 |
| F04 跑腿需求正数服务费 | `parseErrandServiceFee(unknown)` 复用 `parseCnyFen` 将正十进制元字符串精确转为整数分；拒绝零并遵守最多两位小数、99,999.99 元上限 | 仅校验发布者费用字段；不定义申请者确认/修改流程、金额版本快照、付款/结算、物理字段、API 或服务端权限 |
| F05 跑腿申请垫付条款 | `parseErrandAdvanceTerms(unknown)` 校验 `willingToAdvance` 布尔值；愿垫付时要求正数上限并复用 `parseErrandServiceFee` 精确转分；不愿意时返回 `advanceLimitFen: null` | 仅规范化字段形状；不实现申请生命周期、当前时间版本接受、服务端身份/资格校验、资金代付或支付 |
| F06 订单取消/交付异议文本与图片数 | `validateCancellationOrDeliveryDisputeText` 按已确认的 Unicode 码点口径校验三类理由：1–500、1–300、0–300；`validateCancellationOrDeliveryDisputeImageCount` 校验整数0–9 | 仅验证本地字段；不决定异议是否成立，不实现订单状态迁移、角色授权、图片类型/大小/存储权限或上传 |
| F03 闲置发布价格 | `parseIdleListingPrice(unknown)` 接受字面“面议”或 PRD 范围内的正十进制字符串，并将固定价格表示为整数分 | 只校验发布字段；不定义谈妥交易金额、付款/退款规则、物理字段、API 或服务端权限；不处理标题/说明长度 |
| F03 闲置发布文本 | `validateIdleListingText(field, unknown)` 对标题 1–30、说明 1–1000、地标 0–50 去边缘空白后按 Unicode 码点计数；地标可缺省 | 不校验其余必填字段、类别/地点或发布资格；不定义物理字段、API、服务端权限或交易金额 |
| F03 分类、村/社区必填文本形状 | `validateIdleListingRequiredText(field, unknown)` 仅接受分类或村/社区字符串，去首尾空白并拒绝空值；不自行规定长度 | 不校验类别目录、实际服务范围或发布资格；PRD未给这两个字段的最大长度；不定义物理字段、API或服务端权限 |
| F01/F07 可选营业执照图片数量 | `validateProviderLicenseImageCount(unknown)` 复用整数范围 helper，只接受 0–1 | 不验证清晰度、格式、大小、证照真实性/所有权、上传状态或读取权限；F01 身份/资格归 SP09，F07 接单资料归 SP14 |
| F01 昵称与可选微信号文本 | `validateAccountProfileText(field, unknown)` 去首尾空白后按 Unicode 码点校验昵称 1–20、微信号 1–50；缺省/空白微信号规范为空值 | 不校验微信号格式、手机号控制权、登录身份、实名/资格、执照真实性或资料页面；相关 F01 身份/资格流程归 SP09 |
| F14 评价分值字段 | `validateRatingScore(field, unknown)` 仅接受 attitude、efficiency、communication 三个分项及整数 1–5 | 不设置初始分；不验证经历/评分资格、自然人身份、作者/对象归属、唯一有效记录、修改窗口、统计、审核或公开；评价业务归 SP21 |

## 新增逻辑对象映射

- 交付：[SP08 对象归属与公开/私密快照映射](sp08-object-ownership-map-20261105.md)及 JSON 配套记录。
- 来源：PRD F01–F22、PRD 第3/13节，以及后端架构合同第3节的 Module 唯一事实所有者表。
- 内容：为全部 22 组字段记录逻辑 Module、公开/条件/私密视图和快照规则；跨事实对象（F21）按事实拆分所有者。
- F22 归属已于2026-11-06由用户确认方案一：新增 BM17「商家内容」作为主帖内容生命周期唯一逻辑所有者；BM11 保留主体档案、入驻审核、实际开通及续费权益，并向 BM17 提供只读前置事实。此决定已从未决项移除；F22物理模型、具体Interface、服务端权限、并发及恢复仍归 SP24，未提前实现或验收。
- 保留的未决边界：F04 附件可见性；F11 具体页面读者；E03 保存/删除期限；物理模型及 TX01–TX12 真实读写/并发/恢复证据。
- 适用影响：未决边界只限制相应功能的物理设计/启用；本映射不等于这些功能通过验收，也不阻断已有依据可完成的其它 SP08 数据合同工作。

幂等决策实现位于 `packages/shared/src/contracts/idempotency.ts` 并从共享入口导出。它只接收调用层已得出的载荷比较结果；同载荷时保留原 `CommandResult`（包括处理中/未知），不会自动发起新副作用。`parseCommandResult` 只检查输入形状、五态状态、错误类别和请求 ID 一致性，再构造仅含合同字段的对象；成功形状仍需业务/API owner 的服务端事实证据，处理中/未知仍需实际接口按原请求有权查询。新增的 `parseTrustedCommandContext` 也只是结构收窄：只有已由服务端认证与时钟适配器提供的值才能进入可信上下文使用路径；本函数本身不能证明该来源可靠。共享层无平台 API、DOM、云 SDK 或新运行依赖；自有代码保持 `strict` 且不使用 `any`。

本轮 F09 地址簿草稿解析与快照转换实现位于 `packages/shared/src/contracts/private-address-book.ts`，来源为 [PRD F09](prd.md) 与第 13.1 节普通文本规则，以及已确认的 Unicode 码点口径。解析器复用字段级验证，要求联系人、电话、社区和详细地址为自有字段，备注可省略；拒绝未声明字段并只返回规范化后的地址簿内容。`createPrivateAddressBookTaskSnapshot` 只从已校验草稿中投影五个字段到新对象，使后续编辑源对象不改变该内存副本；这不是存储快照或权限证明。草稿不接受 owner、记录 ID 或默认标记。联系电话只接受 11 位 ASCII `0`–`9`，不增加号码段判断。文本先去首尾空白，联系人、详细地址、备注按码点口径检查 1–20/1–200/0–100；组合表情按码点数量计算。社区只要求非空，不擅自增设最大长度或地点白名单。默认值通过一个可空指针表达；删除当前默认地址后清空，不提升其它地址。以上纯函数不验证号码控制权/联系同意、社区服务范围、身份/地址归属、服务端授权、并发唯一性、与任务创建的事务原子性或物理存储。

## 依据与适配

- 原计划 SP08：落实有来源的数据、接口、索引、版本、幂等和错误合同；先验证实际数据库一致性能力；受控验证并发、服务端时钟、金额到分及同请求查询。原卡特别禁止从 HTML 事件名编造 API。
- 后端合同 BA01–BA13、BA15、BA16：本增量映射的是命令数据边界、可信事实分离、错误结果分层和金额整数分表示。它没有完成任何物理实现/能力实证项。
- 后端架构合同第4节第3–5项：用于界定可信actor/归属、操作与操作键范围，同键同载荷重放、同键异载荷拒绝及未知结果不自动重发。新函数只编码纯复用决策；没有选定载荷规范化算法、物理幂等记录或查询 API。
- PRD 的金额上限：99,999.99 元。本代码将其转成 9,999,999 分；此换算由测试覆盖。
- CloudBase 索引文档说明数据库支持索引管理，但未据此选择业务索引或唯一约束；CloudBase 官方 CRUD/Node 文档也不定义本产品端点。

## 验证记录

- F01/F07 执照图片数量专项用例核对 PRD 来源、整数 0–1 边界、非整数与无效类型；不覆盖证照真实性、图像质量、上传或读取权限。
- F01 昵称/微信号专项用例核对 PRD 原文、Unicode 码点上下界、补充平面 emoji、去首尾空白、选填空值、错误类型/字段及纯共享层边界；不覆盖账号/手机号/实名或资格核验。
- 新测试：`tests/sp08-data-request-contract.test.cjs`。命令结果解析覆盖五态成功/处理中/未知/拒绝/失败、状态字段边界、错误类别、额外/继承字段与请求 ID 对齐；可信上下文解析覆盖有效形状、缺字段、继承字段、额外角色、空白身份/请求标识和非有限时间。F09 电话、文本、草稿载荷、默认地址和已选地址快照覆盖合法/非法值、边界、缺失/额外字段、默认删除转换、快照字段白名单及源对象修改隔离。F02 投影覆盖正常规范化、可选地标、私密/非公开字段丢弃、输入不变及必填字段缺失/继承/空白/类型错误；F02 文本校验覆盖三字段 PRD 上下界、Unicode 码点与 emoji/组合字符、去空白、可选地标和无效输入；图片数量覆盖 F02/F03 相同 0–9 边界；F04 附件计数单独核对 PRD 来源与 0–9、非整数和越界拒绝；F04 服务费覆盖 PRD 正数要求、精确转分、最小正值、金额上限、零、格式/精度/范围及非字符串拒绝；F05 垫付条款覆盖 PRD 来源、愿意/不愿意分支、缺失/额外/继承字段、金额正数、精度和上限；F06 异议文本覆盖 PRD 三类字段的必填/可选、Unicode码点与 emoji、边界、类型和未知字段，图片数覆盖0–9整数边界。F07 用例核对 PRD 文本范围、Unicode 码点口径、去首尾空白、emoji 上下界、组合字符计数、空白输入、错误类型和未知字段；不覆盖 SP14 的其它接单资料行为。F03 价格与文本字段用例分别核对 PRD 范围、Unicode 码点边界、去首尾空白、可选地标及价格合法/非法值；分类和村/社区用例核对必填文本形状、不推断最大长度及无平台依赖。附件媒体类型、可见范围、上传和读取权限不在计数校验范围；费用/垫付字段校验也不证明服务端金额强制执行或实际资金流。
- `npm run check:shared`：通过。
- `npm run check:boundaries`：通过。
- `node --test tests/executable-development-plan.test.cjs`：46/46 通过。
- `node --test tests/sp08-data-request-contract.test.cjs`：73/73 通过（含 F15 评价文字缺省/空白、Unicode 码点边界及 shared 纯度检查）。
- `node --test tests/*.test.cjs`：1726/1726 通过，无跳过。
- `npm run build:weapp`：Webpack 编译成功；输出显示自有声明数量为 0，声明编译器未执行；存在 `fs.Stats` 弃用警告。
- `npm run build:web`：构建成功；Vite 配置加载器提示格式警告，无构建错误。
- 以上验证限于本地类型、金额与文本边界、工作区边界和构建回归；它们不等于 SP08 产品验收或后端物理能力验收通过。

## F12 举报与申诉字段校验增量（2026-11-06）

- 范围依据：`docs/prd.md` 第 13.1 节 F12；`docs/sp08-object-ownership-map-20261105.md` 将后台处置及案件流程归 SP12。
- 共享实现：`packages/shared/src/contracts/report-appeal-fields.ts`，并从 `packages/shared/src/contracts/index.ts` 导出。复用 `validateIntegerCountInRange` 和既有 `String.trim()` / `Array.from()` Unicode 码点计数方式；没有可替代该纯字段规则的微信/CloudBase SDK 或适用第三方库，不增加依赖。
- 校验项：六个 PRD 举报原因；“其他”要求补充说明；举报补充说明 0–1000、申诉说明和运营动作理由各 1–1000；举报图片数量 0–9。文本去首尾空白后按 Unicode 码点计数。
- 专项用例覆盖原因白名单、其他说明必填、上下界/空白/类型、图片整数范围以及 shared 平台隔离。此增量不定义 wire code、物理字段或 API，不验证案件读取权限、举报者隐私、操作者身份/审计、通知、状态迁移、事务或服务端权限。
- F12 的案件可见性和后台处置流程仍由 SP12 按原任务卡与合同验收；本切片不提前判定其通过，也不把这些后续事项转为当前字段校验的阻断。

## F14 评分分值字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 13.1 节 F14 规定态度、效率、沟通三项均为整数 1–5；`docs/sp08-object-ownership-map-20261105.md` 将评价对象归 SP21，并要求无初始评分值、公开内容不含自然人标识。
- 复用：新模块 `packages/shared/src/contracts/rating-score-fields.ts` 复用 `validateIntegerCountInRange`；从既有 `contracts/index.ts` 导出。无新增依赖，不调用平台 SDK、云服务、DOM 或存储。
- 测试：新增用例覆盖三项各自的 1 和 5、越界 0 和 6、非整数/非数值/空值，以及未知分项；纯 shared 边界检查禁止平台 API、网络/存储调用和隐式评分值。
- 适配范围：只验证单个分项字段。没有建立 `rating` 对象、传输字段名、API、数据库结构或默认值，也没有执行资格、身份、经历归属、唯一性、修改时限、统计、内容审核和公开脱敏。
- 后续归属：完整评价生命周期与评价资格由 SP21 按其原任务及质量合同验收；这项本地 validator 不关闭 SP08 的产品/数据库验收，也不提前标记评价模块通过。

## F15 评价图片数量字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 13.1 节 F15 明确评价图片选填 0–3 张；`docs/sp08-object-ownership-map-20261105.md` 将评价图文及审核版本归 SP21，并规定公开只使用当前合格版本。
- 复用：新增 `packages/shared/src/contracts/rating-image-count.ts`，复用 `validateIntegerCountInRange` 并从 `contracts/index.ts` 导出；没有新增依赖，也不调用平台 SDK、云服务、DOM 或存储。计数规则属于共享字段校验，第三方库或平台接口没有额外价值。
- 测试：专项用例核对 PRD 与对象归属来源、0/1/3 合法边界、负数/4 越界、非整数和非数值；共享边界用例确认公开导出及实现不夹带上传、下载或媒体格式规则。
- 适配范围：仅检查数量为整数 0–3；不验证 JPEG/PNG、单张 5MB 限制、图像内容/元数据、所有权、上传与读取权限、审核结果或新旧公开版本切换。
- 后续归属：完整评价图文、审核版本、隐私和公开流程由 SP21 按原任务及质量合同验收；本地字段校验不关闭 SP08 产品/数据库验收，也不提前标记 SP21 通过。

## F15 可选评价文字字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 13.1 节 F15 规定评价文字选填，填写时 1–300 字符；`docs/sp08-object-ownership-map-20261105.md` 将评价对象及完整图文审核流程归 SP21。
- 复用：复用项目内 `String.trim()` 与 `Array.from()` Unicode 码点校验模式，使用 ECMAScript 原生方法，不引入平台 SDK、第三方库或运行依赖。既有文本校验器对应其它字段语义，因此增加 F15 专属 validator 并从 `packages/shared/src/contracts/index.ts` 导出。
- 规则：缺省或去首尾空白后为空的可选评价文字规范为 `''`；非空文字去首尾空白后按已确认的 Unicode 码点口径限制最多 300 个码点。拒绝非字符串输入。
- 测试：新增专项用例覆盖 PRD 来源、SP21 归属、缺省/空白、规范化、1/300/301 码点、补充平面 emoji、错误类型及 shared 平台隔离。
- 后续归属：本增量只校验可选文字字段，不验证图文评价是否至少包含一项、内容安全、身份/资格、审核、读取权限或公开版本。完整评价生命周期仍由 SP21 按原任务卡和质量合同验收；本地字段校验不关闭 SP08 产品/数据库验收，也不提前标记 SP21 通过。

## F16 必填评价回应文字字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 13.1 节 F16 规定回应文字必填 1–300 字符且不配图；`docs/sp08-object-ownership-map-20261105.json` 将回应及唯一公开位置归 SP21。用户确认沿用 F15 的 Unicode 码点计数口径。
- 复用：新增 `packages/shared/src/contracts/rating-response-text.ts`，复用 F15 的 `validateRatingText` 去首尾空白、Unicode 码点计数和 300 上限；本层只把缺省/空白转为 `required`，并通过 `contracts/index.ts` 导出。不新增平台调用、第三方库或运行依赖。
- 规则：接收 `unknown`；非字符串返回 `not-string`；缺省或去首尾空白后为空返回 `required`；有效文字规范化后按 Unicode 码点计数，允许 1–300，超过返回 `too-long`。
- 测试：`tests/sp08-data-request-contract.test.cjs` 核对 PRD 来源、SP21 归属、共享导出、必填/空白、规范化、1/300/301 码点、补充平面 emoji、错误类型及无平台/审核/发布副作用。
- 适配范围：只校验单个回应文字字段；不定义回应资格、对象身份/方向、版本、检测或人工审核、驳回重提、唯一公开位置、权限、存储或发布行为。
- 后续归属：完整评价回应生命周期仍由 SP21 按原任务卡及质量合同验收；此本地 validator 不关闭 SP08 产品/数据库验收，也不提前标记 SP21 通过。

## F17 AI整理文本字段长度校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 12.2 节 AI02 和第 13.1 节 F17：本次输入去首尾空白后为 1–1000；候选标题为 1–30、说明为 1–1000。用户确认三个字段均采用 Unicode 码点计数。`docs/sp08-object-ownership-map-20261105.json` 将 F17 完整能力归 SP31–SP32，输入和候选仅发起用户可见，AG01 前不真实调用模型。
- 复用调查：检查了 F02/F03 `validateRepairOtherPublicText`、`validateIdleListingText`，以及 F07/F15/F16 文本 validator。已有实现均是不同业务字段语义，不能直接代表 F17 的输入和候选字段；复用已验证的 `String.trim()` / `Array.from()` 原生模式。微信/CloudBase SDK 不负责 shared 字段长度规则，第三方库对固定字符串边界没有额外收益；无需新依赖。
- 实现：`packages/shared/src/contracts/ai-organization-text.ts#validateAiOrganizationText`，由 `packages/shared/src/contracts/index.ts` 导出。只接受三个字段名，裁剪边缘空白，按确认口径检查非空和码点上限；不解析候选对象、不构造提示词或合法字段集、不处理表单/请求版本、不调用或重试模型、不持久化、不自动写回或发布。
- 测试：`tests/sp08-data-request-contract.test.cjs` 核对 PRD 与 SP31–SP32 归属、导出、三个字段边界、超限、空白/缺失类型、未知字段、补充平面 emoji、组合字符码点数和 shared 纯度。
- 验证结果：F17 专项测试 77/77、计划守护测试 46/46、全量测试 1730/1730 通过；`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过。构建有既有 `fs.Stats` 弃用和 Vite 配置加载器警告；不构成构建失败。仅为本地静态/构建证据，无云端调用或真实模型测试。
- 后续归属：候选字段合法性/事实校验、私密输入隔离、版本与用户选择/采用关联、模型安全评估、用量/状态及真实供应商调用仍由 SP31–SP32 和 AG01 按原任务与质量合同验收；本增量不证明 AI 功能可用，也不关闭 SP08 或相关后续验收。

## F18 看板日期范围字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 9.3 节、F18 和 DT02 规定看板按 Asia/Shanghai 完整自然日，结束日期不晚于前一日；默认最近 7 个完整自然日仅是展示默认值。`docs/sp08-object-ownership-map-20261105.json` 将完整看板归 SP33。
- 复用调查：shared 中没有既有看板日期范围 validator；CloudBase SDK 不负责共享字段规则。使用 ECMAScript 原生 `YYYY-MM-DD` 字符串比较和明确的闰年/月份日数校验，不引入日期库、SDK 或运行依赖。
- 实现：`packages/shared/src/contracts/dashboard-date-range.ts#validateDashboardDateRange` 经 `contracts/index.ts` 导出。只验证字段白名单、规范日期、真实日历日期、起止顺序，以及结束日期早于调用方传入的 Shanghai 今日。没有限制历史范围，因为 PRD 只把最近 7 日定义为默认显示。
- 测试：`tests/sp08-data-request-contract.test.cjs` 覆盖合法单日/多日/历史范围、闰日、无效格式和日期、今天结束、日期反序、额外字段、无效输入、PRD/所有权映射以及 shared 纯度。
- 验证结果：F18 两项专项测试 2/2；SP08 文件 79/79；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1732/1732（0 失败、0 跳过）。`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过；构建分别有既有 `fs.Stats` 弃用与 Vite 配置加载器警告。`typecheck:own-declarations` 的结果为声明文件数量 0、编译器未执行，不记作声明编译通过。以上均为本地验证，无云端调用或更改。
- 适配范围与未证明项：不推导当前上海日期，也不验证传入 `todayInShanghai` 的来源；不计算默认日期、不做 F18 汇总/权限检查/物理 API 或索引、不保证数据截止时间和版本一致、不处理部分失败时保留旧成功结果。
- 后续归属：完整看板、角色权限、真实统计口径、截止时间/版本一致性、无数据与未知状态、部分失败恢复归 SP33，按其原任务卡和质量合同验收。本字段增量不关闭 SP08 的数据库/业务验收，也不提前标记 SP33 通过。

## F19 北京时间起止字段校验增量（2026-11-06）

- 来源与决定：PRD 第13.1节 F19 定义维修/跑腿/其它需求的开始日期时间与服务到期；对象归属图将服务时间、延期、交易到期和故障保护归 SP18–SP20。用户确认选项1：`YYYY-MM-DDTHH:mm` 表示北京时间 `Asia/Shanghai` 本地民用时间，不带时区后缀。闲置交易使用买家提议时间的确认流程，不属于本次校验器。
- 复用调查：项目内已有 `dashboard-date-range.ts` 私有公历日期校验，但仅处理 `YYYY-MM-DD`，不能直接处理分钟字段；提取公共 helper 会扩大现有 API。沿用已验证的闰年与各月天数规则，使用 ECMAScript 原生正则与固定宽度本地时间字符串比较。CloudBase/微信 SDK 不承担 shared 字段规则；本范围不需要第三方日期库。无新增依赖。
- 实现：`packages/shared/src/contracts/beijing-service-time-range.ts#validateBeijingServiceTimeRange` 并由 `contracts/index.ts` 导出。只校验字段白名单、精确格式、有效公历日期、小时00–23、分钟00–59及开始严格早于到期；相等或反序拒绝。不转为时间戳、不依赖宿主时区或当前时钟。
- 测试：`tests/sp08-data-request-contract.test.cjs` 覆盖有效跨日/闰日、无效格式与日期、非法小时/分钟、缺字段/额外字段/非对象、相同和反序及 shared 纯度。测试先在实现缺失时失败，再在实现后通过。
- 适配范围与未证明项：本次不检查选择时是否为未来、不校验初次连续时长≤720小时、不执行单次延期≤168小时/每交易一个待确认延期/双方版本接受，不实现可信服务端时间、状态迁移、到期/异议优先级、故障保护或物理数据库/API。以上继续由 SP18–SP20 按原任务和质量合同验收；不代表这些卡通过，也不改变 PRD 门槛。
- 验证结果：F19 专项 2/2；SP08 文件测试 81/81；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1734/1734（0 失败、0 跳过）。`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过；构建分别有既有 `fs.Stats` 弃用与 Vite 配置加载器警告。自有声明检查发现声明文件数量为0、编译器未执行，不记作声明编译通过。完整命令和环境记录在配套 JSON 的 `evidence.f19Validation`。该增量不访问云端、不改变云资源。

## F20 分阶段费用标量字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 7.1 节与第 13.1 节 F20；`docs/sp08-object-ownership-map-20261105.json` 将完整费用与凭据生命周期归 SP18–SP20。阶段名称可同名，名称 1–30，单方案条目 1–20，费用条目名称 1–30、必填金额、可选备注 0–300，实际支出凭据数量 0–3。已知免费服务费或已知实际支出可明确为 0；未知金额不能记作 0。
- 复用调查：复用 `money.ts#parseCnyFen` 的精确十进制字符串转整数分及全局上限、`integer-count-range.ts#validateIntegerCountInRange` 的数量范围，以及现有 `String.trim()` / `Array.from()` Unicode 码点文本模式。没有适用的微信/CloudBase SDK 承担 shared 字段边界；第三方 schema/金额库不会减少业务边界，反而增加依赖；无需新依赖。
- 实现：新增 `packages/shared/src/contracts/fee-stage-fields.ts` 并经 `contracts/index.ts` 导出。只验证阶段/条目名称、可选备注、单方案条目数、金额标量及单条实际支出的凭据图片数量；允许阶段名称重复，不生成阶段对象/编号/建立顺序或版本。
- 测试：覆盖 PRD/所有权来源、1/20 条目范围、名称和备注码点边界、显式零/最大金额/缺失/类型/格式/精度/范围，以及凭据数量 0–3。并检查 shared 纯度和公开导出。
- 明确限制：PRD 未规定阶段编号与建立顺序的数值范围及传输形状，因此本增量不猜测、不校验它们。金额解析器无法单独区分“明确零”和“未知”；调用业务必须先确定状态，禁止把未知转换成 0。F20 的项目分类、单项/方案/整次当前有效累计上限、阶段版本及同意生效、旧凭据结束、新凭据双方可见性、图片上传/私有读取/清理、事务与服务端执行仍由 SP18–SP20 按原任务卡和质量合同验证。此字段增量不改变 PRD 或降低任何验收门槛，也不表示 SP18–SP20 或 SP08 产品验收通过。
- 验证结果：F20 专项 2/2；SP08 文件测试 83/83；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1736/1736（0 失败、0 跳过）。`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过。小程序构建有 Node `fs.Stats` 弃用提示，网页构建有 Vite 配置加载器兼容提示；自有声明检查发现声明文件数量为0、编译器未执行，不记作声明编译通过。完整命令和环境记录在配套 JSON 的 `evidence.f20Validation`。该增量不访问云端、不改变云资源。

## F21 佣金与账单理由字段校验增量（2026-11-06）

- 来源：`docs/prd.md` 第 13.1 节 F21 规定佣金基数调整申请原因和账单争议原因必填，均为 1–500 字符；`docs/sp08-object-ownership-map-20261105.json#fieldGroups.F21` 将相关事实分属不同模块，`docs/v1-quality-acceptance-20261027.json#requirements.F21` 将验收任务归 SP17、SP29、SP30。
- 复用调查：项目内 F12 已有相同的去首尾空白、按 `Array.from()` 计数 Unicode 码点逻辑，原来是私有函数；现抽到内部 `trimmed-text-range.ts` helper，F12 与 F21 共用并保持 F12 范围不变。CloudBase/微信 SDK 不负责 shared 字段长度边界，固定规则不需要第三方 schema/字符串库；无新增依赖。
- 实现：新增 `packages/shared/src/contracts/commission-billing-fields.ts`，公开 `validateCommissionBasisReductionReason` 与 `validateBillingDisputeReason`。仅对字符串去首尾空白并验证 1–500 Unicode 码点；非字符串、空白和超长输入分别返回确定失败原因。由 `contracts/index.ts` 导出。shared 层没有平台 API、云调用或存储副作用。
- 测试：F21 专项覆盖 PRD 与任务归属、两种理由各自的空白规范化、1/500/501 码点、补充平面 emoji 计数、空白及非字符串输入、公开导出与纯度；同时回归 F12 已有测试以确认 helper 抽取未改变行为。
- 明确限制：这不是 F21 生命周期实现。佣金费率/上限快照、合格基数、月度唯一记录及调整差额；账单生成、应付/已付分配、抵扣、争议冻结/期限/欠款/追缴；支付退款对账和余额；可信操作者权限、状态/版本、幂等、并发与原子迁移；证据图片上传/私有权限/留存清理，仍由 SP17、SP29、SP30 按原任务卡与质量合同验收。该字段切片不表示 F21 产品验收或 SP08 通过。
- 验证结果：F21 专项 2/2；SP08 文件测试 85/85；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1738/1738（0 失败、0 跳过）。`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过。小程序构建有 Node `fs.Stats` 弃用提示，网页构建有 Vite 配置加载器兼容提示；自有声明文件数量为0，声明编译器未执行，不记作声明编译通过。完整命令、环境和结果在配套 JSON 的 `evidence.f21Validation`。该增量未访问或修改云资源。

## F22 商家主帖标量字段校验增量（2026-11-06）

- 来源与归属：`docs/prd.md` 第13.1节 F22 规定发布内容须有1–9张审核图片、必填标题1–20个可见字符、必填正文1–1,000个可见字符。用户已确认沿用 Unicode 码点计数。对象归属图 `fieldGroups.F22` 将商家内容规则所有者定为 BM17、实现卡定为 SP24；BM11 仍负责商家主体档案与权益。质量合同 F22 也只挂 SP24。
- 复用调查：复用 `trimmed-text-range.ts#validateTrimmedTextRange` 的去首尾空白和 `Array.from()` 码点计数，以及 `integer-count-range.ts#validateIntegerCountInRange` 的整数边界；这些是已有 shared helper。小程序/CloudBase SDK 不定义 shared 层的字段范围，固定字段边界不需要第三方 schema 或媒体库；无新增依赖。
- 实现：`packages/shared/src/contracts/merchant-post-fields.ts` 导出 `validateMerchantPostText` 和 `validateMerchantPostImageCount`，并从 `contracts/index.ts` 公开。文字只接收 `title`/`body`，标题1–20、正文1–1,000；均去首尾空白并按 Unicode 码点计数。图片字段只验证整数1–9，不读取图片或文件内容。
- 测试：`tests/sp08-data-request-contract.test.cjs` 核对 PRD、BM17/SP24 归属、质量合同、公开导出、文字及图片计数下/上界、超限、空白、非字符串、未知字段和 shared 纯度。
- 明确限制：不实现草稿、审核版本、公开替换、风险下架、内容安全/分类、图片媒体类型/大小/真实性、上传/私密读取权限、服务端授权或产品页面集成；均按原始责任由 SP24 及其验收闭环。字段 validator 不代表 F22 产品验收通过，也不关闭 SP08 数据库/业务能力验收；未访问或修改云资源。
- 验证结果：F22 专项 2/2；SP08 文件测试 87/87；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1740/1740（0 失败、0 跳过）。`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过。小程序构建报告 Node `fs.Stats` 弃用提示；网页构建报告 Vite `configLoader: 'native'` 未来默认兼容提示。自有声明检查报告 `declarationCount: 0`、`compilerExecuted: false`，不记作声明编译通过。完整命令与结果在配套 JSON 的 `evidence.f22Validation`。该增量未访问或修改云资源。

## 幂等物理落点候选（2026-11-06）

用户已选择“确定性文档 ID + `add`”并确认版本化 SHA-256 编码。`packages/shared/src/contracts/idempotency.ts` 已实现纯合同：使用固定 JSON 数组序列化 `trustedScope`、allowlist 操作和精确原始 `operationKey`，生成 `idem_v1_<64位小写hex>`；载荷不进入 ID，首尾空格保留，全空白键拒绝。专项本地测试用 Node 内置 crypto 核对已知向量和边界。服务端可信范围构造、Node crypto 适配、CloudBase SDK/ID 接受性、逐操作载荷规范化与等价规则、集合/保留期，以及同 ID 并发唯一胜者、事务原子占位、原结果重放和丢失响应后的同键恢复仍未证明。

选择依据是既有共享层只提供“已比较载荷后的重放/拒绝”纯决策；CloudBase Node SDK 文档有 `add` 使用显式 `_id` 的示例，但 master 文档未钉定 `3.18.7`，官方错误/事务文档也不等于本业务并发或故障恢复证据。详见[幂等物理映射记录](sp08-idempotency-physical-mapping-20261106.md)。本次只改本地代码、测试和文档，未操作云资源或增加依赖。

## 2026-11-06 幂等候选记录增量验证

- 新增候选映射断言 1/1；SP08 文件测试 88/88；计划守护 46/46；全量 `node --test tests/*.test.cjs` 1741/1741，0 失败、0 跳过。
- `npm run check:shared` 与 `npm run check:boundaries` 均通过。验证只覆盖本地合同文档和测试；未运行产品 API、未访问或修改 CloudBase、未部署函数、未写云端数据。
- 该候选的原始增量快照保留在 JSON 的 `evidence.idempotencyPersistenceDecision.validation`。共享层 ID 编码实现后的更新验证单独追加在 `evidence.idempotencyIdEncodingContractValidation`，不覆盖此前快照。

## 2026-11-06 版本化 SHA-256 ID 合同验证

- 已知 SHA-256 向量、重复输入稳定性、保留 operationKey 首尾空格、JSON 数组边界、全空白键拒绝和摘要格式校验均由 SP08 专项测试覆盖；SP08 文件 89/89，SP07 共享层纯度守护 1/1，计划守护 46/46。
- 最终全量 `node --test tests/*.test.cjs` 1742/1742，0 失败、0 跳过；`npm run check:shared` 与 `npm run check:boundaries` 均通过；配套 JSON 均可解析，工作树差异通过 `git diff --check`。
- 验证仅证明本地纯合同、类型和仓库边界。CloudBase SDK 对此 ID 格式的接受性、服务端 SHA-256 适配、并发 `add` 唯一性、事务原子性和未知结果恢复仍未证明；未调用或修改 CloudBase。

## 2026-11-06 Node SHA-256 适配器增量

- 新增 `apps/cloud-functions/src/adapters/sha256-utf8.ts`，使用 Node 内置 `node:crypto` 的 SHA-256 对输入字符串按 UTF-8 计算小写十六进制摘要；没有增加第三方依赖、CloudBase SDK、云函数入口、秘密、环境 ID 或部署脚本。
- 新增专项测试覆盖 ASCII/中文+emoji 已知摘要向量、接入共享 `createIdempotencyDocumentId` 的既定向量、无 CloudBase SDK/环境秘密/平台全局依赖，并验证配套证据仍将目标运行时与云端实证标为未通过。适配器专项 4/4、SP08 合同 89/89、计划守护 46/46、全量 1746/1746；`npm run check:shared`、`npm run check:boundaries`、`npm run check --workspace @xianglin/cloud-functions` 均通过。
- 当时记录的本地 Node 是 24.18.0，未找到 Node 20.19.x 目标执行文件；后续已在 Node 20.19.3 下补做本机适配器复验（见下文）。CloudBase SDK 对 ID 字符/长度的接受、并发 `add` 单一胜者、事务原子性、原结果重放、响应丢失恢复仍未证明；未调用或修改 CloudBase。
- 复用结论：复用项目内共享 ID 合同，通过 Node 原生 `node:crypto` 适配其注入接口；无需第三方 hash 包。官方参考：[Node.js 20.19.2 Crypto API](https://r2.nodejs.org/docs/v20.19.2/api/crypto.html)。

## 未证明及后续归属

下列事项仍按原门槛保留，阻断 SP08 及其依赖功能的对应验收：

- CloudBase 实际安全规则与客户端/服务器身份适配；真实业务读写权限。
- 可信上下文各字段的实际来源、请求 ID 与调用/业务请求的关联、服务器时间可信度；本地形状解析不证明这些适配器正确。
- 业务对象的公开/私密字段拆分、具体数据对象/字段/集合、索引与所有权路径。
- BI01–BI10 全部唯一性、关系和跨对象不变量的物理实现及原子证据。
- TX01–TX12 业务读写集合、提交/回滚、并发与故障注入用例；既有 SP01 探针只覆盖它自己的合成记录。
- 业务状态迁移、可信服务器时钟、服务费/佣金/账单、付款/退款事实、未知结果的同请求查询及恢复。
- 幂等范围的可信构造、每个业务操作的载荷校验/规范化/等价比较、幂等记录唯一约束，以及幂等接受与业务写入同一致性边界的原子证明。
- 确定性文档 ID + `add` 仍仅为已选候选；本地 Node 20.19.3 摘要适配器复验已通过。CloudBase 接受 ID 格式、同 ID 并发 `add` 单一胜者、重复键错误映射、原始结果重放、与业务写入处于同一事务、以及未知结果同键查询恢复仍按[映射记录](sp08-idempotency-physical-mapping-20261106.md)保持未证明。
- 模块级输入策略仍未完整定义：F09 create/update/delete 的本地字段规范化和命令摘要已实现；`expectedVersion` 解析器与纯共享比较器均要求大于等于 1 的安全整数，update/delete 会在摘要哈希前拒绝非法版本，比较器与调用方提供的当前版本投影做精确相等比较，专项测试已覆盖。其它字段长度及计数语义、payload/金额/资格规则仍待各业务 owner 定义；当前版本投影是否来自可信 owner-scoped 读取、持久化版本是否满足规则以及服务端冲突强制仍未证明。F09 的社区允许值目录未定；默认地址的逻辑指针与删除转换已验证，但物理唯一性、地址存在/归属、并发设置及删除/清理事务仍未验证。
- F02 标题/说明/地标的字段级纯校验现已按 PRD 范围及确认的 Unicode 码点规则实现；它不证明服务端强制执行、物理存储或产品表单集成。F03 的标题/说明/地标字段级文本范围及分类/村社区的必填非空形状同样已覆盖；后者不校验目录或最大长度。F04 附件数量 0–9 和正数服务费字段校验已覆盖；附件媒体类型、公开范围和上传/读取权限仍未定，服务费在服务端执行、版本一致性及真实履约金额仍由业务模块与后续验收证明。F03 交易履约时的双方金额一致、付款/退款事实仍由对应业务模块及后续真实验收证明。
- F05 现有共享解析器只验证是否垫付布尔值和愿垫付时的正数上限；不实现“接受发布者当前正数服务费”、当前时间版本绑定、申请幂等/唯一有效申请、修改/撤回、候选可见性或服务端授权。这些由 SP16 及其后续服务端/真机验收负责，不能由本地字段测试代替。
- F06 新增校验只按 PRD 检查三类理由文本的字段范围和异议图片数量，不证明异议受理资格、举证内容、订单当前状态、异议成立判断、授权、状态迁移原子性或真实图片存储；这些归属相应订单/异议业务模块的后续任务验收。
- F07 本增量仅提供展示名称和服务介绍两个共享文本字段的 1–30/1–500 Unicode 码点范围校验。依据对象归属映射及后端模块所有者表，接单资料由 SP14 承担；接单资料页面、类别/社区、资格、图片/执照/联系方式、时段/忙碌、角色视图、服务端权限和真实数据读写均未在本次实现，必须由 SP14 按原验收完成，不能由此记录标记通过。
- F01/F07 执照图片数量校验仅编码选填 0–1 的字段边界，不验证执照真实性、图像质量、上传或读取权限。F01 身份/资格与证照核验由 SP09 承担；F07 资料页面及服务端读写由 SP14 承担，仍须按各自原验收完成。
- F01 昵称/微信号增量仅检查去首尾空白后的 Unicode 码点长度；微信号格式及真实性、登录身份、手机号控制权、实名/资格、执照真实性和产品页面均未验证，按归属留给 SP09，不据此标记 F01 完成。
- 后续增量已核对 CloudBase 官方事务与索引文档，并整理于[SP08数据库能力映射](sp08-database-capability-map-20261105.md)。文档限制与一次 SP01 合成事务实测现已分开记录；它们仍不能替代 TX01–TX12 / BI01–BI10 的业务级能力验证。
- 浏览器后台的 CloudBase 身份/网络适配、授权边界、日志和供应商故障处理。

因此 SP08 当前仍是进行中，后续应逐项完成原计划与后端合同的物理能力映射和受控实证，不能以当前共享类型切片作为结项或进入依赖业务的放行证据。

### SP08 Node 20.19.3 适配器复验

- 在仓库本地 Node 20.19.3 下运行 SHA-256 适配器专项，四项断言全部通过。
- 同一运行时下 159 个测试文件共 1746 项全部通过；SP08 合同测试 89/89、开发计划回归 46/46。shared 与 cloud-functions TypeScript 检查、工作区边界检查、配套 JSON 解析和 `git diff --check` 均通过。
- 本记录只把本机目标版本适配器执行标为已验证；CloudBase SDK/托管运行时、同 ID 并发 `add`、业务事务原子性和未知结果恢复仍未验证。
- 未调用 CloudBase、未写云数据库/存储，未部署函数。

## 2026-11-06 F09 本地操作载荷摘要

- 实现：新增 `packages/shared/src/contracts/private-address-book-command-digest.ts`，复用现有 F09 草稿解析器与规范 JSON 序列化器，分别解析 `create`、`update`、`delete` 命令字段并生成注入式 SHA-256 命令载荷摘要。`create` 拒绝 `expectedVersion`；`update`/`delete` 要求有限数值版本。地址草稿先规范化；地址 ID 保留输入字符串；默认地址开关作为命令意图参与摘要。
- 默认地址逻辑：新增纯转换函数表达保存时设为/取消默认的指针变化，以及删除当前默认时清空指针、不自动提升其它地址；这只是 shared 逻辑，不执行权限、存储或原子写入。
- 复用调查：复用项目已有的 F09 草稿字段解析器、稳定 JSON 序列化器、默认地址类型和调用方注入的 SHA-256 边界；无需新增第三方依赖。CloudBase/微信 SDK 不负责 shared 层的字段规范化。精确字段边界、代码路径和限制见[物理映射记录](sp08-idempotency-physical-mapping-20261106.md)。
- 已覆盖的本地范围：create/update/delete 字段白名单、必填/多余字段、版本形状、草稿归一化、地址 ID、默认开关、命令差异摘要、摘要格式、无效输入不触发哈希，以及默认指针转换。
- 明确未实现：服务器端命令摘要比较、同键原结果重放/不同载荷拒绝接线、用户和地址归属授权、expectedVersion 与当前记录比较、社区允许值目录、物理持久化、并发和事务原子性。这些仍按 SP08 及 F09 业务责任保留，不因本地合同通过而视为端到端幂等或产品验收通过；本增量未调用或修改 CloudBase。
- 本增量的专项、类型、边界、计划守护、全量回归、JSON 配对解析和差异检查结果，记录在配套 JSON 的 `evidence.f09CommandPayloadDigestContractValidation`。
- 验证：F09 定向 2/2、SP08 合并专项 113/113、F09 合同文件 96/96、计划守护 46/46、全量 1766/1766（失败 0、跳过 0）；`npm run check:shared`、`npm run check:boundaries`、`npm run build:weapp`、`npm run build:web` 均通过。实际构建环境为 Windows / Node v24.18.0 / Taro 4.3.2 / Vite 8.3.5。构建有既存 Node `DEP0180 fs.Stats` 弃用提示和 Vite `configLoader` 兼容性提示；Taro 本项目声明计数为 0、`compilerExecuted=false`，因此不能据此声称本项目声明已编译。JSON 配对解析和 `git diff --check` 通过。

## 2026-11-06 F09 本地同键重放/拒绝决策组合

- 新增 `apps/cloud-functions/src/application/private-address-book-idempotency.ts`：复用 F09 create/update/delete 命令解析器、命令载荷摘要、版本化确定性 ID、共享幂等重用决策及原结果解析器。未新增第三方依赖；复用调查、来源和兼容边界详见[物理映射记录](sp08-idempotency-physical-mapping-20261106.md)。
- 本地辅助函数接收调用方提供的可信范围及已经按该范围查询出的语义结果投影；它不认证 actor、不派生 trustedScope、不查云数据库或校验地址归属。新增的纯版本门槛只比较调用方传入的当前版本投影，不能证明投影来自可信 owner-scoped 读取。
- 无旧结果时只生成不含地址草稿或联系方式的幂等 ID/摘要候选；相同摘要时解析结果联合类型外层并重放存储结果，不校验未知 `value` 的业务含义；不同摘要时拒绝；命令、哈希输入或旧结果外层形状无效时返回通用无效结果。
- 专项测试覆盖候选数据隐私、相同载荷重放、同键不同载荷拒绝、命令与旧结果形状错误、范围/操作/键对确定性 ID 的区分。
- 尚未接入生产函数或 CloudBase；不证明身份与归属授权、expectedVersion 当前值检查、确定性 ID 的 CloudBase 接受性、并发唯一性、声明与业务写入的事务原子性或未知结果恢复。产品验收仍未通过，本增量没有云端调用或写入。
- 这项本地实现不会替代 F09 服务端事务验收，也不改变各业务 SP 卡对权限、资金、并发和恢复的原验收要求。专项、类型检查、相关回归、全量测试和差异检查结果记录于配套 JSON 的 `evidence.f09LocalIdempotencyDecisionValidation`。

## 2026-11-06 F09 新命令版本门槛与重放顺序

- 在 `preparePrivateAddressBookIdempotencyDecision` 中接入共享 `compareExpectedVersion`：已有幂等结果先按摘要判定重放或载荷不匹配；只有没有旧结果的新 `update`/`delete` 才比较 `expectedVersion` 与调用方提供的当前版本语义投影。精确匹配产生新声明候选，冲突拒绝，当前版本缺失/非有限/非数值时返回通用无效结果；不做字符串转换。
- 先添加回归用例并观察到新版本缺陷，再完成最小实现。专项覆盖新更新版本匹配/冲突、地址版本已推进时相同请求仍重放、删除的畸形当前版本拒绝。输入投影的来源由可信生产调用方负责，本 helper 不证明来源。
- 仅验证本地纯逻辑，没有持久化读取、CAS/条件写、版本递增、事务或云端调用。生产端仍须在可信 handler 中读取正确归属记录，并将版本比较、幂等声明、业务更新和原结果保存纳入合同要求的原子边界；并发与未知结果恢复证据仍未完成。专项及全量验证数字以配套 JSON 更新为准。

## 2026-11-10 F09 任务地址快照收敛为四字段

- 按已确认的条件性 A2 设计基线，新增 `PrivateAddressBookTaskSnapshot` 并将快照投影收敛为 `contact`、`phone`、`community`、`detailAddress` 四字段；地址簿 `remark`、ID、owner 和默认标记不进入任务快照。
- 专项测试验证精确字段白名单、来源备注仍保留且未被复制、快照与来源对象脱离引用。验证结果：本文件对应 SP08 专项 96/96、全量测试 1779/1779 通过，`npm run check:shared` 与 `npm run check:boundaries` 通过。
- 该增量最初在 Windows / Node v24.18.0 下验证；之后于 2026-11-10 使用 Node v20.19.3 重跑 SP08 契约测试 96/96，shared 类型检查与工作区边界检查通过，详见下方版本边界增量。两个环境均未调用 CloudBase；权限、物理存储、事务原子性及产品验收仍未证明。

## 2026-11-10 F09 expectedVersion 正安全整数边界

- 实现：`compareExpectedVersion` 现在要求 `expectedVersion` 为大于等于 1 的 JavaScript 安全整数，再与调用方提供的 `currentVersion` 投影做精确相等比较。无效 expectedVersion 返回 `invalid-expected-version`；合法版本不匹配仍返回 `conflict`。
- 测试：`tests/sp08-f09-version-precondition.test.cjs` 覆盖 1 和 `Number.MAX_SAFE_INTEGER` 的匹配、当前版本推进后的冲突，以及零、负数、小数、超出安全整数、非数值和 `NaN` 拒绝。旧实现先按预期失败，修复后 F09 定向测试 3/3 通过。
- 验证：SP08 契约测试 96/96；shared TypeScript 检查通过；工作区边界检查通过。Node `v20.19.3`。实现提交为 `776360060fc5d1559c82d62607a791927cd54fd4`。
- 边界：该纯函数比较调用方传入的版本投影，不读取或认证持久化记录，不执行服务端授权、条件写、事务或并发控制；当前版本投影的可信来源及数据库版本状态仍未证明。本次没有调用或修改 CloudBase；SP08 仍为进行中，产品验收未通过。

## 2026-11-10 F09 命令摘要前版本校验

- 实现：F09 命令解析器的 `update`/`delete` 版本读取现在只接受大于等于 1 的 JavaScript 安全整数；`create` 仍禁止携带 `expectedVersion`。非法版本在调用摘要哈希前被拒绝。实现提交为 `b6a2e5011770fd61cec746dc4666bae5c086d87d`。
- 测试：扩展 `tests/sp08-data-request-contract.test.cjs`，覆盖 update/delete 对零、负数、小数和超出安全整数范围的拒绝，以及 `Number.MAX_SAFE_INTEGER` 的接受；原用例同时确认非法命令不会调用哈希函数。新增边界用例在旧实现上失败，修复后定向用例 1 项通过。
- 验证：SP08 契约测试 96/96；shared TypeScript 检查与工作区边界检查通过。环境为 Node `v20.19.3`。完整验证结果记录于配套 JSON 的 `evidence.f09CommandExpectedVersionPreDigestValidation`。
- 边界：这是客户端/共享层命令形状与摘要输入的纯解析，不证明当前版本来自可信持久化读取，也不执行授权、服务端比较、条件写、事务或并发保护；没有调用或修改 CloudBase，SP08 与产品验收状态不变。
