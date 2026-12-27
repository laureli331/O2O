'use strict';

const assert = require('node:assert/strict');
const { command, png, standaloneChecks, standaloneStage } = require('./fr00-89-standalone-proof.cjs');

// The candidate owns identity, version checks, transaction boundaries, receipts and notices.
// Only this fixture supplies the missing trusted decision facts and their atomic transitions.
function decisionPorts(ctx) {
  const { fee, add, read, trades, fees, decisionFacts, proposalFacts, collections, grants, revokeGrants,
    fixtureHash, runtime, proofFiles, rules, now } = ctx;
  const { proposal } = fee;
  const proofPorts = {
    proposal, readReceipt: (tx, id) => read(tx, collections.idempotency, id),
    readContactVersion: runtime.publicRepair.readContactVersion,
    sha256: value => require('node:crypto').createHash('sha256').update(value).digest('hex'),
  };
  const update = async (tx, table, id, patch) => (await tx.collection(table).doc(id).update(patch)).updated === 1;
  const close = (tx, id) => update(tx, decisionFacts, id, { decideAllowed: false });

  async function checkProof(tx, trade, row) {
    const ids = row.items.flatMap(line => line.proofIds ?? []);
    if (!ids.length) return (await proposal.linkedWithdrawal.readProofScope(tx, row._id)) === null ? [] : null;
    const evidence = await rules.proofGrants(proposal.linkedWithdrawal, tx, trade, row._id, row.authorId, row.approverId);
    if (!evidence || !rules.matchesUploadedProofs(row, evidence)) return null;
    for (const { grant } of evidence.grants) {
      const contact = await proofPorts.readContactVersion(tx, grant.subjectId);
      if (contact?.contactVersion !== grant.contactVersion || contact.active !== true) return null;
    }
    for (const id of ids) {
      const file = await proofFiles.readFile(tx, id);
      if (file?.tradeId !== trade._id || file.round !== trade.round || file.feeVersionId !== row._id
        || file.ownerId !== row.authorId || file.state !== '可用' || file.safetyState !== '通过'
        || file.purpose !== '交易凭据' || file.visibility !== '按对象授权' || file.version !== 4
        || file.storageRef !== 'private/' + id || !/^[a-f0-9]{64}$/.test(file.contentDigest)) return null;
    }
    return evidence.grants;
  }

  async function current(tx, tradeId, feeId) {
    const facts = await fee.readDecisionFacts(tx, tradeId, feeId);
    const trade = await read(tx, trades, tradeId);
    const row = await fee.readFee(tx, feeId);
    const source = await proposal.readFacts(tx, tradeId);
    if (!facts || !row || !trade || !source || facts._id !== feeId || facts.feeId !== feeId
      || facts.tradeId !== tradeId || facts.tradeVersion !== trade.version || facts.feeVersion !== row.version
      || facts.termsId !== trade.termsId || facts.complete !== true || facts.decideAllowed !== true
      || facts.stageId !== row.stageId || facts.detailDigest !== fixtureHash(row.items)
      || trade.pendingFeeId !== feeId || trade.state !== 'active' || row.tradeId !== tradeId || row.state !== 'pending'
      || source.tradeId !== tradeId || source.termsId !== trade.termsId || source.tradeVersion !== trade.version
      || source.kind !== 'ordinary' || source.complete !== true || source.allowed !== true
      || source.pendingFeeId !== feeId || source.actor !== row.authorId || source.reviewer !== row.approverId
      || source.pendingChangeId !== (row.linkedChangeId ?? null)
      || source.counterpartVersion !== (row.linkedChangeId ? null : row.version)
      || facts.kind !== (row.linkedChangeId ? 'linked-content' : 'independent-ordinary')) return null;
    const stage = await fee.readStage(tx, row.stageId);
    const active = await fee.readFee(tx, facts.baseFeeVersionId);
    const settlement = await fee.readSettlement(tx, tradeId);
    if (stage?.tradeId !== tradeId || stage.activeVersionId !== facts.baseFeeVersionId
      || active?.state !== 'effective' || active.tradeId !== tradeId || active.stageId !== stage._id
      || active.version !== facts.baseVersion || settlement?.termsId !== trade.termsId
      || settlement.tradeId !== tradeId || settlement.serviceFen !== active.serviceFen
      || settlement.expenseFen !== active.expenseFen) return null;
    const receipt = await proofPorts.readReceipt(tx, feeId.slice(0, -4));
    if (receipt?.operation !== 'fee.propose' || receipt.standalone !== true || receipt.accountId !== row.authorId
      || receipt.feeVersionId !== feeId || receipt.stageId !== row.stageId || receipt.objectId !== tradeId
      || receipt.serviceFen !== row.serviceFen || receipt.expenseFen !== row.expenseFen
      || receipt.tradeVersion !== trade.version - (row.linkedChangeId ? 1 : 0)) return null;
    const nextGrants = await checkProof(tx, trade, row);
    const oldGrants = await checkProof(tx, trade, active);
    if (!nextGrants || !oldGrants || receipt.proofDigest !== (nextGrants.length ? facts.detailDigest : undefined)) return null;
    if (nextGrants.length && !row.linkedChangeId && !await rules.standaloneProofs(proofPorts, tx, trade, row, now(), source)) return null;
    return { trade, row, active, nextGrants, oldGrants };
  }

  return {
    ...fee,
    proposal: {
      ...proposal,
      async createFirst(tx, input) {
        const { proposal: request, proposalId: feeId } = input;
        const created = await proposal.createFirst(tx, input);
        if (created !== 1 || request.operation !== 'fee.propose') return created;
        const trade = await read(tx, trades, request.objectId);
        const base = await fee.readFee(tx, request.baseFeeVersionId);
        return Number(await add(tx, decisionFacts, { _id: feeId, feeId, tradeId: trade._id, tradeVersion: trade.version,
          termsId: trade.termsId, stageId: request.stageId, baseFeeVersionId: base._id, baseVersion: base.version,
          detailDigest: fixtureHash(request.items), feeVersion: 1, complete: true, decideAllowed: true, kind: 'independent-ordinary' }));
      },
      async withdrawFirst(tx, input) {
        if (input.operation !== 'fee.withdraw') return proposal.withdrawFirst(tx, input);
        if (!await current(tx, input.tradeId, input.proposalId) || await proposal.withdrawFirst(tx, input) !== 1) return 0;
        return Number(await close(tx, input.proposalId));
      },
      async bind(tx, input) {
        if (input.proposal.operation !== 'trade.proposeChange') return proposal.bind(tx, input);
        if (!await current(tx, input.proposal.objectId, input.feeId)) return 0;
        return proposal.bind(tx, input, (tx, table, { _id, ...facts }) => update(tx, table, _id, facts));
      },
    },
    async applyDecision(tx, input) {
      const { feeId, tradeId, at } = input;
      const evidence = await current(tx, tradeId, feeId);
      if (!evidence) return 0;
      const { row, active, trade, nextGrants, oldGrants } = evidence;
      const approved = input.decision === '同意';
      if (await fee.applyDecision(tx, input, { ...row, termsId: trade.termsId }) !== 1) return 0;
      if (approved && !await update(tx, fees, active._id, { state: 'superseded', version: active.version + 1 })) return 0;
      const revoke = approved ? oldGrants : nextGrants;
      if (!await revokeGrants(tx, revoke, at, approved ? '费用替换' : '费用拒绝')) return 0;
      const next = await read(tx, trades, tradeId);
      if (!await update(tx, proposalFacts, tradeId, { tradeVersion: next.version, termsId: next.termsId,
        pendingFeeId: null, pendingChangeId: null, counterpartVersion: null }) || !await close(tx, feeId)) return 0;
      if ((await fee.readDecisionFacts(tx, tradeId, feeId))?.decideAllowed !== false) return 0;
      for (const { id, version } of revoke) {
        const grant = await read(tx, grants, id);
        if (grant?.state !== '撤销' || grant.version !== version + 1 || grant.revokedAt !== at) return 0;
      }
      return 1;
    },
  };
}

