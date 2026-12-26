'use strict';

const assert = require('node:assert/strict');
const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a6kAAAAASUVORK5CYII=', 'base64');

function command(objectId, operation, key, payload, expectedVersion) {
  return { protocolVersion: 1, objectId, operation, requestId: key, operationKey: key, payload,
    ...(expectedVersion === undefined ? {} : { expectedVersion }) };
}

// Only this test composes these services. The candidate gateway keeps its original policy.
function experiment(ctx) {
  const { f, fee, runtime, services, proofFiles, collections, trades, now } = ctx;
  const { readCloudBaseTransactionDocument: read, createRepairProofAccess, createRepairProofUpload,
    createRepairFeeService, createLinkedRepairProposal, insertRepairProposalNotice, proofGrants,
    matchesUploadedProofs, claimAccountWriteControl, resolveAccountIdentity, readVerifiedInvocationIdentity,
    parseRepairProposalWithdrawal, createIdempotencyDocumentId } = services;
  const { sha256, publicRepair } = runtime;
  const { expectedWechatAppId, expectedEnvironmentId } = runtime.write;
  const storage = services.createCloudBaseRequestWritePorts(f.database, runtime.collections, runtime.time, sha256, runtime.repair);
  const secret = randomBytes(32);
  const sign = message => createHmac('sha256', secret).update(message).digest('hex');
  const grants = fee.proposal.linkedWithdrawal;
  const files = { readFile: proofFiles.readFile, readPrivateFile: services.createBoundedPrivateFileReader(ref => proofFiles.openReadStream(ref)),
    digestBytes: bytes => createHash('sha256').update(bytes).digest('hex') };
  const ports = { ...fee, ...f.control, sha256, grants, files, sign, ticketLifetimeMs: 60000,
    verify: (message, signature) => timingSafeEqual(Buffer.from(sign(message), 'hex'), Buffer.from(signature, 'hex')),
    runAtomic: f.writeFixtures, nowMilliseconds: now, readTrade: (tx, id) => read(tx, trades, id),
    readDemand: storage.readDemand, readApplication: (tx, id) => read(tx, collections.applications, id),
    readRound: (tx, id) => read(tx, collections.rounds, id), readChange: publicRepair.lifecycle.readChange,
    readTerms: publicRepair.readTerms, readContactVersion: publicRepair.readContactVersion,
    readReceipt: storage.readIdempotency, createReceipt: storage.createIdempotency, notify: insertRepairProposalNotice };
  const resolveAccount = caller => async tx => {
    const identity = readVerifiedInvocationIdentity(caller, expectedWechatAppId, expectedEnvironmentId);
    if (!identity) return null;
    const result = await resolveAccountIdentity({ expectedWechatAppId, readVerifiedWechatIdentity: async () => identity,
      findWechatAccountBindings: key => f.readBinding(tx, key) });
    return result.kind === 'resolved' ? result.accountId : null;
  };

  // Hypothesis: grant both readers in the same transaction as the standalone proposal.
  // The existing upload binder validates and grants an already reserved file when linked=true.
  const upload = createRepairProofUpload({ ...ports, files: { ...proofFiles.upload, ...files } });
  const proposal = { ...fee.proposal, async createFirst(tx, input) {
    const { actor, reviewer, proposalId, proposal } = input;
    const trade = await ports.readTrade(tx, proposal.objectId);
    if (!await upload.bind(tx, trade, actor, reviewer, proposalId, proposal.items, false, true)) return 0;
    return fee.proposal.createFirst(tx, input);
  } };
  const gateway = ctx.bind({ proofFiles, fee: { ...fee, proposal } });

  async function standalone(tx, plan) {
    if (plan?.state !== 'pending' || plan.version !== 1 || plan.linkedChangeId != null || plan.withdrawnAt != null) return null;
    const trade = await ports.readTrade(tx, plan.tradeId);
    const facts = await proposal.readFacts(tx, plan.tradeId);
    const source = await ports.readReceipt(tx, plan._id.slice(0, -4));
    if (trade?.state !== 'active' || trade.pendingFeeId !== plan._id || trade.dueAt < now()
      || facts?.complete !== true || facts.allowed !== true || facts.kind !== 'ordinary'
      || facts.tradeId !== trade._id || facts.tradeVersion !== trade.version || facts.termsId !== trade.termsId
      || facts.actor !== plan.authorId || facts.reviewer !== plan.approverId || facts.pendingFeeId !== plan._id
      || facts.pendingChangeId !== null || facts.counterpartVersion !== plan.version
      || source?.standalone !== true || source.operation !== 'fee.propose' || source.feeVersionId !== plan._id
      || source.accountId !== plan.authorId || source.objectId !== trade._id || source.tradeVersion !== trade.version
      || source.proofDigest !== sha256(JSON.stringify(plan.items))) return null;
    const evidence = await proofGrants(grants, tx, trade, plan._id, plan.authorId, plan.approverId);
    if (!evidence || !matchesUploadedProofs(plan, evidence)) return null;
    for (const { grant } of evidence.grants) {
      const contact = await ports.readContactVersion(tx, grant.subjectId);
      if (grant.contactVersion !== contact?.contactVersion) return null;
    }
    return { trade, evidence };
  }

  // Simulate only pending eligibility. Give the FR00-87 checker an isolated effective
  // view of this one eligible fee, never write it to the stage or include it in history.
  function access(caller, feeId) {
    const scoped = { ...ports, resolveAccount: resolveAccount(caller) };
    return createRepairProofAccess({ ...scoped, async readFee(tx, id) {
      const plan = await fee.readFee(tx, id);
      return id === feeId && await standalone(tx, plan) ? { ...plan, state: 'effective' } : plan;
    }, async readStage(tx, id) {
      const stage = await fee.readStage(tx, id);
      const plan = await fee.readFee(tx, feeId);
      return plan?.stageId === id && await standalone(tx, plan) ? { ...stage, activeVersionId: feeId } : stage;
    } });
  }

  async function history(stageId, caller) {
    const service = createRepairFeeService({ ...ports, resolveAccount: resolveAccount(caller),
      mayReadProof: (tx, account, tradeId, feeId, ...rest) =>
        access(caller, feeId).mayReadProof(tx, account, tradeId, feeId, ...rest) });
    return service({ protocolVersion: 1, objectId: stageId, operation: 'history', requestId: 'history', payload: {} }, false);
  }

  async function validate(tx, plan, caller) {
    const scope = await standalone(tx, plan);
    if (!scope) return null;
    for (const id of scope.evidence.proof.fileIds) {
      for (const account of [plan.authorId, plan.approverId]) {
        if (!await access(caller, plan._id).mayReadProof(tx, account, plan.tradeId, plan._id, id, plan.version, plan.revision)) return null;
      }
    }
    return scope;
  }

  // The shared proposal service still checks the original digest, identity and both versions.
  // Simulate reuse by validating the grants in place, without a second creation or update.
  const link = (request, caller) => createLinkedRepairProposal({ ...ports, resolveAccount: resolveAccount(caller),
    async bindProof(tx, trade, actor, reviewer, feeId, items, first, linked) {
      const plan = await fee.readFee(tx, feeId);
      return !first && linked && plan.tradeId === trade._id && plan.authorId === actor && plan.approverId === reviewer
        && JSON.stringify(plan.items) === JSON.stringify(items) && !!await validate(tx, plan, caller);
    } })(request, false);

  async function withdraw(input, caller) {
    const request = parseRepairProposalWithdrawal(input);
    const rejected = { status: 'rejected' };
    if (request?.operation !== 'fee.withdraw' || request.expectedVersion !== 1) return rejected;
    const { operation, requestId, operationKey, objectId: proposalId, expectedVersion } = request;
    return ports.runAtomic(async tx => {
      const actor = await resolveAccount(caller)(tx);
      const plan = await fee.readFee(tx, proposalId);
      if (!actor || actor !== plan?.authorId) return rejected;
      const scope = await validate(tx, plan, caller);
      if (!scope) return rejected;
      const { trade, evidence } = scope;
      const { tradeId, approverId: recipientId } = plan;
      const { documentId: receiptId } = createIdempotencyDocumentId({
        trustedScope: JSON.stringify([actor, proposalId]), operation: 'public.' + operation, operationKey }, sha256);
      if (!receiptId || await ports.readReceipt(tx, receiptId)) return rejected;
      const at = now();
      await claimAccountWriteControl(tx, actor, ports);
      await claimAccountWriteControl(tx, recipientId, ports);
      assert.equal(await proposal.withdrawFirst(tx, { operation, proposalId, proposalVersion: expectedVersion,
        tradeId, tradeVersion: trade.version, actor, at }), 1);
      for (const { id, version, grant } of evidence.grants) {
        const patch = { version: version + 1, state: '撤销', revokedAt: at, reason: '费用撤回' };
        assert.equal((await tx.collection(ctx.grants).doc(id).update(patch)).updated, 1);
        assert.deepEqual(await grants.readGrant(tx, id), { ...grant, ...patch });
      }
      const value = { state: '撤回', version: 2 };
      await ports.createReceipt(tx, receiptId, { _id: receiptId, operation, accountId: actor, objectId: proposalId,
        tradeId, tradeVersion: trade.version + 1, requestId, digest: sha256(JSON.stringify([expectedVersion])), withdrawnAt: at, value });
      await ports.notify(tx, { operation, tradeId, objectId: trade.objectId, round: trade.round, receiptId,
        proposalId, version: 2, recipientId, requestId, at });
      return { status: 'succeeded', requestId, value };
    });
  }
  return { gateway, access, history, link, withdraw };
}

