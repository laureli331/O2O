'use strict';

const assert = require('node:assert/strict');
const { command, png, standaloneChecks, standaloneStage } = require('./fr00-89-standalone-proof.cjs');

async function runCase(scene, actor, decision, oldProof, withProof, rival, first) {
  const { f, gateway, send, lookup, visitor, trades, fees, changes, stages, settlements, proposalFacts,
    decisionFacts, collections, grants, files, proofScope, outbox, termsCollection, latch, deliver } = scene;
  const { unchanged, rollback, recover, issue, history } = standaloneChecks(scene);
  const receipts = collections.idempotency;
  const fail = async (run, table) => rollback(async () => assert.equal((await run()).status, 'unknown'), table,
    table !== receipts && table !== outbox && table !== changes);
  const reject = async run => assert.equal((await unchanged(run)).status, 'rejected');
  const loseResponse = () => f.onCommit(() => { f.onCommit(undefined); return true; });

  const name = ['92', actor.openId, decision === '同意' ? 'yes' : 'no', oldProof ? 'old' : 'none',
    withProof ? 'file' : 'text', rival, first].join('-');
  const { tradeId, termsId, trade, stageId, activeId, activeFile, reviewer, reviewerId, authorId, upload, propose } =
    await standaloneStage(scene, actor, name, oldProof ? 'uploaded' : null);
  const initial = f.read(settlements, tradeId);
  const active = f.read(fees, activeId);
  const fileId = withProof ? await upload('-png') : undefined;
  const request = propose(fileId, '-submit');
  const submit = () => send('fee', request, actor);
  await rollback(async () => assert.equal((await submit()).status, 'unknown'), decisionFacts, false);
  loseResponse();
  assert.equal((await submit()).status, 'unknown');
  const original = await recover('fee', request, actor);
  const feeId = original.value.feeVersionId;
  const pending = f.read(fees, feeId);
  const facts = f.read(decisionFacts, feeId);
  assert.equal(facts.kind, 'independent-ordinary');
  assert.equal(facts.tradeVersion, trade.version + 1);
  assert.equal(facts.feeVersion, 1);
  assert.equal(facts.decideAllowed, true);
  const withdraw = command(feeId, 'withdraw', name + '-withdraw', {}, 1);
  const link = command(tradeId, 'proposeChange', name + '-link',
    { baseTermsId: termsId, proposal: { content: '合成履约文本' }, linkedFeeVersionId: feeId }, trade.version + 1);
  const decide = command(feeId, 'decide', name + '-decide', { decision }, 1);
  const actions = {
    decide: () => send('fee', decide, reviewer),
    withdraw: () => send('fee', withdraw, actor),
    link: () => send('trade', link, actor),
  };
  const competing = { decide: ['fee', decide, reviewer], withdraw: ['fee', withdraw, actor], link: ['trade', link, actor] };
  for (const caller of [actor, visitor, { ...reviewer, environmentId: 'other' }]) {
    await reject(() => send('fee', decide, caller));
  }
  await reject(() => send('fee', { ...decide, expectedVersion: 2 }, reviewer));
  await reject(() => send('fee', { ...decide, payload: { decision, linkedChangeVersion: 1 } }, reviewer));
  const grantsBefore = f.all(grants).filter(g => g.tradeId === tradeId);
  const fileBefore = f.all(files).filter(row => row.tradeId === tradeId);
  const tickets = [];
  const oldTickets = [];
  for (const caller of [actor, reviewer]) {
    if (withProof) {
      const ticket = await issue(fileId, feeId, caller);
      assert.deepEqual(await gateway.readRepairProof(ticket, caller), png);
      tickets.push(ticket);
    }
    if (oldProof) oldTickets.push(await issue(activeFile, activeId, caller));
  }
  const missing = [[decisionFacts, feeId, { complete: false }], [decisionFacts, feeId, { tradeVersion: 1 }],
    [decisionFacts, feeId, { decideAllowed: false }], [decisionFacts, feeId, { feeVersion: 2 }],
    [proposalFacts, tradeId, { allowed: false }], [stages, stageId, { activeVersionId: feeId }],
    [fees, activeId, { version: 2 }], [fees, feeId, { items: [{ ...pending.items[0], name: '篡改' }] }],
    [receipts, feeId.slice(0, -4), { standalone: false }]];
  if (first === 'decide' && rival === 'link') {
    missing.push([fees, activeId, { name: '修'.repeat(31) }],
      [fees, activeId, { items: [{ ...active.items[0], name: '修'.repeat(31) }] }],
      [fees, activeId, { items: [{ ...active.items[0], note: '修'.repeat(301) }] }]);
    missing.push([decisionFacts, feeId, { baseVersion: 2 }], [decisionFacts, feeId, { stageId: 'other' }],
      [decisionFacts, feeId, { proposalDigest: 'a'.repeat(64) }], [proposalFacts, tradeId, { otherStagesFen: 1 }],
      [settlements, tradeId, { expenseFen: 49 }], [termsCollection, termsId, { content: '错配' }],
      [fees, feeId, { name: '错配' }], [receipts, feeId.slice(0, -4), { tradeVersion: trade.version }]);
    if (oldProof) missing.push([proofScope, activeId, { fileIds: [] }], [files, activeFile, { ownerId: reviewerId }],
      [grants, activeId + '_proof_1', { contactVersion: 123 }]);
  }
  if (withProof) missing.push([proofScope, feeId, { complete: false }], [proofScope, feeId, { grantIds: [] }],
    [grants, feeId + '_proof_0', { state: '撤销' }], [files, fileId, { feeVersionId: activeId }],
    [receipts, feeId.slice(0, -4), { proofDigest: undefined }]);
  for (const [table, id, patch] of missing) {
    f.setReadOverride((key, target, value) => key === table && target === id ? { ...value, ...patch } : value);
    try {
      const offset = f.calls.length;
      assert.equal((await unchanged(actions.decide)).status, 'rejected');
      assert.equal(f.calls.slice(offset).some(call => /insertDocument|modifyDocument/.test(call.action)), false);
      if (first === 'decide' && rival === 'link') {
        await reject(actions.withdraw);
        await reject(actions.link);
        if (withProof) assert.equal(await gateway.readRepairProof(tickets[0], actor), null);
      }
    } finally {
      f.setReadOverride(undefined);
    }
  }
  for (const table of [decisionFacts, fees, trades, settlements, proposalFacts, receipts, outbox]) await fail(actions.decide, table);
  if (decision === '同意') await fail(actions.decide, stages);
  if (first === 'decide' && rival === 'link') {
    for (const [table, id, marker, patch] of [
      [decisionFacts, feeId, row => row.decideAllowed === false, { decideAllowed: true }],
      [proposalFacts, tradeId, row => row.pendingFeeId === null, { counterpartVersion: 1 }],
      [fees, feeId, row => row.state !== 'pending', { expenseFen: 77 }],
      [settlements, tradeId, row => row.expenseFen === 100, { expenseFen: 99 }],
      [fees, activeId, row => row.state === 'superseded', { version: 1 }],
    ]) {
      if (decision === '拒绝' && (table === settlements || id === activeId)) continue;
      f.setReadOverride((key, target, row) => key === table && target === id && marker(row) ? { ...row, ...patch } : row);
      try {
        assert.equal((await unchanged(actions.decide)).status, 'unknown');
      } finally {
        f.setReadOverride(undefined);
      }
    }
    f.setReadOverride((key, id, row) => key === receipts && row?.operation === 'fee.decide' && row.objectId === feeId
      ? { ...row, digest: 'a'.repeat(64) } : row);
    try {
      assert.equal((await unchanged(actions.decide)).status, 'unknown');
    } finally {
      f.setReadOverride(undefined);
    }
  }
  if (decision === '同意' ? oldProof : withProof) {
    await fail(actions.decide, grants);
    f.setReadOverride((table, id, row) => table === grants && row?.state === '撤销' ? { ...row, version: 1 } : row);
    try {
      assert.equal((await unchanged(actions.decide)).status, 'unknown');
    } finally {
      f.setReadOverride(undefined);
    }
  }
  await fail(actions[rival], decisionFacts);
  const paused = latch(), resume = latch();
  const second = first === 'decide' ? rival : 'decide';
  f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
  const loser = actions[second]();
  await Promise.race([paused.waiting, loser.then(result => assert.fail(name + ': ' + JSON.stringify(result)))]);
  try {
    loseResponse();
    assert.equal((await actions[first]()).status, 'unknown');
  } finally {
    resume.release();
  }
  assert.equal((await loser).status, 'unknown');
  const [module, lost, caller] = competing[second];
  assert.equal((await lookup(module, lost.objectId, lost.operation, lost.operationKey, caller)).status, 'unknown');
  const winner = await recover(...competing[first]);
  assert.equal(f.read(trades, tradeId).version, trade.version + 2);
  assert.equal(f.read(fees, feeId).version, 2);
  for (const [index, caller] of [actor, reviewer].entries()) {
    if (withProof) assert.equal(await gateway.readRepairProof(tickets[index], caller), null);
  }
  let result = winner;
  if (first === 'link') {
    const changeId = winner.value.changeId;
    assert.deepEqual(f.read(decisionFacts, feeId), { ...facts, kind: 'linked-content', feeVersion: 2,
      tradeVersion: trade.version + 2, linkedChangeId: changeId, linkedChangeVersion: 1,
      bindingDigest: f.read(receipts, changeId.slice(0, -7)).digest, contentDigest: scene.fixtureHash('合成履约文本') });
    assert.deepEqual(f.all(grants).filter(g => g.tradeId === tradeId), grantsBefore);
    await reject(actions.decide);
    await reject(() => send('fee', { ...decide, expectedVersion: 2 }, reviewer));
    const linked = command(feeId, 'decide', name + '-linked', { decision, linkedChangeVersion: 1 }, 2);
    await reject(() => send('fee', { ...linked, payload: { decision, linkedChangeVersion: 2 } }, reviewer));
    const apply = () => send('fee', linked, reviewer);
    await fail(apply, decisionFacts);
    await rollback(async () => assert.equal((await apply()).status, 'unknown'), changes, true);
    if (decision === '同意') await rollback(async () => assert.equal((await apply()).status, 'unknown'), termsCollection, false);
    loseResponse();
    assert.equal((await apply()).status, 'unknown');
    result = await recover('fee', linked, reviewer);
    assert.equal(f.read(changes, changeId).state, decision === '同意' ? 'approved' : 'rejected');
    assert.equal(f.read(fees, feeId).version, 3);
    await recover(...competing.link);
  }
  const approved = first !== 'withdraw' && decision === '同意';
  const final = f.read(fees, feeId);
  const status = first === 'withdraw' ? '撤回' : approved ? '已生效' : '拒绝';
  assert.equal(result.value.state, status);
  assert.equal(result.value.version, final.version);
  assert.equal(f.read(decisionFacts, feeId).decideAllowed, false);
  assert.equal(f.read(trades, tradeId).pendingFeeId, null);
  assert.equal(f.read(proposalFacts, tradeId).pendingFeeId, null);
  assert.equal(f.read(proposalFacts, tradeId).pendingChangeId, null);
  assert.equal(f.read(stages, stageId).activeVersionId, approved ? feeId : activeId);
  assert.deepEqual(f.read(fees, activeId), approved ? { ...active, state: 'superseded', version: 2 } : active);
  assert.deepEqual(final.items, pending.items);
  const finalTerms = approved && first === 'link' ? 'linked-' + feeId : termsId;
  assert.equal(f.read(trades, tradeId).termsId, finalTerms);
  assert.deepEqual(f.read(settlements, tradeId), approved ? { ...initial, termsId: finalTerms, expenseFen: 100 } : initial);
  if (first !== 'withdraw') assert.equal(result.value.settlement.expenseFen, approved ? 100 : 50);
  assert.deepEqual(f.all(files).filter(row => row.tradeId === tradeId), fileBefore);
  for (const grant of grantsBefore) {
    const after = f.read(grants, grant._id);
    if (grant.feeVersionId === (approved ? activeId : feeId)) {
      assert.equal(after.state, '撤销');
      assert.equal(after.version, grant.version + 1);
    } else assert.deepEqual(after, grant);
  }
  for (const [index, caller] of [actor, reviewer].entries()) {
    const oldPlan = await history(stageId, activeId, caller);
    const newPlan = await history(stageId, feeId, caller);
    assert.equal(oldPlan.state, approved ? '已替换' : '已生效');
    assert.equal(newPlan.state, status);
    assert.equal(oldPlan.items[0].name, '旧材料');
    assert.equal(newPlan.items[0].name, '材料');
    assert.deepEqual(oldPlan.items[0].proofIds, !approved && oldProof ? [activeFile] : undefined);
    assert.deepEqual(newPlan.items[0].proofIds, approved && withProof ? [fileId] : undefined);
    if (withProof) {
      const fresh = await issue(fileId, feeId, caller);
      assert.equal(Boolean(fresh), approved);
      if (approved) assert.deepEqual(await gateway.readRepairProof(fresh, caller), png);
    }
    if (oldProof) {
      const old = await issue(activeFile, activeId, caller);
      assert.equal(Boolean(old), !approved);
      assert.deepEqual(await gateway.readRepairProof(oldTickets[index], caller), approved ? null : png);
      if (!approved) assert.deepEqual(await gateway.readRepairProof(old, caller), png);
    }
  }
  await recover('fee', request, actor);
  const events = f.all(outbox).filter(row => row.tradeId === tradeId && (row.proposalId || row.feeId));
  const expected = [['fee-proposed', reviewerId]];
  if (first === 'link') expected.push(['change-proposed', reviewerId]);
  if (first === 'withdraw') expected.push(['fee-withdrawn', reviewerId]);
  else for (const id of [reviewerId, authorId]) expected.push([approved ? 'fee-approved' : 'fee-rejected', id]);
  assert.deepEqual(events.map(row => [row.result, row.recipientId]).sort(), expected.sort());
  for (const event of events.reverse()) {
    assert.equal(await deliver(event._id), 'delivered');
    assert.equal(await deliver(event._id), 'replayed');
  }
}

