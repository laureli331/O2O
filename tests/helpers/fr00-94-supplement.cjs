'use strict';

const assert = require('node:assert/strict');
const { command } = require('./fr00-89-standalone-proof.cjs');

const hour = 3600000;
const start = Date.parse('2026-12-28T10:00:00+08:00');
const until = start + 72 * hour;
const lateSubmit = start + 71 * hour;
const lateExpiry = lateSubmit + 24 * hour;
const tradeId = 'repair-94';
const owner = 'owner';
const provider = 'applicant';
const job = 'synthetic-clock';
const tables94 = Object.fromEntries(['trade', 'settlement', 'fee', 'facts', 'grant', 'objection', 'commission', 'receipt', 'notice', 'admission']
  .map(name => [name, 'synthetic_fr94_' + name]));
const { trade, settlement, fee, facts, grant, objection, commission, receipt, notice, admission } = tables94;

function proposal(key, version, base, amountYuan = '10.10') {
  return command(tradeId, 'propose', key, { name: '工时', willingToAdvance: false,
    ...(base ? { stageId: 'stage-1', baseFeeVersionId: base } : {}),
    items: [{ kind: '服务费', name: '维修', amountYuan }, { kind: '实际支出', name: '材料', amountYuan: '2.00' }] }, version);
}

function decision(id, key, choice = '同意') {
  return command(id, 'decide', key, { decision: choice }, 1);
}

function scan(key) {
  return command(tradeId, 'scan', key, {});
}

function dispute(version, key) {
  return command(tradeId, 'raiseObjection', key, { kind: '费用', body: '核对服务费' }, version);
}

