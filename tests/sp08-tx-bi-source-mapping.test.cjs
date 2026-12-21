const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

test('SP08 TX/BI source map covers the backend contract without claiming physical proof', () => {
  const mapping = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-tx-bi-source-mapping-20261111.json'), 'utf8'));
  const contract = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'backend-architecture-contract-20261103.json'), 'utf8'));
  const markdown = fs.readFileSync(path.join(root, 'docs', 'sp08-tx-bi-source-mapping-20261111.md'), 'utf8');

  assert.equal(mapping.taskId, 'SP08');
  assert.equal(mapping.status, 'contract-indexed-physical-mapping-open');
  assert.equal(mapping.logicalReviewStatus, 'candidate-source-traced-not-physically-mapped');
  assert.equal(mapping.productAcceptancePassed, false);
  assert.equal(mapping.cloudMutationsPerformed, false);
  const couponCandidate = mapping.offlineCandidates.find((entry) => entry.id === 'TX08-BI07-coupon-claim-deterministic-document-id');
  const tx08 = mapping.transactions.find((entry) => entry.id === 'TX08');
  const bi07 = mapping.invariants.find((entry) => entry.id === 'BI07');
  assert.ok(couponCandidate);
  assert.equal(couponCandidate.status, 'user-selected-for-offline-candidate-review');
  assert.equal(tx08.physicalMappingStatus, 'not-mapped');
  assert.equal(tx08.physicalReadWriteSet, null);
  assert.equal(tx08.productResult, 'not-executed');
  assert.equal(bi07.physicalMappingStatus, 'not-mapped');
  assert.equal(bi07.physicalConstraint, null);
  assert.equal(bi07.productResult, 'not-executed');
  assert.ok(couponCandidate.unresolved.some((input) => input.includes('SP09')));
  assert.ok(couponCandidate.unresolved.some((input) => input.includes('SP25')));
  assert.match(couponCandidate.notPhysicalProof, /未验证/);
  assert.match(markdown, /TX08\/BI07 离线候选：账号＋活动确定性领取文档 ID/);
  assert.match(markdown, /仍为 `not-mapped`/);
  assert.deepEqual(mapping.transactions.map((entry) => entry.id), contract.transactions.map((entry) => entry.id));
  assert.deepEqual(mapping.invariants.map((entry) => entry.id), contract.invariants.map((entry) => entry.id));
  assert.ok(mapping.transactions.filter((entry) => entry.id !== 'TX02').every((entry) => (
    entry.physicalMappingStatus === 'not-mapped'
    && entry.physicalReadWriteSet === null
    && entry.productResult === 'not-executed'
  )));
  assert.ok(mapping.invariants.every((entry) => (
    entry.physicalMappingStatus === 'not-mapped'
    && entry.physicalConstraint === null
    && entry.productResult === 'not-executed'
  )));
  for (const entry of [...mapping.transactions, ...mapping.invariants]) {
    const review = entry.logicalReview;
    assert.equal(review.status, 'logical-candidate-source-traced-not-physical', entry.id);
    assert.ok(review.facts.length > 0, `${entry.id} has no confirmed logical fact`);
    assert.ok(review.sourceRefs.length > 0, `${entry.id} has no source references`);
    assert.ok(
      review.responsibleModules.length > 0 || review.responsibleCards.length > 0,
      `${entry.id} has no responsibility boundary`,
    );
    assert.ok(review.responsibleCards.every((card) => /^SP\d{2}/.test(card)), `${entry.id} mixes Module IDs into card owners`);
    assert.ok(review.unresolvedInputs.length > 0, `${entry.id} has no unresolved-input disclosure`);
    assert.ok(review.runtimeGates.length > 0, `${entry.id} has no runtime-gate disclosure`);
    for (const source of review.sourceRefs) {
      assert.ok(fs.existsSync(path.join(root, source.path)), `missing logical source: ${source.path}`);
    }
  }

  const tx01 = mapping.transactions.find((entry) => entry.id === 'TX01');
  const tx02 = mapping.transactions.find((entry) => entry.id === 'TX02');
  const bi01 = mapping.invariants.find((entry) => entry.id === 'BI01');
  const bi10 = mapping.invariants.find((entry) => entry.id === 'BI10');
  const f09Mapping = JSON.parse(fs.readFileSync(
    path.join(root, 'docs', 'sp08-f09-address-book-physical-mapping-20261110.json'),
    'utf8',
  ));
  assert.match(tx01.limitation, /F09-specific.*does not map TX01/);
  assert.match(bi01.limitation, /F09-specific.*does not prove BI01/);
  assert.match(markdown, /F09 本地物理适配候选/);
  assert.match(markdown, /不能视为已启用的业务数据库访问服务/);
  for (const entry of [tx02, bi10]) {
    assert.ok(entry.logicalReview.facts.some((fact) => (
      fact.includes('F04附件发布前仅发布者可见；正式选定后仅发布者和已选服务者可见，未选申请候选不可见')
    )), `${entry.id} must carry the confirmed F04 visibility rule`);
    assert.ok(entry.logicalReview.facts.some((fact) => (
      fact.includes('任务结束且所有关联争议均已结案这一撤权条件提交后，拒绝新下载请求；撤权前已获准的本次传输可完成，已下载副本无法远程撤回')
    )), `${entry.id} must carry the confirmed F04 revocation timing`);
    assert.ok(entry.logicalReview.unresolvedInputs.some((input) => (
      input.includes('F04 服务端授权/撤权')
    )), `${entry.id} must retain unresolved server-side authorization implementation`);
  }
  assert.match(markdown, /任务结束且所有关联争议均已结案这一撤权条件提交后，拒绝新下载请求；撤权前已获准的本次传输可完成，已下载副本无法远程撤回/);
  assert.equal(f09Mapping.physicalDesignSelected, true);
  assert.equal(f09Mapping.runtimeVerified, false);
  assert.ok(mapping.localCodeEvidence.some((evidence) => (
    evidence.path === 'apps/cloud-functions/src/adapters/private-address-book-command-store.ts'
  )));
  assert.match(markdown, /^## 逻辑候选来源审阅/m);
  for (const entry of [...mapping.transactions, ...mapping.invariants]) {
    assert.match(markdown, new RegExp(`\\| ${entry.id} \\|`), `${entry.id} is absent from the readable index`);
  }
  assert.match(markdown, /A3-03 remains HOLD/);

  for (const evidence of mapping.localCodeEvidence) {
    assert.ok(fs.existsSync(path.join(root, evidence.path)), `missing evidence source: ${evidence.path}`);
  }
});

