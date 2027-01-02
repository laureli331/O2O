'use strict';

const assert = require('node:assert/strict');
const { command, png, standaloneChecks } = require('./fr00-89-standalone-proof.cjs');

const hour = 3600000;
const start = Date.parse('2026-12-28T10:00:00+08:00');
const until = start + 72 * hour;
const submittedAt = start + 71 * hour;
const expiresAt = start + 95 * hour;

function candidateSupplementFixture(ctx, makeBatch) {
  const { f, bind, proofFiles, invocation, applicant, owner, environmentId, trades, settlements, proposalFacts,
    stages, fees, decisionFacts, grants, tables, collections, outbox, proofScope, files, jobs } = ctx;
  const mapping = { admissions: 'synthetic_fr95_admissions', commissions: 'synthetic_fr95_commissions',
    objections: 'synthetic_fr95_objections', objectionNotes: 'synthetic_fr95_objection_notes' };
  const supplement = { ...mapping, updateSettlement: async (tx, id, row) => (await tx.collection(settlements).doc(id).update(row)).updated,
    ...(makeBatch ? { batch: makeBatch(mapping) } : {}) };
  const bindSupplement = (singleTradeTrial, ledger, ports) => bind({ proofFiles, supplement, singleTradeTrial, ...ports }, ledger);
  const gateway = bindSupplement();
  const send = (module, request, caller = invocation, target = gateway) => target.cloud({ module, request }, caller);
  const lookup = (module, request, caller = invocation, target = gateway, requestId = 'fr95-lookup') => send('operation', { protocolVersion: 1,
    operation: 'getResult', objectId: request.objectId, requestId,
    payload: { module, originalOperation: request.operation, originalOperationKey: request.operationKey } }, caller, target);
  const job = (tradeId, scope) => ({ source: 'internal-job', environmentId, scope, tradeId, requestId: 'fr95-worker' });
  const scan = (tradeId, target = gateway) => target.scanRepairSupplement(tradeId, job(tradeId, 'job.formCommission'));
  const snapshot = () => [...Object.values(mapping), trades, settlements, proposalFacts, stages, fees, decisionFacts,
    grants, tables.controls, collections.idempotency, outbox, proofScope, files, jobs].map(table => f.all(table));
  const unchanged = async work => {
    const before = snapshot();
    const offset = f.calls.length;
    const result = await work();
    assert.deepEqual(snapshot(), before);
    return { result, writes: f.calls.slice(offset).filter(call => /insertDocument|modifyDocument/.test(call.action)) };
  };
  async function open(name) {
    f.setClock(Date.parse('2026-12-21T10:00:00+08:00'));
    const { tradeId, termsId, dueAt } = await ctx.journey('fr95-' + name);
    const readTrade = () => f.read(trades, tradeId);
    const balance = () => f.read(settlements, tradeId);
    f.seed(settlements, tradeId, { tradeId, termsId, state: '待定' });
    f.seed(proposalFacts, tradeId, { tradeId, termsId, tradeVersion: readTrade().version, stageIds: [],
      actor: owner, reviewer: 'applicant', complete: true, allowed: true, kind: 'ordinary',
      pendingChangeId: null, pendingFeeId: null, counterpartVersion: null, otherStagesFen: 0 });
    const end = async () => {
      f.setClock(dueAt + 1);
      const result = await gateway.expireTrade(tradeId, job(tradeId, 'job.expireTrade'));
      assert.equal(result.state, 'ended', JSON.stringify(result));
    };
    const propose = (key, service, base, fileId) => command(tradeId, 'propose', name + '-' + key, {
      name: '工时', willingToAdvance: false, ...(base ? { stageId: base.stageId, baseFeeVersionId: base.feeVersionId } : {}),
      items: [{ kind: '服务费', name: '维修', amountYuan: service },
        { kind: '实际支出', name: '材料', amountYuan: '2.00', ...(fileId ? { proofIds: [fileId] } : {}) }],
    }, readTrade().version);
    const decide = (key, feeId, decision = '同意') => command(feeId, 'decide', name + '-' + key, { decision }, 1);
    const object = (key, base) => command(tradeId, 'raiseObjection', name + '-' + key,
      { kind: '费用', body: '核对服务费', ...(base ? { feeVersionId: base.feeVersionId } : {}) }, readTrade().version);
    const submit = async request => {
      const result = await send('fee', request);
      assert.equal(result.status, 'succeeded', JSON.stringify(result));
      return result.value;
    };
    async function upload(suffix) {
      const prepared = await send('file', command('me', 'prepare', name + suffix, {
        purpose: '交易凭据', mime: 'image/png', sizeBytes: png.length, target: { type: 'trades', id: tradeId },
      }));
      assert.equal(prepared.status, 'succeeded');
      const { fileId, uploadTicket } = prepared.value;
      assert.equal(await gateway.uploadRepairProof({ fileId, uploadTicket, bytes: png }, invocation), true);
      assert.equal((await send('file', command(fileId, 'complete', name + suffix + '-complete', {}, 1))).status, 'succeeded');
      assert.equal(await gateway.checkRepairProof(fileId, { source: 'internal-job', scope: 'job.checkMedia', environmentId, fileId }), true);
      return fileId;
    }
    return { tradeId, dueAt, readTrade, balance, end, propose, decide, object, submit, upload };
  }

  async function first(name, options = {}) {
    const data = await open(name);
    const effectiveAt = options.effectiveAt ?? start;
    const oldFile = options.proofs ? await data.upload('-old-proof') : undefined;
    const newFile = options.proofs ? await data.upload('-new-proof') : undefined;
    await data.end();
    assert.equal(data.readTrade().firstFeeAtEnd, 'unknown');
    f.setClock(effectiveAt - 100);
    const request = data.propose('first', options.amount ?? '10.10', undefined, oldFile);
    const base = await data.submit(request);
    assert.equal(base.expiresAt, undefined);
    assert.equal(data.balance().serviceFen, undefined);
    f.setClock(effectiveAt);
    const accepted = await send('fee', data.decide('approve', base.feeVersionId), applicant);
    assert.equal(accepted.status, 'succeeded', JSON.stringify(accepted));
    assert.equal(data.balance().firstEffectiveAt, effectiveAt);
    assert.equal(data.balance().supplementUntil, effectiveAt + 72 * hour);
    return { ...data, base, newFile, request };
  }
  const revised = async (name, options = {}) => {
    const data = await first(name, options);
    f.setClock(options.submittedAt ?? submittedAt);
    const request = data.propose('revision', '20.10', data.base, data.newFile);
    const next = await data.submit(request);
    assert.equal(next.expiresAt, (options.submittedAt ?? submittedAt) + 24 * hour);
    return { ...data, next, request };
  };
  async function recovery(module, request, actor = invocation, target = gateway) {
    const query = await unchanged(() => lookup(module, request, actor, target));
    assert.equal(query.result.status, 'succeeded', JSON.stringify(query.result));
    assert.deepEqual(query.writes, []);
    assert.equal(query.result.value.original.requestId, request.requestId);
    const replay = await unchanged(() => send(module, { ...request, requestId: request.requestId + '-replay' }, actor, target));
    assert.deepEqual(replay.result, query.result.value.original);
    assert.deepEqual(replay.writes, []);
    return replay.result.value;
  }
  return { mapping, supplement, gateway, send, lookup, scan, unchanged, bindSupplement, job, open, first, revised, recovery };
}