// Test-only mapping. No candidate endpoint handles this ended-trade workflow.
function scenario({ f, shared, tables }) {
  const { sha256, time } = f.gatewayConfig;
  const operations = { propose: 'fee.propose', decide: 'fee.decide', raiseObjection: 'trade.raiseObjection', scan: 'synthetic.scan' };
  const read = name => f.read(name, tradeId);
  const snapshot = () => [...Object.values(tables94), tables.controls].map(name => f.all(name));
  const unchanged = async work => {
    const before = snapshot();
    const result = await work();
    assert.deepEqual(snapshot(), before);
    return result;
  };
  const reset = (patch = {}) => {
    for (const name of Object.values(tables94)) {
      for (const row of f.all(name)) f.removeFixture(name, row._id);
    }
    f.seed(tables.controls, provider, { accountId: provider, revision: 0 });
    f.seed(trade, tradeId, { version: 1, state: 'ended', endedAt: start - hour, dueAt: start - 2 * hour,
      firstAtEnd: '待定', pendingFeeId: null, activeVersionId: null, feeObjectionId: null,
      commissionTerms: { rateBasisPoints: 500, capFen: null }, ...patch });
    f.seed(settlement, tradeId, { state: '待定' });
    f.setClock(start);
  };
  const claim = (actor, objectId, operation, operationKey) => shared.createIdempotencyDocumentId({
    trustedScope: JSON.stringify([actor, objectId]), operation, operationKey,
  }, sha256).documentId;
  const permitted = (actor, operation) => operation === operations.scan ? actor === job : [owner, provider].includes(actor);
  async function lookup(actor, request) {
    const query = shared.parseOperationResultQuery({ protocolVersion: 1, operation: 'getResult', requestId: 'lookup',
      objectId: request.objectId, payload: { module: 'fee', originalOperation: operations[request.operation],
        originalOperationKey: request.operationKey } });
    if (!query || !permitted(actor, query.payload.originalOperation)) return null;
    const id = claim(actor, query.objectId, query.payload.originalOperation, query.payload.originalOperationKey);
    const row = await f.writeFixtures(tx => shared.readCloudBaseTransactionDocument(tx, receipt, id));
    return row?.original ?? null;
  }

  async function send(actor, request) {
    const operation = operations[request.operation];
    if (!operation || !permitted(actor, operation)) return null;
    const id = claim(actor, request.objectId, operation, request.operationKey);
    const digest = sha256(JSON.stringify([request.expectedVersion, request.payload]));
    return f.writeFixtures(async tx => {
      const get = (name, key = tradeId) => shared.readCloudBaseTransactionDocument(tx, name, key);
      const prior = await get(receipt, id);
      if (prior) {
        const result = shared.resolveIdempotencyReuse(prior.digest === digest ? 'same' : 'different', prior.original);
        return result.outcome === 'replay' ? result.originalResult : null;
      }
      const processingAt = time.nowMilliseconds();
      // A pre-existing trusted admission is a fixture input, never a client timestamp.
      const accepted = await get(admission);
      const outstanding = accepted?.state === 'received';
      if (outstanding && (accepted.claimId !== id || accepted.digest !== digest
        || !Number.isSafeInteger(accepted.receivedAt) || accepted.receivedAt > processingAt)) return null;
      const now = outstanding ? accepted.receivedAt : processingAt;
      const current = await get(trade);
      const balance = await get(settlement);
      const main = await get(commission);
      if (!current || !balance || !Number.isSafeInteger(now) || current.state !== 'ended'
        || !Number.isSafeInteger(current.endedAt) || current.endedAt <= current.dueAt || now < current.endedAt
        || !['待定', '待确认'].includes(current.firstAtEnd)) return null;
      if (main) return actor === job ? main : null;
      const pending = current.pendingFeeId && await get(fee, current.pendingFeeId);
      const active = current.activeVersionId && await get(fee, current.activeVersionId);
      const issue = current.feeObjectionId && await get(objection, current.feeObjectionId);
      if ((current.pendingFeeId && !pending) || (current.activeVersionId && !active)
        || (current.feeObjectionId && !issue) || (!active && (balance.serviceFen !== undefined || balance.supplementUntil !== undefined))
        || (active && (active.state !== 'effective' || active.serviceFen !== balance.serviceFen
          || active.expenseFen !== balance.expenseFen || !Number.isSafeInteger(balance.firstEffectiveAt)
          || balance.supplementUntil !== balance.firstEffectiveAt + 72 * hour || now < balance.firstEffectiveAt))) return null;
      const writes = [];
      const save = (name, key, row, insert = false) => writes.push({ name, key, row, insert });
      if (outstanding) save(admission, tradeId, { state: 'processed' });
      const change = { version: current.version + 1 };
      const update = {};
      const value = { requestId: request.requestId, at: now };
      if (request.operation === 'propose') {
        const parsed = shared.parseLinkedRepairProposal(request);
        if (!parsed || pending || parsed.expectedVersion !== current.version || parsed.objectId !== tradeId
          || parsed.linkedChangeId || parsed.baseFeeVersionId !== active?._id || parsed.stageId !== active?.stageId
          || (active && (now > balance.supplementUntil || parsed.serviceFen < active.serviceFen))) return null;
        const next = { tradeId, stageId: 'stage-1', version: 1, authorId: actor, approverId: actor === owner ? provider : owner,
          state: 'pending', serviceFen: parsed.serviceFen, expenseFen: parsed.expenseFen, submittedAt: now,
          ...(active ? { expiresAt: now + 24 * hour, baseFeeVersionId: active._id } : {}) };
        save(fee, id, next, true);
        save(facts, id, { decideAllowed: true }, true);
        save(grant, id, { state: 'synthetic-pending' }, true);
        change.pendingFeeId = id;
        if (!active) update.state = '待确认';
        Object.assign(value, { feeVersionId: id, expiresAt: next.expiresAt ?? null });
      } else if (request.operation === 'raiseObjection') {
        if (!active || issue || request.objectId !== tradeId || request.expectedVersion !== current.version
          || request.payload.kind !== '费用' || !request.payload.body || now > balance.supplementUntil) return null;
        save(objection, id, { tradeId, state: '有效', receivedAt: now, effectiveDeadline: balance.supplementUntil }, true);
        change.feeObjectionId = id;
        update.state = '异议中';
        value.objectionId = id;
      } else {
        const deciding = request.operation === 'decide';
        const parsed = deciding ? shared.parseRepairFeeRequest(request) : null;
        if (deciding && (!parsed || !pending || parsed.objectId !== pending._id || parsed.expectedVersion !== pending.version
          || actor !== pending.approverId || parsed.linkedChangeVersion || now > pending.expiresAt)) return null;
        if (!deciding && (request.objectId !== tradeId || !active)) return null;
        const expired = pending && now > pending.expiresAt;
        if (deciding || expired) {
          const decisionFacts = await get(facts, pending._id);
          if (!decisionFacts?.decideAllowed || pending.state !== 'pending' || pending.baseFeeVersionId !== active?._id
            || (active && pending.expiresAt !== pending.submittedAt + 24 * hour)) return null;
          const approved = parsed?.decision === '同意';
          const state = approved ? 'effective' : expired ? 'expired' : 'rejected';
          save(fee, pending._id, { state, version: pending.version + 1, ...(approved ? { effectiveAt: now } : {}) });
          save(facts, pending._id, { decideAllowed: false });
          save(grant, pending._id, { state: approved ? 'synthetic-effective' : 'revoked' });
          change.pendingFeeId = null;
          value.state = state;
          if (approved) {
            change.activeVersionId = pending._id;
            if (active) {
              save(fee, active._id, { state: 'superseded', version: active.version + 1 });
              save(grant, active._id, { state: 'revoked' });
            }
            Object.assign(update, { serviceFen: pending.serviceFen, expenseFen: pending.expenseFen,
              state: issue ? '异议中' : '补费中', ...(active ? {} : { firstEffectiveAt: now, supplementUntil: now + 72 * hour }) });
          } else if (!active) update.state = '待定';
        }
        if (!deciding && now > balance.supplementUntil && (!pending || expired) && !issue) {
          const basisFen = balance.serviceFen;
          const commissionFen = shared.calculateCommissionFen(basisFen, current.commissionTerms);
          const month = new Date(now + 8 * hour).toISOString().slice(0, 7);
          save(commission, tradeId, { tradeId, basisFen, commissionFen, formedAt: now, month, feeVersionId: active._id }, true);
          update.state = '可计佣';
          value.commissionFen = commissionFen;
        }
        if (!deciding && !writes.length) return null;
      }
      save(trade, tradeId, change);
      if (Object.keys(update).length) save(settlement, tradeId, update);
      save(notice, id, { operation, tradeId }, true);
      save(receipt, id, { digest, original: value }, true);
      for (const account of [owner, provider]) await shared.claimAccountWriteControl(tx, account, f.control);
      for (const { name, key, row, insert } of writes) {
        if (insert) {
          const inserted = await tx.collection(name).add({ _id: key, ...row });
          assert.equal(shared.requireSingleDocumentAddReceipt(inserted, 'transaction').documentId, key);
        } else {
          assert.equal((await tx.collection(name).doc(key).update(row)).updated, 1);
        }
        const saved = await get(name, key);
        for (const field of Object.keys(row)) assert.deepEqual(saved[field], row[field]);
      }
      return value;
    });
  }

  async function first(amount = '10.10', patch = {}) {
    reset(patch);
    f.setClock(start - 100);
    const initial = await send(owner, proposal('first', 1, undefined, amount));
    assert.equal(initial.expiresAt, null);
    assert.equal(read(settlement).serviceFen, undefined);
    f.setClock(start);
    await send(provider, decision(initial.feeVersionId, 'approve'));
    assert.equal(read(settlement).firstEffectiveAt, start);
    assert.equal(read(settlement).supplementUntil, until);
    return initial.feeVersionId;
  }
  async function revised(submittedAt = lateSubmit) {
    const base = await first();
    f.setClock(submittedAt);
    const request = proposal('revision', 3, base, '20.10');
    const next = await send(provider, request);
    assert.equal(next.expiresAt, submittedAt + 24 * hour);
    return { base, next: next.feeVersionId, request };
  }
  const admit = (actor, request) => f.seed(admission, tradeId, { state: 'received', receivedAt: time.nowMilliseconds(),
    claimId: claim(actor, request.objectId, operations[request.operation], request.operationKey),
    digest: sha256(JSON.stringify([request.expectedVersion, request.payload])) });
  return { reset, read, send, lookup, unchanged, first, revised, admit };
}

