'use strict';

const assert = require('node:assert/strict');

// Test-only mapping. No route or production port loads this file.
const proofScope = 'synthetic_fr85_proof_scope';
const byEntry = { trade: 'withdrawChange', fee: 'withdraw' };

async function prepare(ctx, name, first, author) {
  const { f, journey, invocation, applicant, owner, trades, fees, changes, stages, settlements, proposalFacts, send } = ctx;
  const reviewer = author === invocation ? applicant : invocation;
  const actor = author === invocation ? owner : 'applicant';
  const recipient = actor === owner ? 'applicant' : owner;
  const { tradeId, termsId } = await journey(name);
  const trade = f.read(trades, tradeId);
  const stageId = 'stage-' + tradeId;
  const activeVersionId = 'active-' + tradeId;
  f.seed(stages, stageId, { tradeId, activeVersionId });
  f.seed(fees, activeVersionId, { tradeId, stageId, version: 1, state: 'effective', serviceFen: 50, expenseFen: 0 });
  f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', serviceFen: 50 });
  f.seed(proposalFacts, tradeId, { tradeId, termsId, actor, reviewer: recipient, tradeVersion: trade.version,
    complete: true, allowed: true, kind: 'ordinary', pendingChangeId: null, pendingFeeId: null, counterpartVersion: null, otherStagesFen: 0 });
  const proposals = [];
  const ids = {};
  for (const module of [first, first === 'trade' ? 'fee' : 'trade']) {
    const key = name + '-' + module;
    const request = { protocolVersion: 1, requestId: key, operationKey: key, objectId: tradeId,
      expectedVersion: f.read(trades, tradeId).version, operation: module === 'trade' ? 'proposeChange' : 'propose',
      payload: module === 'trade' ? { baseTermsId: termsId, proposal: { content: '合成履约文本' },
        ...(ids.fee ? { linkedFeeVersionId: ids.fee } : {}) }
        : { stageId, baseFeeVersionId: activeVersionId, name: '工时', willingToAdvance: false,
          items: [{ kind: '实际支出', name: '材料', amountYuan: '1.00' }], ...(ids.trade ? { linkedChangeId: ids.trade } : {}) } };
    const result = await send(module, request, author);
    assert.equal(result.status, 'succeeded');
    ids[module] = result.value.changeId ?? result.value.feeVersionId;
    proposals.push({ module, request, result });
  }
  const change = f.read(changes, ids.trade);
  const fee = f.read(fees, ids.fee);
  assert.deepEqual([change.version, fee.version], first === 'trade' ? [2, 1] : [1, 2]);
  const bound = f.read(trades, tradeId);
  assert.deepEqual([f.read(proposalFacts, tradeId).pendingChangeId, f.read(proposalFacts, tradeId).pendingFeeId], [change._id, fee._id]);
  const requests = {};
  for (const module of ['trade', 'fee']) {
    const key = name + '-withdraw-' + module;
    requests[module] = { protocolVersion: 1, requestId: key, operationKey: key, objectId: ids[module],
      operation: byEntry[module], expectedVersion: module === 'trade' ? change.version : fee.version, payload: {} };
  }
  const decide = { ...requests.fee, operation: 'decide', payload: { decision: '同意', linkedChangeVersion: change.version } };
  return { author, reviewer, actor, recipient, proposals, bound, change, fee, requests, decide, activeVersionId };
}

