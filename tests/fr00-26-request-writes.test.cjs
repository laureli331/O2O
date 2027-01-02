'use strict';
const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');
const repair = require('./helpers/repair-version-synthetic.cjs');

const { outputFiles: [bundle] } = buildSync({ stdin: { resolveDir: join(__dirname, '..'), contents: `
  export * from './apps/cloud-functions/src/entrypoints/request-writes-local.ts';
  export * from './apps/cloud-functions/src/entrypoints/verified-invocation-identity.ts';
  export * from './apps/cloud-functions/src/adapters/request-writes-cloudbase.ts';
  export * from './packages/shared/src/application/run-new-qualified-request-command.ts';
    export * from './packages/shared/src/application/request-write-service.ts';
  export * from './packages/shared/src/contracts/account-qualification.ts';
  export * from './packages/shared/src/application/claim-account-write-control.ts';
  export * from './packages/shared/src/application/resolve-qualified-account.ts';
  export * from './packages/shared/src/application/resolve-account-identity.ts';
  export * from './packages/shared/src/contracts/repair-request-publication.ts';
  export * from './packages/shared/src/contracts/errand-request-publication.ts';
  export * from './packages/shared/src/contracts/request-application-command.ts';
` }, bundle: true, platform: 'node', format: 'cjs', write: false });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', bundle.text)(require, loaded, loaded.exports);
const { createLocalRequestWriteEntrypoint, createCloudBaseLocalRequestWriteEntrypoint, persistNewRequestCommand,
  runNewQualifiedRequestCommand, readVerifiedInvocationIdentity, parseRepairRequestPublicationCommand,
  resolveAccountIdentity, queryNewRequestCommand } = loaded.exports;