async function verifyStandaloneProof(ctx) {
  const { f, send, lookup, journey, gateway, invocation, applicant, visitor, owner, tables, grants, outbox, environmentId,
    proofScope, files, jobs, objects, trades, fees, changes, stages, settlements, proposalFacts, decisionFacts, collections,
    termsCollection, deliver, latch } = ctx;
  const sim = experiment(ctx);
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
  const history = async (stageId, feeId, caller, simulated = false) => {
    const request = { protocolVersion: 1, objectId: stageId, operation: 'history', requestId: 'history', payload: {} };
    const result = simulated ? await sim.history(stageId, caller) : await send('fee', request, caller);
    assert.equal(result.status, 'succeeded');
    return result.value.items.find(row => row.feeVersionId === feeId).items[0];
  };
  for (const actor of [invocation, applicant]) {
    const reviewer = actor === invocation ? applicant : invocation;
    const authorId = actor === invocation ? owner : 'applicant';
    const reviewerId = actor === invocation ? 'applicant' : owner;
    for (const winner of ['withdraw', 'link']) {
      const name = '89-' + actor.openId + '-' + winner;
      const { tradeId, termsId } = await journey(name);
      const trade = f.read(trades, tradeId);
      const stageId = 'stage-' + tradeId;
      const activeId = 'active-' + tradeId;
      const activeFile = 'proof-' + activeId;
      const activeGrant = 'grant-' + activeId;
      f.seed(stages, stageId, { tradeId, activeVersionId: activeId, historyIds: [activeId] });
      f.seed(fees, activeId, { tradeId, stageId, version: 1, revision: 1, state: 'effective', name: '生效费用',
        authorId, approverId: reviewerId, willingToAdvance: false, serviceFen: 0, expenseFen: 50,
        items: [{ lineNo: 1, kind: '实际支出', name: '旧材料', amountFen: 50, proofIds: [activeFile] }] });
      f.seed(files, activeFile, { tradeId, round: trade.round, feeVersionId: activeId, ownerId: authorId,
        state: '可用', safetyState: '通过', purpose: '交易凭据', visibility: '按对象授权', version: 1,
        storageRef: activeFile, mime: 'image/png', sizeBytes: png.length });
      objects.set(activeFile, png);
      f.seed(grants, activeGrant, { tradeId, round: trade.round, feeVersionId: activeId, scope: '当次凭据',
        viewerId: reviewerId, subjectId: authorId, state: '生效', version: 1, grantedAt: ctx.now(),
        contactVersion: f.read(ctx.contactVersions, authorId).contactVersion });
      f.seed(proofScope, activeId, { complete: true, tradeId, round: trade.round, feeVersionId: activeId, grantIds: [activeGrant] });
      const activeTicket = await issue(activeFile, activeId, reviewer);
      assert.deepEqual(await gateway.readRepairProof(activeTicket, reviewer), png);
      f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', serviceFen: 0, expenseFen: 50 });
      f.seed(proposalFacts, tradeId, { tradeId, termsId, actor: authorId, reviewer: reviewerId, tradeVersion: trade.version,
        complete: true, allowed: true, kind: 'ordinary', pendingChangeId: null, pendingFeeId: null, counterpartVersion: null, otherStagesFen: 0 });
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
        items: [{ kind: '实际支出', name: '材料', amountYuan: '1.00', proofIds: [fileId] }] }, f.read(trades, tradeId).version);
      const fileId = await upload('-file');
      for (const caller of [actor, reviewer, visitor]) assert.equal(await issue(fileId, activeId, caller), null);
      const request = propose(fileId, '-proposal');
      const submit = () => sim.gateway.cloud({ module: 'fee', request }, actor);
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
      assert.equal(f.read(decisionFacts, feeId), undefined);
      for (const decision of ['同意', '拒绝']) {
        const result = await unchanged(() => send('fee', command(feeId, 'decide', name + decision, { decision }, 1), reviewer));
        assert.equal(result.error.code, 'FEE_FACTS_UNCONFIRMED');
      }
      const withdrawal = command(feeId, 'withdraw', name + '-withdraw', {}, 1);
      const binding = command(tradeId, 'proposeChange', name + '-link', {
        baseTermsId: termsId, proposal: { content: '合成履约文本' }, linkedFeeVersionId: feeId }, f.read(trades, tradeId).version);
      for (const [module, input] of [['fee', withdrawal], ['trade', binding]]) {
        assert.equal((await unchanged(() => send(module, input, actor))).status, 'rejected');
      }
      const tickets = [];
      for (const caller of [actor, reviewer]) {
        assert.equal(await issue(fileId, feeId, caller), null);
        assert.equal((await history(stageId, feeId, caller)).proofIds, undefined);
        const access = sim.access(caller, feeId);
        const ticket = await access.issue(query(fileId, feeId));
        assert.ok(ticket);
        const target = { fileId, feeVersionId: feeId, accessTicket: ticket.accessTicket };
        tickets.push(target);
        assert.deepEqual(await access.read(target), png);
        assert.equal(await sim.access(caller === actor ? reviewer : actor, feeId).read(target), null);
        assert.equal(await access.read({ ...target, feeVersionId: activeId }), null);
        assert.deepEqual((await history(stageId, feeId, caller, true)).proofIds, [fileId]);
      }
      for (const caller of [reviewer, visitor, { ...actor, environmentId: 'other' }]) {
        assert.equal((await unchanged(() => sim.withdraw(withdrawal, caller))).status, 'rejected');
      }
      assert.equal(await sim.access(visitor, feeId).issue(query(fileId, feeId)), null);
      assert.equal((await sim.history(stageId, visitor)).status, 'rejected');
      assert.equal((await unchanged(() => sim.withdraw({ ...withdrawal, expectedVersion: 2 }, actor))).status, 'rejected');
      const beforeScope = f.all(grants);
      const beforeActive = [f.read(fees, activeId), f.read(settlements, tradeId), f.read(termsCollection, termsId)];
      const beforeFile = f.read(files, fileId);
      for (const [table, id, patch] of [[proofScope, feeId, { grantIds: [activeGrant] }],
        [grants, scope.grantIds[1], { contactVersion: 999 }], [files, fileId, { feeVersionId: activeId }],
        [fees, feeId, { items: [{ ...plan.items[0], name: '被替换的明细' }] }]]) {
        f.setReadOverride((name, key, value) => name === table && key === id ? { ...value, ...patch } : value);
        try {
          assert.equal(await sim.access(actor, feeId).read(tickets[0]), null);
          assert.equal((await unchanged(() => sim.withdraw(withdrawal, actor))).status, 'rejected');
        } finally {
          f.setReadOverride(undefined);
        }
      }
      const withdraw = () => sim.withdraw(withdrawal, actor);
      const link = () => sim.link(binding, actor);
      for (const table of [tables.controls, fees, trades, proposalFacts, grants, receipts, outbox]) {
        await rollback(() => assert.rejects(withdraw), table, table !== receipts && table !== outbox);
      }
      for (const table of [changes, decisionFacts, receipts, outbox]) {
        await rollback(() => assert.rejects(link), table, false);
      }
      assert.deepEqual(await sim.access(actor, feeId).read(tickets[0]), png);
      const reading = latch(), finishRead = latch();
      const open = ctx.proofFiles.openReadStream;
      ctx.proofFiles.openReadStream = async ref => {
        const stream = await open(ref);
        reading.release();
        await finishRead.waiting;
        return stream;
      };
      const inFlight = sim.access(reviewer, feeId).read(tickets[1]);
      await reading.waiting;
      const paused = latch(), resume = latch();
      f.onCommit(async () => { f.onCommit(undefined); paused.release(); await resume.waiting; });
      const unknown = { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' };
      const loser = assert.rejects(winner === 'withdraw' ? link : withdraw, unknown);
      await paused.waiting;
      try {
        if (winner === 'withdraw') {
          f.onCommit(() => { f.onCommit(undefined); return true; });
          await assert.rejects(withdraw, unknown);
        } else {
          assert.equal((await link()).status, 'succeeded');
        }
      } finally {
        resume.release();
        ctx.proofFiles.openReadStream = open;
        finishRead.release();
      }
      await loser;
      assert.equal(await inFlight, null);
      assert.equal(f.read(trades, tradeId).version, trade.version + 2);
      assert.deepEqual(f.read(proofScope, feeId), scope);
      assert.equal(f.read(fees, feeId).version, 2);
      for (const [index, caller] of [actor, reviewer].entries()) {
        assert.equal(await sim.access(caller, feeId).read(tickets[index]), null);
      }
      if (winner === 'link') {
        assert.deepEqual(f.all(grants), beforeScope);
        assert.equal(f.read(fees, feeId).state, 'pending');
        assert.equal((await unchanged(withdraw)).status, 'rejected');
        await recover('trade', binding, actor);
        const linkedTickets = [];
        for (const caller of [actor, reviewer]) {
          const access = sim.access(caller, feeId);
          const fresh = await access.issue(query(fileId, feeId));
          assert.deepEqual(await access.read({ fileId, feeVersionId: feeId, accessTicket: fresh.accessTicket }), png);
          const ticket = await issue(fileId, feeId, caller);
          linkedTickets.push(ticket);
          assert.deepEqual(await gateway.readRepairProof(ticket, caller), png);
          assert.deepEqual((await history(stageId, feeId, caller)).proofIds, [fileId]);
        }
        assert.equal((await send('fee', command(feeId, 'withdraw', name + '-linked', {}, 2), actor)).status, 'succeeded');
        for (const [index, caller] of [actor, reviewer].entries()) {
          assert.equal(await gateway.readRepairProof(linkedTickets[index], caller), null);
        }
      } else {
        assert.equal(f.read(fees, feeId).state, 'withdrawn');
        assert.equal(f.all(changes).some(row => row.tradeId === tradeId), false);
        assert.equal(f.read(decisionFacts, feeId), undefined);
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
        assert.equal(await sim.access(caller, feeId).issue(query(fileId, feeId)), null);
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
      const nextResult = await sim.gateway.cloud({ module: 'fee', request: next }, actor);
      assert.equal(nextResult.status, 'succeeded');
      const nextId = nextResult.value.feeVersionId;
      assert.notEqual(nextId, feeId);
      assert.equal(f.read(fees, nextId).revision, 3);
      assert.equal(await sim.access(actor, nextId).issue(query(fileId, nextId)), null);
      assert.equal(await sim.access(actor, feeId).issue(query(nextFile, feeId)), null);
      for (const caller of [actor, reviewer]) {
        const access = sim.access(caller, nextId);
        const ticket = await access.issue(query(nextFile, nextId));
        assert.deepEqual(await access.read({ fileId: nextFile, feeVersionId: nextId, accessTicket: ticket.accessTicket }), png);
        assert.deepEqual((await history(stageId, nextId, caller, true)).proofIds, [nextFile]);
        assert.equal((await history(stageId, feeId, caller, true)).proofIds, undefined);
      }
      assert.deepEqual(await recover('fee', request, actor), original);
      if (winner === 'withdraw') await recover('fee', withdrawal, actor);
      assert.doesNotMatch(JSON.stringify(f.all(receipts)), /uploadTicket|accessTicket|storageRef|private\/|proofIds/);
    }
  }
}

module.exports = { verifyStandaloneProof };
