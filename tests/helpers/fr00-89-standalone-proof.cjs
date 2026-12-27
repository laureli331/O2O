'use strict';

const assert = require('node:assert/strict');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a6kAAAAASUVORK5CYII=', 'base64');

function command(objectId, operation, key, payload, expectedVersion) {
  return { protocolVersion: 1, objectId, operation, requestId: key, operationKey: key, payload,
    ...(expectedVersion === undefined ? {} : { expectedVersion }) };
}

function standaloneChecks(ctx) {
  const { f, send, lookup, tables, grants, outbox,
    proofScope, files, jobs, trades, fees, changes, stages, settlements, proposalFacts, decisionFacts, collections,
    termsCollection } = ctx;
  const receipts = collections.idempotency;
  const snapshot = () => [files, jobs, grants, proofScope, outbox, tables.controls, trades, fees, changes, stages,
    settlements, proposalFacts, decisionFacts, termsCollection, receipts].map(name => f.all(name));
  const unchanged = async run => {
    const before = snapshot();
    const result = await run();
    assert.deepEqual(snapshot(), before);
    return result;
  };
  const rollback = async (run, table, update) => {
    if (update) f.failUpdate(table, 0);
    else f.failInsert(table);
    try {
      await unchanged(run);
    } finally {
      f.failInsert(undefined);
      f.failUpdate(undefined);
    }
  };
  const recover = async (module, request, actor) => {
    const start = f.calls.length;
    const result = await unchanged(() => lookup(module, request.objectId, request.operation, request.operationKey, actor));
    assert.equal(result.status, 'succeeded');
    assert.equal(result.value.original.requestId, request.requestId);
    assert.deepEqual(await unchanged(() => send(module, { ...request, requestId: 'retry' }, actor)), result.value.original);
    assert.equal(f.calls.slice(start).some(c => /insertDocument|modifyDocument/.test(c.action)), false);
    assert.equal((await send(module, { ...request, expectedVersion: request.expectedVersion + 1 }, actor)).error.code,
      'OPERATION_KEY_CONFLICT');
    return result.value.original;
  };
  const query = (fileId, feeId) => ({ protocolVersion: 1, requestId: 'issue', operation: 'getAccess',
    objectId: fileId, payload: { purpose: '交易凭据', target: { type: 'feeVersions', id: feeId } } });
  const issue = async (fileId, feeId, actor) => {
    const result = await send('file', query(fileId, feeId), actor);
    return result.status === 'succeeded' ? { fileId, feeVersionId: feeId, accessTicket: result.value.accessTicket } : null;
  };
  const history = async (stageId, feeId, caller) => {
    const request = { protocolVersion: 1, objectId: stageId, operation: 'history', requestId: 'history', payload: {} };
    const result = await send('fee', request, caller);
    assert.equal(result.status, 'succeeded');
    return result.value.items.find(row => row.feeVersionId === feeId);
  };
  return { unchanged, rollback, recover, issue, history };
}