const qualification = { accountId: 'account-a', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } };
function harness(facts) {
  const seen = [];
  let transactions = 0;
  const handler = createLocalRequestWriteEntrypoint({ expectedWechatAppId: 'wx1234567890abcdef', expectedEnvironmentId: 'env-a',
    readVerifiedInvocation: typeof facts === 'function' ? facts : () => facts, expectedAccountWriteControlCollection: 'controls',
    readVerifiedWechatIdentity: async () => ({ appId: 'wx1234567890abcdef', openId: 'openid' }),
    runAtomic: async (work) => { transactions += 1; return work({}); },
    findWechatAccountBindingsForWrite: async (_tx, identity) => [{
      ...identity, accountId: identity.openId === 'openid-b' ? 'account-b' : 'account-a',
    }],
    readAccountQualificationForWrite: async (_tx, accountId) => ({ ...qualification, accountId }),
    readAccountControl: async (_tx, accountId) => ({ accountId, revision: 0 }),
    updateAccountControlIfCurrent: async () => 1,
    persist: async (_tx, accountId, command) => { seen.push([accountId, command.kind]); return 'ok'; } });
  return { handler, seen, transactionCount: () => transactions };
}
const verified = { source: 'wechat-mini-program', appId: 'wx1234567890abcdef', environmentId: 'env-a', openId: 'openid' };
const commands = [
  { protocolVersion: 1, requestId: 'r1', objectId: 'd1', operationKey: 'k1', operation: 'repair.publish', payload: { title: '社区服务', description: '请帮忙处理', business: 'repair', repairCategory: '家电', community: '幸福社区', imageAssetIds: [], startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T16:00' } },
  { protocolVersion: 1, requestId: 'r2', objectId: 'd2', operationKey: 'k2', operation: 'errand.publish', payload: { title: '社区服务', description: '请帮忙处理', taskType: '取送物品', community: '幸福社区', serviceFeeYuan: '10.00', attachmentAssetIds: [], pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T16:00' } },
  { protocolVersion: 1, requestId: 'r3', objectId: 'd1', operationKey: 'k3', operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } },
  { protocolVersion: 1, requestId: 'r4', objectId: 'd2', operationKey: 'k4', operation: 'errand.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '10', advanceTerms: { willingToAdvance: false } } },
];

test('FR00-54 keeps the PRD content revision boundary explicit', () => {
  const { readFileSync } = require('node:fs');
  const read = (file) => readFileSync(join(__dirname, '..', file), 'utf8');
  assert.match(read('docs/prd.md'), /\x60activeRevisionId\x60.*demandRevisions/);
  const audit = read('docs/fr00-54-repair-content-mapping-audit.md');
  assert.match(audit, /不能把版本内容平铺到需求摘要作为最终修复/);
  assert.match(audit, /生产版本写入及物理映射缺证/);
});
test('rejects unverified invocation before persistence', async () => {
  const f = harness({ ...verified, environmentId: 'wrong' });
  assert.deepEqual(await f.handler(commands[0], {}), { status: 'rejected', code: 'unverified-invocation' });
  assert.equal(f.seen.length, 0);
});
test('repair invocation uses current synthetic host facts and never falls back to stale WeChat context', async () => {
  // These handles model a trusted adapter result. They do not parse or validate CloudBase tickets.
  const accountA = {};
  const accountB = {};
  const wrongApp = {};
  const wrongEnvironment = {};
  const simulatedHost = new Map([
    [accountA, verified],
    [accountB, { ...verified, openId: 'openid-b' }],
    [wrongApp, { ...verified, appId: 'wx0000000000000000' }],
    [wrongEnvironment, { ...verified, environmentId: 'env-b' }],
  ]);
  const { handler, seen, transactionCount } = harness((context) => simulatedHost.get(context.handle));
  const command = commands[0];
  const request = (handle) => ({ handle, staleWechatContext: verified });
  assert.equal((await handler(command, request(accountA))).status, 'succeeded');
  for (const context of [
    request(undefined),
    { ...request(undefined), adminCredential: 'synthetic-admin' },
    { ...request(undefined), authenticatedUserId: 'synthetic-user-without-verified-source' },
    request({}),
    request(wrongApp),
    request(wrongEnvironment),
  ]) {
    assert.deepEqual(await handler(command, context), { status: 'rejected', code: 'unverified-invocation' });
    assert.equal(transactionCount(), 1);
  }
  assert.equal((await handler(command, request(accountB))).status, 'succeeded');
  const concurrent = await Promise.all([
    handler(command, request(accountA)), handler(command, request(accountB)),
  ]);
  assert.deepEqual(concurrent.map(({ status }) => status), ['succeeded', 'succeeded']);
  assert.equal(transactionCount(), 4);
  assert.deepEqual(seen.slice(0, 2).map(([accountId]) => accountId), ['account-a', 'account-b']);
  assert.deepEqual(seen.slice(2).map(([accountId]) => accountId).sort(), ['account-a', 'account-b']);
});
test('shared identity snapshot rejects malformed, missing and hostile verifier facts', () => {
  assert.deepEqual(readVerifiedInvocationIdentity(verified, verified.appId, verified.environmentId), { appId: verified.appId, openId: verified.openId });
  assert.equal(readVerifiedInvocationIdentity({ ...verified, openId: ' bad ' }, verified.appId, verified.environmentId), null);
  assert.equal(readVerifiedInvocationIdentity({ source: verified.source, appId: verified.appId, environmentId: verified.environmentId }, verified.appId, verified.environmentId), null);
  assert.equal(readVerifiedInvocationIdentity({ ...verified, appId: 'wrong' }, verified.appId, verified.environmentId), null);
  assert.equal(readVerifiedInvocationIdentity({ ...verified, environmentId: 'wrong' }, verified.appId, verified.environmentId), null);
  assert.equal(readVerifiedInvocationIdentity(new Proxy({}, { getOwnPropertyDescriptor() { throw Error('hostile'); } }), verified.appId, verified.environmentId), null);
});
test('synthetic user tickets bind accounts without certifying the original invocation channel', async () => {
  const { generateKeyPairSync } = require('node:crypto');
  const jwt = require('jsonwebtoken');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://issuer.example.invalid';
  const now = 1000;
  const accounts = new Map([
    ['user-a', { appId: verified.appId, openId: 'openid-a', accountId: 'account-a' }],
    ['user-b', { appId: verified.appId, openId: 'openid-b', accountId: 'account-b' }],
  ]);
  const claims = { iss: issuer, aud: verified.environmentId, sub: 'user-a', role: 'authenticated' };
  const sign = (overrides, includeExpiry = true) => jwt.sign({
    ...claims, ...(includeExpiry ? { exp: now + 60 } : {}), ...overrides,
  }, privateKey, { algorithm: 'RS256', noTimestamp: true });
  // The role and bindings are synthetic inputs, not verified CloudBase runtime claims.
  const registeredBinding = ({ ticket }) => {
    try {
      const claims = jwt.verify(ticket, publicKey, {
        algorithms: ['RS256'], issuer, audience: verified.environmentId, clockTimestamp: now,
      });
      return claims.role === 'authenticated' && typeof claims.exp === 'number' ? accounts.get(claims.sub) : undefined;
    } catch {
      return undefined;
    }
  };
  const bindings = [...accounts.values()];
  const findBindings = async (_view, identity) => bindings.filter(
    row => row.appId === identity.appId && row.openId === identity.openId,
  );
  const identityPorts = request => ({
    expectedWechatAppId: verified.appId,
    readVerifiedWechatIdentity: async () => registeredBinding(request),
  });
  const resolve = request => resolveAccountIdentity({
    ...identityPorts(request),
    findWechatAccountBindings: identity => findBindings(null, identity),
  });
  const command = commands[0];
  const state = new Map();
  const ports = persistencePorts(state);
  const write = request => runNewQualifiedRequestCommand(command, {
    ...identityPorts(request),
    runAtomic: async work => work({}),
    findWechatAccountBindingsForWrite: findBindings,
    readAccountQualificationForWrite: async (_tx, accountId) => ({ ...qualification, accountId }),
    readAccountControl: async (_tx, accountId) => ({ accountId, revision: 0 }),
    updateAccountControlIfCurrent: async () => 1,
  }, (tx, accountId, parsed) => persistNewRequestCommand(tx, accountId, parsed, ports));
  const lookup = (request, input = command) => queryNewRequestCommand(input, {
    ...identityPorts(request),
    runReadOnly: async work => work({}),
    findBindingsForRead: findBindings,
    readIdempotency: ports.readIdempotency,
    sha256Utf8Hex: ports.sha256Utf8Hex,
  });
  const ticketA = sign({});
  const ticketB = sign({ sub: 'user-b' });
  const requests = [
    { ticket: ticketA, channelHint: 'mini-program' },
    { ticket: ticketA, channelHint: 'other-entry' },
    { ticket: ticketB, channelHint: 'mini-program' },
  ];
  assert.deepEqual(await Promise.all(requests.map(resolve)), [
    { kind: 'resolved', accountId: 'account-a' },
    { kind: 'resolved', accountId: 'account-a' },
    { kind: 'resolved', accountId: 'account-b' },
  ]);
  const written = await write(requests[0]);
  assert.equal(written.kind, 'handled');
  assert.equal(state.get('demand/d1').ownerAccountId, 'account-a');
  const saved = structuredClone(state);
  const replay = { kind: 'replayed', result: written.result };
  assert.deepEqual(await Promise.all(requests.map(request => lookup(request))), [
    replay, replay, { kind: 'unknown' },
  ]);
  assert.deepEqual(await lookup(requests[0], {
    ...command, payload: { ...command.payload, title: '修改标题' },
  }), { kind: 'payload-mismatch' });
  for (const ticket of [
    undefined, 'synthetic-admin-key', sign({ sub: 'unbound-user' }), sign({ role: 'anon' }),
    sign({ role: 'service_role' }), sign({ aud: 'wrong-env' }), sign({ iss: 'https://other.example.invalid' }),
    sign({ exp: now }), sign({}, false),
    jwt.sign({ iss: issuer, aud: verified.environmentId, sub: 'user-a', exp: now + 60, role: 'authenticated' },
      'synthetic-untrusted-signer', { algorithm: 'HS256', noTimestamp: true }),
  ]) {
    assert.deepEqual(await resolve({ ticket, ...verified }), { kind: 'unverified-identity' });
    assert.deepEqual(await lookup({ ticket }), { kind: 'forbidden' });
    assert.notEqual((await write({ ticket })).kind, 'handled');
  }
  accounts.set('user-b', { ...accounts.get('user-b'), appId: 'wx0000000000000000' });
  assert.deepEqual(await resolve({ ticket: ticketB }), { kind: 'unverified-identity' });
  accounts.delete('user-a');
  assert.deepEqual(await resolve(requests[0]), { kind: 'unverified-identity' });
  assert.deepEqual(await lookup(requests[0]), { kind: 'forbidden' });
  assert.notEqual((await write(requests[0])).kind, 'handled');
  assert.deepEqual(state, saved);

  accounts.set('user-a', { appId: verified.appId, openId: 'openid-a', accountId: 'account-a' });
  const strict = harness((request) => ({ ...registeredBinding(request), environmentId: verified.environmentId }));
  for (const request of requests.slice(0, 2)) {
    assert.deepEqual(await strict.handler(commands[0], request), { status: 'rejected', code: 'unverified-invocation' });
  }
  assert.equal(strict.transactionCount(), 0);
});
test('verified invocation sends all four parsed operations through shared gate', async () => {
  const f = harness(verified);
  for (const command of commands) {
    const result = await f.handler(command, {});
    assert.equal(result.status, 'succeeded', `${command.operation}: ${JSON.stringify(result)}`);
  }
  assert.deepEqual(f.seen.map((row) => row[1]), ['repair-publication', 'errand-publication', 'application', 'application']);
});

function persistencePorts(state, onApplication = () => {}) {
  const crypto = require('node:crypto');
  const digest = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  return {
    repairApplications: {
      readApplication: async (_tx, id) => state.get(`application/${id}`) ?? null,
      readRevision: async (_tx, id) => state.get(`applicationRevision/${id}`) ?? null,
      createRevision: async (_tx, id, row) => { state.set(`applicationRevision/${id}`, row); },
      updateApplication: async (_tx, id, row) => { state.set(`application/${id}`, { ...state.get(`application/${id}`), ...row }); },
    },
    repairVersions: { resolvePublicationFacts: repair.resolvePublicationFacts,
      createRevision: async (_tx, id, row) => { state.set(`revision/${id}`, row); },
      createRound: async (_tx, id, row) => { state.set(`round/${id}`, row); },
      readRevision: async (_tx, id) => state.get(`revision/${id}`) ?? null,
      readRound: async (_tx, id) => state.get(`round/${id}`) ?? null },
    sha256Utf8Hex: digest, nowMilliseconds: () => 1000, nowEpochMilliseconds: () => Date.parse('2026-12-21T00:00:00Z'),
    toEpochMilliseconds: (value) => Date.parse(`${value}:00+08:00`),
    readIdempotency: async (_tx, id) => state.get(`idem/${id}`) ?? null,
    createIdempotency: async (_tx, id, row) => { if (state.has(`idem/${id}`)) throw Error('duplicate'); state.set(`idem/${id}`, row); },
    readDemand: async (_tx, id) => state.get(`demand/${id}`),
    createPublicDemand: async (_tx, row) => { state.set(`demand/${row._id}`, row); },
    appendApplicationId: async (_tx, demand, id) => { state.set(`demand/${demand._id}`, { ...demand, applicationIds: [...(demand.applicationIds ?? []), id] }); },
    createDemandPrivate: async (_tx, id, row) => { state.set(`demandPrivate/${id}`, row); },
    createApplication: async (_tx, id, row) => { onApplication(row); state.set(`application/${id}`, row); },
    createApplicationPrivate: async (_tx, id, row) => { state.set(`applicationPrivate/${id}`, row); },
  };
}

test('shared persistence creates selection fields, replays normalized key, rejects changed payload atomically', async () => {
  for (const command of commands) {
    const state = new Map();
    const tx = {};
    let savedApplication;
    const ports = persistencePorts(state, row => { savedApplication = row; });
    if (command.operation.endsWith('.apply')) {
      const kind = command.operation.startsWith('repair') ? 'repair' : 'errand';
      state.set(`demand/${command.objectId}`, { _id: command.objectId, kind, status: 'open', ownerAccountId: 'owner', round: 1,
        version: 1, timeVersion: 1, serviceStartsAtEpochMs: Date.parse('2026-12-22T00:00:00Z'),
        serviceExpiresAtEpochMs: Date.parse('2026-12-23T00:00:00Z'), serviceFeeFen: 1230,
        ...(kind === 'repair' ? { activeRevisionId: 'rev1', currentRoundId: 'round1', repairApplicationKeyVersion: 1, applicationIds: [] } : {}) });
      if (kind === 'repair') {
        state.set('revision/rev1', { _id: 'rev1', demandId: command.objectId, revision: 1, version: 1, timeVersion: 1, priceVersion: 1,
          communityId: 'community-1', categoryId: 'category-1', title: '合成标题', description: '合成说明', imageIds: [], reviewState: 'approved',
          startAt: Date.parse('2026-12-22T00:00:00Z'), dueAt: Date.parse('2026-12-23T00:00:00Z') });
        state.set('round/round1', { _id: 'round1', demandId: command.objectId, revisionId: 'rev1', roundNo: 1, version: 1, state: 'open' });
      }
    }
    const run = (input) => runNewQualifiedRequestCommand(input, { expectedWechatAppId: 'wx1234567890abcdef',
      readVerifiedWechatIdentity: async () => ({ appId: 'wx1234567890abcdef', openId: 'openid' }), runAtomic: async (work) => work(tx),
      findWechatAccountBindingsForWrite: async () => [{ appId: 'wx1234567890abcdef', openId: 'openid', accountId: 'account-a' }],
      readAccountQualificationForWrite: async () => qualification, readAccountControl: async () => ({ accountId: 'account-a', revision: 0 }),
      updateAccountControlIfCurrent: async () => 1 }, (_transaction, accountId, parsed) => persistNewRequestCommand(tx, accountId, parsed, ports));
    if (command.operation === 'errand.apply') state.set(`demand/${command.objectId}`, {
      _id: command.objectId, kind: 'errand', status: 'open', ownerAccountId: 'owner', round: 1, version: 1, timeVersion: 1,
      serviceStartsAtEpochMs: Date.parse('2026-12-22T00:00:00Z'), serviceExpiresAtEpochMs: Date.parse('2026-12-23T00:00:00Z'),
      serviceFeeFen: 1000, errandApplicationKeyVersion: 1, applicationIds: [],
    });
    const input = command.operation.endsWith('.apply')
      ? { ...command, payload: { ...command.payload, explanation: ' 说明 ' } } : command;
    const firstRun = await run(input);
    assert.equal(firstRun.kind, 'handled', `${command.operation}: ${JSON.stringify(firstRun)}`);
    const first = firstRun.result;
    assert.equal(typeof first.resultId, 'string');
    if (command.operation === 'errand.publish') assert.equal(typeof state.get(`demand/${command.objectId}`).serviceFeeFen, 'number');
    else if (command.operation.endsWith('.apply')) {
      const app = savedApplication;
      assert.equal(app.demandId, command.objectId);
      assert.equal(app.acceptedTimeVersion, 1);
      if (command.operation === 'errand.apply') assert.equal(app.acceptedServiceFeeFen, 1000);
    } else assert.equal(state.has(`demand/${command.objectId}`), true);
    const replay = await run({ ...input, requestId: `${command.requestId}-new` });
    assert.deepEqual(replay.result, first);
    if (command.operation === 'repair.apply') {
      assert.equal(state.get('applicationPrivate/' + savedApplication.activeRevisionId).explanation, '说明');
      const trimmed = { ...input, payload: { ...input.payload, explanation: '说明' } };
      assert.deepEqual((await run(trimmed)).result, first);
      const key = [...state.keys()].find(k => k.startsWith('idem/'));
      const legacy = JSON.stringify({ expectedVersion: 1, objectId: 'd1', operation: 'repair.apply', payload: input.payload });
      state.set(key, { ...state.get(key), digest: ports.sha256Utf8Hex(legacy) });
      const lookup = request => queryNewRequestCommand(request, {
        expectedWechatAppId: 'wx1234567890abcdef', readVerifiedWechatIdentity: async () => ({ appId: 'wx1234567890abcdef', openId: 'openid' }),
        runReadOnly: async work => work(tx), findBindingsForRead: async (_view, identity) => [{ ...identity, accountId: 'account-a' }],
        readIdempotency: ports.readIdempotency, sha256Utf8Hex: ports.sha256Utf8Hex,
      });
      assert.deepEqual(await lookup(input), { kind: 'replayed', result: first });
      assert.deepEqual((await run(input)).result, first);
      assert.equal((await lookup(command)).kind, 'payload-mismatch');
    } else if (command.operation === 'errand.apply') {
      assert.equal(state.get('applicationPrivate/' + savedApplication.activeRevisionId).explanation, ' 说明 ');
    }
    const before = new Map(state);
    const altered = structuredClone(command);
    if (altered.payload.title) altered.payload.title += '变更'; else altered.payload.explanation = 'changed';
    await assert.rejects(run(altered), /IDEMPOTENCY_CONFLICT/);
    assert.deepEqual(state, before);
    if (command.operation === 'repair.publish') {
      const another = { ...command, objectId: 'd-other', payload: { ...command.payload, privateDetailAddress: '合成地址甲' } };
      const created = await run(another);
      assert.equal(created.kind, 'handled');
      assert.equal(created.result.resultId, 'd-other');
      const saved = new Map(state);
      for (const change of [{ repairCategory: '另一分类' }, { privateDetailAddress: '合成地址乙' }]) {
        await assert.rejects(run({ ...another, payload: { ...another.payload, ...change } }), /IDEMPOTENCY_CONFLICT/);
      }
      assert.deepEqual((await run({ ...another, requestId: 'new-request' })).result, created.result);
      assert.deepEqual(state, saved);
      const revisionId = state.get('demand/d-other').activeRevisionId;
      assert.equal(state.get(`demandPrivate/${revisionId}`).detailAddress, '合成地址甲');
      const versions = ports.repairVersions;
      delete ports.repairVersions;
      await assert.rejects(run({ ...another, objectId: 'missing-host' }), /REPAIR_VERSION_REQUIRED/);
      ports.repairVersions = { ...versions, resolvePublicationFacts: async () => ({ communityId: 'community-1',
        categoryId: 'category-1', approvedImageIds: [], reviewState: 'pending' }) };
      await assert.rejects(run({ ...another, objectId: 'unreviewed' }), /UNVERIFIED_REFERENCES/);
      assert.deepEqual(state, saved);
      ports.repairVersions = versions;
    }
  }
});

test('CloudBase local composition commits candidate writes and rolls back an unconfirmed add', async () => {
  const committed = new Map();
  let failAdd = false;
  const db = { startTransaction: async () => {
    const staged = new Map(committed); let aborted = false; let done = false;
    const tx = { getTransactionId: () => 'tx', get commited() { return done; }, get aborted() { return aborted; },
      commit: async () => { for (const [k, v] of staged) committed.set(k, v); done = true; return { code: 0 }; },
      rollback: async () => { aborted = true; return { code: 0 }; },
      collection: (name) => ({ doc: (id) => ({ get: async () => ({ data: staged.get(`${name}/${id}`) ?? null }),
        update: async (patch) => { const key = `${name}/${id}`; const current = staged.get(key); if (!current) return { updated: 0 }; staged.set(key, { ...current, ...patch }); return { updated: 1 }; } }),
        add: async (row) => { if (failAdd) return { id: 'wrong', inserted: 1, ok: 1 }; staged.set(`${name}/${row._id}`, row); return { id: row._id, inserted: 1, ok: 1 }; } }),
    };
    return tx;
  } };
  const host = { expectedWechatAppId: 'wx1234567890abcdef', expectedEnvironmentId: 'env-a', readVerifiedInvocation: () => verified,
    readVerifiedWechatIdentity: async () => ({ appId: verified.appId, openId: verified.openId }),
    findWechatAccountBindingsForWrite: async (_tx, identity) => [{ ...identity, accountId: 'account-a' }],
    readAccountQualificationForWrite: async () => qualification, readAccountControl: async () => ({ accountId: 'account-a', revision: 0 }),
    updateAccountControlIfCurrent: async () => 1 };
  const entry = createCloudBaseLocalRequestWriteEntrypoint(db, { demands: 'candidate_demands', demandPrivate: 'candidate_demand_private',
    applications: 'candidate_applications', applicationPrivate: 'candidate_application_private', idempotency: 'candidate_idempotency' },
    { nowMilliseconds: () => 1, nowEpochMilliseconds: () => 1, toEpochMilliseconds: (d) => Date.parse(`${d}:00+08:00`) },
    (s) => require('node:crypto').createHash('sha256').update(s).digest('hex'), host, repair);
  const result = await entry(commands[0], {});
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(committed.has(`candidate_demands/${commands[0].objectId}`), true);
  const errand = await entry(commands[1], {});
  assert.equal(errand.status, 'succeeded', JSON.stringify(errand));
  const publicRepair = committed.get(`candidate_demands/${commands[0].objectId}`);
  const publicErrand = committed.get(`candidate_demands/${commands[1].objectId}`);
  assert.equal(publicRepair.kind, 'repair');
  assert.deepEqual(publicRepair.applicationIds, []);
  // Public content is stored in the linked revision, not in the demand or private record.
  const parsedRepair = parseRepairRequestPublicationCommand(commands[0]);
  assert.equal(parsedRepair.ok, true);
  for (const field of ['title', 'description', 'community', 'repairCategory']) {
    assert.ok(Object.hasOwn(commands[0].payload, field));
    assert.equal(parsedRepair.value.command.payload[field], commands[0].payload[field]);
    assert.equal(Object.hasOwn(publicRepair, field), false, field);
    assert.equal(Object.hasOwn(committed.get(`candidate_demand_private/${publicRepair.activeRevisionId}`), field), false, field);
  }
  assert.equal(Object.hasOwn(publicRepair, 'imageAssetIds'), false);
  const revision = committed.get(`${repair.collections.revisions}/${publicRepair.activeRevisionId}`);
  assert.equal(revision.title, commands[0].payload.title);
  assert.equal(revision.categoryId, 'category-1');
  assert.equal(committed.get(`candidate_demand_private/${publicRepair.activeRevisionId}`).revisionId, revision._id);
  assert.equal(publicErrand.kind, 'errand');
  assert.equal(typeof publicErrand.serviceFeeFen, 'number');
  assert.doesNotMatch(JSON.stringify([result, errand, publicRepair, publicErrand]), /pickupCode|deliveryAddress|recipientPhone|privateDetailAddress/);

  const applicant = { ...host, readVerifiedInvocation: () => ({ ...verified, openId: 'applicant-open' }),
    readVerifiedWechatIdentity: async () => ({ appId: verified.appId, openId: 'applicant-open' }),
    findWechatAccountBindingsForWrite: async () => [{ appId: verified.appId, openId: 'applicant-open', accountId: 'applicant-account' }],
    readAccountQualificationForWrite: async () => ({ ...qualification, accountId: 'applicant-account' }),
    readAccountControl: async () => ({ accountId: 'applicant-account', revision: 0 }) };
  const applicantEntry = createCloudBaseLocalRequestWriteEntrypoint(db, { demands: 'candidate_demands', demandPrivate: 'candidate_demand_private',
    applications: 'candidate_applications', applicationPrivate: 'candidate_application_private', idempotency: 'candidate_idempotency' },
    { nowMilliseconds: () => 2, nowEpochMilliseconds: () => 2, toEpochMilliseconds: (d) => Date.parse(`${d}:00+08:00`) },
    (s) => require('node:crypto').createHash('sha256').update(s).digest('hex'), applicant, repair);
  for (const [publish, apply] of [[commands[0], commands[2]], [commands[1], commands[3]]]) {
    const application = { ...apply, requestId: `${apply.requestId}-applicant` };
    const submitted = await applicantEntry(application, {});
    assert.equal(submitted.status, 'succeeded', JSON.stringify(submitted));
    const stored = committed.get(`candidate_applications/${submitted.result.resultId}`);
    assert.equal(stored.demandId, publish.objectId);
    assert.equal(stored.applicantAccountId, 'applicant-account');
    assert.deepEqual(committed.get(`candidate_demands/${publish.objectId}`).applicationIds, [stored._id]);
  }
  const before = new Map(committed); failAdd = true;
  const failing = { ...commands[0], objectId: 'rollback-demand', operationKey: 'rollback-key' };
  const denied = await entry(failing, {});
  assert.equal(denied.status, 'rejected');
  assert.deepEqual(committed, before);
  assert.equal(committed.has('candidate_demands/rollback-demand'), false);
});