test('FR00-21 maps only confirmed TX02 collections and preserves the official release gates', () => {
  const mapping = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const tx02 = mapping.transactions.find((entry) => entry.id === 'TX02');
  const set = tx02.physicalReadWriteSet;
  const markdown = fs.readFileSync(path.join(root, 'docs', 'sp08-tx-bi-source-mapping-20261111.md'), 'utf8');
  assert.equal(tx02.physicalMappingStatus, 'partially-mapped');
  assert.equal(tx02.productResult, 'not-executed');
  assert.deepEqual(set.scope, ['repair', 'errand']);
  assert.deepEqual(set.records.map((record) => record.id), ['identity-binding', 'account-write-control', 'publisher-qualification', 'demand',
    'application', 'trade-commission', 'authorization', 'notification-intent', 'receipt']);
  assert.equal(set.entrypoint.write, null);
  assert.equal(set.entrypoint.readOnlyRecovery, null);
  assert.deepEqual(set.runtimeAcceptance, { isolatedDatabaseBehavior: 'passed', formalBusinessFlow: 'not-executed',
    a3_03: 'HOLD', fr01Released: false, cloudWriteAuthorized: false });

  const confirmed = set.records.filter((record) => record.status === 'repository-mapped');
  assert.deepEqual(confirmed.map((record) => [record.id, record.collection, record.indexes]), [
    ['trade-commission', 'sp08_selection_trades', [{ unique: true, fields: ['objectId ASC', 'round ASC'] }]],
    ['receipt', 'sp08_selection_receipts', []],
  ]);
  for (const record of set.records) {
    const row = markdown.split('\n').find((line) => line.startsWith(`| \`${record.id}\` |`));
    assert.ok(row, record.id);
    if (['repository-mapped', 'local-sp09-mapped', 'local-candidate-mapped'].includes(record.status)) {
      if (record.status === 'repository-mapped') assert.equal(record.clientDirectReadWrite, false);
      assert.ok(row.includes(record.collection), record.id);
      for (const field of record.fields) assert.ok(row.includes(`\`${field}\``), `${record.id}: ${field}`);
    } else {
      assert.equal(record.status, 'unmapped');
      for (const key of ['collection', 'fields', 'key', 'indexes']) assert.equal(record[key], null, `${record.id}: ${key}`);
    }
    assert.ok(record.missingEvidence.length > 0, record.id);
    assert.ok(record.responsibleCards.length > 0, record.id);
    for (const source of record.sourceRefs) assert.ok(fs.existsSync(path.join(root, source)), source);
  }
});