async function standaloneStage(ctx, actor, name, oldProof = 'uploaded') {
  const { f, send, journey, invocation, applicant, owner, grants, environmentId,
    proofScope, files, objects, trades, fees, stages, settlements, proposalFacts, gateway } = ctx;
  const { issue } = standaloneChecks(ctx);
  const reviewer = actor === invocation ? applicant : invocation;
  const authorId = actor === invocation ? owner : 'applicant';
  const reviewerId = actor === invocation ? 'applicant' : owner;
  const { tradeId, termsId } = await journey(name);
  const trade = f.read(trades, tradeId);
  const stageId = 'stage-' + tradeId;
  const activeId = 'active-' + tradeId;
  const activeFile = oldProof ? 'proof-' + activeId : undefined;
  const activeGrant = 'grant-' + activeId;
  f.seed(stages, stageId, { tradeId, activeVersionId: activeId, historyIds: [activeId] });
  f.seed(fees, activeId, { tradeId, stageId, version: 1, revision: 1, state: 'effective', name: '生效费用',
    authorId, approverId: reviewerId, willingToAdvance: false, serviceFen: 0, expenseFen: 50,
    items: [{ lineNo: 1, kind: '实际支出', name: '旧材料', amountFen: 50, ...(activeFile ? { proofIds: [activeFile] } : {}) }] });
  let activeTicket;
  if (activeFile) {
    const uploaded = oldProof === 'uploaded';
    const storageRef = uploaded ? 'private/' + activeFile : activeFile;
    f.seed(files, activeFile, { tradeId, round: trade.round, feeVersionId: activeId, ownerId: authorId,
      state: '可用', safetyState: '通过', purpose: '交易凭据', visibility: '按对象授权', version: uploaded ? 4 : 1,
      storageRef, mime: 'image/png', sizeBytes: png.length,
      ...(uploaded ? { contentDigest: require('node:crypto').createHash('sha256').update(png).digest('hex') } : {}) });
    objects.set(storageRef, png);
    const grantIds = uploaded ? [activeId + '_proof_0', activeId + '_proof_1'] : [activeGrant];
    for (const [index, id] of grantIds.entries()) {
      const authorReads = uploaded && index === 0;
      const subjectId = authorReads ? reviewerId : authorId;
      f.seed(grants, id, { tradeId, round: trade.round, feeVersionId: activeId, scope: '当次凭据',
        viewerId: authorReads ? authorId : reviewerId, subjectId, state: '生效', version: 1, grantedAt: ctx.now(),
        contactVersion: f.read(ctx.contactVersions, subjectId).contactVersion });
    }
    f.seed(proofScope, activeId, { complete: true, tradeId, round: trade.round, feeVersionId: activeId, grantIds,
      ...(uploaded ? { fileIds: [activeFile] } : {}) });
    activeTicket = await issue(activeFile, activeId, reviewer);
    assert.deepEqual(await gateway.readRepairProof(activeTicket, reviewer), png);
  }
  f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', serviceFen: 0, expenseFen: 50 });
  f.seed(proposalFacts, tradeId, { tradeId, termsId, actor: authorId, reviewer: reviewerId, tradeVersion: trade.version,
    complete: true, allowed: true, kind: 'ordinary', pendingChangeId: null, pendingFeeId: null, counterpartVersion: null,
    otherStagesFen: 0, withdrawalSafe: true });
  const upload = async suffix => {
    const result = await send('file', command('me', 'prepare', name + suffix, {
      purpose: '交易凭据', mime: 'image/png', sizeBytes: png.length, target: { type: 'trades', id: tradeId } }), actor);
    assert.equal(result.status, 'succeeded');
    const { fileId, uploadTicket } = result.value;
    assert.equal(await gateway.uploadRepairProof({ fileId, uploadTicket, bytes: png }, actor), true);
    assert.equal((await send('file', command(fileId, 'complete', name + suffix + '-complete', {}, 1), actor)).status, 'succeeded');
    assert.equal(await gateway.checkRepairProof(fileId, { source: 'internal-job', environmentId, scope: 'job.checkMedia', fileId }), true);
    return fileId;
  };
  const propose = (fileId, suffix) => command(tradeId, 'propose', name + suffix, { stageId,
    baseFeeVersionId: activeId, name: '工时', willingToAdvance: false,
    items: [{ kind: '实际支出', name: '材料', amountYuan: '1.00', ...(fileId ? { proofIds: [fileId] } : {}) }] }, f.read(trades, tradeId).version);
  return { tradeId, termsId, trade, stageId, activeId, activeFile, activeGrant, activeTicket, reviewer, authorId, reviewerId,
    upload, propose };
}

