'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8'));
}

test('F09 physical mapping records the accepted local schema while keeping runtime gates open', () => {
  const mapping = readJson('docs/sp08-f09-address-book-physical-mapping-20261110.json');
  const markdown = fs.readFileSync(
    path.join(root, 'docs', 'sp08-f09-address-book-physical-mapping-20261110.md'),
    'utf8',
  );
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const progress = fs.readFileSync(
    path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.md'),
    'utf8',
  );
  const sharedContract = fs.readFileSync(
    path.join(root, 'packages', 'shared', 'src', 'contracts', 'private-address-book.ts'),
    'utf8',
  );
  const ownership = readJson('docs/sp08-object-ownership-map-20261105.json');
  const ownershipGroup = ownership.fieldGroups.find((group) => group.prdFieldId === 'F09');

  assert.equal(mapping.taskId, 'SP08');
  assert.equal(mapping.featureId, 'F09');
  assert.equal(mapping.productAcceptancePassed, false);
  assert.equal(mapping.cloudMutationsPerformed, false);
  assert.equal(mapping.physicalDesignSelected, true);
  assert.equal(mapping.runtimeVerified, false);
  const topologyCandidate = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-logical-storage-topology-candidate'
  ));
  assert.equal(topologyCandidate.status, 'accepted-as-follow-up-design-baseline');
  assert.equal(topologyCandidate.decisionScope, 'logical record topology only; not a selected physical schema or SDK implementation');
  assert.equal(topologyCandidate.userAcceptedOn, '2026-11-11');
  assert.deepEqual(topologyCandidate.components.map((component) => component.logicalRole), [
    'address-entry',
    'owner-control',
  ]);
  assert.ok(topologyCandidate.components.every((component) => (
    component.physicalCollection === null && component.physicalFieldNames.length === 0
  )));
  assert.equal(topologyCandidate.physicalSchemaSelected, false);
  assert.equal(topologyCandidate.runtimeVerified, false);
  const physicalLayout = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-physical-document-layout'
  ));
  assert.equal(physicalLayout.status, 'accepted-local-design-baseline');
  assert.equal(physicalLayout.userAcceptedOn, '2026-11-13');
  assert.equal(physicalLayout.cloudResourcesCreated, false);
  assert.equal(physicalLayout.runtimeVerified, false);
  assert.equal(physicalLayout.writeFenceId.localGeneratorImplemented, true);
  assert.equal(physicalLayout.writeFenceId.localGenerationFailureStopsBeforeTransaction, true);
  assert.equal(physicalLayout.writeFenceId.runtimeConflictBehaviorVerified, false);
  assert.equal(
    physicalLayout.writeFenceId.localGeneratorTestPath,
    'tests/sp08-f09-physical-command-adapter.test.cjs',
  );
  assert.deepEqual(physicalLayout.collections.map((collection) => collection.name), [
    'f09_address_entries',
    'f09_owner_controls',
    'f09_command_idempotency',
  ]);
  assert.match(physicalLayout.ownerKey, /SP09/);
  const ownerControlIdDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-owner-control-document-id-candidate'
  ));
  assert.equal(ownerControlIdDecision.status, 'accepted-local-candidate-runtime-unverified');
  assert.equal(ownerControlIdDecision.runtimeVerified, false);
  assert.equal(ownerControlIdDecision.cloudMutationsPerformed, false);
  assert.deepEqual(ownerControlIdDecision.testPaths, [
    'tests/sp08-f09-physical-command-adapter.test.cjs',
    'tests/sp08-f09-address-list-order.test.cjs',
  ]);
  const ownerControlCollection = physicalLayout.collections.find((collection) => (
    collection.name === 'f09_owner_controls'
  ));
  assert.match(ownerControlCollection.idRule, /owner_v1_.*SHA-256.*73 ASCII characters/);
  assert.match(ownerControlCollection.idRule, /SP09 still defines accountId/);
  assert.equal(mapping.physicalDesign.ownerControlIdCandidate.prefix, 'owner_v1_');
  assert.equal(mapping.physicalDesign.ownerControlIdCandidate.digest, 'lowercase SHA-256 hex');
  assert.equal(mapping.physicalDesign.ownerControlIdCandidate.expectedAsciiLength, 73);
  assert.equal(mapping.physicalDesign.ownerControlIdCandidate.runtimeVerified, false);
  assert.equal(physicalLayout.writeFenceId.runtimeConflictBehaviorVerified, false);
  const defaultPointerDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-owner-default-pointer'
  ));
  const versionDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-address-version-lifecycle'
  ));
  const retentionDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-e03-retention'
  ));
  const ownerIdentityDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-owner-identity'
  ));
  assert.equal(
    (fs.readFileSync(path.join(root, 'docs', 'sp08-f09-address-book-physical-mapping-20261110.json'), 'utf8')
      .match(/"ownerControlIdCandidate"\s*:/g) ?? []).length,
    1,
  );
  const defaultConcurrencyDecision = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-default-concurrency-conflict'
  ));
  const pointerRevisionCandidate = mapping.userDecisions.find((decision) => (
    decision.id === 'f09-default-pointer-revision-precondition'
  ));
  assert.equal(defaultPointerDecision.status, 'candidate-selected');
  assert.equal(defaultPointerDecision.physicalLocation, 'f09_owner_controls.defaultAddressId');
  assert.equal(defaultPointerDecision.atomicityVerified, false);
  assert.equal(versionDecision.status, 'rule-selected');
  assert.equal(versionDecision.physicalFieldName, 'version');
  assert.equal(versionDecision.atomicityVerified, false);
  assert.equal(retentionDecision.status, 'logical-triggers-confirmed-evidence-open');
  assert.match(retentionDecision.decision, /do not invent day counts or process real address-book\/task-snapshot data/);
  assert.match(retentionDecision.addressBookDeletionRule, /stop reuse.*clean active address-book data/i);
  assert.match(retentionDecision.taskSnapshotRule, /fulfillment or dispute.*delete when those purposes end/i);
  assert.equal(retentionDecision.unresolvedEvidence.exactRetentionPeriod, null);
  assert.equal(retentionDecision.unresolvedEvidence.legalOrContractRetentionBasis, null);
  assert.equal(retentionDecision.unresolvedEvidence.backupAndLogDeletionPropagation, null);
  assert.equal(retentionDecision.realDataProcessingAllowed, false);
  assert.equal(ownerIdentityDecision.status, 'logical-rule-confirmed-key-deferred');
  assert.equal(ownerIdentityDecision.concreteAccountPrimaryKey, null);
  assert.equal(ownerIdentityDecision.platformIdentityMapping, null);
  assert.equal(defaultConcurrencyDecision.status, 'rule-selected');
  assert.equal(defaultConcurrencyDecision.refreshRequired, true);
  assert.match(defaultConcurrencyDecision.concurrencyMechanism, /writeFenceId.*unverified/);
  assert.equal(defaultConcurrencyDecision.atomicityVerified, false);
  assert.equal(pointerRevisionCandidate.status, 'logical-rule-and-shared-contract-confirmed-physical-field-candidate-runtime-unverified');
  assert.deepEqual(pointerRevisionCandidate.preconditionScope, {
    createMakeDefaultTrue: true,
    createMakeDefaultFalse: false,
    allUpdates: true,
    allDeletes: true,
  });
  assert.equal(pointerRevisionCandidate.initialRevision, 0);
  assert.match(pointerRevisionCandidate.incrementRule, /exactly 1 only when.*changes/);
  assert.match(pointerRevisionCandidate.unchangedPointerRule, /Do not increment/);
  assert.match(pointerRevisionCandidate.staleRevisionRule, /Reject.*conflict.*refresh/);
  assert.equal(pointerRevisionCandidate.commandPreconditionName, 'expectedDefaultPointerRevision');
  assert.equal(
    pointerRevisionCandidate.commandPreconditionType,
    'nonnegative JavaScript safe integer from 0 through Number.MAX_SAFE_INTEGER',
  );
  assert.match(pointerRevisionCandidate.revisionExhaustionRule, /reject without writing.*never wrap/i);
  assert.match(pointerRevisionCandidate.sharedContractStatus, /parser-enforced.*digest.*atomicity unproven/i);
  assert.equal(pointerRevisionCandidate.physicalRevisionField, 'f09_owner_controls.defaultPointerRevision');
  assert.equal(pointerRevisionCandidate.atomicityVerified, false);
  assert.deepEqual(mapping.fields.map((field) => field.logicalName), [
    'contact',
    'phone',
    'community',
    'detailAddress',
    'remark',
  ]);
  assert.deepEqual(mapping.fields.map((field) => field.requirement), [
    '必填；去首尾空白后 1–20 个 Unicode 码点',
    '必填；11 位 ASCII 数字',
    '必填；去首尾空白后非空；PRD 未给最大长度或允许值目录',
    '必填；去首尾空白后 1–200 个 Unicode 码点',
    '选填；0–100 个 Unicode 码点；shared draft parser 将缺省备注规范为空字符串',
  ]);
  assert.deepEqual(mapping.fields.map((field) => field.currentSharedContract), [
    "validatePrivateAddressBookText('contact', input)",
    'validatePrivateAddressBookPhone(input)',
    "validatePrivateAddressBookText('community', input)",
    "validatePrivateAddressBookText('detailAddress', input)",
    "validatePrivateAddressBookText('remark', input)",
  ]);
  assert.match(prd, /\| F09 \|[^\r\n]*联系人1—20、联系电话11位数字、村\/社区、详细地址1—200必填；备注0—100选填；默认地址最多1个/);
  assert.match(progress, /按已确认的条件性 A2 设计基线，新增 `PrivateAddressBookTaskSnapshot` 并将快照投影收敛/);
  assert.match(sharedContract, /export function validatePrivateAddressBookText\(/);
  assert.match(sharedContract, /export function validatePrivateAddressBookPhone\(/);
  assert.ok(mapping.fields.every((field) => (
    field.physicalFieldName === field.logicalName && field.physicalType === 'string'
  )));
  assert.equal(mapping.logicalOwner.module, ownershipGroup.ownerModule);
  assert.equal(mapping.logicalOwner.task, ownershipGroup.ownerTask);
  assert.equal(mapping.logicalOwner.physicalOwnerField, 'accountId (local design candidate; trusted source deferred to SP09)');
  assert.equal(mapping.logicalOwner.trustedIdentitySource, null);
  assert.match(mapping.logicalOwner.rule, /服务端解析的已认证账号主体/);
  assert.match(mapping.logicalOwner.rule, /具体账号主键与平台身份映射待 SP09 定义/);
  assert.deepEqual(mapping.taskSnapshot.fields, ['contact', 'phone', 'community', 'detailAddress']);
  assert.equal(mapping.taskSnapshot.addressBookRemarkIncluded, false);
  assert.ok(mapping.logicalOperations.filter((accessPath) => accessPath.id !== 'owner-list-address-entries').every((accessPath) => (
    accessPath.interfaceName === null
    && accessPath.databaseMethod === null
    && accessPath.indexes.length === 0
  )));
  const versionRead = mapping.logicalOperations.find((accessPath) => accessPath.id === 'owner-read-entry-for-command');
  const snapshotRead = mapping.logicalOperations.find((accessPath) => accessPath.id === 'owner-read-entry-for-task-snapshot');
  assert.deepEqual(versionRead.operations, ['update', 'delete']);
  assert.deepEqual(snapshotRead.operations, ['select-for-task-snapshot']);
  assert.equal(mapping.commandSemantics.expectedVersion.initialValue, 1);
  assert.match(mapping.commandSemantics.expectedVersion.incrementRule, /increments.*exactly 1/);
  assert.match(mapping.commandSemantics.expectedVersion.deleteRule, /before deletion/);
  assert.equal(mapping.commandSemantics.expectedVersion.persistedFieldName, 'version');
  assert.match(mapping.commandSemantics.expectedVersion.trustedReadPath, /compare accountId and version/);
  assert.equal(mapping.commandSemantics.makeDefault.persistedRepresentation, 'owner-scoped single pointer candidate');
  assert.equal(mapping.commandSemantics.makeDefault.physicalLocation, 'f09_owner_controls.defaultAddressId');
  assert.equal(mapping.commandSemantics.makeDefault.atomicityVerified, false);
  const defaultOperation = mapping.logicalOperations.find((accessPath) => (
    accessPath.id === 'resolve-default-address'
  ));
  assert.match(defaultOperation.accessRequirement, /冲突者必须刷新后重试/);
  assert.deepEqual(mapping.physicalDesign.collectionNames, [
    'f09_address_entries',
    'f09_owner_controls',
    'f09_command_idempotency',
  ]);
  assert.equal(mapping.physicalDesign.indexes[0].collection, 'f09_address_entries');
  assert.deepEqual(mapping.physicalDesign.indexes[0].fields, [
    { field: 'accountId', direction: 'asc' },
    { field: 'createdAt', direction: 'desc' },
    { field: '_id', direction: 'desc' },
  ]);
  const listOperation = mapping.logicalOperations.find((accessPath) => accessPath.id === 'owner-list-address-entries');
  assert.equal(listOperation.interfaceName, 'SDK-neutral shared list service plus injected physical read port');
  assert.equal(mapping.physicalDesign.localAddressListAdapter.status, 'sdk-neutral-list-orchestration-plus-local-cloudbase-query-and-document-read-adapters-synthetic-tests-only');
  assert.equal(mapping.physicalDesign.localAddressListAdapter.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localAddressListAdapter.runtimeVerified, false);
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.sdkSerializationTestPath,
    'tests/sp08-f09-address-list-sdk-query-serialization.test.cjs',
  );
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.cloudBaseQueryAdapterPath,
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-list-query.ts',
  );
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.cloudBaseQueryAdapterTestPath,
    'tests/sp08-f09-cloudbase-list-query-adapter.test.cjs',
  );
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.cloudBaseQueryIntegrationTestPath,
    'tests/sp08-f09-cloudbase-list-query-integration.test.cjs',
  );
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.cloudBaseDocumentReaderPath,
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-document-reader.ts',
  );
  assert.equal(
    mapping.physicalDesign.localAddressListAdapter.cloudBaseDocumentReaderTestPath,
    'tests/sp08-f09-cloudbase-document-reader.test.cjs',
  );
  assert.equal(mapping.physicalDesign.localAddressListAdapter.cloudBaseQueryMaxLimit, 1000);
  assert.equal(mapping.physicalDesign.localAddressListAdapter.maxPageSizeForLookahead, 999);
  assert.match(mapping.physicalDesign.localAddressListAdapter.sharedPageSizeCapability, /maxPageSize.*before persistent reads/);
  assert.match(mapping.physicalDesign.localAddressListAdapter.limitations.join(' '), /SDK serialization and synthetic tests verify this local call\/response shape.*not CloudBase server behavior/i);
  assert.match(mapping.physicalDesign.localAddressListAdapter.limitations.join(' '), /resolves accountId from the injected trusted owner scope.*accountId-scoped keyset filter.*not CloudBase server behavior/i);
  assert.match(markdown, /sp08-f09-address-list-sdk-query-serialization\.test\.cjs/);
  assert.match(markdown, /不证明 CloudBase 服务端接受该组合/);
  const addressListDecision = mapping.userDecisions.find((decision) => decision.id === 'f09-address-list-order-and-cursor');
  assert.equal(addressListDecision.sdkCursorMethodVerified, false);
  assert.match(addressListDecision.scope, /local CloudBase SDK query adapter and serialization path were added and tested later.*no CloudBase resources or target-server query\/runtime behavior/i);
  assert.match(mapping.physicalDesign.transactionSchedule.join(' '), /one server Node SDK transaction/);
  assert.match(mapping.physicalDesign.idempotencyIntegration, /versioned deterministic ID candidate with add/);
  assert.match(mapping.physicalDesign.idempotencyIntegration, /same transaction candidate as address\/control writes/);
  assert.match(mapping.physicalDesign.idempotencyIntegration, /Duplicate conflict mapping.*remain unverified/);
  assert.match(mapping.commandSemantics.operationKey.logicalRule, /physicalIntegration.*不代表目标运行时已验证/);
  assert.match(mapping.commandSemantics.operationKey.physicalIntegration, /same transaction.*runtime uniqueness and replay remain unverified/i);
  assert.equal(mapping.physicalDesign.localDocumentCodec.status, 'pure-shape-codec-implemented-cloud-and-transaction-unverified');
  assert.equal(mapping.physicalDesign.localDocumentCodec.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localDocumentCodec.runtimeVerified, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.status, 'sdk-neutral-physical-command-adapter-implemented-local-transaction-simulation-only');
  assert.equal(mapping.physicalDesign.localCommandAdapter.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.runtimeVerified, false);
  assert.deepEqual(
    mapping.physicalDesign.localCommandAdapter.writeFenceIdGenerator.localBehaviorVerified,
    [
      'default value is UUID v4',
      'generation failure stops before transaction or storage calls',
      'one command reuses its generated value when the synthetic callback is re-entered',
    ],
  );
  assert.equal(mapping.physicalDesign.localCommandAdapter.writeFenceIdGenerator.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.writeFenceIdGenerator.runtimeConflictBehaviorVerified, false);
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionDocumentReader.adapterPath,
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-document-reader.ts',
  );
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionDocumentReader.testPath,
    'tests/sp08-f09-cloudbase-transaction-document-reader.test.cjs',
  );
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionDocumentReader.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionDocumentReader.runtimeVerified, false);
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionDocumentOperations.adapterPath,
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-operations.ts',
  );
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionDocumentOperations.testPath,
    'tests/sp08-f09-cloudbase-transaction-operations.test.cjs',
  );
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionDocumentOperations.cloudCalls, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionDocumentOperations.runAtomicImplemented, false);
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.commandOperationsIntegrationTestPath,
    'tests/sp08-f09-cloudbase-command-operations-integration.test.cjs',
  );
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionRunnerSourceReview.priorSessionTerminalStateProven, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionRunnerSourceReview.runAtomicImplemented, true);
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionRunner.runtimeVerified, false);
  assert.equal(mapping.physicalDesign.localCommandAdapter.transactionRunner.cloudCalls, false);
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionRunner.adapterPath,
    'apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts',
  );
  assert.equal(
    mapping.physicalDesign.localCommandAdapter.transactionRunner.testPath,
    'tests/sp08-f09-cloudbase-transaction-runner.test.cjs',
  );
  assert.match(mapping.physicalDesign.localCommandAdapter.transactionRunner.strategy, /no automatic retry/i);
  assert.match(mapping.physicalDesign.localCommandAdapter.commandOperationsIntegrationScope, /in-memory transaction facade/);
  assert.match(mapping.physicalDesign.localCommandAdapter.commandOperationsIntegrationScope, /rolls back/);
  assert.match(mapping.physicalDesign.localCommandAdapter.commandOperationsIntegrationScope, /returns unknown without readback or retry/);
  assert.match(mapping.physicalDesign.localCommandAdapter.transactionRunner.commandOutcomeMapping, /query-original-request behavior remains unimplemented/);
  assert.match(mapping.physicalDesign.localCommandAdapter.transactionRunnerSourceReview.conclusion, /does not prove target server session termination or effects/);
  assert.deepEqual(
    mapping.physicalDesign.localCommandAdapter.estimatedPortCallsPerCallbackAttempt,
    [
      { path: 'existing-idempotency-replay-or-payload-mismatch', count: 1 },
      { path: 'create-default-pointer-null', count: 6 },
      { path: 'create-default-pointer-non-null', count: 7 },
      { path: 'update-delete-pointer-null', count: 7 },
      { path: 'update-delete-pointer-non-null-same-target', count: 7 },
      { path: 'update-delete-pointer-non-null-different-target', count: 8 },
      { path: 'invalid-default-pointer-target', count: 5 },
    ],
  );
  assert.match(mapping.physicalDesign.localCommandAdapter.estimateBoundary, /not a CloudBase SDK upper bound/i);
  assert.match(markdown, /目标地址就是该指针目标，复用同一事务中已校验的读取结果/);
  assert.match(markdown, /F09 尚无单独数值预算/);
  assert.match(markdown, /持久版本的本地字段候选为 `f09_address_entries\.version`/);
  assert.doesNotMatch(markdown, /持久版本字段名\/位置、可信版本读取与并发条件写：未选择/);

  const unresolvedIds = mapping.unresolved.map((item) => item.id);
  for (const requiredId of [
    'physical-schema-runtime-verification',
    'owner-identity-and-access-enforcement',
    'query-paths-and-indexes',
    'persisted-version-source-and-transition',
    'default-pointer-uniqueness-and-concurrency',
    'delete-cleanup-and-snapshot-retention',
    'e03-retention-and-erasure',
    'transaction-and-idempotency-integration',
  ]) {
    assert.ok(unresolvedIds.includes(requiredId), `missing unresolved item: ${requiredId}`);
  }
  const scopeClarificationIds = mapping.scopeClarifications.map((item) => item.id);
  assert.ok(scopeClarificationIds.includes('community-allowlist'));
  assert.ok(scopeClarificationIds.includes('phone-control-verification'));
  assert.ok(!unresolvedIds.includes('community-allowlist'));
  assert.ok(!unresolvedIds.includes('phone-control-verification'));
  assert.match(markdown, /当前范围澄清/);
  assert.match(markdown, /这不是 F09 阻塞项/);

  for (const marker of [
    '物理 schema 只作为本地设计基线记录，未创建 CloudBase 集合、字段或索引',
    '已接受的物理文档设计基线（2026-11-13）',
    'f09_address_entries',
    'createdAt',
    '当前默认地址单独置顶',
    'f09_owner_controls',
    'f09_command_idempotency',
    '本地物理候选将确定性文档 ID + `add` 用于新建幂等声明',
    '不证明目标环境唯一性、冲突错误映射、原子性或恢复语义',
    '`writeFenceId`',
    '本地纯文档 codec（无数据库调用）',
    'private-address-book-documents.ts',
    'SDK 中立 F09 物理命令适配器（本地模拟）',
    'Node `crypto.randomUUID()` 默认生成器',
    '合成测试覆盖默认 UUID v4、注入生成失败时不进入事务，以及回调重入时只生成一次并复用',
    'Owner 控制文档 ID 本地候选（2026-11-15）',
    '`F09 + NUL + owner-control + NUL + ${accountId}`',
    '伪名 ID 不是匿名化结果',
    'private-address-book-command-store.ts',
    '已接受的逻辑存储拓扑候选（2026-11-11）',
    '用户接受候选 B 作为后续设计基线',
    '地址簿条目按地址独立存储，并为每个逻辑 Owner 设置一条控制记录',
    'expectedVersion',
    '仅本人管理',
    '四字段任务快照',
    '用户已确认的策略候选',
    '新建地址版本从 `1` 开始',
    '用户已选择 owner 级单指针',
    '具体账号主键与平台身份映射待 SP09 定义',
    '冲突命令失败并刷新重试',
    '逻辑修订号从 `0` 开始',
    '`expectedDefaultPointerRevision`',
    '注销账号后，停止复用并清理活动地址簿数据',
    '仅在履约或争议仍需要时按角色限制访问',
    '具体期限、法定/合同保留依据、备份及日志副本的删除传播仍未确认；不填天数',
    '`create(makeDefault=true)`、全部 `update` 和全部 `delete` 携带读取时的期望修订号',
    '默认指针值实际改变时递增 `1`',
    'E03',
    '未证明',
  ]) {
    assert.ok(markdown.includes(marker), `Markdown missing scope marker: ${marker}`);
  }
  assert.doesNotMatch(markdown, /Owner ID 编码仍未确定/);
  assert.doesNotMatch(markdown, /本记录不把.*确定性文档 ID.*接入地址记录/);
  assert.ok(mapping.sources.some((source) => source.path === 'docs/prd.md'));
  assert.ok(mapping.sources.some((source) => source.path === 'docs/sp08-object-ownership-map-20261105.json'));
  assert.ok(mapping.sources.some((source) => source.path === 'docs/sp08-data-request-contract-progress-20261105.md'));
  assert.ok(mapping.sources.some((source) => source.path === 'packages/shared/src/contracts/private-address-book.ts'));
  assert.equal(mapping.productAcceptancePassed, false);
  assert.equal(mapping.cloudMutationsPerformed, false);
  assert.equal(mapping.runtimeVerified, false);
});