function seedProof(ctx, state, withGrants) {
  const { f, grants } = ctx;
  const { bound, fee, actor, recipient, activeVersionId } = state;
  const base = { tradeId: bound._id, feeVersionId: fee._id, scope: '当次凭据',
    viewerId: recipient, subjectId: actor, state: '生效', version: 1 };
  const grantIds = [];
  const proofId = 'proof-' + fee._id;
  const add = (suffix, patch, inScope = false) => {
    const id = fee._id + '-' + suffix;
    f.seed(grants, id, { ...base, proofId, ...patch });
    if (inScope) grantIds.push(id);
  };
  if (withGrants) {
    add('forward', {}, true);
    add('reverse', { viewerId: actor, subjectId: recipient }, true);
    add('expired', { state: '过期' }, true);
    add('revoked', { state: '撤销' }, true);
  }
  add('active', { feeVersionId: activeVersionId });
  add('history', { feeVersionId: 'old-' + fee._id });
  add('other', { tradeId: 'other-' + bound._id, feeVersionId: 'other-' + fee._id });
  add('address', { scope: '履约地址' });
  add('contact', { scope: '交易联系' });
  f.seed(ctx.stages, fee.stageId, { ...f.read(ctx.stages, fee.stageId), historyIds: [fee._id] });
  f.seed(ctx.fees, fee._id, { ...fee, revision: 2, items: [{ ...fee.items[0], proofIds: [proofId] }] });
  state.fee = f.read(ctx.fees, fee._id);
  f.seed(proofScope, fee._id, { complete: true, tradeId: bound._id, round: bound.round, feeVersionId: fee._id, grantIds });
}