async function verifyStandaloneProof(ctx) {
  const { f, send, lookup, gateway, invocation, applicant, visitor, owner, tables, grants, outbox, environmentId,
    proofScope, files, trades, fees, changes, stages, settlements, proposalFacts, decisionFacts, collections,
    termsCollection, deliver, latch } = ctx;
  const receipts = collections.idempotency;
  const { unchanged, rollback, recover, issue, history: readPlan } = standaloneChecks(ctx);
  const history = async (...args) => (await readPlan(...args)).items[0];
  for (const actor of [invocation, applicant]) {
    const reviewer = actor === invocation ? applicant : invocation;
    const authorId = actor === invocation ? owner : 'applicant';
    const reviewerId = actor === invocation ? 'applicant' : owner;
    for (const winner of ['withdraw', 'link']) {
      const name = '89-' + actor.openId + '-' + winner;
      const { tradeId, termsId, trade, stageId, activeId, activeFile, activeGrant, activeTicket, upload, propose } =
        await standaloneStage(ctx, actor, name);
      const fileId = await upload('-file');
      for (const caller of [actor, reviewer, visitor]) assert.equal(await issue(fileId, activeId, caller), null);
      const request = propose(fileId, '-proposal');
      const submit = () => send('fee', request, actor);
      for (const table of [files, stages, proposalFacts, trades]) {
        await rollback(async () => assert.equal((await submit()).status, 'unknown'), table, true);
      }
      for (const table of [grants, proofScope, fees, receipts, outbox]) {
        await rollback(async () => assert.equal((await submit()).status, 'unknown'), table, false);
      }
      f.onCommit(() => { f.onCommit(undefined); return true; });
      assert.equal((await submit()).status, 'unknown');
      const original = await recover('fee', request, actor);
      const feeId = original.value.feeVersionId;
      const plan = f.read(fees, feeId);
      const scope = f.read(proofScope, feeId);
      assert.deepEqual(scope.fileIds, [fileId]);
      assert.deepEqual(scope.grantIds.map(id => f.read(grants, id).viewerId), [authorId, reviewerId]);
      assert.equal(f.read(files, fileId).feeVersionId, feeId);
      assert.equal(f.read(decisionFacts, feeId).kind, 'independent-ordinary');
      for (const decision of ['同意', '拒绝']) {
        f.setReadOverride((table, id, row) => table === decisionFacts && id === feeId ? {} : row);
        try {
          const result = await unchanged(() => send('fee', command(feeId, 'decide', name + decision, { decision }, 1), reviewer));
          assert.equal(result.error.code, 'FEE_FACTS_UNCONFIRMED');
        } finally {
          f.setReadOverride(undefined);
        }
      }
      const withdrawal = command(feeId, 'withdraw', name + '-withdraw', {}, 1);
      const binding = command(tradeId, 'proposeChange', name + '-link', {
        baseTermsId: termsId, proposal: { content: '合成履约文本' }, linkedFeeVersionId: feeId }, f.read(trades, tradeId).version);
      const tickets = [];
      for (const caller of [actor, reviewer]) {
        const target = await issue(fileId, feeId, caller);
        assert.ok(target);
        tickets.push(target);
        assert.deepEqual(await gateway.readRepairProof(target, caller), png);
        assert.equal(await gateway.readRepairProof(target, caller === actor ? reviewer : actor), null);
        assert.equal(await gateway.readRepairProof({ ...target, feeVersionId: activeId }, caller), null);
        assert.deepEqual((await history(stageId, feeId, caller)).proofIds, [fileId]);
      }
      for (const caller of [reviewer, visitor, { ...actor, environmentId: 'other' }]) {
        assert.equal((await unchanged(() => send('fee', withdrawal, caller))).status, 'rejected');
      }
      assert.equal(await issue(fileId, feeId, visitor), null);
      assert.equal((await send('fee', { protocolVersion: 1, objectId: stageId, operation: 'history', requestId: 'history', payload: {} }, visitor)).status, 'rejected');
      assert.equal((await unchanged(() => send('fee', { ...withdrawal, expectedVersion: 2 }, actor))).status, 'rejected');
      const withdraw = () => send('fee', withdrawal, actor);
      const link = () => send('trade', binding, actor);
      const beforeScope = f.all(grants);
      const beforeActive = [f.read(fees, activeId), f.read(settlements, tradeId), f.read(termsCollection, termsId)];
      const beforeFile = f.read(files, fileId);
      for (const [table, id, patch] of [[proofScope, feeId, { complete: false }], [proofScope, feeId, { grantIds: [activeGrant] }],
        [proofScope, feeId, { fileIds: [] }], [grants, scope.grantIds[1], { state: '撤销' }],
        [grants, scope.grantIds[1], { contactVersion: 999 }], [files, fileId, { feeVersionId: activeId }],
        [proposalFacts, tradeId, { counterpartVersion: 2 }], [proposalFacts, tradeId, { pendingChangeId: 'other' }],
        [trades, tradeId, { pendingFeeId: null }], [receipts, feeId.slice(0, -4), { proofDigest: undefined }],
        [fees, feeId, { items: [{ ...plan.items[0], name: '被替换的明细' }] }]]) {
        f.setReadOverride((name, key, value) => name === table && key === id ? { ...value, ...patch } : value);
        try {
          assert.equal(await gateway.readRepairProof(tickets[0], actor), null);
          assert.equal(await issue(fileId, feeId, reviewer), null);
          assert.equal((await history(stageId, feeId, actor)).proofIds, undefined);
          assert.equal((await unchanged(withdraw)).status, 'rejected');
          assert.equal((await unchanged(link)).status, 'rejected');
        } finally {
          f.setReadOverride(undefined);
        }
      }
      f.setReadOverride((table, id, value) => table === grants && id === scope.grantIds[1] && value.state === '撤销'
        ? { ...value, version: 1 } : value);
      try {
        assert.equal((await unchanged(withdraw)).status, 'unknown');
      } finally {
        f.setReadOverride(undefined);
      }
      for (const table of [tables.controls, fees, trades, proposalFacts, grants, receipts, outbox]) {
        await rollback(async () => assert.equal((await withdraw()).status, 'unknown'), table, table !== receipts && table !== outbox);
      }
      for (const table of [fees, trades, proposalFacts]) {
        await rollback(async () => assert.equal((await link()).status, 'unknown'), table, true);
      }
      for (const table of [changes, decisionFacts, receipts, outbox]) {
        await rollback(async () => assert.equal((await link()).status, 'unknown'), table, table === decisionFacts);
      }
      assert.deepEqual(await gateway.readRepairProof(tickets[0], actor), png);
      const reading = latch(), finishRead = latch();
      const open = ctx.proofFiles.openReadStream;
      ctx.proofFiles.openReadStream = async ref => {
        const stream = await open(ref);
        reading.release();
        await finishRead.waiting;
        return stream;
      };
      const inFlight = gateway.readRepairProof(tickets[1], reviewer);
      await reading.waiting;
      const paused = latch(), resume = latch();
      f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
      const loser = winner === 'withdraw' ? link() : withdraw();
      await paused.waiting;
      try {
        f.onCommit(() => { f.onCommit(undefined); return true; });
        assert.equal((await (winner === 'withdraw' ? withdraw() : link())).status, 'unknown');
      } finally {
        resume.release();
        ctx.proofFiles.openReadStream = open;
        finishRead.release();
      }
      assert.equal((await loser).status, 'unknown');
      const lost = winner === 'withdraw' ? binding : withdrawal;
      assert.equal((await lookup(winner === 'withdraw' ? 'trade' : 'fee', lost.objectId, lost.operation, lost.operationKey, actor)).status, 'unknown');
      assert.equal(await inFlight, null);
      assert.equal(f.read(trades, tradeId).version, trade.version + 2);
      assert.deepEqual(f.read(proofScope, feeId), scope);
      assert.equal(f.read(fees, feeId).version, 2);
      for (const [index, caller] of [actor, reviewer].entries()) {
        assert.equal(await gateway.readRepairProof(tickets[index], caller), null);
      }
      if (winner === 'link') {
        assert.deepEqual(f.all(grants), beforeScope);
        assert.equal(f.read(fees, feeId).state, 'pending');
        assert.equal((await unchanged(withdraw)).status, 'rejected');
        const { value: { changeId } } = await recover('trade', binding, actor);
        assert.equal(f.read(fees, feeId).linkedChangeId, changeId);
        assert.equal(f.read(changes, changeId).feeVersionId, feeId);
        const linkedTickets = [];
        for (const caller of [actor, reviewer]) {
          const ticket = await issue(fileId, feeId, caller);
          linkedTickets.push(ticket);
          assert.deepEqual(await gateway.readRepairProof(ticket, caller), png);
          assert.deepEqual((await history(stageId, feeId, caller)).proofIds, [fileId]);
        }
        const linkedWithdrawal = command(feeId, 'withdraw', name + '-linked', {}, 2);
        assert.equal((await send('fee', linkedWithdrawal, actor)).status, 'succeeded');
        assert.equal(f.read(fees, feeId).version, 3);
        assert.equal(f.read(changes, changeId).state, 'withdrawn');
        assert.equal(f.read(decisionFacts, feeId).decideAllowed, false);
        await recover('fee', linkedWithdrawal, actor);
        const events = f.all(outbox).filter(row => row.tradeId === tradeId && row.proposalId);
        assert.deepEqual(events.map(row => [row.result, row.recipientId]),
          [['fee-proposed', reviewerId], ['change-proposed', reviewerId], ['linked-withdrawn', reviewerId]]);
        for (const event of events.reverse()) {
          assert.equal(await deliver(event._id), 'delivered');
          assert.equal(await deliver(event._id), 'replayed');
        }
        for (const [index, caller] of [actor, reviewer].entries()) {
          assert.equal(await gateway.readRepairProof(linkedTickets[index], caller), null);
        }
      } else {
        assert.equal(f.read(fees, feeId).state, 'withdrawn');
        assert.equal(f.all(changes).some(row => row.tradeId === tradeId), false);
        assert.equal(f.read(decisionFacts, feeId).decideAllowed, false);
        assert.equal((await unchanged(link)).status, 'rejected');
        assert.deepEqual((await recover('fee', withdrawal, actor)).value, { state: '撤回', version: 2 });
        const events = f.all(outbox).filter(row => row.proposalId === feeId);
        assert.deepEqual(events.map(row => [row.result, row.recipientId]), [['fee-proposed', reviewerId], ['fee-withdrawn', reviewerId]]);
        for (const event of events.reverse()) {
          assert.equal(await deliver(event._id), 'delivered');
          assert.equal(await deliver(event._id), 'replayed');
        }
      }
      assert.equal(f.read(trades, tradeId).pendingFeeId, null);
      assert.equal(f.read(proposalFacts, tradeId).pendingFeeId, null);
      assert.equal(f.read(proposalFacts, tradeId).pendingChangeId, null);
      assert.equal(f.read(stages, stageId).activeVersionId, activeId);
      assert.deepEqual(f.read(fees, feeId).items, plan.items);
      assert.deepEqual(f.read(files, fileId), beforeFile);
      assert.deepEqual([f.read(fees, activeId), f.read(settlements, tradeId), f.read(termsCollection, termsId)], beforeActive);
      for (const grant of beforeScope) {
        const current = f.read(grants, grant._id);
        if (scope.grantIds.includes(grant._id)) {
          assert.equal(current.state, '撤销');
          assert.equal(current.version, grant.version + 1);
        } else assert.deepEqual(current, grant);
      }
      for (const caller of [actor, reviewer]) {
        assert.equal(await issue(fileId, feeId, caller), null);
        const line = await history(stageId, feeId, caller);
        assert.equal(line.name, '材料');
        assert.equal(line.proofIds, undefined);
      }
      assert.deepEqual(await gateway.readRepairProof(activeTicket, reviewer), png);
      assert.deepEqual((await history(stageId, activeId, reviewer)).proofIds, [activeFile]);
      assert.equal((await unchanged(() => send('fee', propose(fileId, '-reuse'), actor))).status, 'rejected');
      const nextFile = await upload('-new-file');
      const next = propose(nextFile, '-next');
      const nextResult = await send('fee', next, actor);
      assert.equal(nextResult.status, 'succeeded');
      const nextId = nextResult.value.feeVersionId;
      assert.notEqual(nextId, feeId);
      assert.equal(f.read(fees, nextId).revision, 3);
      assert.equal(await issue(fileId, nextId, actor), null);
      assert.equal(await issue(nextFile, feeId, actor), null);
      for (const caller of [actor, reviewer]) {
        const ticket = await issue(nextFile, nextId, caller);
        assert.deepEqual(await gateway.readRepairProof(ticket, caller), png);
        assert.deepEqual((await history(stageId, nextId, caller)).proofIds, [nextFile]);
        assert.equal((await history(stageId, feeId, caller)).proofIds, undefined);
      }
      assert.deepEqual(await recover('fee', request, actor), original);
      if (winner === 'withdraw') await recover('fee', withdrawal, actor);
      assert.doesNotMatch(JSON.stringify(f.all(receipts)), /uploadTicket|accessTicket|storageRef|private\/|proofIds/);
    }
  }
}

module.exports = { verifyStandaloneProof, standaloneChecks, standaloneStage, command, png };