async function runCase(scene, actor, decision, oldProof, withProof, rival, first) {
  const { f, gateway, send, lookup, visitor, trades, fees, changes, stages, settlements, proposalFacts,
    decisionFacts, collections, grants, files, proofScope, outbox, termsCollection, latch, deliver } = scene;
  const { unchanged, rollback, recover, issue, history } = standaloneChecks(scene);
  const receipts = collections.idempotency;
  const fail = async (run, table) => rollback(async () => assert.equal((await run()).status, 'unknown'), table,
    table !== receipts && table !== outbox && table !== changes);
  const reject = async run => assert.equal((await unchanged(run)).status, 'rejected');
  const loseResponse = () => f.onCommit(() => { f.onCommit(undefined); return true; });

  const name = ['91', actor.openId, decision === '同意' ? 'yes' : 'no', oldProof ? 'old' : 'none',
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
  if (withProof) missing.push([proofScope, feeId, { complete: false }], [proofScope, feeId, { grantIds: [] }],
    [grants, feeId + '_proof_0', { state: '撤销' }], [files, fileId, { feeVersionId: activeId }],
    [receipts, feeId.slice(0, -4), { proofDigest: undefined }]);
  for (const [table, id, patch] of missing) {
    f.setReadOverride((key, target, value) => key === table && target === id ? { ...value, ...patch } : value);
    try {
      assert.notEqual((await unchanged(actions.decide)).status, 'succeeded');
    } finally {
      f.setReadOverride(undefined);
    }
  }
  for (const table of [decisionFacts, fees, trades, settlements, proposalFacts, receipts, outbox]) await fail(actions.decide, table);
  if (decision === '同意') await fail(actions.decide, stages);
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
      tradeVersion: trade.version + 2, linkedChangeId: changeId, linkedChangeVersion: 1 });
    assert.deepEqual(f.all(grants).filter(g => g.tradeId === tradeId), grantsBefore);
    await reject(actions.decide);
    await reject(() => send('fee', { ...decide, expectedVersion: 2 }, reviewer));
    const linked = command(feeId, 'decide', name + '-linked', { decision, linkedChangeVersion: 1 }, 2);
    await reject(() => send('fee', { ...linked, payload: { decision, linkedChangeVersion: 2 } }, reviewer));
    const apply = () => send('fee', linked, reviewer);
    await fail(apply, decisionFacts);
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

async function verifyOrdinaryDecisions(ctx, actor) {
  const { bind, proofFiles } = ctx;
  const gateway = bind({ fee: decisionPorts(ctx), proofFiles });
  const send = (module, request, caller) => gateway.cloud({ module, request }, caller);
  const lookup = (module, objectId, operation, originalOperationKey, caller) => send('operation',
    { protocolVersion: 1, requestId: 'lookup91', objectId, operation: 'getResult',
      payload: { module, originalOperation: operation, originalOperationKey } }, caller);
  const scene = { ...ctx, send, lookup, gateway };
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

module.exports = { verifyOrdinaryDecisions };
