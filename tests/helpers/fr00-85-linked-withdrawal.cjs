'use strict';

const assert = require('node:assert/strict');

// Test-only mapping. No route or production port loads this file.
const proofScope = 'synthetic_fr85_proof_scope';
const byEntry = { trade: 'withdrawChange', fee: 'withdraw' };

async function simulate(ctx, input, caller) {
  const { f, changes, fees, trades, stages, termsCollection, settlements, proposalFacts, decisionFacts, grants, outbox,
    collections, appId, environmentId, now, fixtureHash, parseRepairProposalWithdrawal, parseOperationResultQuery,
    readVerifiedInvocationIdentity, resolveAccountIdentity, createIdempotencyDocumentId, claimAccountWriteControl,
    readCloudBaseTransactionDocument: read, requireSingleDocumentAddReceipt } = ctx;
  const command = parseRepairProposalWithdrawal(input);
  const query = parseOperationResultQuery(input);
  const operation = command?.operation ?? (query && query.payload.module + '.' + query.payload.originalOperation);
  const rejected = { status: 'rejected' };
  if (!['trade.withdrawChange', 'fee.withdraw'].includes(operation)) return rejected;
  const isChange = operation === 'trade.withdrawChange';
  const { objectId, requestId } = input;
  const receipts = collections.idempotency;
  return f.writeFixtures(async tx => {
    const identity = await resolveAccountIdentity({
      expectedWechatAppId: appId,
      readVerifiedWechatIdentity: async () => readVerifiedInvocationIdentity(caller, appId, environmentId),
      findWechatAccountBindings: principal => f.readBinding(tx, principal),
    });
    const actor = identity.accountId;
    const target = await read(tx, isChange ? changes : fees, objectId);
    if (!actor || !target || target._id !== objectId || target.authorId !== actor) return rejected;
    const tradeId = target.tradeId;
    const trade = await read(tx, trades, tradeId);
    if (!trade || trade._id !== tradeId || trade.contactAccessVersion !== 1) return rejected;
    const { publisherAccountId: publisher, applicantAccountId: provider } = trade;
    if (publisher === provider || ![publisher, provider].includes(actor)) return rejected;
    const reviewer = actor === publisher ? provider : publisher;
    if (!(isChange ? target.feeVersionId : target.linkedChangeId)) return rejected;
    const change = isChange ? target : await read(tx, changes, target.linkedChangeId);
    const fee = isChange ? await read(tx, fees, target.feeVersionId) : target;
    if (!change || !fee || change.tradeId !== tradeId || fee.tradeId !== tradeId
      || change.kind !== 'content' || change.authorId !== actor || fee.authorId !== actor
      || change.reviewerId !== reviewer || fee.approverId !== reviewer
      || change.feeVersionId !== fee._id || fee.linkedChangeId !== change._id) return rejected;

    const claim = createIdempotencyDocumentId({
      trustedScope: JSON.stringify([actor, objectId]), operation: 'public.' + operation,
      operationKey: command?.operationKey ?? query.payload.originalOperationKey,
    }, f.gatewayConfig.sha256);
    if (!claim.ok) return rejected;
    const receiptId = claim.documentId;
    const prior = await read(tx, receipts, receiptId);
    const value = (version, tradeVersion) => ({ state: '撤回', version, ...(isChange ? { tradeVersion } : {}) });
    if (prior) {
      if (prior._id !== receiptId || !prior.requestId || !prior.withdrawnAt || prior.operation !== operation
        || prior.accountId !== actor || prior.objectId !== objectId
        || prior.tradeId !== tradeId || prior.tradeVersion > trade.version || prior.digest !== fixtureHash([target.version - 1])
        || prior.changeId !== change._id || prior.feeId !== fee._id || prior.changeVersion !== change.version
        || prior.feeVersion !== fee.version || change.expectedFeeVersion !== fee.version - 1
        || [change, fee].some(row => row.state !== 'withdrawn' || row.withdrawnAt !== prior.withdrawnAt)
        || JSON.stringify(prior.value) !== JSON.stringify(value(target.version, prior.tradeVersion))) return rejected;
      if (command && prior.digest !== fixtureHash([command.expectedVersion])) return { ...rejected, code: 'OPERATION_KEY_CONFLICT' };
      const original = { status: 'succeeded', requestId: prior.requestId, value: prior.value };
      return command ? original : { status: 'succeeded', requestId, value: { original } };
    }
    if (!command) return { status: 'unknown' };

    const at = now();
    const facts = await read(tx, proposalFacts, tradeId);
    const binding = await read(tx, decisionFacts, fee._id);
    const stage = await read(tx, stages, fee.stageId);
    if (!facts || !binding || !stage?.activeVersionId || !trade.termsId) return rejected;
    const active = await read(tx, fees, stage.activeVersionId);
    const terms = await read(tx, termsCollection, trade.termsId);
    const settlement = await read(tx, settlements, tradeId);
    const proof = await read(tx, proofScope, fee._id);
    if (!active || !terms || !settlement || trade.state !== 'active' || trade.pendingFeeId !== fee._id || trade.termsId !== change.baseTermsId
      || !Number.isSafeInteger(trade.version + 1) || !Number.isSafeInteger(trade.round) || trade.round < 1
      || target.version !== command.expectedVersion || change.expectedFeeVersion !== fee.version
      || [change, fee].some(row => row.state !== 'pending' || !Number.isSafeInteger(row.version + 1) || row.version < 1
        || (row.expiresAt !== undefined && (!Number.isSafeInteger(row.expiresAt) || row.expiresAt < at)))
      || facts.complete !== true || facts.allowed !== true || facts.tradeId !== tradeId || facts.actor !== actor || facts.reviewer !== reviewer
      || facts.kind !== 'ordinary' || facts.tradeVersion !== trade.version || facts.termsId !== trade.termsId
      || facts.pendingChangeId !== change._id || facts.pendingFeeId !== fee._id
      || binding.complete !== true || binding.decideAllowed !== true || binding.kind !== 'linked-content'
      || binding.tradeId !== tradeId || binding.tradeVersion !== trade.version || binding.termsId !== trade.termsId
      || binding.feeId !== fee._id || binding.feeVersion !== fee.version
      || binding.linkedChangeId !== change._id || binding.linkedChangeVersion !== change.version
      || stage.tradeId !== tradeId || active.tradeId !== tradeId || active.stageId !== stage._id || active.state !== 'effective'
      || terms.tradeId !== tradeId || settlement.termsId !== terms._id
      || proof?.complete !== true || proof.tradeId !== tradeId || proof.round !== trade.round || proof.feeVersionId !== fee._id
      || !Array.isArray(proof.grantIds) || new Set(proof.grantIds).size !== proof.grantIds.length
      || proof.grantIds.some(id => typeof id !== 'string' || !id.trim())) return rejected;

    const revoke = [];
    for (const id of proof.grantIds) {
      const grant = await read(tx, grants, id);
      if (!grant || grant._id !== id || !Number.isSafeInteger(grant.version + 1) || grant.version < 1
        || grant.tradeId !== tradeId || grant.feeVersionId !== fee._id || grant.scope !== '当次凭据'
        || ![publisher, provider].includes(grant.viewerId) || ![publisher, provider].includes(grant.subjectId)
        || grant.viewerId === grant.subjectId || !['生效', '撤销', '过期'].includes(grant.state)) return rejected;
      if (grant.state === '生效') revoke.push(grant);
    }
    await claimAccountWriteControl(tx, actor, f.control);
    await claimAccountWriteControl(tx, reviewer, f.control);
    const update = async (name, row, patch) => {
      assert.equal((await tx.collection(name).doc(row._id).update(patch)).updated, 1);
      assert.deepEqual(await read(tx, name, row._id), { ...row, ...patch });
    };
    for (const [name, row] of [[changes, change], [fees, fee]]) {
      await update(name, row, { state: 'withdrawn', version: row.version + 1, withdrawnAt: at });
    }
    const tradeVersion = trade.version + 1;
    await update(trades, trade, { version: tradeVersion, pendingFeeId: null });
    await update(proposalFacts, facts, { tradeVersion, pendingChangeId: null, pendingFeeId: null, counterpartVersion: null });
    await update(decisionFacts, binding, { decideAllowed: false });
    for (const grant of revoke) {
      await update(grants, grant, { state: '撤销', version: grant.version + 1, revokedAt: at, reason: '费用撤回' });
    }
    for (const [name, row] of [[termsCollection, terms], [fees, active], [stages, stage], [settlements, settlement]]) {
      assert.deepEqual(await read(tx, name, row._id), row);
    }
    const version = target.version + 1;
    const receipt = { _id: receiptId, operation, accountId: actor, objectId, tradeId, requestId, tradeVersion,
      changeId: change._id, feeId: fee._id, changeVersion: change.version + 1, feeVersion: fee.version + 1,
      withdrawnAt: at, digest: fixtureHash([command.expectedVersion]), value: value(version, tradeVersion) };
    const eventKey = 'sel_repair-proposal_' + fixtureHash(['repair-proposal', 1, objectId, version, operation]);
    const event = { _id: 'sel_outbox_' + fixtureHash(['outbox', 1, eventKey, reviewer, 'in-app']), eventKey,
      tradeId, round: trade.round, objectId: trade.objectId, proposalId: objectId, sourceVersion: version,
      receiptId, requestId, recipientId: reviewer, channel: 'in-app', state: 'pending', createdAtMs: at,
      result: 'linked-withdrawn', summary: '对方已撤回关联的履约内容和费用方案' };
    for (const [name, row] of [[receipts, receipt], [outbox, event]]) {
      const added = await tx.collection(name).add(row);
      assert.equal(requireSingleDocumentAddReceipt(added, 'transaction').documentId, row._id);
    }
    return { status: 'succeeded', requestId, value: receipt.value };
  }).catch(error => {
    if (error.code === 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN') return { status: 'unknown' };
    throw error;
  });
}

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
          items: [{ kind: '服务费', name: '人工', amountYuan: '1.00' }], ...(ids.trade ? { linkedChangeId: ids.trade } : {}) } };
    const result = await send(module, request, author);
    assert.equal(result.status, 'succeeded');
    ids[module] = result.value.changeId ?? result.value.feeVersionId;
    proposals.push({ module, request, result });
  }
  const change = f.read(changes, ids.trade);
  const fee = f.read(fees, ids.fee);
  assert.deepEqual([change.version, fee.version], first === 'trade' ? [2, 1] : [1, 2]);
  const bound = f.read(trades, tradeId);
  // FR00-81's fixture leaves proposalFacts at the first proposal. Supply a fresh trusted snapshot for this experiment.
  f.seed(proposalFacts, tradeId, { ...f.read(proposalFacts, tradeId), tradeVersion: bound.version,
    pendingChangeId: change._id, pendingFeeId: fee._id, counterpartVersion: null });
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
  const add = (suffix, patch, inScope = false) => {
    const id = fee._id + '-' + suffix;
    f.seed(grants, id, { ...base, ...patch });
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
  f.seed(proofScope, fee._id, { complete: true, tradeId: bound._id, round: bound.round, feeVersionId: fee._id, grantIds });
}