test('FR00-22 indexes local SP09 evidence without marking the formal environment verified', () => {
  const mapping = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const { physicalReadWriteSet: set } = mapping.transactions.find(({ id }) => id === 'TX02');
  assert.equal(set.localIntegration.taskId, 'FR00-22');
  assert.equal(set.localIntegration.evidence, 'locked-sdk-request-stub');
  assert.equal(set.localIntegration.sdkVersion, require('../apps/cloud-functions/package.json').dependencies['@cloudbase/node-sdk']);
  assert.ok(fs.existsSync(path.join(root, set.localIntegration.adapter)));
  assert.ok(fs.existsSync(path.join(root, set.localIntegration.testSource)));
  assert.deepEqual(set.records.filter(({ status }) => status === 'local-sp09-mapped').map(({ collection }) => collection),
    ['sp09_wechat_bindings', 'sp09_account_controls', 'sp09_identity_qualifications']);
  assert.equal(set.runtimeAcceptance.formalBusinessFlow, 'not-executed');
  assert.equal(set.runtimeAcceptance.cloudWriteAuthorized, false);
});

test('FR00-23 indexes only local demand and application candidates', () => {
  const mapping = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const { physicalReadWriteSet: set } = mapping.transactions.find(({ id }) => id === 'TX02');
  const integration = set.localDemandApplicationIntegration;
  assert.equal(integration.taskId, 'FR00-23');
  assert.equal(integration.evidence, 'locked-sdk-request-stub');
  assert.equal(integration.cloudSchemaApproved, false);
  assert.ok(fs.existsSync(path.join(root, integration.adapter)));
  assert.ok(fs.existsSync(path.join(root, integration.testSource)));
  const candidates = set.records.filter(({ id }) => id === 'demand' || id === 'application');
  assert.ok(candidates.every(({ status }) => status === 'local-candidate-mapped'));
  assert.deepEqual(candidates.map(({ id, indexes }) => [id, indexes]), [['demand', null], ['application', null]]);
  assert.deepEqual(candidates[0].recoveryProjection, ['_id', 'ownerAccountId']);
  assert.equal(set.runtimeAcceptance.formalBusinessFlow, 'not-executed');
});

test('FR00-24 records local effects, the roster gap and the unchanged release gates', () => {
  const mapping = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const { physicalReadWriteSet: set } = mapping.transactions.find(({ id }) => id === 'TX02');
  const integration = set.localEffectsIntegration;
  assert.equal(integration.taskId, 'FR00-24');
  assert.equal(integration.cloudSchemaApproved, false);
  assert.equal(integration.roster.writerEvidence, 'not-mapped');
  assert.equal(integration.inAppDelivery.collection, 'sp08_tx02_local_notices');
  assert.ok(fs.existsSync(path.join(root, integration.adapter)));
  assert.ok(fs.existsSync(path.join(root, integration.testSource)));
  assert.deepEqual(set.records.filter(({ id }) => ['authorization', 'notification-intent'].includes(id))
    .map(({ status, collection, indexes, clientDirectReadWrite }) => [status, collection, indexes, clientDirectReadWrite]), [
    ['local-candidate-mapped', 'sp08_tx02_local_grants', null, false], ['local-candidate-mapped', 'sp08_tx02_local_outbox', null, false],
  ]);
  assert.equal(set.runtimeAcceptance.formalBusinessFlow, 'not-executed');
  assert.equal(set.runtimeAcceptance.cloudWriteAuthorized, false);
});

test('FR00-25 indexes the local entry candidates and isolation checklist without claiming cloud authorization', () => {
  const mapping = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const { physicalReadWriteSet: set } = mapping.transactions.find(({ id }) => id === 'TX02');
  const integration = set.localEntrypointIntegration;
  assert.equal(integration.taskId, 'FR00-25');
  assert.deepEqual(integration.modes, ['submit', 'query']);
  assert.deepEqual(integration.verifiedInvocationFields, ['source', 'appId', 'environmentId', 'openId']);
  assert.ok(fs.existsSync(path.join(root, integration.adapter)));
  assert.ok(fs.existsSync(path.join(root, integration.testSource)));
  const checklist = fs.readFileSync(path.join(root, integration.isolationChecklist), 'utf8');
  assert.match(checklist, /A3-03 保持 HOLD，FR01 暂不放行/);
  assert.match(checklist, /逐项清理/);
  assert.match(checklist, /终态未知/);
  assert.equal(set.entrypoint.write, null);
  assert.equal(set.entrypoint.readOnlyRecovery, null);
  assert.equal(set.runtimeAcceptance.formalBusinessFlow, 'not-executed');
  assert.equal(integration.cloudExecutionAuthorized, false);
});
