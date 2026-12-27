'use strict';

const assert = require('node:assert/strict');
const { command, png, standaloneChecks, standaloneStage } = require('./fr00-89-standalone-proof.cjs');

async function verifyNewStages(scene, mode) {
  const { f, gateway, send, lookup, invocation, applicant, visitor, trades, stages, fees, settlements, proposalFacts,
    decisionFacts, collections, outbox, deliver, latch } = scene;
  const { unchanged, rollback, recover, history, issue } = standaloneChecks(scene);
  const reject = async run => assert.equal((await unchanged(run)).status, 'rejected');
  const loseResponse = () => f.onCommit(() => { f.onCommit(undefined); return true; });
  const receipts = collections.idempotency;

  async function setup(actor, name, existing = false) {
    const { tradeId, termsId, trade, reviewer, reviewerId, authorId, upload, stageId, activeId, activeTicket, activeFile } =
      await standaloneStage(scene, actor, name, existing ? 'uploaded' : null);
    const facts = f.read(proposalFacts, tradeId);
    const settlement = f.read(settlements, tradeId);
    if (existing) {
      f.seed(stages, stageId, { ...f.read(stages, stageId), stageNo: 1, name: '工时', version: 1 });
    } else {
      // A separate trade with no prior stages has an explicitly verified zero settlement.
      const fresh = await scene.journey(name + '-empty');
      const freshTrade = f.read(trades, fresh.tradeId);
      f.seed(settlements, fresh.tradeId, { ...settlement, ...fresh, serviceFen: 0, expenseFen: 0 });
      f.seed(proposalFacts, fresh.tradeId, { ...facts, ...fresh, tradeVersion: freshTrade.version, stageIds: [] });
      return requests(fresh.tradeId, fresh.termsId, actor, reviewer, name, freshTrade);
    }
    f.seed(proposalFacts, tradeId, { ...facts, stageIds: [stageId], otherStagesFen: 50 });
    return { ...requests(tradeId, termsId, actor, reviewer, name, trade), upload, reviewerId, authorId,
      stageId, activeId, activeTicket, activeFile };
  }

  function requests(tradeId, termsId, actor, reviewer, name, trade) {
    const propose = (suffix, payload = {}) => command(tradeId, 'propose', name + suffix,
      { name: '工时', willingToAdvance: false, items: [{ kind: '服务费', name: '上门', amountYuan: '1.00' },
        { kind: '实际支出', name: '材料', amountYuan: '0.20' }], ...payload }, f.read(trades, tradeId).version);
    const decide = (feeId, decision, version = 1, linkedChangeVersion) => command(feeId, 'decide', name + '-decide-' + feeId,
      { decision, ...(linkedChangeVersion ? { linkedChangeVersion } : {}) }, version);
    const withdraw = (feeId, version = 1) => command(feeId, 'withdraw', name + '-withdraw-' + feeId, {}, version);
    const submit = request => send('fee', request, actor);
    return { tradeId, termsId, actor, reviewer, name, trade, propose, decide, withdraw, submit };
  }

  async function completed(tradeId) {
    const events = f.all(outbox).filter(row => row.tradeId === tradeId && (row.proposalId || row.feeId));
    for (const event of events.reverse()) {
      assert.equal(await deliver(event._id), 'delivered');
      assert.equal(await deliver(event._id), 'replayed');
    }
    return events;
  }

  async function sequence(actor) {
    const { tradeId, reviewer, propose, decide, withdraw, submit } = await setup(actor, '93-sequence-' + actor.openId);
    const request = propose('-first');
    const original = f.read(proposalFacts, tradeId);
    for (const patch of [{ stageIds: undefined }, { stageIds: ['missing'] }, { stageIds: ['a', 'a'] },
      { complete: false }, { otherStagesFen: 1 }, { tradeId: 'other' }]) {
      f.seed(proposalFacts, tradeId, { ...original, ...patch });
      await reject(() => submit(request));
    }
    f.seed(proposalFacts, tradeId, original);
    for (const patch of [{ serviceFen: undefined }, { expenseFen: 1 }, { tradeId: 'other' }]) {
      f.setReadOverride((table, id, row) => table === settlements && id === tradeId ? { ...row, ...patch } : row);
      await reject(() => submit(request));
      f.setReadOverride(undefined);
    }
    for (const payload of [{ baseFeeVersionId: 'missing' }, { stageId: 'missing' }, { stageNo: 1 }, { name: '' }]) {
      await reject(() => submit(propose('-invalid', payload)));
    }
    await reject(() => send('fee', request, visitor));
    for (const table of [stages, fees, decisionFacts, receipts, outbox, trades, proposalFacts]) {
      await rollback(async () => assert.equal((await submit(request)).status, 'unknown'), table, [trades, proposalFacts].includes(table));
    }
    for (const [table, patch] of [[stages, { stageNo: 2 }], [fees, { revision: 2 }], [receipts, { stageId: 'other' }],
      [decisionFacts, { baseVersion: 1 }], [proposalFacts, { stageIds: [] }]]) {
      f.setReadOverride((key, id, row) => key === table && row && (row.stageNo || row.revision || row.feeVersionId
        || row.feeId || row.pendingFeeId) ? { ...row, ...patch } : row);
      assert.equal((await unchanged(() => submit(request))).status, 'unknown');
      f.setReadOverride(undefined);
    }
    loseResponse();
    assert.equal((await submit(request)).status, 'unknown');
    const { value: first } = await recover('fee', request, actor);
    const { feeVersionId, stageId } = first;
    assert.equal(f.read(stages, stageId).stageNo, 1);
    assert.equal(f.read(stages, stageId).activeVersionId, undefined);
    assert.equal(f.read(fees, feeVersionId).revision, 1);
    assert.equal(f.read(decisionFacts, feeVersionId).baseFeeVersionId, null);
    assert.equal(f.read(decisionFacts, feeVersionId).baseVersion, null);
    assert.equal(f.read(settlements, tradeId).serviceFen, 0);
    f.setReadOverride((table, id, row) => table === stages && id === stageId ? { ...row, stageNo: 9 } : row);
    await reject(() => lookup('fee', tradeId, 'propose', request.operationKey, actor));
    f.setReadOverride(undefined);
    await reject(() => submit(propose('-pending')));
    const decision = decide(feeVersionId, '拒绝');
    await reject(() => send('fee', decision, actor));
    await reject(() => send('fee', withdraw(feeVersionId), reviewer));
    for (const [table, id, patch] of [[stages, stageId, { stageNo: 2 }], [stages, stageId, { activeVersionId: feeVersionId }],
      [fees, feeVersionId, { revision: 2 }], [decisionFacts, feeVersionId, { baseFeeVersionId: undefined }],
      [proposalFacts, tradeId, { stageIds: [] }], [proposalFacts, tradeId, { otherStagesFen: 1 }]]) {
      f.setReadOverride((key, target, row) => key === table && target === id ? { ...row, ...patch } : row);
      await reject(() => send('fee', decision, reviewer));
      await reject(() => submit(withdraw(feeVersionId)));
      f.setReadOverride(undefined);
    }
    assert.equal((await send('fee', decision, reviewer)).status, 'succeeded');
    assert.equal((await history(stageId, feeVersionId, reviewer)).state, '拒绝');
    const second = (await submit(propose('-second'))).value;
    assert.notEqual(second.stageId, stageId);
    assert.equal(f.read(stages, second.stageId).stageNo, 2);
    const withdrawal = withdraw(second.feeVersionId);
    loseResponse();
    assert.equal((await submit(withdrawal)).status, 'unknown');
    await recover('fee', withdrawal, actor);
    assert.equal((await history(second.stageId, second.feeVersionId, reviewer)).state, '撤回');
    const third = (await submit(propose('-third'))).value;
    assert.equal(f.read(stages, third.stageId).stageNo, 3);
    assert.equal(f.read(fees, third.feeVersionId).revision, 1);
    const approve = decide(third.feeVersionId, '同意');
    for (const table of [stages, settlements, trades, fees, decisionFacts, proposalFacts, outbox, receipts]) {
      await rollback(async () => assert.equal((await send('fee', approve, reviewer)).status, 'unknown'), table,
        ![outbox, receipts].includes(table));
    }
    f.setReadOverride((table, id, row) => table === stages && row?.activeVersionId === third.feeVersionId
      ? { ...row, stageNo: 1 } : row);
    assert.equal((await unchanged(() => send('fee', approve, reviewer))).status, 'unknown');
    f.setReadOverride(undefined);
    assert.equal((await send('fee', approve, reviewer)).status, 'succeeded');
    assert.equal(f.read(stages, third.stageId).activeVersionId, third.feeVersionId);
    const again = (await submit(propose('-revise', { stageId }))).value;
    assert.equal(again.stageId, stageId);
    assert.equal(f.read(fees, again.feeVersionId).revision, 2);
    assert.equal((await send('fee', decide(again.feeVersionId, '同意'), reviewer)).status, 'succeeded');
    const revised = (await submit(propose('-revised', { stageId: third.stageId, baseFeeVersionId: third.feeVersionId,
      items: [{ kind: '服务费', name: '仅工时', amountYuan: '2.00' }] }))).value;
    assert.equal((await send('fee', decide(revised.feeVersionId, '同意'), reviewer)).status, 'succeeded');
    assert.deepEqual([f.read(settlements, tradeId).serviceFen, f.read(settlements, tradeId).expenseFen], [300, 20]);
    assert.equal(f.read(fees, third.feeVersionId).state, 'superseded');
    assert.equal(f.read(stages, stageId).activeVersionId, again.feeVersionId);
    assert.deepEqual(f.read(proposalFacts, tradeId).stageIds, [stageId, second.stageId, third.stageId]);
    const max = amountYuan => propose('-max', { items: [{ kind: '服务费', name: '上门', amountYuan }] });
    await reject(() => submit(max('99996.80')));
    const offset = f.calls.length;
    const result = await submit(max('99996.79'));
    assert.equal(result.status, 'succeeded');
    const calls = f.calls.slice(offset).filter(call => call.action === 'database.getDocument');
    const sample = [stages, fees].map(table => calls.filter(call => call.name === table).length);
    assert.deepEqual(sample, [12, 12]);
    await recover('fee', request, actor);
    assert.equal((await completed(tradeId)).length, 15);
    const next = withdraw(result.value.feeVersionId);
    await rollback(async () => assert.equal((await submit(next)).status, 'unknown'), decisionFacts, true);
    f.setReadOverride((table, id, row) => table === fees && row?.state === 'withdrawn' && id === result.value.feeVersionId
      ? { ...row, revision: 2 } : row);
    assert.equal((await unchanged(() => submit(next))).status, 'unknown');
    f.setReadOverride(undefined);
    assert.equal((await submit(next)).status, 'succeeded');
    const pending = (await submit(propose('-revise-existing', { stageId, baseFeeVersionId: again.feeVersionId }))).value;
    assert.equal((await submit(withdraw(pending.feeVersionId))).status, 'succeeded');
    assert.equal(f.read(proposalFacts, tradeId).otherStagesFen, 320);
    assert.equal(f.read(stages, stageId).activeVersionId, again.feeVersionId);
  }

  async function race(actor, sameKey, winner) {
    const name = ['93-race', actor.openId, sameKey, winner].join('-');
    const { tradeId, reviewer, propose, decide, withdraw, submit, activeTicket, activeId, stageId, upload, authorId, reviewerId } =
      await setup(actor, name, true);
    const fileId = await upload('-proof');
    const request = propose('-first', { items: [{ name: '材料', amountYuan: '0.20', kind: '实际支出', proofIds: [fileId] }] });
    const alternative = sameKey ? request : propose('-other');
    async function compete(first, second) {
      const paused = latch(), resume = latch();
      f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
      const loser = second();
      await Promise.race([paused.waiting, loser.then(result => assert.fail(JSON.stringify(result)))]);
      try {
        loseResponse();
        assert.equal((await first()).status, 'unknown');
      } finally {
        resume.release();
      }
      assert.equal((await loser).status, 'unknown');
    }
    const first = winner === 'first' ? request : alternative;
    const second = winner === 'first' ? alternative : request;
    await compete(() => submit(first), () => submit(second));
    const { value } = await recover('fee', first, actor);
    if (!sameKey) assert.equal((await lookup('fee', tradeId, 'propose', second.operationKey, actor)).status, 'unknown');
    assert.equal(f.read(proposalFacts, tradeId).stageIds.length, 2);
    assert.equal(f.read(stages, value.stageId).stageNo, 2);
    assert.equal(f.read(stages, stageId).activeVersionId, activeId);
    assert.equal(f.read(settlements, tradeId).expenseFen, 50);
    const { feeVersionId } = value;
    const withProof = first === request;
    const ticket = withProof && await issue(fileId, feeVersionId, reviewer);
    if (withProof) assert.deepEqual(await gateway.readRepairProof(ticket, reviewer), png);
    const decision = decide(feeVersionId, sameKey ? '同意' : '拒绝');
    const withdrawal = withdraw(feeVersionId);
    const approve = winner === 'first';
    const a = () => send('fee', decision, reviewer);
    const b = () => submit(withdrawal);
    await compete(approve ? a : b, approve ? b : a);
    await recover('fee', approve ? decision : withdrawal, approve ? reviewer : actor);
    await recover('fee', first, actor);
    assert.deepEqual(await gateway.readRepairProof(activeTicket, reviewer), png);
    if (withProof) {
      assert.equal(await gateway.readRepairProof(ticket, reviewer), null);
      const effective = approve && sameKey;
      const next = await issue(fileId, feeVersionId, reviewer);
      assert.equal(!!next, effective);
      if (effective) assert.deepEqual(await gateway.readRepairProof(next, reviewer), png);
      assert.equal(!!(await history(value.stageId, feeVersionId, actor)).items[0].proofIds, effective);
    }
    assert.equal(f.read(settlements, tradeId).expenseFen, approve && sameKey ? 70 : 50);
    const events = await completed(tradeId);
    assert.deepEqual(events.map(event => event.recipientId).sort(), (approve ? [reviewerId, reviewerId, authorId] : [reviewerId, reviewerId]).sort());
  }

  async function linked(actor, contentFirst, action) {
    const name = ['93-linked', actor.openId, contentFirst, action].join('-');
    const { tradeId, termsId, reviewer, propose, decide, withdraw, submit, upload, activeTicket } = await setup(actor, name, true);
    const fileId = await upload('-file');
    const change = linkedFeeVersionId => command(tradeId, 'proposeChange', name + '-change',
      { baseTermsId: termsId, proposal: { content: '合成履约文本' }, ...(linkedFeeVersionId ? { linkedFeeVersionId } : {}) }, f.read(trades, tradeId).version);
    const fee = linkedChangeId => propose('-fee', { items: [{ kind: '实际支出', name: '材料', amountYuan: '1.00', proofIds: [fileId] }],
      ...(linkedChangeId ? { linkedChangeId } : {}) });
    const first = contentFirst ? change() : fee();
    const value = (await send(contentFirst ? 'trade' : 'fee', first, actor)).value;
    const second = contentFirst ? fee(value.changeId) : change(value.feeVersionId);
    const result = (await send(contentFirst ? 'fee' : 'trade', second, actor)).value;
    const { feeVersionId, stageId } = contentFirst ? result : value;
    const version = contentFirst ? 1 : 2;
    assert.equal(f.read(stages, stageId).stageNo, 2);
    assert.equal(f.read(fees, feeVersionId).revision, 1);
    const request = action === '撤回' ? withdraw(feeVersionId, version) : decide(feeVersionId, action, version, 3 - version);
    const caller = action === '撤回' ? actor : reviewer;
    assert.equal((await send('fee', request, caller)).status, 'succeeded');
    await recover('fee', request, caller);
    await recover(contentFirst ? 'trade' : 'fee', first, actor);
    await recover(contentFirst ? 'fee' : 'trade', second, actor);
    assert.equal(f.read(settlements, tradeId).expenseFen, action === '同意' ? 150 : 50);
    assert.equal(f.read(stages, stageId).activeVersionId, action === '同意' ? feeVersionId : undefined);
    assert.deepEqual(await gateway.readRepairProof(activeTicket, reviewer), png);
    assert.equal(!!await issue(fileId, feeVersionId, actor), action === '同意');
    assert.equal((await completed(tradeId)).length, action === '撤回' ? 3 : 4);
  }
  for (const actor of [invocation, applicant]) {
    if (mode === 'sequence') await sequence(actor);
    if (mode === 'race') for (const sameKey of [false, true]) for (const winner of ['first', 'second']) await race(actor, sameKey, winner);
    if (mode === 'linked') for (const contentFirst of [false, true]) for (const action of ['同意', '拒绝', '撤回']) await linked(actor, contentFirst, action);
  }
}

module.exports = { verifyNewStages };