async function verifySupplement(scene, mode) {
  const { f, latch } = scene;
  const { reset, send, read, lookup, unchanged, first, revised, admit } = scenario(scene);
  const reject = async (actor, request) => assert.equal(await unchanged(() => send(actor, request)), null);
  const checkWindow = () => {
    assert.equal(read(settlement).firstEffectiveAt, start);
    assert.equal(read(settlement).supplementUntil, until);
  };

  if (mode === 'eligibility') {
    for (const patch of [{ state: 'active' }, { state: 'cancelled' }, { endedAt: undefined }, { endedAt: start - 2 * hour },
      { firstAtEnd: '已生效' }, { firstAtEnd: undefined }]) {
      reset(patch);
      await reject(owner, proposal('invalid', 1));
    }
    reset();
    await reject('visitor', proposal('first', 1));
    await reject(job, scan('unknown'));
    const pending = await send(owner, proposal('first', 1));
    await reject(owner, decision(pending.feeVersionId, 'self'));
    await reject(job, scan('pending'));
    await send(provider, decision(pending.feeVersionId, 'decline', '拒绝'));
    assert.equal(read(settlement).state, '待定');
    assert.equal(read(settlement).firstEffectiveAt, undefined);
    reset({ firstAtEnd: '待确认', pendingFeeId: 'pre-end' });
    f.seed(fee, 'pre-end', { tradeId, stageId: 'stage-1', version: 1, authorId: owner, approverId: provider,
      state: 'pending', serviceFen: 0, expenseFen: 200, submittedAt: start - 50 * hour });
    f.seed(facts, 'pre-end', { decideAllowed: true });
    f.seed(grant, 'pre-end', { state: 'synthetic-pending' });
    f.seed(settlement, tradeId, { state: '待确认' });
    await send(provider, decision('pre-end', 'approve'));
    checkWindow();
    f.setClock(until + 1);
    assert.equal((await send(job, scan('free'))).commissionFen, 0);
    const original = read(commission);
    assert.deepEqual(await unchanged(() => send(job, scan('repeat'))), original);
    await reject(owner, proposal('new', 3, read(trade).activeVersionId));
    assert.equal(f.all(commission).length, 1);
    return;
  }

  if (mode === 'deadlines') {
    for (const delta of [-1, 0, 1]) {
      const base = await first();
      f.setClock(until + delta);
      if (delta <= 0) {
        await reject(job, scan('early'));
        assert.equal((await send(owner, dispute(3, 'issue'))).objectionId, read(trade).feeObjectionId);
        f.setClock(until + 1);
        await reject(job, scan('blocked'));
      } else {
        await reject(owner, dispute(3, 'issue'));
        await reject(provider, proposal('late', 3, base));
        assert.equal((await send(job, scan('due'))).commissionFen, 51);
        assert.equal(read(commission).basisFen, 1010);
        assert.equal(read(commission).formedAt, until + 1);
      }
      await first();
      f.setClock(until + delta);
      const request = proposal('revision', 3, read(trade).activeVersionId, '20.10');
      if (delta > 0) await reject(provider, request);
      else assert.equal((await send(provider, request)).expiresAt, until + delta + 24 * hour);
      for (const at of [start + hour, start + 48 * hour, lateSubmit]) {
        const { base, next } = await revised(at);
        f.setClock(at + 24 * hour + delta);
        if (delta <= 0) {
          await reject(job, scan('early'));
          assert.equal((await send(owner, decision(next, 'approve-revision'))).state, 'effective');
          assert.equal(read(trade).activeVersionId, next);
          assert.equal(read(settlement).serviceFen, 2010);
        } else {
          await reject(owner, decision(next, 'late'));
          assert.equal((await send(job, scan('expire'))).state, 'expired');
          assert.equal(f.read(fee, next).state, 'expired');
          assert.equal(f.read(facts, next).decideAllowed, false);
          assert.equal(f.read(grant, next).state, 'revoked');
          assert.equal(f.read(fee, base).state, 'effective');
          assert.equal(f.read(grant, base).state, 'synthetic-effective');
          assert.equal(read(trade).pendingFeeId, null);
          assert.equal(read(settlement).serviceFen, 1010);
          assert.equal(Boolean(read(commission)), at + 24 * hour >= until);
        }
        checkWindow();
        f.setClock(Math.max(until, at + 24 * hour) + 2);
        await send(job, scan('final'));
        assert.equal(read(commission).commissionFen, delta <= 0 ? 101 : 51);
        assert.equal(f.all(commission).length, 1);
      }
    }
    return;
  }

  if (mode === 'overlap') {
    for (const kind of ['decision', 'objection']) {
      const { next } = await revised();
      const request = kind === 'decision' ? decision(next, 'timely') : dispute(4, 'timely');
      const deadline = kind === 'decision' ? lateExpiry : until;
      f.setClock(deadline);
      admit(owner, request);
      f.setClock(lateExpiry + 1);
      await reject(job, scan('before-processing'));
      await reject(provider, request);
      await reject(owner, { ...request, payload: { ...request.payload, body: '不同内容' } });
      assert.equal((await send(owner, request)).at, deadline);
      assert.equal(read(admission).state, 'processed');
      const result = await send(job, scan('after-processing'));
      if (kind === 'decision') assert.equal(result.commissionFen, 101);
      else {
        assert.equal(result.state, 'expired');
        assert.equal(read(commission), undefined);
        assert.equal(f.read(objection, read(trade).feeObjectionId).receivedAt, until);
      }
    }
    for (const at of [until + 1, lateExpiry - 1, lateExpiry]) {
      const { next } = await revised();
      f.setClock(at);
      await reject(job, scan('early'));
      await reject(provider, dispute(4, 'late-issue'));
      assert.equal((await send(owner, decision(next, 'approve-revision'))).state, 'effective');
      checkWindow();
      assert.equal((await send(job, scan('final'))).commissionFen, 101);
      assert.equal(read(commission).month, at === until + 1 ? '2026-12' : '2027-01');
    }
    for (const status of ['有效', '解除中']) {
      const { next } = await revised();
      f.setClock(until);
      const issue = await send(provider, dispute(4, 'issue'));
      f.seed(objection, issue.objectionId, { ...f.read(objection, issue.objectionId), state: status });
      f.setClock(lateExpiry + 1);
      assert.equal((await send(job, scan('expire'))).state, 'expired');
      assert.equal(f.read(fee, next).state, 'expired');
      assert.equal(read(settlement).state, '异议中');
      await reject(job, scan('still-blocked'));
      assert.equal(read(commission), undefined);
      // Inject a resolved snapshot, without simulating the separate release workflow.
      f.seed(objection, issue.objectionId, { ...f.read(objection, issue.objectionId), state: '已解除' });
      f.seed(trade, tradeId, { ...read(trade), feeObjectionId: null });
      assert.equal((await send(job, scan('after-release'))).commissionFen, 51);
      checkWindow();
    }
    return;
  }

  if (mode === 'atomicity') {
    const recover = async (actor, request) => {
      f.onCommit(() => { f.onCommit(undefined); return true; });
      await assert.rejects(() => send(actor, request), { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
      const index = f.calls.length;
      const original = await unchanged(() => lookup(actor, request));
      assert.equal(original.requestId, request.requestId);
      assert.ok(f.calls.slice(index).every(call => ['database.startTransaction', 'database.getDocument',
        'database.commitTransaction'].includes(call.action)));
      assert.equal(await lookup('visitor', request), null);
      assert.equal(await lookup(actor, { ...request, operationKey: 'wrong' }), null);
      assert.deepEqual(await unchanged(() => send(actor, { ...request, requestId: 'retry' })), original);
      return original;
    };
    const rollback = async (actor, request, updates, inserts) => {
      for (const name of [...updates, ...inserts]) {
        if (updates.includes(name)) f.failUpdate(name, 0);
        else f.failInsert(name);
        try {
          await unchanged(() => assert.rejects(() => send(actor, request)));
          assert.equal(await lookup(actor, request), null);
        } finally {
          f.failUpdate(undefined);
          f.failInsert(undefined);
        }
      }
    };
    reset();
    const initial = proposal('first', 1);
    await rollback(owner, initial, [trade, settlement], [fee, facts, grant, notice, receipt]);
    const pending = await recover(owner, initial);
    await reject(owner, proposal('first', 1, undefined, '20.00'));
    const approve = decision(pending.feeVersionId, 'approve');
    await rollback(provider, approve, [trade, fee, facts, grant, settlement], [notice, receipt]);
    await recover(provider, approve);
    const { next } = await revised();
    f.setClock(lateExpiry + 1);
    const expire = scan('expire');
    await rollback(job, expire, [trade, fee, facts, grant, settlement], [commission, notice, receipt]);
    f.setReadOverride((name, key, row) => name === fee && key === next && row?.state === 'expired'
      ? { ...row, state: 'pending' } : row);
    await unchanged(() => assert.rejects(() => send(job, expire)));
    f.setReadOverride(undefined);
    assert.equal((await recover(job, expire)).commissionFen, 51);
    assert.equal(f.all(commission).length, 1);
    assert.equal(f.all(notice).length, 4);
    assert.equal(f.all(receipt).length, 4);
    return;
  }

  assert.equal(mode, 'races');
  for (const reverse of [false, true]) {
    for (const kind of ['decision', 'objection', 'scan']) {
      const { next } = await revised();
      const firstAction = kind === 'decision' ? [owner, decision(next, 'confirm')]
        : kind === 'objection' ? [provider, dispute(4, 'issue')] : [job, scan('first-scan')];
      const secondAction = [job, scan('second-scan')];
      const before = kind === 'decision' ? lateExpiry : kind === 'objection' ? until : lateExpiry + 1;
      const after = lateExpiry + 1;
      const paused = latch(), resume = latch();
      f.setClock(before);
      f.onCommit(async () => {
        f.onCommit(undefined);
        f.setClock(after);
        paused.release();
        await resume.waiting;
      });
      const earlier = send(...firstAction);
      await paused.waiting;
      if (reverse) {
        const secondPaused = latch(), secondResume = latch();
        f.onCommit(async () => {
          f.onCommit(undefined);
          secondPaused.release();
          await secondResume.waiting;
        });
        const later = send(...secondAction);
        await secondPaused.waiting;
        resume.release();
        const result = await earlier;
        assert.deepEqual(await lookup(...firstAction), result);
        secondResume.release();
        await assert.rejects(later, { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
        assert.equal(await lookup(...secondAction), null);
        await send(job, scan('finish'));
      } else {
        const result = await send(...secondAction);
        resume.release();
        await assert.rejects(earlier, { code: 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' });
        assert.equal(await lookup(...firstAction), null);
        assert.deepEqual(await lookup(...secondAction), result);
      }
      assert.equal(f.all(commission).length, reverse && kind === 'objection' ? 0 : 1);
      assert.equal(f.read(fee, next).state, reverse && kind === 'decision' ? 'effective' : 'expired');
      if (read(commission)) assert.equal(read(commission).basisFen, reverse && kind === 'decision' ? 2010 : 1010);
      checkWindow();
    }
  }
}

module.exports = { verifySupplement };
