'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');

const { outputFiles: [bundle] } = buildSync({
  stdin: { resolveDir: join(__dirname, '..'), contents: `
    export { createRepairFeeService } from './packages/shared/src/application/repair-fee.ts';
    export { createLinkedRepairProposal } from './packages/shared/src/application/repair-linked-proposal.ts';
    export { parseLinkedRepairProposal } from './packages/shared/src/contracts/repair-public-command.ts';
    export { repairSupplementWindow } from './packages/shared/src/application/repair-supplement.ts';
  ` },
  bundle: true, platform: 'node', format: 'cjs', write: false,
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createLinkedRepairProposal, createRepairFeeService, parseLinkedRepairProposal, repairSupplementWindow } = loaded.exports;

const stageName = '维'.repeat(29) + '🔧';
const itemName = '材'.repeat(29) + '🔧';
const note = '料'.repeat(299) + '🔧';
const materials = { lineNo: 2, name: itemName, kind: '实际支出', amountFen: 50, note, proofIds: ['visible', 'private', 'other'] };
const fee = { _id: 'fee', stageId: 'stage', tradeId: 'trade', state: 'pending', version: 1, revision: 1,
  authorId: 'owner', approverId: 'applicant', name: stageName, willingToAdvance: false, serviceFen: 200, expenseFen: 50,
  items: [{ lineNo: 1, name: '工时', kind: '服务费', amountFen: 200 }, materials] };
const command = (operation, objectId, payload = {}, version) => ({ protocolVersion: 1, operation, objectId, payload,
  requestId: operation + '-fee-detail', ...(version === undefined ? {} : { expectedVersion: version, operationKey: operation + '-key' }) });
const invalid = [
  ['missing stage name', { name: undefined }],
  ['stage name', { name: stageName + '修' }],
  ['item name', { items: [fee.items[0], { ...materials, name: itemName + '修' }] }],
  ['item note', { items: [fee.items[0], { ...materials, note: note + '修' }] }],
  ['empty items', { items: [] }],
  ['21 items', { items: [...fee.items, ...Array.from({ length: 19 }, (_, index) =>
    ({ ...fee.items[0], lineNo: index + 3, amountFen: 0 }))] }],
  ['four proofs', { items: [fee.items[0], { ...materials, proofIds: [...materials.proofIds, 'fourth'] }] }],
];

function fixture(record, { ended = false, account = 'applicant' } = {}) {
  const writes = [];
  const proofReads = [];
  const trade = { _id: 'trade', state: ended ? 'ended' : 'active', version: 1, termsId: 'terms',
    objectId: 'demand', round: 1, contactAccessVersion: 1, publisherAccountId: 'owner', applicantAccountId: 'applicant',
    pendingFeeId: ended ? null : 'fee', dueAt: 1, endedAt: ended ? 2 : undefined, firstFeeAtEnd: 'unknown',
    policyId: 'policy', commissionTerms: { rateBasisPoints: 500, capFen: null } };
  const stage = { _id: 'stage', tradeId: 'trade', activeVersionId: ended ? 'fee' : undefined };
  const settlement = { tradeId: 'trade', termsId: 'terms', state: ended ? '补费中' : '待确认',
    ...(ended ? { firstEffectiveAt: 3, supplementUntil: 3 + repairSupplementWindow, supplementActiveFeeId: 'fee',
      serviceFen: fee.serviceFen, expenseFen: fee.expenseFen } : {}) };
  let commission = null;
  const service = createRepairFeeService({
    runAtomic: work => work(null), resolveAccount: async () => account,
    readFee: async (_tx, id) => id === record._id ? record : null,
    readTrade: async () => trade, readStage: async () => stage,
    listFeeVersions: async () => ({ rows: [record], more: false }),
    readDecisionFacts: async () => ({ kind: 'independent-ordinary', tradeId: 'trade', tradeVersion: 1,
      feeId: record._id, feeVersion: 1, termsId: 'terms', complete: true, decideAllowed: true }),
    readSettlement: async () => settlement, readReceipt: async () => null,
    readAccountControl: async (_tx, accountId) => ({ accountId, revision: 0 }),
    updateAccountControlIfCurrent: async () => { writes.push('account control'); return 1; },
    applyDecision: async (_tx, input) => {
      writes.push('decision');
      Object.assign(record, { state: 'effective', version: input.feeVersion + 1 });
      Object.assign(trade, { version: input.tradeVersion + 1, pendingFeeId: null });
      stage.activeVersionId = record._id;
      return 1;
    },
    createReceipt: async () => writes.push('receipt'), notify: async () => writes.push('notice'),
    nowMilliseconds: () => 4 + repairSupplementWindow,
    sha256: value => createHash('sha256').update(value).digest('hex'),
    mayReadProof: async (_tx, actor, tradeId, feeId, proofId, version, revision) => {
      proofReads.push([actor, tradeId, feeId, proofId, version, revision]);
      return proofId === 'visible';
    },
    supplement: {
      readCommission: async () => commission, readFeeObjections: async () => null,
      updateTrade: async (_tx, _id, patch) => { writes.push('trade'); Object.assign(trade, patch); },
      insertCommission: async (_tx, _id, row) => { writes.push('commission'); commission = row; },
      updateSettlement: async (_tx, _id, patch) => { writes.push('settlement'); Object.assign(settlement, patch); },
    },
  });
  return { history: () => service.execute(command('history', 'stage'), false), scan: () => service.scan('trade'),
    decide: () => service.execute(command('decide', 'fee', { decision: '同意' }, 1), false), writes, proofReads };
}

test('fee proposal validates trimmed Unicode boundaries and rejects invalid counts and lengths before entering a transaction', async () => {
  const request = record => command('propose', 'trade', {
    name: typeof record.name === 'string' ? ' ' + record.name + ' ' : record.name, willingToAdvance: false,
    items: record.items.map(({ lineNo, amountFen, ...item }) => ({ ...item, amountYuan: (amountFen / 100).toFixed(2) })),
  }, 1);
  const parsed = parseLinkedRepairProposal(request(fee));
  assert.equal(parsed?.name, stageName);
  assert.equal(parsed?.items[1].note, note);
  const propose = createLinkedRepairProposal({ runAtomic: () => assert.fail('invalid fee proposal entered a transaction') });
  for (const [label, patch] of invalid) assert.equal(await propose(request({ ...fee, ...patch }), false), null, label);
});

for (const [label, patch] of invalid) {
  test(`invalid stored fee ${label} blocks confirmation, history and commission without business writes`, async () => {
    const confirmation = fixture({ ...fee, ...patch });
    const decision = await confirmation.decide();
    assert.equal(decision.status, 'rejected');
    assert.equal(decision.error.code, 'FEE_FACTS_UNCONFIRMED');
    assert.deepEqual(confirmation.writes, []);

    const read = fixture({ ...fee, ...patch });
    await assert.rejects(read.history(), /FEE_HISTORY_UNCONFIRMED/);
    assert.deepEqual(read.proofReads, []);
    assert.deepEqual(read.writes, []);

    const commission = fixture({ ...fee, ...patch, state: 'effective' }, { ended: true });
    await assert.rejects(commission.scan(), /SUPPLEMENT_ACTIVE_FEE_UNCONFIRMED/);
    assert.deepEqual(commission.writes, []);
  });
}

test('valid historical boundaries, optional fields and proof permissions are preserved', async () => {
  const maxItems = [...fee.items, ...Array.from({ length: 18 }, (_, index) =>
    ({ ...fee.items[0], lineNo: index + 3, amountFen: 0 }))];
  const permitted = fixture({ ...fee, items: maxItems });
  const page = await permitted.history();
  assert.equal(page.value.items[0].name, stageName);
  assert.equal(page.value.items[0].items.length, 20);
  assert.deepEqual(page.value.items[0].items[0], fee.items[0]);
  assert.deepEqual(page.value.items[0].items[1], { ...materials, proofIds: ['visible'] });
  assert.deepEqual(permitted.proofReads, materials.proofIds.map(id => ['applicant', 'trade', 'fee', id, 1, 1]));
  const stranger = fixture(fee, { account: 'stranger' });
  assert.equal((await stranger.history()).error.code, 'STAGE_NOT_VISIBLE');
  assert.deepEqual(stranger.proofReads, []);
  const old = fixture({ ...fee, state: 'effective', items: [fee.items[0], { ...materials, note: '  ', proofIds: [] }] }, { ended: true });
  const read = await old.history();
  assert.equal(read.value.items[0].items[1].note, '');
  assert.deepEqual(old.proofReads, []);
  const commission = await old.scan();
  assert.equal(commission.value.commissionFen, 10);
  const confirmation = fixture({ ...fee, items: [fee.items[0]], expenseFen: 0 });
  assert.equal((await confirmation.decide()).status, 'succeeded');
});