async function verifyLinkedWithdrawal(ctx) {
  const { f, trades, changes, fees, stages, settlements, termsCollection, proposalFacts, decisionFacts,
    collections, tables, grants, outbox, notices, send, lookup, deliver, list, visitor, invocation, applicant, now, latch, fixtureHash } = ctx;
  const receipts = collections.idempotency;
  const snapshot = () => [f.businessState(), ...[changes, fees, stages, settlements, termsCollection,
    proposalFacts, decisionFacts, proofScope, receipts, tables.controls].map(name => f.all(name))];
  const query = (module, request, caller) => lookup(module, request.objectId, request.operation, request.operationKey, caller);
  const verify = async (first, entry, author) => {
    const state = await prepare(ctx, '86-' + first + '-' + entry + author.openId, first, author);
    seedProof(ctx, state, first !== entry || author === invocation);
    const { reviewer, recipient, bound, change, fee, requests, proposals, decide, activeVersionId } = state;
    const request = requests[entry];
    const withdraw = (input = request, caller = author) => send(entry, input, caller);
    const before = snapshot();
    const original = () => [f.read(termsCollection, bound.termsId), f.read(fees, activeVersionId),
      f.read(stages, fee.stageId), f.read(settlements, bound._id)];
    const agreement = original();
    const historic = [...f.all(receipts), ...f.all(outbox)];
    const [firstReceipt, bindingReceipt] = f.all(receipts).filter(row => row.objectId === bound._id);
    const oldGrants = f.all(grants);
    const pending = f.read(proposalFacts, bound._id);
    const binding = f.read(decisionFacts, fee._id);
    const scope = f.read(proofScope, fee._id);
    const history = caller => send('fee', { protocolVersion: 1, requestId: 'history', objectId: fee.stageId, operation: 'history', payload: {} }, caller);
    for (const caller of [author, reviewer]) {
      const item = (await history(caller)).value.items[0];
      assert.equal(item.items[0].proofIds?.length ?? 0, scope.grantIds.length ? 1 : 0);
    }
    assert.equal((await history(visitor)).status, 'rejected');
    const stale = { ...requests[first], expectedVersion: 1 };
    assert.equal((await send(first, stale, author)).status, 'rejected');
    for (const caller of [reviewer, visitor, { ...author, environmentId: 'wrong' }]) {
      assert.equal((await withdraw(request, caller)).status, 'rejected');
      assert.equal((await query(entry, request, caller)).status, 'rejected');
    }
    assert.equal((await withdraw({ ...request, payload: { feeId: fee._id } })).status, 'rejected');
    for (const [name, id, patch] of [
      [changes, change._id, { proposal: { ...change.proposal, address: 'other' } }],
      [changes, change._id, { proposal: { ...change.proposal, dueAt: now() } }],
      [changes, change._id, { imageIds: ['other'] }], [changes, change._id, { expiresAt: now() }],
      [fees, fee._id, { round: bound.round + 1 }], [fees, fee._id, { serviceFen: 1 }],
      [fees, fee._id, { items: [{ ...fee.items[0], amountFen: 0 }] }],
      [stages, fee.stageId, { tradeId: 'other' }], [stages, fee.stageId, { activeVersionId: null }],
      [settlements, bound._id, { termsId: 'other' }], [trades, bound._id, { openObjectionId: 'other' }],
      [trades, bound._id, { state: 'ended' }], [trades, bound._id, { pendingExtensionId: 'other' }],
      [proposalFacts, bound._id, { kind: 'supplement' }], [proposalFacts, bound._id, { counterpartVersion: 1 }],
      [decisionFacts, fee._id, { decideAllowed: false }], [decisionFacts, fee._id, { complete: false }],
      [receipts, firstReceipt._id, { standalone: false }], [receipts, bindingReceipt._id, { feeVersion: 9 }],
      [changes, change._id, { expectedFeeVersion: fee.version + 1 }], [fees, fee._id, { linkedChangeId: 'other' }],
      [fees, fee._id, { authorId: 'other' }], [changes, change._id, { reviewerId: 'other' }], [fees, fee._id, { expiresAt: now() - 1 }],
      [trades, bound._id, { pendingFeeId: 'other' }], [proposalFacts, bound._id, { pendingChangeId: 'other' }],
      [decisionFacts, fee._id, { linkedChangeVersion: change.version - 1 }], [proofScope, fee._id, { complete: false }],
      [proofScope, fee._id, { grantIds: ['missing'] }], [proofScope, fee._id, { grantIds: [fee._id + '-other'] }],
      [proofScope, fee._id, { grantIds: [fee._id + '-active'] }], [proofScope, fee._id, { grantIds: [fee._id + '-address'] }],
      [proofScope, fee._id, { round: bound.round + 1 }], [proofScope, fee._id, null], [proofScope, fee._id, { grantIds: ['x', 'x'] }],
      ...['viewerId', 'subjectId', 'tradeId', 'feeVersionId'].filter(() => scope.grantIds.length)
        .map(key => [grants, scope.grantIds[0], { [key]: 'other' }]),
    ]) {
      f.setReadOverride((n, key, row) => n === name && key === id ? patch ? { ...row, ...patch } : false : row);
      assert.equal((await withdraw()).status, 'rejected', name + JSON.stringify(patch));
      f.setReadOverride(undefined);
    }
    assert.deepEqual(snapshot(), before);
    for (const table of [changes, fees, trades, proposalFacts, decisionFacts, proofScope, termsCollection, stages,
      settlements, receipts, ...(scope.grantIds.length ? [grants] : [])]) {
      f.setReadOverride((name, id, row) => name === table && row && f.calls.some(call =>
        call.transactionId === f.calls.at(-1).transactionId && call.name === decisionFacts && call.action === 'database.modifyDocument')
        ? { ...row, tradeId: 'other' } : row);
      assert.equal((await withdraw()).status, 'unknown', table);
      f.setReadOverride(undefined);
      assert.deepEqual(snapshot(), before);
    }
    for (const name of [tables.controls, changes, fees, trades, proposalFacts, decisionFacts, ...(scope.grantIds.length ? [grants] : [])]) {
      f.failUpdate(name, 0);
      assert.equal((await withdraw()).status, 'unknown');
      f.failUpdate(undefined);
      assert.deepEqual(snapshot(), before);
    }
    for (const name of [receipts, outbox]) {
      f.failInsert(name);
      assert.equal((await withdraw()).status, 'unknown');
      f.failInsert(undefined);
      assert.deepEqual(snapshot(), before);
    }
    f.onCommit(() => { f.onCommit(undefined); return true; });
    assert.equal((await withdraw()).status, 'unknown');
    const committed = snapshot();
    const receipt = f.all(receipts).at(-1);
    for (const [table, key, patch] of [
      [receipts, receipt._id, { feeVersion: 99 }], [receipts, receipt._id, { changeVersion: 99 }],
      [receipts, receipt._id, { changeId: 'other' }], [receipts, receipt._id, { feeId: 'other' }],
      [receipts, receipt._id, { digest: 'other' }], [receipts, receipt._id, { round: bound.round + 1 }],
      [changes, change._id, { expectedFeeVersion: 99 }], [fees, fee._id, { state: 'pending' }],
    ]) {
      f.setReadOverride((name, id, row) => name === table && id === key ? { ...row, ...patch } : row);
      assert.equal((await query(entry, request, author)).status, 'rejected');
      assert.equal((await withdraw()).status, 'rejected');
      f.setReadOverride(undefined);
    }
    const offset = f.calls.length;
    const result = (await query(entry, request, author)).value.original;
    assert.deepEqual(result, { status: 'succeeded', requestId: request.requestId, value: { state: '撤回',
      version: request.expectedVersion + 1, ...(entry === 'trade' ? { tradeVersion: bound.version + 1 } : {}) } });
    assert.deepEqual(await withdraw({ ...request, requestId: 'replay' }), result);
    assert.equal((await withdraw({ ...request, expectedVersion: request.expectedVersion + 1 })).error.code, 'OPERATION_KEY_CONFLICT');
    assert.equal((await query(entry, request, reviewer)).status, 'rejected');
    for (const { module, request: proposal, result: initial } of proposals) {
      assert.deepEqual((await lookup(module, bound._id, proposal.operation, proposal.operationKey, author)).value.original, initial);
      assert.deepEqual(await send(module, { ...proposal, requestId: 'retry' }, author), initial);
    }
    assert.equal(f.calls.slice(offset).some(call => ['database.insertDocument', 'database.modifyDocument'].includes(call.action)), false);
    assert.equal((await send('fee', decide, reviewer)).status, 'rejected');
    const other = entry === 'fee' ? 'trade' : 'fee';
    assert.equal((await send(other, requests[other], author)).status, 'rejected');
    assert.deepEqual(snapshot(), committed);
    assert.deepEqual(original(), agreement);
    for (const [name, row] of [[changes, change], [fees, fee]]) {
      assert.deepEqual(f.read(name, row._id), { ...row, state: 'withdrawn', version: row.version + 1, withdrawnAt: now() });
    }
    assert.deepEqual(f.read(trades, bound._id), { ...bound, version: bound.version + 1, pendingFeeId: null });
    assert.deepEqual(f.read(proposalFacts, bound._id), { ...pending, tradeVersion: bound.version + 1, pendingFeeId: null, pendingChangeId: null });
    assert.deepEqual(f.read(decisionFacts, fee._id), { ...binding, decideAllowed: false });
    assert.deepEqual(f.all(grants), oldGrants.map(row => scope.grantIds.includes(row._id) && row.state === '生效'
      ? { ...row, version: row.version + 1, state: '撤销', revokedAt: now(), reason: '费用撤回' } : row));
    assert.deepEqual([...f.all(receipts).slice(0, -1), ...f.all(outbox).slice(0, -1)], historic);
    const event = f.all(outbox).at(-1);
    assert.deepEqual([event.recipientId, event.channel, event.proposalId, event.sourceVersion, event.receiptId],
      [recipient, 'in-app', request.objectId, result.value.version, f.all(receipts).at(-1)._id]);
    assert.doesNotMatch(JSON.stringify(event), /proofIds|grantIds|履约文本|serviceFen|expenseFen/);
    assert.equal(event.result, 'linked-withdrawn');
    assert.equal(event.eventKey, 'sel_repair-proposal_' + fixtureHash(['repair-proposal', 1, request.objectId, result.value.version, entry + '.' + request.operation]));
    assert.deepEqual([receipt.changeId, receipt.feeId, receipt.changeVersion, receipt.feeVersion],
      [change._id, fee._id, change.version + 1, fee.version + 1]);
    for (const caller of [author, reviewer]) {
      const item = (await history(caller)).value.items[0];
      assert.equal(item.state, '撤回');
      assert.equal(item.version, fee.version + 1);
      assert.equal(item.items[0].proofIds, undefined);
    }
    const wrongPair = entry === 'trade' ? { feeId: 'idem_v1_' + 'a'.repeat(64) + '_fee' }
      : { changeId: 'idem_v1_' + 'a'.repeat(64) + '_change' };
    for (const patch of [wrongPair, { changeVersion: 99 }, { feeVersion: 99 }, { operation: 'fee.decide' }, { digest: 'other' },
      { round: bound.round + 1 }, { accountId: recipient }, { objectId: 'other' }]) {
      f.setReadOverride((name, id, row) => name === receipts && id === receipt._id ? { ...row, ...patch } : row);
      assert.notEqual(await deliver(event._id), 'delivered');
      f.setReadOverride(undefined);
    }
    f.setReadOverride((name, id, row) => name === receipts && id === bindingReceipt._id ? { ...row, feeVersion: 99 } : row);
    assert.notEqual(await deliver(event._id), 'delivered');
    assert.equal((await query(entry, request, author)).status, 'rejected');
    f.setReadOverride(undefined);
    const events = f.all(outbox).filter(row => [change._id, fee._id].includes(row.proposalId));
    assert.equal(events.length, 3);
    for (const item of events.reverse()) {
      assert.equal(await deliver(item._id), 'delivered');
      assert.equal(await deliver(item._id), 'replayed');
      const rows = f.all(notices).filter(row => row.intentId === item._id);
      assert.equal(rows.length, 1);
      const visible = async caller => (await list(caller)).value.items.find(n => n.noticeId === rows[0]._id);
      const notice = await visible(reviewer);
      assert.equal(notice.template, item.result);
      if (item._id === event._id) assert.equal(notice.summary, '对方已撤回关联的履约内容和费用方案');
      assert.equal(await visible(author), undefined);
      assert.equal(await visible(visitor), undefined);
      const read = { protocolVersion: 1, requestId: 'read-86', objectId: notice.noticeId, operation: 'read',
        operationKey: 'read-86', expectedVersion: 1, payload: {} };
      assert.equal((await send('notification', read, author)).status, 'rejected');
      assert.equal((await send('notification', read, reviewer)).status, 'succeeded');
      assert.equal(await deliver(item._id), 'replayed');
      assert.equal((await visible(reviewer)).version, 2);
    }
  };
  for (const first of ['trade', 'fee']) {
    for (const entry of ['trade', 'fee']) {
      for (const author of [invocation, applicant]) await verify(first, entry, author);
    }
    for (const pair of [['trade', 'fee'], ['trade', 'decide'], ['fee', 'decide']]) {
      for (const [loser, winner] of [pair, [...pair].reverse()]) {
        const state = await prepare(ctx, '86-race-' + first + loser + winner, first, invocation);
        seedProof(ctx, state, false);
        const { bound, fee, change, requests, reviewer, decide } = state;
        const run = entry => entry === 'decide' ? send('fee', decide, reviewer) : send(entry, requests[entry], invocation);
        const paused = latch(), resume = latch();
        const count = f.all(receipts).length;
        const notices = f.all(outbox).length;
        f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
        const losing = run(loser);
        await Promise.race([paused.waiting, losing.then(() => assert.fail('Expected two competing transactions'))]);
        try {
          assert.equal((await run(winner)).status, 'succeeded');
        } finally {
          resume.release();
        }
        assert.equal((await losing).status, 'unknown');
        assert.equal(f.all(receipts).length, count + 1);
        assert.equal(f.all(outbox).length, notices + (winner === 'decide' ? 2 : 1));
        assert.equal(f.read(trades, bound._id).version, bound.version + 1);
        assert.equal(f.read(trades, bound._id).pendingFeeId, null);
        assert.equal(f.read(changes, change._id).state, winner === 'decide' ? 'approved' : 'withdrawn');
        assert.equal(f.read(fees, fee._id).state, winner === 'decide' ? 'effective' : 'withdrawn');
        const lost = loser === 'decide' ? await lookup('fee', fee._id, 'decide', decide.operationKey, reviewer)
          : await query(loser, requests[loser], invocation);
        assert.equal(lost.status, 'unknown');
      }
    }
  }
}

module.exports = { verifyLinkedWithdrawal, proofScope };