async function verifyCandidateSupplement(ctx, mode) {
  const { f, invocation, applicant, visitor, fees, trades, settlements, proposalFacts,
    decisionFacts, grants, collections, outbox, proofScope, latch } = ctx;
  const { mapping, gateway, send, lookup, scan, unchanged, bindSupplement, job, open, first, revised, recovery } = candidateSupplementFixture(ctx);
  const reject = async work => assert.equal((await unchanged(work)).result.status, 'rejected');
  const processed = tradeId => f.all(mapping.admissions).filter(record => record.tradeId === tradeId);
  if (mode === 'eligibility') {
    const existing = await open('existing');
    f.seed(settlements, existing.tradeId, { ...existing.balance(), serviceFen: 0, expenseFen: 0 });
    await existing.end();
    assert.equal(existing.readTrade().firstFeeAtEnd, undefined);
    await reject(() => send('fee', existing.propose('ineligible', '4.00')));
    assert.equal((await scan(existing.tradeId)).status, 'deferred');
    const pending = await open('cross-end');
    const base = await pending.submit(pending.propose('pre-end', '0.00'));
    const life = f.read(ctx.facts, pending.tradeId);
    f.seed(ctx.facts, pending.tradeId, { ...life, feeState: 'pending', tradeVersion: pending.readTrade().version, pendingFeeId: base.feeVersionId });
    await pending.end();
    assert.equal(pending.readTrade().firstFeeAtEnd, 'pending');
    assert.equal((await scan(pending.tradeId)).status, 'deferred');
    const decision = pending.decide('confirm', base.feeVersionId);
    await reject(() => send('fee', decision, visitor));
    await reject(() => send('fee', decision, invocation));
    f.setClock(start);
    assert.equal((await send('fee', decision, applicant)).status, 'succeeded');
    f.setClock(until + 1);
    assert.equal((await scan(pending.tradeId)).value.commissionFen, 0);
    assert.deepEqual((await unchanged(() => scan(pending.tradeId))).writes, []);
    assert.equal((await gateway.scanRepairSupplement(pending.tradeId, job(pending.tradeId, 'job.expireTrade'))).status, 'rejected');
    for (const operation of ['scanDue', 'formCommission']) {
      const context = job(pending.tradeId, 'job.formCommission');
      assert.deepEqual(await gateway.cloud({ module: 'job', request: { operation } }, context), { transportError: 'ACCESS_DENIED' });
      assert.equal((await gateway.http('POST', '/api/v1/job/' + operation, '{}', context)).statusCode, 403);
    }
    return;
  }

  if (mode === 'deadlines') {
    for (const hours of [20, 48]) {
      const early = await revised('early-' + hours, { submittedAt: start + hours * hour });
      const expiry = start + (hours + 24) * hour;
      f.setClock(expiry);
      assert.equal((await scan(early.tradeId)).status, 'deferred');
      f.setClock(expiry + 1);
      const closed = await scan(early.tradeId);
      assert.equal(closed.status, hours === 48 ? 'succeeded' : 'expired');
      assert.equal(f.read(fees, early.next.feeVersionId).state, 'expired');
      if (hours < 48) {
        f.setClock(until);
        assert.equal((await scan(early.tradeId)).status, 'deferred');
        f.setClock(until + 1);
        assert.equal((await scan(early.tradeId)).value.commissionFen, 51);
      }
    }
    for (const delta of [-1, 0, 1]) {
      const data = await first('submit' + delta);
      f.setClock(until + delta);
      const request = data.propose('last', '20.10', data.base);
      if (delta > 0) await reject(() => send('fee', request));
      else assert.equal((await data.submit(request)).expiresAt, until + delta + 24 * hour);
      const issue = data.object('issue', data.base);
      const reply = await gateway.http('POST', '/api/v1/trade/raiseObjection', JSON.stringify(issue), applicant);
      const result = JSON.parse(reply.body);
      assert.equal(result.status, delta <= 0 ? 'succeeded' : 'rejected', JSON.stringify(result));
      if (delta <= 0) {
        assert.equal(result.value.receivedAt, until + delta);
        assert.equal((await recovery('trade', issue, applicant)).objectionId, result.value.objectionId);
      }
    }
    for (const delta of [-1, 0, 1]) {
      const data = await revised('approve' + delta, { proofs: true });
      const decision = data.decide('decide', data.next.feeVersionId);
      f.setClock(until + 1);
      await reject(() => send('trade', data.object('late-objection', data.base), applicant));
      assert.equal((await scan(data.tradeId)).status, 'deferred');
      f.setClock(expiresAt + delta);
      if (delta > 0) {
        await reject(() => send('fee', decision, applicant));
        const main = (await scan(data.tradeId)).value;
        assert.deepEqual([main.basisFen, main.commissionFen, main.month, main.formedAt], [1010, 51, '2027-01', expiresAt + 1]);
        assert.equal(f.read(fees, data.next.feeVersionId).state, 'expired');
        assert.equal(f.read(decisionFacts, data.next.feeVersionId).decideAllowed, false);
        for (const id of f.read(proofScope, data.next.feeVersionId).grantIds) assert.equal(f.read(grants, id).state, '撤销');
        for (const id of f.read(proofScope, data.base.feeVersionId).grantIds) assert.equal(f.read(grants, id).state, '生效');
        assert.equal((await recovery('fee', data.request)).expiresAt, expiresAt);
      } else {
        assert.equal((await scan(data.tradeId)).status, 'deferred');
        assert.equal((await send('fee', decision, applicant)).status, 'succeeded');
        f.setClock(expiresAt + 1);
        assert.equal((await scan(data.tradeId)).value.commissionFen, 101);
        assert.equal((await recovery('fee', decision, applicant)).state, '已生效');
      }
      assert.equal(data.balance().firstEffectiveAt, start);
      assert.equal(data.balance().supplementUntil, until);
      assert.equal(data.readTrade().pendingFeeId, null);
      assert.equal(data.readTrade().state, 'ended');
    }
    const blocked = await revised('blocked');
    f.setClock(until);
    assert.equal((await send('trade', blocked.object('block'), applicant)).status, 'succeeded');
    f.setClock(expiresAt + 1);
    assert.equal((await scan(blocked.tradeId)).status, 'expired');
    assert.equal((await scan(blocked.tradeId)).status, 'deferred');
    const issue = f.read(mapping.objections, blocked.tradeId);
    f.seed(mapping.objections, blocked.tradeId, { ...issue, state: '解除中' });
    assert.equal((await scan(blocked.tradeId)).status, 'deferred');
    f.seed(mapping.objections, blocked.tradeId, { ...issue, state: '已解除' });
    assert.equal((await scan(blocked.tradeId)).value.commissionFen, 51);
    return;
  }

  for (const kind of ['decide', 'raiseObjection']) {
    const data = await revised(mode + kind, { proofs: true });
    const isDecision = kind === 'decide';
    const admissionField = isDecision ? 'supplementDecisionAdmissionId' : 'supplementObjectionAdmissionId';
    const module = isDecision ? 'fee' : 'trade';
    const request = isDecision ? data.decide('final', data.next.feeVersionId) : data.object('final', data.base);
    f.setClock(isDecision ? expiresAt : until);
    if (mode === 'races') {
      const paused = latch(), resume = latch();
      f.onCommit(async session => {
        if (![...session.writes.keys()].some(key => key.startsWith(mapping.admissions + '/'))) return;
        f.onCommit(undefined);
        paused.release();
        await resume.waiting;
        return true;
      });
      const sending = send(module, request, applicant);
      await paused.waiting;
      assert.equal(processed(data.tradeId).length, 1, 'only the first confirmation has committed');
      f.setClock(expiresAt + 1);
      const scanning = scan(data.tradeId);
      resume.release();
      assert.equal((await sending).status, 'unknown');
      assert.equal((await scanning).status, 'deferred');
      const received = processed(data.tradeId).find(record => record.requestId === request.requestId);
      assert.equal(received.state, 'received');
      assert.equal(received.receivedAt, isDecision ? expiresAt : until);
      assert.equal(data.readTrade()[admissionField], received._id);
      const rebound = bindSupplement();
      assert.equal((await scan(data.tradeId, rebound)).status, 'deferred');
      const before = await unchanged(() => lookup(module, request, applicant, rebound));
      assert.equal(before.result.status, 'unknown');
      assert.deepEqual(before.writes, []);
      await reject(() => send(module, { ...request, payload: isDecision ? { decision: '拒绝' } : { kind: '费用', body: '不同载荷' } }, applicant, rebound));
      assert.equal((await send(module, request, applicant, rebound)).status, 'succeeded');
      assert.equal(f.read(mapping.admissions, received._id).state, 'processed');
      assert.equal(data.readTrade()[admissionField], null);
      await recovery(module, request, applicant, rebound);
      if (isDecision) {
        const both = latch(), release = latch();
        let committing = 0;
        f.onCommit(async session => {
          if (!session.writes.has(mapping.commissions + '/' + data.tradeId)) return;
          if (++committing === 2) both.release();
          await release.waiting;
        });
        const left = scan(data.tradeId), right = scan(data.tradeId, rebound);
        await both.waiting;
        release.release();
        const results = await Promise.all([left, right]);
        f.onCommit(undefined);
        assert.deepEqual(results.map(result => result.status).sort(), ['succeeded', 'unknown']);
        const winner = results.find(result => result.status === 'succeeded');
        assert.equal(winner.value.commissionFen, 101);
        const retry = await unchanged(() => scan(data.tradeId, rebound));
        assert.deepEqual(retry.result, winner);
        assert.deepEqual(retry.writes, []);
        assert.equal(f.all(mapping.commissions).filter(record => record.tradeId === data.tradeId).length, 1);
      } else assert.deepEqual((await Promise.all([scan(data.tradeId), scan(data.tradeId)])).map(result => result.status), ['expired', 'deferred']);
      continue;
    }
    const works = () => send(module, request, applicant);
    const reads = [
      [mapping.admissions, record => record?.requestId === request.requestId ? { ...record, digest: 'mismatch' } : record],
      [trades, record => record?.[admissionField] ? { ...record, [admissionField]: 'mismatch' } : record],
    ];
    for (const [collection, bad] of reads) {
      f.setReadOverride((name, id, row) => name === collection ? bad(row) ?? row : row);
      try { assert.equal((await unchanged(works)).result.status, 'unknown'); }
      finally { f.setReadOverride(undefined); }
    }
    f.failInsert(mapping.admissions);
    try { assert.equal((await unchanged(works)).result.status, 'unknown'); }
    finally { f.failInsert(undefined); }
    // The first commit succeeds. Break the second transaction and retain the accepted request.
    f.onCommit(session => {
      if (![...session.writes.keys()].some(key => key.startsWith(mapping.admissions + '/'))) return;
      f.onCommit(undefined);
      f.failInsert(isDecision ? outbox : mapping.objectionNotes);
    });
    try {
      assert.equal((await works()).status, 'unknown');
      const received = processed(data.tradeId).find(record => record.requestId === request.requestId);
      assert.equal(received.state, 'received');
      assert.equal(f.read(fees, data.next.feeVersionId).state, 'pending');
      assert.equal(f.read(mapping.objections, data.tradeId), undefined);
      f.setClock(expiresAt + 1);
      assert.equal((await scan(data.tradeId)).status, 'deferred');
      assert.equal((await unchanged(works)).result.status, 'unknown');
    } finally { f.failInsert(undefined); }
    f.onCommit(session => {
      if (![...session.writes.keys()].some(key => key.startsWith(collections.idempotency + '/'))) return;
      f.onCommit(undefined);
      return true;
    });
    assert.equal((await works()).status, 'unknown');
    await recovery(module, request, applicant);
  }
  if (mode === 'races') {
    for (const decideFirst of [true, false]) {
      const data = await revised('simultaneous-' + decideFirst, { submittedAt: start + 48 * hour });
      const decision = data.decide('confirm', data.next.feeVersionId);
      const issue = data.object('object', data.base);
      f.setClock(until);
      for (const [module, request] of [['fee', decision], ['trade', issue]]) {
        f.onCommit(session => {
          if (![...session.writes.keys()].some(key => key.startsWith(mapping.admissions + '/'))) return;
          f.onCommit(undefined);
          return true;
        });
        assert.equal((await send(module, request, applicant)).status, 'unknown');
      }
      assert.ok(data.readTrade().supplementDecisionAdmissionId);
      assert.ok(data.readTrade().supplementObjectionAdmissionId);
      f.setClock(until + 1);
      assert.equal((await scan(data.tradeId)).status, 'deferred');
      const completion = [['fee', decision], ['trade', issue]];
      if (!decideFirst) completion.reverse();
      for (const [module, request] of completion) assert.equal((await send(module, request, applicant)).status, 'succeeded');
      assert.equal(data.balance().state, '异议中');
      assert.equal(data.balance().serviceFen, 2010);
      const note = f.all(mapping.objectionNotes).find(record => record.tradeId === data.tradeId);
      assert.equal(note.feeVersionId, data.base.feeVersionId);
      assert.equal((await scan(data.tradeId)).status, 'deferred');
    }
  }
  if (mode === 'atomicity') {
    const unknown = await open('first-unknown');
    await unknown.end();
    f.setClock(start);
    const firstRequest = unknown.propose('request', '10.10');
    const loseAt = collection => f.onCommit(session => {
      if (![...session.writes.keys()].some(key => key.startsWith(collection + '/'))) return;
      f.onCommit(undefined);
      return true;
    });
    loseAt(collections.idempotency);
    assert.equal((await send('fee', firstRequest)).status, 'unknown');
    const firstPlan = await recovery('fee', firstRequest);
    assert.equal(unknown.balance().firstEffectiveAt, undefined);
    const firstDecision = unknown.decide('decision', firstPlan.feeVersionId);
    loseAt(mapping.admissions);
    assert.equal((await send('fee', firstDecision, applicant)).status, 'unknown');
    assert.equal(unknown.balance().firstEffectiveAt, undefined);
    assert.equal((await scan(unknown.tradeId)).status, 'deferred');
    const effectiveAt = start + hour;
    f.setClock(effectiveAt);
    loseAt(collections.idempotency);
    assert.equal((await send('fee', firstDecision, applicant)).status, 'unknown');
    const recovered = await recovery('fee', firstDecision, applicant);
    assert.equal(recovered.settlement.firstEffectiveAt, effectiveAt);
    assert.equal(recovered.settlement.supplementUntil, effectiveAt + 72 * hour);
    const data = await revised('expiry-rollback', { proofs: true });
    f.setClock(expiresAt + 1);
    for (const table of [fees, trades, decisionFacts, proposalFacts, settlements, grants]) {
      f.failUpdate(table, 0);
      try { assert.equal((await unchanged(() => scan(data.tradeId))).result.status, 'unknown'); }
      finally { f.failUpdate(undefined); }
    }
    f.failInsert(mapping.commissions);
    try { assert.equal((await unchanged(() => scan(data.tradeId))).result.status, 'unknown'); }
    finally { f.failInsert(undefined); }
    f.onCommit(() => { f.onCommit(undefined); return true; });
    assert.equal((await scan(data.tradeId)).status, 'unknown');
    assert.equal((await unchanged(() => scan(data.tradeId))).result.value.commissionFen, 51);
    const { history } = standaloneChecks({ ...ctx, gateway, send, lookup });
    assert.equal((await history(data.next.stageId, data.next.feeVersionId, applicant)).state, '超时');
  }
}

module.exports = { candidateSupplementFixture, verifyCandidateSupplement, start, hour, until, expiresAt };