async function verifyLinkedWithdrawal(ctx) {
  const { f, trades, changes, fees, stages, settlements, termsCollection, proposalFacts, decisionFacts,
    collections, tables, grants, outbox, send, lookup, visitor, invocation, applicant, now, latch } = ctx;
  const receipts = collections.idempotency;
  const snapshot = () => [f.businessState(), ...[changes, fees, stages, settlements, termsCollection,
    proposalFacts, decisionFacts, proofScope, receipts, tables.controls].map(name => f.all(name))];
  const query = (module, request, caller) => simulate(ctx, { protocolVersion: 1, requestId: 'query85',
    objectId: request.objectId, operation: 'getResult', payload: { module, originalOperation: request.operation,
      originalOperationKey: request.operationKey } }, caller);
  const verify = async (first, entry, author) => {
    const state = await prepare(ctx, '85-' + first + '-' + entry + author.openId, first, author);
    const { reviewer, recipient, bound, change, fee, requests, proposals, decide, activeVersionId } = state;
    seedProof(ctx, state, first !== entry || author === invocation);
    const request = requests[entry];
    const withdraw = (input = request, caller = author) => simulate(ctx, input, caller);
    const before = snapshot();
    const original = () => [f.read(termsCollection, bound.termsId), f.read(fees, activeVersionId),
      f.read(stages, fee.stageId), f.read(settlements, bound._id)];
    const agreement = original();
    const historic = [...f.all(receipts), ...f.all(outbox)];
    const oldGrants = f.all(grants);
    const pending = f.read(proposalFacts, bound._id);
    const binding = f.read(decisionFacts, fee._id);
    const scope = f.read(proofScope, fee._id);
    for (const module of ['trade', 'fee']) {
      assert.equal((await send(module, requests[module], author)).status, 'rejected');
    }
    const stale = { ...requests[first], expectedVersion: 1 };
    assert.equal((await send(first, stale, author)).status, 'rejected');
    assert.equal((await withdraw(stale)).status, 'rejected');
    for (const caller of [reviewer, visitor, { ...author, environmentId: 'wrong' }]) {
      assert.equal((await withdraw(request, caller)).status, 'rejected');
      assert.equal((await query(entry, request, caller)).status, 'rejected');
    }
    assert.equal((await withdraw({ ...request, payload: { feeId: fee._id } })).status, 'rejected');
    for (const [name, id, patch] of [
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
    f.setReadOverride((name, id, row) => name === fees && id === fee._id && row.state === 'withdrawn'
      ? { ...row, linkedChangeId: 'other' } : row);
    await assert.rejects(withdraw(), { code: 'ERR_ASSERTION' });
    f.setReadOverride(undefined);
    assert.deepEqual(snapshot(), before);
    for (const name of [tables.controls, changes, fees, trades, proposalFacts, decisionFacts, ...(scope.grantIds.length ? [grants] : [])]) {
      f.failUpdate(name, 0);
      await assert.rejects(withdraw(), name === tables.controls ? /ACCOUNT_WRITE_CONTROL_UNCONFIRMED/ : { code: 'ERR_ASSERTION' });
      f.failUpdate(undefined);
      assert.deepEqual(snapshot(), before);
    }
    for (const name of [receipts, outbox]) {
      f.failInsert(name);
      await assert.rejects(withdraw());
      f.failInsert(undefined);
      assert.deepEqual(snapshot(), before);
    }
    f.onCommit(() => { f.onCommit(undefined); return true; });
    assert.equal((await withdraw()).status, 'unknown');
    const committed = snapshot();
    const receipt = f.all(receipts).at(-1);
    f.setReadOverride((name, id, row) => name === receipts && id === receipt._id ? { ...row, feeVersion: 99 } : row);
    assert.equal((await query(entry, request, author)).status, 'rejected');
    f.setReadOverride(undefined);
    const offset = f.calls.length;
    const result = (await query(entry, request, author)).value.original;
    assert.deepEqual(result, { status: 'succeeded', requestId: request.requestId, value: { state: '撤回',
      version: request.expectedVersion + 1, ...(entry === 'trade' ? { tradeVersion: bound.version + 1 } : {}) } });
    assert.deepEqual(await withdraw({ ...request, requestId: 'replay' }), result);
    assert.equal((await withdraw({ ...request, expectedVersion: request.expectedVersion + 1 })).code, 'OPERATION_KEY_CONFLICT');
    assert.equal((await query(entry, request, reviewer)).status, 'rejected');
    for (const { module, request: proposal, result: initial } of proposals) {
      assert.deepEqual((await lookup(module, bound._id, proposal.operation, proposal.operationKey, author)).value.original, initial);
      assert.deepEqual(await send(module, { ...proposal, requestId: 'retry' }, author), initial);
    }
    assert.equal(f.calls.slice(offset).some(call => ['database.insertDocument', 'database.modifyDocument'].includes(call.action)), false);
    assert.equal((await send('fee', decide, reviewer)).status, 'rejected');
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
  };
  for (const first of ['trade', 'fee']) {
    for (const entry of ['trade', 'fee']) {
      for (const author of [invocation, applicant]) await verify(first, entry, author);
    }
    for (const pair of [['trade', 'fee'], ['trade', 'decide'], ['fee', 'decide']]) {
      for (const [loser, winner] of [pair, [...pair].reverse()]) {
        const state = await prepare(ctx, '85-race-' + first + loser + winner, first, invocation);
        seedProof(ctx, state, false);
        const { bound, fee, change, requests, reviewer, decide } = state;
        const run = entry => entry === 'decide' ? send('fee', decide, reviewer) : simulate(ctx, requests[entry], invocation);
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

module.exports = { verifyLinkedWithdrawal };