async function verifyOrdinaryDecisions(scene, actor) {
  for (const decision of ['同意', '拒绝']) {
    for (const [oldProof, withProof] of [[true, true], [false, false], [true, false], [false, true]]) {
      for (const rival of ['withdraw', 'link']) {
        for (const first of ['decide', rival]) {
          await runCase(scene, actor, decision, oldProof, withProof, rival, first);
        }
      }
    }
  }
}

async function verifyRevisionChain(scene, actor, result) {
  const { f, send, fees, trades, proposalFacts, decisionFacts, settlements, gateway, collections, changes } = scene;
  const { unchanged, recover, issue } = standaloneChecks(scene);
  const name = '92-chain-' + actor.openId + '-' + result;
  const { tradeId, termsId, activeId, trade, reviewer, upload, propose } = await standaloneStage(scene, actor, name);
  f.seed(proposalFacts, tradeId, { ...f.read(proposalFacts, tradeId), otherStagesFen: 550 });
  const initial = { ...f.read(settlements, tradeId), serviceFen: 300, expenseFen: 300,
    firstEffectiveAt: trade.confirmedAt, supplementUntil: trade.confirmedAt + 72 * 3600000 };
  f.seed(settlements, tradeId, initial);
  const first = command(tradeId, 'proposeChange', name + '-content',
    { baseTermsId: termsId, proposal: { content: '合成履约文本' } }, trade.version);
  const changeId = (await send('trade', first, actor)).value.changeId;
  const file = await upload('-proof');
  const second = propose(file, '-fee');
  second.payload.linkedChangeId = changeId;
  const feeId = (await send('fee', second, actor)).value.feeVersionId;
  const facts = f.read(decisionFacts, feeId);
  assert.equal(facts.kind, 'linked-content');
  assert.equal(facts.linkedChangeVersion, 2);
  assert.equal(facts.baseFeeVersionId, activeId);
  const decide = command(feeId, 'decide', name + '-decide', { decision: result, linkedChangeVersion: 2 }, 1);
  const ticket = await issue(file, feeId, actor);
  assert.deepEqual(await gateway.readRepairProof(ticket, actor), png);
  for (const [table, id, patch] of [[changes, changeId, { proposal: { content: '篡改' } }],
    [collections.idempotency, changeId.slice(0, -7), { standalone: false }],
    [collections.idempotency, feeId.slice(0, -4), { feeVersion: 2 }]]) {
    f.setReadOverride((key, target, row) => key === table && target === id ? { ...row, ...patch } : row);
    try {
      assert.equal((await unchanged(() => send('fee', decide, reviewer))).status, 'rejected');
    } finally {
      f.setReadOverride(undefined);
    }
  }
  const outcome = await send('fee', decide, reviewer);
  assert.equal(outcome.status, 'succeeded');
  assert.equal(f.read(decisionFacts, feeId).decideAllowed, false);
  assert.equal(f.read(trades, tradeId).termsId, result === '同意' ? 'linked-' + feeId : termsId);
  assert.equal(f.read(fees, activeId).state, result === '同意' ? 'superseded' : 'effective');
  assert.equal(f.read(settlements, tradeId).serviceFen, 300);
  assert.equal(f.read(settlements, tradeId).expenseFen, result === '同意' ? 350 : 300);
  assert.equal(await gateway.readRepairProof(ticket, actor), null);
  await recover('fee', decide, reviewer);
  if (result === '拒绝') return;
  const newTicket = await issue(file, feeId, actor);
  const next = propose(undefined, '-next');
  next.payload.baseFeeVersionId = feeId;
  next.payload.items = [{ kind: '服务费', name: '检修', amountYuan: '99994.50' }];
  assert.equal((await unchanged(() => send('fee', next, actor))).status, 'rejected');
  next.payload.items[0].amountYuan = '99994.49';
  const nextId = (await send('fee', next, actor)).value.feeVersionId;
  assert.equal(f.read(decisionFacts, nextId).baseVersion, 2);
  const approve = command(nextId, 'decide', name + '-approve', { decision: '同意' }, 1);
  const response = await send('fee', approve, reviewer);
  assert.equal(response.status, 'succeeded');
  assert.equal(response.value.settlement.serviceFen, 9999749);
  assert.equal(response.value.settlement.expenseFen, 250);
  assert.equal(response.value.settlement.firstEffectiveAt, initial.firstEffectiveAt);
  assert.equal(response.value.settlement.supplementUntil, initial.supplementUntil);
  assert.equal(f.read(fees, feeId).state, 'superseded');
  assert.equal(await gateway.readRepairProof(newTicket, actor), null);
  await recover('fee', decide, reviewer);
  await recover('fee', second, actor);
}

module.exports = { verifyOrdinaryDecisions, verifyRevisionChain };
