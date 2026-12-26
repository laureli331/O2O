# FR00-73 维修发布私密地址本地候选

## 发布与原键恢复

依据 [PRD 02.03 需求私密快照](prd.md#t-demandprivate)、[AddressDraft](prd.md#dto-addressdraft)、[PrivateInput](prd.md#dto-privateinput) 和 [demand.publish](prd.md#op-demand-publish)，维修发布可选 `privateData.serviceAddress`。沿用 F09 草稿校验和四字段投影。联系人 1–20 字、电话 11 位 ASCII 数字、社区名称、详细地址 1–200 字必填。备注 0–100 字选填，仅校验。号码格式校验不证明号码控制权或联系授权。

可信目录按公开表单的 `communityId` 查询。地址社区须与目录名称一致，并由目录确认该名称在适用服务区域唯一，返回 `communityNameUnique=true`。缺证明、重名或名称不符时拒绝发布。真实目录的唯一性和区域范围仍待核实。

私密快照仅含 `contact`、`phone`、`community`、`detailAddress`。在原事务内按内容版本写入候选 `demandPrivate`，行主键和 `revisionId` 均为该版本 ID。备注、地址簿 ID、所有者和默认标记不进入快照。旧内部入口沿用 `privateDetailAddress`，非维修路径交回原处理器。

公开和内部幂等摘要覆盖规范化后的四字段。同键改变任一字段或移除地址时拒绝。仅变更有效备注时回放原结果，备注超限仍拒绝。公开回执只存摘要和安全结果，原键查回按可信主体复核关联，无须读取私密行。

## 合成验证和预算

通过实际本地候选构建验证直接发布、提交后响应丢失、原键查回、越权拒绝、私密行和公开回执写入失败回滚。逐条检查公开需求、版本、轮次、回执、交易、通知意图、消息和收件箱投影。现有 [demand.detail](prd.md#op-demand-detail) 对应的公开详情适配器只读需求、版本和轮次，私密读取为零。

| 操作 | 合成 SDK 调用次数 |
| --- | ---: |
| 直接发布 | 22 |
| 发布后丢失响应 | 22 |
| 原键查回 | 7 |
| 公开详情适配器 | 5 |

沿用 [FR00-72](fr00-72-public-repair-gateway.md) 的私密行写入与目录读取，合成发布和查回次数相同。快照增加单行数据量。真实目录唯一性查询、网络重试、权限、留存、清理和费用仍须独立核算，合成次数不能作为云端执行额度。

## 待验范围

选人后条款的 `demandRevisionId` 与快照版本一致，仍缺 `tradeTerms.initialSourceId`。当前维修交易无独立履约地址授权，发布方、接单方和访客的履约地址读取均返回空，底层私密读取回调为零。后续须依据 [trade.getContact](prd.md#op-trade-getcontact) 单独验证来源、授权范围和撤权。此次仅完成本地候选，未调整正式集合或索引，未部署或调用云端。OPPO B 挂起，A3-03 保持 HOLD，12/31 检查点不变。
