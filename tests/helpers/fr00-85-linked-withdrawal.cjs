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
    const grant = { ...base, proofId, grantedAt: ctx.now(), ...patch };
    f.seed(grants, id, { ...grant, contactVersion: f.read(ctx.contactVersions, grant.subjectId).contactVersion });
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
  f.seed(ctx.files, proofId, { tradeId: bound._id, round: bound.round, feeVersionId: fee._id, ownerId: actor,
    version: 1, purpose: '交易凭据', visibility: '按对象授权', state: '可用', safetyState: '通过',
    mime: 'image/png', sizeBytes: 3, storageRef: 'private-' + proofId });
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
      [fees, fee._id, { name: '修'.repeat(31) }],
      [fees, fee._id, { items: [{ ...fee.items[0], name: '修'.repeat(31) }] }],
      [fees, fee._id, { items: [{ ...fee.items[0], note: '修'.repeat(301) }] }],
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
      const offset = f.calls.length;
      assert.equal((await withdraw()).status, 'rejected', name + JSON.stringify(patch));
      assert.equal(f.calls.slice(offset).some(call => /insertDocument|modifyDocument/.test(call.action)), false);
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

async function verifyProofAccess(ctx) {
  const { Readable } = require('node:stream');
  const { f, files, proofFiles, bind, send, invocation, owner, applicant, visitor, trades, fees, stages, changes,
    grants, contactVersions, decisionFacts, tables, bindingId, now, collections } = ctx;
  const bytes = Buffer.from([1, 2, 3]);
  const reads = [];
  let stream = () => Readable.from([bytes]);
  const ports = { ...proofFiles, openReadStream: async ref => { reads.push(ref); return stream(); } };
  const gateway = bind({ proofFiles: ports });
  const query = (fileId, feeId) => ({ protocolVersion: 1, requestId: 'access-87', operation: 'getAccess',
    objectId: fileId, payload: { target: { type: 'feeVersions', id: feeId }, purpose: '交易凭据' } });
  const issue = (request, caller, host = gateway) => host.cloud({ module: 'file', request }, caller);
  const read = (ticket, caller, host = gateway) => host.readRepairProof(ticket, caller);
  const history = async (state, caller, host = gateway, version = state.fee._id) => {
    const request = { protocolVersion: 1, requestId: 'history-87', objectId: state.fee.stageId, operation: 'history', payload: {} };
    const result = await host.cloud({ module: 'fee', request }, caller);
    assert.equal(result.status, 'succeeded');
    return result.value.items.find(item => item.feeVersionId === version).items[0].proofIds;
  };
  const deny = async (request, caller, host = gateway) => {
    const result = await issue(request, caller, host);
    assert.equal(result.status, 'rejected');
    assert.equal(result.error.code, 'FILE_ACCESS_DENIED');
    assert.equal(result.value, undefined);
  };
  const ticket = async (request, caller) => {
    const result = await issue(request, caller);
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(Object.keys(result.value).sort(), ['accessTicket', 'expiresAt']);
    assert.doesNotMatch(JSON.stringify(result), /private-|storageRef|https?:|cloud:/);
    return { accessTicket: result.value.accessTicket, fileId: request.objectId, feeVersionId: request.payload.target.id };
  };
  const started = now();
  let prior;
  for (const first of ['trade', 'fee']) {
    for (const entry of ['trade', 'fee']) {
      for (const author of [invocation, applicant]) {
        const state = await prepare(ctx, '87-' + first + entry + author.openId, first, author);
        const { fee, bound, reviewer, requests, change, activeVersionId } = state;
        const fileId = 'proof-' + fee._id;
        const request = query(fileId, fee._id);
        seedProof(ctx, state, false);
        for (const actor of [author, reviewer]) {
          await deny(request, actor);
          assert.equal(await history(state, actor), undefined);
        }
        seedProof(ctx, state, true);
        const activeFile = 'proof-' + activeVersionId;
        const activeRequest = query(activeFile, activeVersionId);
        const activeGrant = f.read(grants, fee._id + '-active');
        const activePlan = f.read(fees, activeVersionId);
        f.seed(stages, fee.stageId, { ...f.read(stages, fee.stageId), historyIds: [fee._id, activeVersionId] });
        f.seed(fees, activeVersionId, { ...activePlan, authorId: state.actor, approverId: state.recipient, revision: 1,
          name: '已生效费用', willingToAdvance: false,
          items: [{ ...state.fee.items[0], proofIds: [activeFile] },
            { lineNo: 2, kind: '服务费', name: '工时', amountFen: 50 }], expenseFen: 100 });
        f.seed(files, activeFile, { ...f.read(files, fileId), _id: activeFile, feeVersionId: activeVersionId,
          storageRef: 'private-' + activeFile });
        f.seed(grants, activeGrant._id, { ...activeGrant, proofId: activeFile });
        f.seed(proofScope, activeVersionId, { complete: true, tradeId: bound._id, round: bound.round,
          feeVersionId: activeVersionId, grantIds: [activeGrant._id] });
        const activeTicket = await ticket(activeRequest, reviewer);
        assert.deepEqual(await read(activeTicket, reviewer), bytes);
        assert.deepEqual(await history(state, reviewer, gateway, activeVersionId), [activeFile]);
        await deny(activeRequest, author);
        await deny(query(fileId, activeVersionId), reviewer);
        assert.equal(await read({ ...activeTicket, fileId, feeVersionId: fee._id }, reviewer), null);
        const issuance = f.calls.length;
        const issued = [];
        for (const caller of [author, reviewer]) {
          const link = await ticket(request, caller);
          issued.push(link);
          assert.deepEqual(await history(state, caller), [fileId]);
          assert.deepEqual(await read(link, caller), bytes);
          assert.equal(reads.at(-1), 'private-' + fileId);
          assert.equal(await read(link, caller === author ? reviewer : author), null);
          assert.equal(await read(link, visitor), null);
          assert.equal(await read({ ...link, feeVersionId: activeVersionId }, caller), null);
          if (prior) {
            await deny(query(prior.fileId, fee._id), caller);
            await deny(query(fileId, prior.feeVersionId), caller);
            assert.equal(await read({ ...link, fileId: prior.fileId }, caller), null);
            assert.equal(await read({ ...prior, fileId, feeVersionId: fee._id }, caller), null);
          }
        }
        prior = activeTicket;
        await deny(request, visitor);
        assert.equal(f.calls.slice(issuance).some(call => /insertDocument|modifyDocument/.test(call.action)), false);
        const others = f.all(grants).filter(g => g._id.startsWith(fee._id) && !f.read(proofScope, fee._id).grantIds.includes(g._id));
        const withdraw = () => send(entry, requests[entry], author);
        if (first === 'trade' && entry === 'trade' && author === invocation) {
          const link = issued[0];
          const noFiles = bind();
          await deny(request, author, noFiles);
          assert.equal(await history(state, author, noFiles), undefined);
          assert.equal(await read(link, author, noFiles), null);
          assert.throws(() => bind({ proofFiles: ports, fee: undefined }), /REPAIR_PROOF_INVALID_CONFIGURATION/);
          assert.equal(await read(link, author, bind({ proofFiles: ports })), null);
          assert.throws(() => bind({ proofFiles: { readFile: ports.readFile } }), /REPAIR_PROOF_INVALID_CONFIGURATION/);
          const response = await gateway.http('POST', '/api/v1/file/getAccess', JSON.stringify(request), author);
          assert.equal(response.statusCode, 200);
          assert.equal(response.headers['Cache-Control'], 'no-store');
          assert.equal(JSON.parse(response.body).value.expiresAt, started + 60000);
          assert.doesNotMatch(response.body, /private-|storageRef|https?:|cloud:/);
          for (const patch of [{ expectedVersion: 1 }, { operationKey: 'key' }, { accountId: owner },
            { payload: { ...request.payload, purpose: '公开图' } },
            { payload: { ...request.payload, target: { type: 'trades', id: bound._id } } },
            { payload: { ...request.payload, storageRef: 'private' } }]) await deny({ ...request, ...patch }, author);
          const before = reads.length;
          for (const caller of [{ ...author, environmentId: 'wrong' }, { ...author, appId: 'wrong' }, { ...author, source: 'admin' }]) {
            assert.equal((await issue(request, caller)).error.category, 'unauthenticated');
            assert.equal(await read(link, caller), null);
          }
          for (const accessTicket of ['https://invalid.example/old', 'cloud://old', link.accessTicket.replace(/.$/, 'z'),
            link.accessTicket.replace(String(started + 60000), String(started + 59999))]) {
            assert.equal(await read({ ...link, accessTicket }, author), null);
          }
          assert.equal(reads.length, before);
          const grantId = fee._id + '-reverse';
          const grant = f.read(grants, grantId);
          const remove = (table, key, patch) => f.setReadOverride((n, id, row) => n === table && id === key
            ? patch ? { ...row, ...patch } : false : row);
          for (const [table, key, patch] of [
            [files, fileId, null], [files, fileId, { ownerId: 'other' }], [files, fileId, { purpose: '公开图' }],
            [files, fileId, { state: '已撤销' }], [files, fileId, { safetyState: '未知' }],
            [files, fileId, { visibility: '已核准公开' }], [files, fileId, { mime: 'image/webp' }],
            [files, fileId, { sizeBytes: 5 * 1024 * 1024 + 1 }], [files, fileId, { tradeId: 'other' }],
            [files, fileId, { feeVersionId: activeVersionId }], [files, fileId, { round: bound.round + 1 }],
            [proofScope, fee._id, null], [proofScope, fee._id, { complete: false }],
            [grants, grantId, null], [grants, grantId, { subjectId: 'other' }], [grants, grantId, { contactVersion: 99 }],
            [grants, grantId, { proofId: 'other' }], [grants, grantId, { grantedAt: started + 1 }],
            [grants, grantId, { state: '撤销' }], [grants, grantId, { scope: '交易联系' }],
            [fees, fee._id, { items: [{ ...state.fee.items[0], kind: '服务费' }] }],
            [fees, fee._id, { items: [{ ...state.fee.items[0], proofIds: [] }] }],
            [fees, fee._id, { state: 'withdrawn' }], [fees, fee._id, { approverId: 'other' }],
            [changes, change._id, { expectedFeeVersion: 99 }], [decisionFacts, fee._id, { complete: false }],
            [stages, fee.stageId, { tradeId: 'other' }], [trades, bound._id, { state: 'ended' }],
            [trades, bound._id, { state: 'cancelled' }], [trades, bound._id, { pendingFeeId: null }],
            [contactVersions, owner, { active: false }], [tables.bindings, bindingId(author.openId), { active: false }],
          ]) {
            remove(table, key, patch);
            await deny(request, author);
            assert.equal(await read(link, author), null);
            if (table !== tables.bindings && table !== stages) assert.equal(await history(state, author), undefined);
            f.setReadOverride(undefined);
          }
          const active = f.read(fees, activeVersionId);
          f.seed(fees, activeVersionId, { ...active, items: [{ ...active.items[0], proofIds: [fileId] }, active.items[1]] });
          remove(grants, activeGrant._id, { proofId: fileId });
          await deny(query(fileId, activeVersionId), reviewer);
          f.seed(fees, activeVersionId, active);
          f.setReadOverride(undefined);
          assert.equal(reads.length, before);
          remove(grants, grantId, { state: '撤销' });
          assert.deepEqual(await history(state, reviewer), [fileId]);
          assert.deepEqual(await read(issued[1], reviewer), bytes);
          f.setReadOverride(undefined);
          f.seed(grants, grantId, { ...grant, version: 2 });
          assert.equal(await read(link, author), null);
          const fresh = await ticket(request, author);
          assert.deepEqual(await read(fresh, author), bytes);
          remove(files, fileId, { version: 2, storageRef: 'replacement-private' });
          assert.equal(await read(fresh, author), null);
          f.setReadOverride(undefined);
          stream = async () => {
            remove(tables.bindings, bindingId(author.openId), { active: false });
            return Readable.from([bytes]);
          };
          assert.equal(await read(fresh, author), null);
          f.setReadOverride(undefined);
          stream = () => Readable.from([bytes]);
          for (const [table, key] of [[fees, fee._id], [files, fileId], [grants, grantId]]) {
            remove(table, key, { expiresAt: started + 5 });
            const short = await ticket(request, author);
            assert.equal(Number(short.accessTicket.split('.')[1]), started + 5);
            f.setClock(started + 4);
            assert.deepEqual(await read(short, author), bytes);
            f.setClock(started + 5);
            assert.equal(await read(short, author), null);
            await deny(request, author);
            assert.equal(await history(state, author), undefined);
            f.setClock(started);
            f.setReadOverride(undefined);
          }
          f.setClock(started + 59999);
          assert.deepEqual(await read(fresh, author), bytes);
          f.setClock(started + 60000);
          assert.equal(await read(fresh, author), null);
          f.setClock(bound.dueAt);
          const final = await ticket(request, author);
          assert.deepEqual(await read(final, author), bytes);
          f.setClock(bound.dueAt + 1);
          assert.equal(await read(final, author), null);
          await deny(request, author);
          f.setClock(started);
          for (const bad of [null, Buffer.from([1]), Buffer.from([1, 2, 3, 4])]) {
            stream = () => bad && Readable.from([bad]);
            assert.equal(await read(fresh, author), null);
          }
          stream = async () => {
            assert.equal((await withdraw()).status, 'succeeded');
            return Readable.from([bytes]);
          };
          assert.equal(await read(fresh, author), null);
          stream = () => Readable.from([bytes]);
        } else {
          assert.equal((await withdraw()).status, 'succeeded');
        }
        const after = reads.length;
        for (const [index, caller] of [author, reviewer].entries()) {
          await deny(request, caller);
          assert.equal(await read(issued[index], caller), null);
          assert.equal(await history(state, caller), undefined);
        }
        assert.equal(reads.length, after);
        assert.deepEqual(others.map(g => f.read(grants, g._id)), others);
        assert.deepEqual(await read(activeTicket, reviewer), bytes);
        assert.deepEqual(await read(await ticket(activeRequest, reviewer), reviewer), bytes);
        assert.deepEqual(await history(state, reviewer, gateway, activeVersionId), [activeFile]);
        assert.equal(reads.at(-1), 'private-' + activeFile);
        await deny(activeRequest, author);
        assert.doesNotMatch(JSON.stringify(f.all(collections.idempotency)), /accessTicket|private-proof-|proofIds/);
      }
    }
  }
}

module.exports = { verifyLinkedWithdrawal, verifyProofAccess, proofScope };
