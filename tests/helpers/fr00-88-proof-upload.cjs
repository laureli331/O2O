'use strict';

const assert = require('node:assert/strict');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a6kAAAAASUVORK5CYII=', 'base64');

async function verifyProofUpload(ctx) {
  const { f, gateway, bind, journey, now, send, lookup, invocation, applicant, visitor, owner, environmentId, proofFiles,
    objects, files, jobs, grants, proofScope, outbox, tables, trades, fees, changes, stages, settlements, proposalFacts,
    decisionFacts, collections } = ctx;
  const receipts = collections.idempotency;
  const snapshot = () => [files, jobs, grants, proofScope, outbox, tables.controls, trades, fees, changes, stages,
    settlements, proposalFacts, decisionFacts, receipts].map(name => f.all(name));
  const command = (objectId, operation, key, payload, expectedVersion) => ({
    protocolVersion: 1, requestId: key, operationKey: key, objectId, operation, payload,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  });
  const http = async (path, request, caller) => {
    const response = await gateway.http('POST', '/api/v1/' + path, JSON.stringify(request), caller);
    assert.equal(response.headers['Cache-Control'], 'no-store');
    return JSON.parse(response.body);
  };
  const rollback = async (run, table, update = false) => {
    const before = snapshot();
    if (update) f.failUpdate(table, 0);
    else f.failInsert(table);
    const result = await run();
    assert.ok(['unknown', 'rejected'].includes(result.status), JSON.stringify(result));
    f.failUpdate(undefined);
    f.failInsert(undefined);
    assert.deepEqual(snapshot(), before);
  };
  const recover = async (module, request, actor, original) => {
    const before = snapshot();
    const result = await lookup(module, request.objectId, request.operation, request.operationKey, actor);
    assert.deepEqual(result.value.original, original);
    assert.deepEqual(await send(module, { ...request, requestId: 'repeat' }, actor), original);
    assert.deepEqual(snapshot(), before);
  };
  const issue = (fileId, feeId, actor) => send('file', { protocolVersion: 1, requestId: 'issue', operation: 'getAccess',
    objectId: fileId, payload: { purpose: '交易凭据', target: { type: 'feeVersions', id: feeId } } }, actor);
  const read = (ticket, actor) => gateway.readRepairProof(ticket, actor);
  const prepare = (tradeId, name) => command('me', 'prepare', name, { purpose: '交易凭据', mime: 'image/png',
    sizeBytes: png.length, target: { type: 'trades', id: tradeId } });
  const job = fileId => ({ source: 'internal-job', environmentId, scope: 'job.checkMedia', fileId });
  let previous;
  let previousSpare;
  for (const first of ['fee', 'trade']) {
    for (const actor of [invocation, applicant]) {
      const reviewer = actor === invocation ? applicant : invocation;
      const authorId = actor === invocation ? owner : 'applicant';
      const reviewerId = actor === invocation ? 'applicant' : owner;
      const name = '88-' + first + actor.openId;
      const { tradeId, termsId } = await journey(name);
      const trade = f.read(trades, tradeId);
      const stageId = 'stage-' + tradeId;
      const activeVersionId = 'active-' + tradeId;
      f.seed(stages, stageId, { tradeId, activeVersionId });
      f.seed(fees, activeVersionId, { tradeId, stageId, version: 1, revision: 1, state: 'effective', authorId,
        approverId: reviewerId, serviceFen: 50, expenseFen: 0, items: [{ lineNo: 1, kind: '服务费', name: '旧工时', amountFen: 50 }] });
      f.seed(settlements, tradeId, { tradeId, termsId, state: '待定', serviceFen: 50, expenseFen: 0 });
      f.seed(proposalFacts, tradeId, { tradeId, termsId, actor: authorId, reviewer: reviewerId, tradeVersion: trade.version,
        complete: true, allowed: true, kind: 'ordinary', pendingChangeId: null, pendingFeeId: null, counterpartVersion: null, otherStagesFen: 0 });
      const request = prepare(tradeId, name + '-prepare');
      const start = now();
      for (const invalid of [{ ...request, expectedVersion: 1 }, { ...request, objectId: tradeId },
        ...[{ purpose: '地址附件' }, { mime: 'image/gif' }, { sizeBytes: 0 }, { sizeBytes: 5242881 },
          { target: { type: 'feeVersions', id: tradeId } }, { ownerId: authorId }].map(patch => ({ ...request, payload: { ...request.payload, ...patch } }))]) {
        assert.equal((await send('file', invalid, actor)).status, 'rejected');
      }
      assert.equal((await send('file', request, visitor)).status, 'rejected');
      const missing = bind({ proofFiles: { readFile: proofFiles.readFile, openReadStream: proofFiles.openReadStream } });
      assert.equal((await missing.cloud({ module: 'file', request }, actor)).status, 'rejected');
      for (const table of [files, receipts]) await rollback(() => send('file', request, actor), table);
      const reserved = await http('file/prepare', request, actor);
      assert.equal(reserved.status, 'succeeded');
      const { fileId, uploadTicket, expiresAt } = reserved.value;
      assert.equal(reserved.value.version, 1);
      assert.equal(f.read(files, fileId).visibility, '私有');
      assert.equal((await send('file', { ...request, payload: { ...request.payload, sizeBytes: 8 } }, actor)).error.code, 'OPERATION_KEY_CONFLICT');
      await recover('file', request, actor, reserved);
      const upload = { fileId, uploadTicket, bytes: png };
      for (const other of [reviewer, visitor, { ...actor, environmentId: 'other' }]) {
        assert.equal(await gateway.uploadRepairProof(upload, other), false);
      }
      const complete = command(fileId, 'complete', name + '-complete', {}, 1);
      assert.equal((await send('file', complete, actor)).status, 'rejected');
      assert.equal(await gateway.uploadRepairProof({ ...upload, bytes: png.subarray(1) }, actor), false);
      assert.equal(await gateway.uploadRepairProof({ ...upload, uploadTicket: uploadTicket + '0' }, actor), false);
      f.setClock(expiresAt);
      assert.equal(await gateway.uploadRepairProof(upload, actor), false);
      const result = await http('operation/getResult', { protocolVersion: 1, requestId: 'recover', operation: 'getResult', objectId: 'me',
        payload: { module: 'file', originalOperation: 'prepare', originalOperationKey: request.operationKey } }, actor);
      const fresh = result.value.original.value.uploadTicket;
      assert.notEqual(fresh, uploadTicket);
      const payload = { ...upload, uploadTicket: fresh };
      const puts = await Promise.all([gateway.uploadRepairProof(payload, actor), gateway.uploadRepairProof(payload, actor)]);
      assert.deepEqual(puts.sort(), [false, true]);
      assert.equal(await gateway.uploadRepairProof({ ...payload, bytes: Buffer.alloc(png.length) }, actor), false);
      const ref = f.read(files, fileId).storageRef;
      assert.deepEqual(objects.get(ref), png);
      for (const bad of [Buffer.alloc(png.length), Buffer.alloc(png.length + 1), png.subarray(1)]) {
        objects.set(ref, bad);
        assert.equal((await send('file', complete, actor)).status, 'rejected');
      }
      objects.set(ref, png);
      for (const invalid of [{ ...complete, expectedVersion: 2 }, { ...complete, payload: { mime: 'image/png' } }]) {
        assert.equal((await send('file', invalid, actor)).status, 'rejected');
      }
      assert.equal((await send('file', complete, reviewer)).status, 'rejected');
      for (const table of [jobs, receipts]) await rollback(() => send('file', complete, actor), table);
      await rollback(() => send('file', complete, actor), files, true);
      f.onCommit(session => [...session.writes.keys()].some(key => key.startsWith(jobs + '/')));
      assert.equal((await http('file/complete', complete, actor)).status, 'unknown');
      f.onCommit(undefined);
      const completed = { status: 'succeeded', requestId: complete.requestId, value: { fileId, version: 2, state: '待检', safetyState: '检测中' } };
      await recover('file', complete, actor, completed);
      assert.equal((await lookup('file', 'me', 'prepare', request.operationKey, actor)).status, 'rejected');
      assert.equal(await gateway.uploadRepairProof(payload, actor), false);
      const check = () => gateway.checkRepairProof(fileId, job(fileId));
      for (const context of [actor, { ...job(fileId), environmentId: 'other' }, { ...job(fileId), fileId: 'other' },
        { ...job(fileId), scope: 'job.expireTrade' }]) assert.equal(await gateway.checkRepairProof(fileId, context), false);
      assert.notEqual((await send('job', { ...complete, operation: 'checkMedia' }, actor))?.status, 'succeeded');
      const line = { kind: '实际支出', name: '材料', amountYuan: '1.00', proofIds: [fileId] };
      const feePayload = { stageId, baseFeeVersionId: activeVersionId, name: '工时', willingToAdvance: false, items: [line] };
      const propose = (module, change) => command(tradeId, module === 'fee' ? 'propose' : 'proposeChange', name + '-' + module,
        module === 'fee' ? { ...feePayload, ...change } : { baseTermsId: termsId, proposal: { content: '合成履约文本' }, ...change },
        f.read(trades, tradeId).version);
      assert.equal((await send('fee', propose('fee'), actor)).status, 'rejected');
      await rollback(() => send('fee', propose('fee'), actor));
      for (const items of [[{ ...line, kind: '服务费' }], [line, line], [{ ...line, proofIds: [fileId, fileId] }],
        [{ ...line, proofIds: ['a', 'b', 'c', 'd'] }], [{ ...line, proofIds: ['missing'] }]]) {
        await rollback(() => send('fee', propose('fee', { items }), actor));
      }
      const tampered = Buffer.from(png);
      tampered[tampered.length - 1] ^= 1;
      objects.set(ref, tampered);
      assert.equal(await check(), false);
      objects.set(ref, png);
      const inspect = proofFiles.upload.inspect;
      proofFiles.upload.inspect = async bytes => ({ ...await inspect(bytes), safetyState: '未知' });
      assert.equal(await check(), false);
      proofFiles.upload.inspect = inspect;
      assert.equal(await check(), true);
      assert.equal(await check(), false);
      await recover('file', complete, actor, completed);
      assert.equal(f.read(files, fileId).version, 3);
      const extra = async (suffix, sender) => {
        const result = await send('file', prepare(tradeId, name + suffix), sender);
        const { fileId, uploadTicket } = result.value;
        assert.equal(await gateway.uploadRepairProof({ fileId, uploadTicket, bytes: png }, sender), true);
        const done = await send('file', command(fileId, 'complete', name + suffix + '-complete', {}, 1), sender);
        assert.equal(done.status, 'succeeded');
        assert.equal(await gateway.checkRepairProof(fileId, job(fileId)), true);
        return fileId;
      };
      const otherOwner = await extra('-other', reviewer);
      const spare = await extra('-spare', actor);
      for (const other of [otherOwner, previousSpare].filter(Boolean)) {
        await rollback(() => send('fee', propose('fee', { items: [{ ...line, proofIds: [fileId, other] }] }), actor));
      }
      previousSpare = spare;
      for (const patch of [{ round: trade.round + 1 }, { ownerId: reviewerId }, { deletedAt: now() },
        { safetyState: '未知' }, { visibility: '按对象授权' }, { purpose: '地址附件' }]) {
        f.setReadOverride((table, id, value) => table === files && id === fileId ? { ...value, ...patch } : value);
        await rollback(() => send('fee', propose('fee'), actor));
        f.setReadOverride(undefined);
      }
      f.setReadOverride((table, id, value) => table === jobs && id === fileId ? { ...value, contentDigest: 'wrong' } : value);
      await rollback(() => send('fee', propose('fee'), actor));
      f.setReadOverride(undefined);
      const proofIds = [fileId];
      if (first === 'trade' && actor === invocation) {
        proofIds.push(await extra('-second', actor), await extra('-third', actor));
        feePayload.items = [{ ...line, proofIds }];
      }
      const firstRequest = propose(first);
      if (first === 'fee') {
        await rollback(() => send('fee', firstRequest, actor), files, true);
        await rollback(() => send('fee', firstRequest, actor), fees);
      }
      const initial = await send(first, firstRequest, actor);
      assert.equal(initial.status, 'succeeded');
      const second = first === 'fee' ? 'trade' : 'fee';
      const secondRequest = propose(second, first === 'fee' ? { linkedFeeVersionId: initial.value.feeVersionId } : { linkedChangeId: initial.value.changeId });
      if (first === 'fee') {
        assert.equal(f.read(files, fileId).feeVersionId, initial.value.feeVersionId);
        assert.deepEqual(f.read(proofScope, initial.value.feeVersionId).fileIds, [fileId]);
        assert.equal((await issue(fileId, initial.value.feeVersionId, actor)).status, 'succeeded');
        f.setReadOverride((table, id, value) => table === fees && id === initial.value.feeVersionId
          ? { ...value, items: [{ ...value.items[0], proofIds: [] }] } : value);
        await rollback(() => send(second, secondRequest, actor));
        f.setReadOverride(undefined);
      }
      const submit = () => send(second, secondRequest, actor);
      for (const table of [decisionFacts, receipts, outbox]) await rollback(submit, table, table === decisionFacts && first === 'fee');
      if (second === 'fee') {
        for (const table of [grants, proofScope]) await rollback(submit, table);
      }
      if (second === 'fee') await rollback(submit, files, true);
      const linked = await submit();
      assert.equal(linked.status, 'succeeded');
      const feeId = initial.value.feeVersionId ?? linked.value.feeVersionId;
      const changeId = initial.value.changeId ?? linked.value.changeId;
      const fee = f.read(fees, feeId);
      const change = f.read(changes, changeId);
      assert.deepEqual(fee.items[0].proofIds, proofIds);
      assert.equal(fee.linkedChangeId, changeId);
      assert.equal(change.feeVersionId, feeId);
      assert.equal(f.read(files, fileId).feeVersionId, feeId);
      assert.equal(f.read(files, fileId).version, 4);
      const scope = f.read(proofScope, feeId);
      assert.deepEqual(scope.fileIds, proofIds);
      assert.deepEqual(scope.grantIds.map(id => f.read(grants, id).viewerId), [authorId, reviewerId]);
      await recover(first, firstRequest, actor, initial);
      await recover(second, secondRequest, actor, linked);
      assert.equal((await issue(fileId, feeId, visitor)).status, 'rejected');
      assert.equal((await issue(fileId, activeVersionId, actor)).status, 'rejected');
      if (previous) assert.equal((await issue(previous, feeId, actor)).status, 'rejected');
      const tickets = [];
      const history = async caller => (await send('fee', { protocolVersion: 1, requestId: 'history', operation: 'history',
        objectId: stageId, payload: {} }, caller)).value.items[0].items[0].proofIds;
      for (const caller of [actor, reviewer]) {
        const access = await issue(fileId, feeId, caller);
        assert.equal(access.status, 'succeeded');
        const ticket = { fileId, feeVersionId: feeId, accessTicket: access.value.accessTicket };
        tickets.push(ticket);
        assert.deepEqual(await read(ticket, caller), png);
        assert.equal(await read(ticket, caller === actor ? reviewer : actor), null);
        assert.deepEqual(await history(caller), proofIds);
        for (const extraId of proofIds.slice(1)) {
          const extraTicket = await issue(extraId, feeId, caller);
          assert.deepEqual(await read({ fileId: extraId, feeVersionId: feeId, accessTicket: extraTicket.value.accessTicket }, caller), png);
          assert.equal(await read({ ...ticket, fileId: extraId }, caller), null);
        }
        objects.set(ref, tampered);
        assert.equal(await read(ticket, caller), null);
        objects.set(ref, png);
      }
      const entry = actor === invocation ? 'trade' : 'fee';
      const withdraw = command(entry === 'fee' ? feeId : changeId, entry === 'fee' ? 'withdraw' : 'withdrawChange',
        name + '-withdraw', {}, entry === 'fee' ? fee.version : change.version);
      for (const patch of [{ grantIds: [] }, { grantIds: [scope.grantIds[0]] }, { fileIds: [] }, { fileIds: ['other'] },
        { fileIds: undefined, grantIds: [] }]) {
        f.setReadOverride((table, id, value) => table === proofScope && id === feeId ? { ...value, ...patch } : value);
        assert.equal((await issue(fileId, feeId, actor)).status, 'rejected');
        await rollback(() => send(entry, withdraw, actor));
        f.setReadOverride(undefined);
      }
      f.setReadOverride((table, id, value) => table === fees && id === feeId ? { ...value, items: [{ ...fee.items[0], proofIds: [] }] } : value);
      await rollback(() => send(entry, withdraw, actor));
      f.setReadOverride(undefined);
      await rollback(() => send(entry, withdraw, actor), grants, true);
      const withdrawn = await send(entry, withdraw, actor);
      assert.equal(withdrawn.status, 'succeeded');
      await recover(entry, withdraw, actor, withdrawn);
      for (const [index, caller] of [actor, reviewer].entries()) {
        assert.equal(await read(tickets[index], caller), null);
        assert.equal((await issue(fileId, feeId, caller)).status, 'rejected');
        assert.equal(await history(caller), undefined);
      }
      assert.ok(scope.grantIds.every(id => f.read(grants, id).state === '撤销'));
      await rollback(() => send('fee', { ...propose('fee'), operationKey: name + '-reuse' }, actor));
      assert.equal((await send('fee', { ...propose('fee'), operationKey: name + '-reuse' }, actor)).status, 'rejected');
      await recover(first, firstRequest, actor, initial);
      await recover(second, secondRequest, actor, linked);
      assert.doesNotMatch(JSON.stringify(f.all(receipts)), /uploadTicket|accessTicket|storageRef|private\/|proofIds/);
      previous = fileId;
      f.setClock(start);
    }
  }
}

module.exports = { verifyProofUpload };
