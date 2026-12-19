const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sharedRoot = path.join(root, 'packages', 'shared', 'src');

function loadTypeScriptModule(relativePath, cache = new Map()) {
  const filePath = path.resolve(sharedRoot, relativePath.endsWith('.ts') ? relativePath : `${relativePath}.ts`);
  if (cache.has(filePath)) return cache.get(filePath);

  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: filePath,
  }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module.exports);

  const localRequire = (specifier) => {
    assert.ok(specifier.startsWith('.'), `shared contract must not load runtime dependency: ${specifier}`);
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const moduleFile = fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts');
    return loadTypeScriptModule(path.relative(sharedRoot, moduleFile), cache);
  };

  new Function('exports', 'require', 'module', javascript)(module.exports, localRequire, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

test('SP09 resolves the internal account from the verified WeChat pair', async () => {
  const { resolveAccountIdentity } = loadTypeScriptModule('index.ts');
  const appId = 'approved-wechat-app';
  const first = { appId, openId: 'first-user' };
  const second = { appId, openId: 'second-user' };
  const resolve = (identity, accountId) => resolveAccountIdentity({
    expectedWechatAppId: appId,
    readVerifiedWechatIdentity: async () => ({ ...identity, accountId: 'ignored-account', role: 'admin' }),
    findWechatAccountBindings: async (lookup) => {
      assert.deepEqual(lookup, identity);
      return [{ ...lookup, accountId }];
    },
  });

  assert.deepEqual(await Promise.all([resolve(first, 'internal-1'), resolve(second, 'internal-2')]), [
    { kind: 'resolved', accountId: 'internal-1' },
    { kind: 'resolved', accountId: 'internal-2' },
  ]);
});

test('SP09 rejects missing or wrong-app identity before consulting the account binding store', async () => {
  const { resolveAccountIdentity } = loadTypeScriptModule('application/resolve-account-identity.ts');
  const resolve = (readVerifiedWechatIdentity) => resolveAccountIdentity({
    expectedWechatAppId: 'expected-app',
    readVerifiedWechatIdentity,
    findWechatAccountBindings: async () => assert.fail('identity failure must not reach storage'),
  });
  for (const identity of [null, { accountId: 'forged' }, { appId: 'other-app', openId: 'user' },
    { appId: 'expected-app', openId: ' user ' }, Object.create({ appId: 'expected-app', openId: 'user' })]) {
    assert.deepEqual(await resolve(async () => identity), { kind: 'unverified-identity' });
  }
  assert.deepEqual(await resolve(async () => { throw new Error('context unavailable'); }), { kind: 'identity-unavailable' });
});

test('SP09 rejects missing, ambiguous, mismatched or unavailable account bindings', async () => {
  const { resolveAccountIdentity } = loadTypeScriptModule('application/resolve-account-identity.ts');
  const identity = { appId: 'app', openId: 'user' };
  const row = { ...identity, accountId: 'internal-account' };
  const resolve = (findWechatAccountBindings) => resolveAccountIdentity({
    expectedWechatAppId: identity.appId,
    readVerifiedWechatIdentity: async () => identity,
    findWechatAccountBindings,
  });
  assert.deepEqual(await resolve(async () => []), { kind: 'binding-not-found' });
  assert.deepEqual(await resolve(async () => [row, row]), { kind: 'binding-conflict' });
  assert.deepEqual(await resolve(async () => [row, { ...row, accountId: 'another' }]), { kind: 'binding-conflict' });
  for (const response of [undefined, row, [{ ...row, accountId: ' ' }], [{ ...row, appId: 'other' }],
    [{ ...row, openId: 'other' }], [Object.create(row)]]) {
    assert.deepEqual(await resolve(async () => response), { kind: 'binding-unavailable' });
  }
  assert.deepEqual(await resolve(async () => { throw new Error('store unavailable'); }), { kind: 'binding-unavailable' });
});

test('SP09 resolves verified identity before reading the current qualification for that account', async () => {
  const { resolveQualifiedAccount } = loadTypeScriptModule('index.ts');
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'local-account';
  const calls = [];
  let state = 'verified';
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => { calls.push('identity'); return principal; },
    findWechatAccountBindings: async (identity) => { calls.push(['binding', identity]); return [{ ...principal, accountId }]; },
    readAccountQualificationFacts: async (id) => {
      calls.push(['qualification', id]);
      return { accountId, phoneVerification: 'verified', identity: { state, completedYears: 18 } };
    },
  };

  assert.deepEqual(await resolveQualifiedAccount(ports), { kind: 'qualified', accountId });
  assert.deepEqual(calls, ['identity', ['binding', principal], ['qualification', accountId]]);
  state = 'expired';
  assert.deepEqual(await resolveQualifiedAccount(ports), { kind: 'qualification-denied', reason: 'identity-verification-required' });
  assert.equal(calls.filter(value => Array.isArray(value) && value[0] === 'qualification').length, 2);
});

test('E03 isolated synthetic restore preserves current revocation and omits the supplier request ID', async () => {
  const { resolveQualifiedAccount } = loadTypeScriptModule('index.ts');
  const { resolveTencentIdentityVerification } = loadTypeScriptModule(
    '../../../apps/cloud-functions/src/adapters/tencent-identity-verification.ts',
  );
  const accountId = 'e03-synthetic-account';
  const principal = { appId: 'e03-synthetic-app', openId: 'e03-synthetic-user' };
  const supplierRequestId = 'e03-synthetic-supplier-request';
  const identity = await resolveTencentIdentityVerification(
    async () => ({ Result: '0', RequestId: supplierRequestId }),
    () => '2000-01-01',
    '2026-12-11',
  );
  let currentFacts = { accountId, phoneVerification: 'verified', identity };
  let currentBindings = [{ ...principal, accountId }];
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindings: async () => currentBindings,
    readAccountQualificationFacts: async () => currentFacts,
  };

  assert.deepEqual(await resolveQualifiedAccount(ports), { kind: 'qualified', accountId });
  const snapshot = JSON.stringify(currentFacts);
  assert.equal(snapshot.includes(supplierRequestId), false);
  const isolatedRestore = JSON.parse(snapshot);
  assert.deepEqual(isolatedRestore, currentFacts);

  currentFacts = { ...currentFacts, identity: { state: 'expired' } };
  assert.deepEqual(await resolveQualifiedAccount(ports), {
    kind: 'qualification-denied', reason: 'identity-verification-required',
  });
  currentBindings = [];
  const cancelled = await resolveQualifiedAccount(ports);
  assert.equal(cancelled.kind, 'identity-denied');
  assert.equal(isolatedRestore.identity.state, 'verified');
});

test('E03 cloud probe restricts writes to authorized runs and verifies synthetic records after readback', async () => {
  const { outputFiles: [bundle] } = require('esbuild').buildSync({
    entryPoints: [path.join(root, 'tools/e03-qualification-cloud-probe/index.ts')],
    platform: 'node', format: 'cjs', bundle: true, write: false,
  });
  const probeModule = { exports: {} };
  new Function('require', 'module', 'exports', bundle.text)(require, probeModule, probeModule.exports);
  const { createProbe, environmentId } = probeModule.exports;
  const token = 'a'.repeat(64);
  const digest = createHash('sha256').update(token).digest('hex');
  const rows = new Map();
  const openCollection = () => ({
    add: async (row) => {
      assert.equal(rows.has(row._id), false);
      rows.set(row._id, structuredClone(row));
      return { id: row._id };
    },
    doc: (id) => ({ get: async () => ({ data: [structuredClone(rows.get(id))] }) }),
  });
  assert.deepEqual(await createProbe('other-environment', digest, openCollection)({ token }), {
    ok: false, code: 'wrong-environment',
  });
  const probe = createProbe(environmentId, digest, openCollection);
  assert.deepEqual(await probe({ token: 'b'.repeat(64) }), { ok: false, code: 'unauthorized' });
  assert.equal(rows.size, 0);
  assert.deepEqual(await probe({ token }), {
    ok: true, checks: { active: true, revoked: true, unbound: true, requestIdOmitted: true },
  });
  assert.deepEqual([...rows.keys()], ['snapshot', 'revoked', 'unbound']);
  assert.deepEqual(await probe({ token }), { ok: false, code: 'probe-unconfirmed', stage: 'persist' });
  assert.equal(rows.size, 3);
});

test('E03 primary cleanup shares account write control and reports completion only after commit', async () => {
  const { runAccountIdentityCleanup } = loadTypeScriptModule('index.ts');
  const cleanup = { accountId: 'e03-account', operationId: 'e03-withdrawal', kind: 'withdraw-identity-consent' };
  const initial = { revision: 2, qualified: true, badge: true, deduplication: true, completed: [] };
  let stored = structuredClone(initial);
  let failAfterCleanup = true;
  let loseCommitResponse = false;
  let expectedRevision = 2;
  let cleanupCalls = 0;
  const ports = {
    async runAtomic(work) {
      const transaction = structuredClone(stored);
      const result = await work(transaction);
      stored = transaction;
      if (loseCommitResponse) throw new Error('commit response lost');
      return result;
    },
    async claimCleanup(transaction, command) {
      if (command.operationId !== cleanup.operationId || command.accountId !== cleanup.accountId) return 'rejected';
      if (transaction.completed.includes(command.operationId)) return 'already-completed';
      transaction.completed.push(command.operationId);
      return 'claimed';
    },
    async readAccountControl(transaction, accountId) {
      return { accountId, revision: transaction.revision };
    },
    async updateAccountControlIfCurrent(transaction, accountId, revision, nextRevision) {
      assert.equal(accountId, cleanup.accountId);
      assert.equal(revision, expectedRevision);
      transaction.revision = nextRevision;
      return revision === stored.revision ? 1 : 0;
    },
    async applyCleanup(transaction) {
      cleanupCalls += 1;
      Object.assign(transaction, { qualified: false, badge: false, deduplication: false });
      return !failAfterCleanup;
    },
  };

  assert.equal(await runAccountIdentityCleanup({ ...cleanup, operationId: 'other' }, ports), 'rejected');
  await assert.rejects(runAccountIdentityCleanup(cleanup, {
    ...ports, updateAccountControlIfCurrent: async () => 0,
  }), /ACCOUNT_WRITE_CONTROL_UNCONFIRMED/);
  assert.deepEqual(stored, initial);
  assert.equal(cleanupCalls, 0);
  await assert.rejects(runAccountIdentityCleanup(cleanup, ports), /ACCOUNT_IDENTITY_CLEANUP_UNCONFIRMED/);
  assert.deepEqual(stored, initial);

  // A business write committed first. Cleanup uses the current revision and can still commit.
  stored.revision = 3;
  expectedRevision = 3;
  failAfterCleanup = false;
  loseCommitResponse = true;
  await assert.rejects(runAccountIdentityCleanup(cleanup, ports), /commit response lost/);
  assert.deepEqual(stored, {
    revision: 4, qualified: false, badge: false, deduplication: false, completed: [cleanup.operationId],
  });
  loseCommitResponse = false;
  assert.equal(await runAccountIdentityCleanup(cleanup, ports), 'already-completed');
  assert.equal(stored.revision, 4);
  assert.equal(cleanupCalls, 2);

  stored = structuredClone(initial);
  expectedRevision = initial.revision;
  assert.equal(await runAccountIdentityCleanup(cleanup, ports), 'completed');
  assert.equal(stored.qualified, false);
});

test('E03 cleanup and accepting work share write control for both commit orders', async () => {
  const { runAccountIdentityCleanup, runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const accountId = 'e03-internal-account';
  const principal = { appId: 'e03-app', openId: 'e03-user' };
  const cleanup = { accountId, kind: 'withdraw-identity-consent', operationId: 'e03-withdraw' };
  const application = { protocolVersion: 1, requestId: 'apply', objectId: 'repair', operation: 'repair.apply',
    operationKey: 'apply-key', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };

  for (const firstCommit of ['cleanup', 'application']) {
    let stored = { revision: 1, active: true, cleanupCompleted: false, applications: [] };
    const ports = {
      async runAtomic(work) {
        const transaction = structuredClone(stored);
        const observedRevision = transaction.revision;
        const result = await work(transaction);
        if (transaction.revision !== observedRevision) {
          if (stored.revision !== observedRevision) throw new Error('synthetic revision conflict');
          stored = transaction;
        }
        return result;
      },
      readAccountControl: async (transaction) => ({ accountId, revision: transaction.revision }),
      async updateAccountControlIfCurrent(transaction, id, expected, next) {
        assert.equal(id, accountId);
        assert.equal(transaction.revision, expected);
        transaction.revision = next;
        return 1;
      },
      claimCleanup: async (transaction) => transaction.cleanupCompleted ? 'already-completed' : 'claimed',
      expectedWechatAppId: principal.appId,
      readVerifiedWechatIdentity: async () => principal,
      findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId }],
      readAccountQualificationForWrite: async (transaction) => ({ accountId, phoneVerification: 'verified',
        identity: transaction.active ? { state: 'verified', completedYears: 25 } : { state: 'expired' } }),
    };

    const cleanupTask = (beforeCommit = async () => {}) => runAccountIdentityCleanup(cleanup, {
      ...ports,
      async applyCleanup(transaction) {
        transaction.active = false;
        transaction.cleanupCompleted = true;
        await beforeCommit();
        return true;
      },
    });
    const applyTask = (beforeCommit = async () => {}) => runNewQualifiedRequestCommand(application, ports, async (transaction) => {
      transaction.applications.push('repair');
      await beforeCommit();
      return 'accepted';
    });
    let markStaged;
    let releaseCommit;
    const staged = new Promise((resolve) => { markStaged = resolve; });
    const canCommit = new Promise((resolve) => { releaseCommit = resolve; });
    const holdCommit = async () => { markStaged(); await canCommit; };
    const pending = firstCommit === 'cleanup' ? applyTask(holdCommit) : cleanupTask(holdCommit);
    await Promise.race([staged, pending]);
    try {
      if (firstCommit === 'cleanup') {
        assert.equal(await cleanupTask(), 'completed');
      } else {
        assert.deepEqual(await applyTask(), { kind: 'handled', result: 'accepted' });
      }
    } finally {
      releaseCommit();
    }
    await assert.rejects(pending, /synthetic revision conflict/);
    if (firstCommit === 'application') assert.equal(await cleanupTask(), 'completed');
    assert.deepEqual(await applyTask(), { kind: 'qualification-denied', reason: 'identity-verification-required' });
    assert.deepEqual(stored.applications, firstCommit === 'cleanup' ? [] : ['repair']);
  }
});

test('E03 uses the CloudBase transaction runner without retrying an unconfirmed commit', async () => {
  const { runAccountIdentityCleanup } = loadTypeScriptModule('index.ts');
  const { createCloudBasePrivateAddressBookTransactionRunner, CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN } =
    loadTypeScriptModule('../../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts');
  const cleanup = { accountId: 'e03-account', operationId: 'e03-operation', kind: 'complete-account-closure' };

  for (const terminal of ['confirmed', 'unknown', 'mutation-failed']) {
    const calls = [];
    const transaction = {
      commited: false,
      aborted: false,
      getTransactionId: () => 'e03-transaction',
      async commit() {
        calls.push('commit');
        this.commited = terminal === 'confirmed';
        return {};
      },
      async rollback() {
        calls.push('rollback');
        this.aborted = true;
        return {};
      },
    };
    const runAtomic = createCloudBasePrivateAddressBookTransactionRunner({
      async startTransaction() { calls.push('start'); return transaction; },
    });
    const run = runAccountIdentityCleanup(cleanup, {
      runAtomic,
      async claimCleanup(tx) { assert.equal(tx, transaction); calls.push('claim'); return 'claimed'; },
      async readAccountControl(tx) { assert.equal(tx, transaction); return { accountId: cleanup.accountId, revision: 0 }; },
      async updateAccountControlIfCurrent(tx) { assert.equal(tx, transaction); calls.push('control'); return 1; },
      async applyCleanup(tx) { assert.equal(tx, transaction); calls.push('cleanup'); return terminal !== 'mutation-failed'; },
    });
    if (terminal === 'confirmed') {
      assert.equal(await run, 'completed');
    } else if (terminal === 'unknown') {
      await assert.rejects(run, { code: CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN });
    } else {
      await assert.rejects(run, /ACCOUNT_IDENTITY_CLEANUP_UNCONFIRMED/);
    }
    assert.deepEqual(calls, ['start', 'claim', 'control', 'cleanup', terminal === 'mutation-failed' ? 'rollback' : 'commit']);
  }
});

test('E03 a cleanup receipt key is stable for the original account and distinct after rebinding', () => {
  const { createIdempotencyDocumentId } = loadTypeScriptModule('contracts/idempotency.ts');
  const derive = (trustedScope, operation = 'withdraw-identity-consent') => createIdempotencyDocumentId({
    trustedScope, operation, operationKey: 'synthetic-operation-id',
  }, (value) => createHash('sha256').update(value, 'utf8').digest('hex'));
  const original = derive('synthetic-original-account');
  assert.equal(original.ok, true);
  const receipts = new Map([[original.documentId, { state: 'completed' }]]);
  assert.deepEqual(receipts.get(derive('synthetic-original-account').documentId), { state: 'completed' });
  assert.equal(receipts.has(derive('synthetic-rebound-account').documentId), false);
  assert.equal(receipts.has(derive('synthetic-original-account', 'complete-account-closure').documentId), false);
});

test('E03 post-unbinding query validates both proofs and expires after seven days', () => {
  const { resolveIdentityCleanupReceipt } = loadTypeScriptModule('index.ts');
  const query = { operationId: 'synthetic-operation-id', credential: 'a'.repeat(64) };
  const verification = {
    sha256Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
    equalDigest: (left, right) => left === right,
  };
  const completedAtMs = Date.parse('2026-12-28T22:30:00+08:00');
  const expiresAtMs = Date.parse('2027-01-04T22:30:00+08:00');
  const record = { operationId: query.operationId, status: 'completed', completedAtMs,
    credentialDigest: verification.sha256Hex(query.credential), accountId: 'synthetic-account' };
  const lookup = (input, data = record, nowMs = completedAtMs) => resolveIdentityCleanupReceipt(input, data, nowMs, verification);
  assert.deepEqual(lookup(query), { status: 'completed' });
  assert.deepEqual(lookup(query, record, expiresAtMs - 1), { status: 'completed' });
  assert.deepEqual(lookup(query, record, expiresAtMs), { status: 'unavailable' });
  assert.deepEqual(lookup(query, record, completedAtMs - 1), { status: 'unavailable' });
  assert.deepEqual(lookup({ operationId: query.operationId }), { status: 'unavailable' });
  assert.deepEqual(lookup({ ...query, credential: 'b'.repeat(64) }), { status: 'unavailable' });
  assert.deepEqual(lookup({ ...query, operationId: 'another-operation' }), { status: 'unavailable' });
  assert.deepEqual(lookup(query, null), { status: 'unavailable' });
});

test('SP09 never reads qualification for an identity that cannot be mapped uniquely', async () => {
  const { resolveQualifiedAccount } = loadTypeScriptModule('application/resolve-qualified-account.ts');
  const principal = { appId: 'app', openId: 'user' };
  const binding = { ...principal, accountId: 'account' };
  for (const [identity, bindings, reason] of [[null, [], 'unverified-identity'],
    [principal, [], 'binding-not-found'], [principal, [binding, binding], 'binding-conflict']]) {
    let reads = 0;
    const result = await resolveQualifiedAccount({
      expectedWechatAppId: principal.appId,
      readVerifiedWechatIdentity: async () => identity,
      findWechatAccountBindings: async () => bindings,
      readAccountQualificationFacts: async () => { reads += 1; return null; },
    });
    assert.deepEqual(result, { kind: 'identity-denied', reason });
    assert.equal(reads, 0);
  }
});

test('SP09 denies malformed, mis-scoped or unavailable qualification facts', async () => {
  const { resolveQualifiedAccount } = loadTypeScriptModule('application/resolve-qualified-account.ts');
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  const facts = { accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } };
  const resolve = (readAccountQualificationFacts) => resolveQualifiedAccount({
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindings: async () => [{ ...principal, accountId }],
    readAccountQualificationFacts,
  });
  const denied = { kind: 'qualification-denied', reason: 'qualification-unavailable' };
  for (const response of [undefined, [], { ...facts, accountId: 'another-account' },
    { ...facts, identity: null }, { ...facts, identity: Object.create(facts.identity) }, Object.create(facts)]) {
    assert.deepEqual(await resolve(async () => response), denied);
  }
  assert.deepEqual(await resolve(async () => { throw new Error('read failed'); }), denied);
});

test('the command envelope rejects client-supplied identity fields', () => {
  const { parseCommandEnvelope } = loadTypeScriptModule('contracts/command.ts');
  const request = { protocolVersion: 1, requestId: 'request', objectId: 'object', operation: 'update',
    operationKey: 'unique-key', payload: {} };
  for (const field of ['accountId', 'appId', 'openId', 'role']) {
    assert.deepEqual(parseCommandEnvelope({ ...request, [field]: 'client-supplied' }), {
      ok: false, reason: { code: 'unexpected-field', field },
    });
  }
});

test('SP09 routes qualified repair and errand publications and applications through their existing parsers', async () => {
  const { ERRAND_TASK_TYPES, runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'internal-account';
  const transaction = { id: 'request-transaction' };
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    runAtomic: async (work) => work(transaction),
    findWechatAccountBindingsForWrite: async (tx, identity) => {
      assert.equal(tx, transaction);
      assert.deepEqual(identity, principal);
      return [{ ...principal, accountId }];
    },
    readAccountQualificationForWrite: async (tx, id) => {
      assert.equal(tx, transaction);
      assert.equal(id, accountId);
      return { accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } };
    },
    readAccountControl: async (tx, id) => {
      assert.equal(tx, transaction);
      assert.equal(id, accountId);
      return { accountId, revision: 7 };
    },
    updateAccountControlIfCurrent: async (...args) => {
      assert.deepEqual(args, [transaction, accountId, 7, 8]);
      return 1;
    },
  };
  const envelope = { protocolVersion: 1, requestId: 'request', objectId: 'object', operationKey: 'key' };
  const serviceTime = { startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00' };
  const errandPublication = { ...envelope, operation: 'errand.publish', payload: { ...serviceTime,
    title: '代取包裹', description: '帮忙取送包裹', taskType: ERRAND_TASK_TYPES[0], community: '幸福社区', serviceFeeYuan: '12.30',
    attachmentAssetIds: [], pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门' } };
  const cases = [
    ['repair-publication', { ...envelope, operation: 'repair.publish', payload: { ...serviceTime,
      title: '修理水龙头', description: '水龙头漏水', business: 'repair', community: '幸福社区', repairCategory: '家电维修', imageAssetIds: [] } }],
    ['errand-publication', errandPublication],
    ['application', { ...envelope, operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } }],
    ['application', { ...envelope, operation: 'errand.apply', expectedVersion: 1,
      payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '12.30', advanceTerms: { willingToAdvance: false } } }],
  ];
  for (const [kind, input] of cases) {
    let handled = 0;
    const result = await runNewQualifiedRequestCommand(input, ports, async (tx, actor, command) => {
      handled += 1;
      assert.equal(tx, transaction);
      assert.equal(actor, accountId);
      assert.equal(command.kind, kind);
      assert.equal(command.value.command.operation, input.operation);
      return 'fixture-result';
    });
    assert.deepEqual(result, { kind: 'handled', result: 'fixture-result' });
    assert.equal(handled, 1);
  }
  const unexpected = async () => assert.fail('attachment-bearing publication must stop before identity, transaction or handler');
  const withAttachment = { ...errandPublication, payload: { ...errandPublication.payload, attachmentAssetIds: ['asset-1'] } };
  assert.deepEqual(await runNewQualifiedRequestCommand(withAttachment, {
    ...ports,
    readVerifiedWechatIdentity: unexpected,
    runAtomic: unexpected,
  }, unexpected), { kind: 'invalid-command', reason: 'errand-attachments-disabled' });
});

test('a valid selection command cannot enter the publication and application write path', async () => {
  const { parseRequestSelectionCommand, runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const command = {
    protocolVersion: 1,
    requestId: 'selection-request',
    objectId: 'demand-1',
    operation: 'request.select',
    operationKey: 'selection-key',
    expectedVersion: 1,
    payload: { applicationId: 'application-1', acceptedTimeVersion: 1 },
  };
  const unexpected = () => assert.fail('selection reached the publication and application write path');

  assert.equal(parseRequestSelectionCommand(command).ok, true);
  assert.deepEqual(await runNewQualifiedRequestCommand(command, {
    expectedWechatAppId: 'app',
    readVerifiedWechatIdentity: unexpected,
    runAtomic: unexpected,
  }, unexpected), { kind: 'invalid-command', reason: 'invalid-operation' });
});

test('SP09 blocks spoofed and unqualified requests before the handler and does not retry a failing handler', async () => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const command = { protocolVersion: 1, requestId: 'request', objectId: 'object', operation: 'repair.apply',
    operationKey: 'key', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'internal-account';
  let identityReads = 0;
  let transactions = 0;
  let handled = 0;
  let phoneVerification = 'unknown';
  let controlReads = 0;
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => { identityReads += 1; return principal; },
    runAtomic: async (work) => { transactions += 1; return work({}); },
    findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId }],
    readAccountQualificationForWrite: async () => ({ accountId, phoneVerification, identity: { state: 'verified', completedYears: 18 } }),
    readAccountControl: async () => { controlReads += 1; return { accountId, revision: 1 }; },
    updateAccountControlIfCurrent: async () => 1,
  };
  const handler = async () => { handled += 1; throw new Error('handler outcome unknown'); };
  for (const input of [{ ...command, accountId: 'forged' }, { ...command, payload: { ...command.payload, role: 'admin' } },
    { ...command, operation: 'repair.close' }]) {
    assert.equal((await runNewQualifiedRequestCommand(input, ports, handler)).kind, 'invalid-command');
  }
  assert.equal(identityReads, 0);
  assert.equal(transactions, 0);
  assert.deepEqual(await runNewQualifiedRequestCommand(command, ports, handler), {
    kind: 'qualification-denied', reason: 'phone-verification-required',
  });
  assert.equal(handled, 0);
  assert.equal(controlReads, 0);
  phoneVerification = 'verified';
  await assert.rejects(runNewQualifiedRequestCommand(command, ports, handler), /handler outcome unknown/);
  assert.equal(handled, 1);
});

test('SP09 keeps identity binding and qualification in one transaction and propagates either revocation conflict', async () => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const command = { protocolVersion: 1, requestId: 'request', objectId: 'object', operation: 'repair.apply',
    operationKey: 'key', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  let revision = 1;
  let boundAccountId = accountId;
  let phoneVerification = 'verified';
  let handled = 0;
  const committed = [];
  const ports = {
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId: boundAccountId }],
    readAccountQualificationForWrite: async () => ({ accountId, phoneVerification, identity: { state: 'verified', completedYears: 18 } }),
    readAccountControl: async () => ({ accountId, revision }),
    updateAccountControlIfCurrent: async (transaction, id, expected, next) => {
      assert.equal(id, accountId);
      assert.equal(expected, revision);
      assert.equal(next, expected + 1);
      transaction.controlWrite = { expected, next };
      return 1;
    },
    runAtomic: async (work) => {
      const transaction = { staged: [] };
      const result = await work(transaction);
      if (transaction.controlWrite.expected !== revision) {
        throw new Error('authorization changed before commit');
      }
      revision = transaction.controlWrite.next;
      committed.push(...transaction.staged);
      return result;
    },
  };
  for (const change of [() => { phoneVerification = 'unverified'; }, () => { boundAccountId = 'other-account'; }]) {
    await assert.rejects(runNewQualifiedRequestCommand(command, ports, async (transaction) => {
      handled += 1;
      transaction.staged.push('application');
      change();
      revision += 1;
      return 'fixture-result';
    }), /authorization changed before commit/);
    phoneVerification = 'verified';
    boundAccountId = accountId;
  }
  assert.deepEqual(committed, []);
  assert.equal(handled, 2);

  await assert.rejects(runNewQualifiedRequestCommand(command, { ...ports, runAtomic: async (work) => {
    await work({ staged: [] });
    return work({ staged: [] });
  } }, async () => { handled += 1; return 'fixture-result'; }), /QUALIFIED_REQUEST_TRANSACTION_REENTERED/);
  assert.equal(handled, 3, 'the second invocation of the transaction callback must not reenter the handler');
});

test('SP09 denies a missing or wrong-account control and a stale revision before business writes', async () => {
  const { runNewQualifiedRequestCommand } = loadTypeScriptModule('index.ts');
  const command = { protocolVersion: 1, requestId: 'request', objectId: 'object', operation: 'repair.apply',
    operationKey: 'key', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
  const principal = { appId: 'app', openId: 'user' };
  const accountId = 'account';
  const ports = {
    runAtomic: async (work) => work({}),
    expectedWechatAppId: principal.appId,
    readVerifiedWechatIdentity: async () => principal,
    findWechatAccountBindingsForWrite: async () => [{ ...principal, accountId }],
    readAccountQualificationForWrite: async () => ({ accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } }),
  };
  const handler = async () => assert.fail('control failure must stop the business write');
  for (const document of [null, { accountId: 'other', revision: 1 }, { accountId, revision: -1 },
    { accountId, revision: Number.MAX_SAFE_INTEGER }, Object.create({ accountId, revision: 1 })]) {
    await assert.rejects(runNewQualifiedRequestCommand(command, { ...ports,
      readAccountControl: async () => document,
      updateAccountControlIfCurrent: async () => assert.fail('invalid control must not be changed'),
    }, handler), /ACCOUNT_WRITE_CONTROL_UNAVAILABLE/);
  }
  for (const affectedRows of [0, 2, '1', undefined]) {
    await assert.rejects(runNewQualifiedRequestCommand(command, { ...ports,
      readAccountControl: async () => ({ accountId, revision: 1 }),
      updateAccountControlIfCurrent: async () => affectedRows,
    }, handler), /ACCOUNT_WRITE_CONTROL_UNCONFIRMED/);
  }
});

test('SP09 counts completed years on the birthday using a Beijing calendar date', () => {
  const { calculateCompletedYears } = loadTypeScriptModule('index.ts');
  const birthDate = '2010-11-27';
  for (const [date, years] of [['2026-11-26', 15], ['2026-11-27', 16], ['2026-11-28', 16],
    ['2027-11-26', 16], ['2027-11-27', 17], ['2027-11-28', 17], [birthDate, 0]]) {
    assert.equal(calculateCompletedYears(birthDate, date), years);
  }
  for (const [birth, today] of [[null, '2026-11-27'], [birthDate, null], ['2010-02-29', '2026-11-27'],
    [birthDate, '2026-02-29'], ['2026-11-28', '2026-11-27'], [birthDate, '2026-11-27T00:00:00+08:00'],
    ['2010-11-27 ', '2026-11-27']]) {
    assert.equal(calculateCompletedYears(birth, today), null);
  }
});

test('SP09 counts a leap-day anniversary on March 1 in a non-leap year', () => {
  const { calculateCompletedYears } = loadTypeScriptModule('contracts/account-qualification.ts');
  const birth = '2008-02-29';
  for (const [date, years] of [['2024-02-28', 15], ['2024-02-29', 16], ['2024-03-01', 16],
    ['2025-02-28', 16], ['2025-03-01', 17], ['2026-02-28', 17], ['2026-03-01', 18]]) {
    assert.equal(calculateCompletedYears(birth, date), years);
  }
});

test('SP09 passes calculated age into the existing qualification decision', () => {
  const { calculateCompletedYears, evaluateAccountQualification } = loadTypeScriptModule('contracts/account-qualification.ts');
  const accountId = 'account-1';
  const check = (birthDate, date, minorEligibility) => evaluateAccountQualification(accountId, {
    accountId,
    phoneVerification: 'verified',
    identity: { state: 'verified', completedYears: calculateCompletedYears(birthDate, date), minorEligibility },
  });
  assert.deepEqual(check('2010-11-27', '2026-11-26', 'confirmed'), { qualified: false, reason: 'under-minimum-age' });
  assert.deepEqual(check('2010-11-27', '2026-11-27', 'unknown'), { qualified: false, reason: 'minor-eligibility-not-confirmed' });
  assert.deepEqual(check('2009-11-27', '2026-11-27', undefined), { qualified: false, reason: 'minor-eligibility-not-confirmed' });
  assert.deepEqual(check('2010-11-27', '2026-11-27', 'confirmed'), { qualified: true });
  assert.deepEqual(check('2008-02-29', '2026-02-28', 'unknown'), { qualified: false, reason: 'minor-eligibility-not-confirmed' });
  assert.deepEqual(check('2008-02-29', '2026-03-01', 'unknown'), { qualified: true });
  assert.deepEqual(check(null, '2026-11-27', 'confirmed'), { qualified: false, reason: 'age-unverified' });
});

test('E02 maps synthetic Tencent verification responses without exposing supplier details', async () => {
  const { resolveTencentIdentityVerification } = loadTypeScriptModule(
    '../../../apps/cloud-functions/src/adapters/tencent-identity-verification.ts',
  );
  const { evaluateAccountQualification } = loadTypeScriptModule('index.ts');
  let birthDateReads = 0;
  const readBirthDate = () => { birthDateReads += 1; return '2009-12-10'; };
  const inspect = (request) => resolveTencentIdentityVerification(request, readBirthDate, '2026-12-10');
  const mismatch = await inspect(async () => ({ Result: '-1', Description: 'synthetic detail' }));
  assert.deepEqual(mismatch, { state: 'failed' });
  for (const reply of [{ Result: '-4' }, { Result: '-6' }, { Result: 0 }, { Response: { Result: '0' } }, null]) {
    assert.deepEqual(await inspect(async () => reply), { state: 'unknown' });
  }
  assert.deepEqual(await inspect(async () => { throw new Error('synthetic supplier exception'); }), { state: 'unknown' });
  assert.equal(birthDateReads, 0);

  const identity = await inspect(async () => ({ Result: '0', RequestId: 'synthetic-request-id' }));
  assert.deepEqual(identity, { state: 'verified', completedYears: 17 });
  assert.equal(birthDateReads, 1);
  assert.deepEqual(evaluateAccountQualification('account-1', {
    accountId: 'account-1', phoneVerification: 'verified', identity,
  }), { qualified: false, reason: 'minor-eligibility-not-confirmed' });
});

test('SP09 applies the confirmed minimum age and requires E02 evidence for 16 and 17', () => {
  const { evaluateAccountQualification } = loadTypeScriptModule('index.ts');
  const facts = { accountId: 'account-1', phoneVerification: 'verified' };
  const evaluateAge = (completedYears, minorEligibility) => evaluateAccountQualification(facts.accountId, {
    ...facts, identity: { state: 'verified', completedYears, minorEligibility },
  });
  assert.deepEqual(evaluateAge(15, 'confirmed'), { qualified: false, reason: 'under-minimum-age' });
  for (const age of [16, 17]) {
    assert.deepEqual(evaluateAge(age, 'confirmed'), { qualified: true });
    for (const eligibility of [undefined, 'unknown', 'restricted']) {
      assert.deepEqual(evaluateAge(age, eligibility), { qualified: false, reason: 'minor-eligibility-not-confirmed' });
    }
  }
  assert.deepEqual(evaluateAge(18), { qualified: true });
  for (const age of [null, NaN, Infinity, -1, 16.5, '18']) {
    assert.deepEqual(evaluateAge(age, 'confirmed'), { qualified: false, reason: 'age-unverified' });
  }
});

test('SP09 requires current verified facts belonging to the authenticated account', () => {
  const { evaluateAccountQualification } = loadTypeScriptModule('contracts/account-qualification.ts');
  const facts = { accountId: 'account-1', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 } };
  assert.deepEqual(evaluateAccountQualification(null, facts), { qualified: false, reason: 'authentication-required' });
  assert.deepEqual(evaluateAccountQualification(facts.accountId, null), { qualified: false, reason: 'qualification-unavailable' });
  assert.deepEqual(evaluateAccountQualification('another-account', facts), { qualified: false, reason: 'qualification-unavailable' });
  for (const state of ['pending', 'failed', 'unknown', 'expired']) {
    assert.deepEqual(evaluateAccountQualification(facts.accountId, { ...facts, identity: { state } }), {
      qualified: false, reason: 'identity-verification-required',
    });
  }
  assert.deepEqual(evaluateAccountQualification(facts.accountId, { ...facts, identity: { state: 'change-pending' } }), {
    qualified: false, reason: 'identity-change-pending',
  });
  for (const phoneVerification of ['unverified', 'failed', 'unknown']) {
    assert.deepEqual(evaluateAccountQualification(facts.accountId, { ...facts, phoneVerification }), {
      qualified: false, reason: 'phone-verification-required',
    });
  }
});

test('shared public entry exports the SP08 request and money contracts', () => {
  const shared = loadTypeScriptModule('index.ts');

  assert.equal(typeof shared.parseCnyFen, 'function');
  assert.equal(typeof shared.formatCnyFen, 'function');
  assert.equal(typeof shared.parseIdleListingPrice, 'function');
  assert.equal(typeof shared.validateIdleListingText, 'function');
  assert.equal(typeof shared.parseCommandEnvelope, 'function');
  assert.equal(typeof shared.parseTrustedCommandContext, 'function');
  assert.equal(typeof shared.parseCommandResult, 'function');
  assert.equal(typeof shared.validatePrivateAddressBookPhone, 'function');
  assert.equal(typeof shared.validatePrivateAddressBookText, 'function');
  assert.equal(typeof shared.parseRepairOtherPublicTextProjection, 'function');
  assert.equal(typeof shared.parsePrivateAddressBookEntryDraft, 'function');
  assert.equal(typeof shared.createPrivateAddressBookDraftPayloadDigest, 'function');
  assert.equal(typeof shared.parsePrivateAddressBookDefaultPointer, 'function');
  assert.equal(typeof shared.clearPrivateAddressBookDefaultOnDelete, 'function');
  assert.equal(typeof shared.createPrivateAddressBookTaskSnapshot, 'function');
  assert.equal(typeof shared.validatePublicImageCount, 'function');
  assert.equal(typeof shared.validateErrandAttachmentCount, 'function');
  assert.equal(typeof shared.validateCancellationOrDeliveryDisputeText, 'function');
  assert.equal(typeof shared.validateCancellationOrDeliveryDisputeImageCount, 'function');
  assert.equal(typeof shared.validateRepairOtherPublicImageCount, 'function');
  assert.equal(typeof shared.validateProviderProfileText, 'function');
  assert.equal(typeof shared.validateProviderLicenseImageCount, 'function');
  assert.equal(typeof shared.validateAccountProfileText, 'function');
  assert.equal(typeof shared.validateMerchantPostText, 'function');
  assert.equal(typeof shared.validateMerchantPostImageCount, 'function');
  assert.equal(shared.COMMAND_PROTOCOL_VERSION, 1);
});

test('F01 nickname and optional WeChat ID text fields follow the confirmed code-point policy', () => {
  const { validateAccountProfileText } = loadTypeScriptModule('contracts/account-profile-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F01[^\n]*昵称必填1—20字符[^\n]*微信号选填1—50字符/);
  assert.deepEqual(validateAccountProfileText('nickname', '  林🛠  '), {
    ok: true,
    value: '林🛠',
    characterCount: 2,
  });
  assert.deepEqual(validateAccountProfileText('nickname', '🛠'.repeat(20)), {
    ok: true,
    value: '🛠'.repeat(20),
    characterCount: 20,
  });
  assert.deepEqual(validateAccountProfileText('nickname', '🛠'.repeat(21)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateAccountProfileText('nickname', ' \t\n '), {
    ok: false,
    reason: 'empty',
  });
  assert.deepEqual(validateAccountProfileText('wechatId', undefined), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateAccountProfileText('wechatId', '  '), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateAccountProfileText('wechatId', `wx${'🛠'.repeat(48)}`), {
    ok: true,
    value: `wx${'🛠'.repeat(48)}`,
    characterCount: 50,
  });
  assert.deepEqual(validateAccountProfileText('wechatId', '🛠'.repeat(51)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateAccountProfileText('wechatId', null), {
    ok: false,
    reason: 'not-string',
  });
  assert.deepEqual(validateAccountProfileText('phone', '13800138000'), {
    ok: false,
    reason: 'unknown-field',
  });
});

test('F01 account profile text validator stays a pure shared field contract', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'account-profile-text.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/account-profile-text';/);
  assert.match(source, /Array\.from\(value\)\.length/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F01 and F07 provider license image count allows zero or one integer image', () => {
  const { validateProviderLicenseImageCount } = loadTypeScriptModule('contracts/provider-license-image-count.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F01[^\n]*接单营业执照选填，最多1张清晰图片/);
  assert.match(prd, /F07[^\n]*执照选填1张/);
  assert.deepEqual(validateProviderLicenseImageCount(0), { ok: true, value: 0 });
  assert.deepEqual(validateProviderLicenseImageCount(1), { ok: true, value: 1 });

  for (const invalid of [-1, 2]) {
    assert.deepEqual(validateProviderLicenseImageCount(invalid), { ok: false, reason: 'out-of-range' });
  }
  for (const invalid of [0.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined, {}]) {
    assert.deepEqual(validateProviderLicenseImageCount(invalid), { ok: false, reason: 'not-integer' });
  }
});

test('provider license image count reuses shared integer bounds without claiming image or access validation', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'provider-license-image-count.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/provider-license-image-count';/);
  assert.match(source, /validateIntegerCountInRange/);
  assert.match(source, /0, 1/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F07 provider profile text accepts a trimmed display name measured in Unicode code points', () => {
  const { validateProviderProfileText } = loadTypeScriptModule('contracts/provider-profile-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F07[^\n]*展示名称1—30[^\n]*服务介绍1—500/);
  assert.deepEqual(validateProviderProfileText('displayName', ' A '), {
    ok: true,
    value: 'A',
    characterCount: 1,
  });
  assert.deepEqual(validateProviderProfileText('displayName', `  ${'🛠'.repeat(30)}  `), {
    ok: true,
    value: '🛠'.repeat(30),
    characterCount: 30,
  });
  assert.deepEqual(validateProviderProfileText('displayName', 'a'.repeat(31)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateProviderProfileText('serviceIntroduction', '维修'), {
    ok: true,
    value: '维修',
    characterCount: 2,
  });
  assert.deepEqual(validateProviderProfileText('serviceIntroduction', '🛠'.repeat(500)), {
    ok: true,
    value: '🛠'.repeat(500),
    characterCount: 500,
  });
  assert.deepEqual(validateProviderProfileText('serviceIntroduction', 'a'.repeat(501)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateProviderProfileText('displayName', ' \t\n '), {
    ok: false,
    reason: 'empty',
  });
  assert.deepEqual(validateProviderProfileText('serviceIntroduction', 'e\u0301'), {
    ok: true,
    value: 'e\u0301',
    characterCount: 2,
  });
  assert.deepEqual(validateProviderProfileText('category', '维修'), {
    ok: false,
    reason: 'unknown-field',
  });
  assert.deepEqual(validateProviderProfileText('displayName', 42), {
    ok: false,
    reason: 'not-string',
  });
});

test('command result parser accepts a success result and preserves its value', () => {
  const { parseCommandResult } = loadTypeScriptModule('contracts/result.ts');
  const value = { id: 'item-1', version: 3 };

  assert.deepEqual(parseCommandResult({
    status: 'succeeded',
    requestId: 'request-1',
    value,
  }), {
    ok: true,
    value: { status: 'succeeded', requestId: 'request-1', value },
  });
});

test('command result parser preserves processing and unknown without inventing a retry decision', () => {
  const { parseCommandResult } = loadTypeScriptModule('contracts/result.ts');

  for (const status of ['processing', 'unknown']) {
    assert.deepEqual(parseCommandResult({ status, requestId: 'request-2' }), {
      ok: true,
      value: { status, requestId: 'request-2' },
    });
  }
});

test('command result parser accepts rejected and failed results only with documented error fields', () => {
  const { parseCommandResult } = loadTypeScriptModule('contracts/result.ts');
  const error = {
    category: 'dependency-failure',
    code: 'supplier-timeout',
    requestId: 'request-3',
  };

  for (const status of ['rejected', 'failed']) {
    assert.deepEqual(parseCommandResult({ status, requestId: 'request-3', error }), {
      ok: true,
      value: { status, requestId: 'request-3', error },
    });
  }
});

test('command result parser rejects unknown, incomplete, or cross-request fields', () => {
  const { parseCommandResult } = loadTypeScriptModule('contracts/result.ts');
  const inheritedFields = Object.create({ status: 'unknown', requestId: 'request-4' });

  assert.deepEqual(parseCommandResult(null), { ok: false, reason: { code: 'not-object' } });
  assert.deepEqual(parseCommandResult(inheritedFields), {
    ok: false,
    reason: { code: 'missing-field', field: 'status' },
  });
  assert.deepEqual(parseCommandResult({ status: 'done', requestId: 'request-4' }), {
    ok: false,
    reason: { code: 'invalid-status' },
  });
  assert.deepEqual(parseCommandResult({ status: 'succeeded', requestId: 'request-4' }), {
    ok: false,
    reason: { code: 'missing-field', field: 'value' },
  });
  assert.deepEqual(parseCommandResult({ status: 'unknown', requestId: 'request-4', retry: true }), {
    ok: false,
    reason: { code: 'unexpected-field', field: 'retry' },
  });
  assert.deepEqual(parseCommandResult({
    status: 'failed',
    requestId: 'request-4',
    error: { category: 'not-safe', code: 'x', requestId: 'request-4' },
  }), { ok: false, reason: { code: 'invalid-error-category' } });
  assert.deepEqual(parseCommandResult({
    status: 'failed',
    requestId: 'request-4',
    error: { category: 'internal-failure', code: 'x', requestId: 'request-5' },
  }), { ok: false, reason: { code: 'request-id-mismatch' } });
});

test('private address book phone validation accepts an exact eleven-digit value', () => {
  const { validatePrivateAddressBookPhone } = loadTypeScriptModule('contracts/private-address-book.ts');

  assert.deepEqual(validatePrivateAddressBookPhone('13800138000'), {
    ok: true,
    value: '13800138000',
  });
  assert.deepEqual(validatePrivateAddressBookPhone('00000000000'), {
    ok: true,
    value: '00000000000',
  });
});

test('private address book phone validation rejects non-strings and anything other than eleven ASCII digits', () => {
  const { validatePrivateAddressBookPhone } = loadTypeScriptModule('contracts/private-address-book.ts');

  for (const input of [null, undefined, 13800138000, {}, []]) {
    assert.deepEqual(validatePrivateAddressBookPhone(input), { ok: false, reason: 'not-string' });
  }

  for (const input of ['', '1380013800', '138001380000', '138 0013 8000', '+8613800138000', '１３８００１３８０００']) {
    assert.deepEqual(validatePrivateAddressBookPhone(input), { ok: false, reason: 'not-eleven-digits' });
  }
});

test('private address book phone validation is a pure field-shape contract with no ownership claim', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'private-address-book.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/private-address-book';/);
  assert.match(source, /does not verify control of the number/);
  assert.match(source, /Unicode code points/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F09 private address-book entry draft parser returns only normalized PRD fields', () => {
  const { parsePrivateAddressBookEntryDraft } = loadTypeScriptModule('contracts/private-address-book.ts');

  assert.deepEqual(parsePrivateAddressBookEntryDraft({
    contact: '  张三🛠  ',
    phone: '13800138000',
    community: '  湘阴渡社区  ',
    detailAddress: '  1号楼101室  ',
  }), {
    ok: true,
    value: {
      contact: '张三🛠',
      phone: '13800138000',
      community: '湘阴渡社区',
      detailAddress: '1号楼101室',
      remark: '',
    },
  });
});

test('F09 normalized address draft payload digest treats field order, trimmed edges, and absent remark equivalently', () => {
  const { createPrivateAddressBookDraftPayloadDigest } = loadTypeScriptModule('index.ts');
  const hashInputs = [];
  const hash = (input) => {
    hashInputs.push(input);
    return createHash('sha256').update(input, 'utf8').digest('hex');
  };
  const first = createPrivateAddressBookDraftPayloadDigest({
    contact: '  张三🛠  ',
    phone: '13800138000',
    community: ' 湘阴渡社区 ',
    detailAddress: '  1号楼101室  ',
  }, hash);
  const second = createPrivateAddressBookDraftPayloadDigest({
    remark: '',
    detailAddress: '1号楼101室',
    community: '湘阴渡社区',
    phone: '13800138000',
    contact: '张三🛠',
  }, hash);

  assert.deepEqual(first, { ok: true, digest: first.digest });
  assert.match(first.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(second, first);
  assert.equal(hashInputs.length, 2);
  assert.equal(hashInputs[0], hashInputs[1]);
  assert.equal(hashInputs[0], '["o2o.f09.private-address-book-entry-draft",1,{"community":"湘阴渡社区","contact":"张三🛠","detailAddress":"1号楼101室","phone":"13800138000","remark":""}]');
  assert.doesNotMatch(JSON.stringify(first), /张三|13800138000|湘阴渡社区|101室/);
});

test('F09 normalized address draft payload digest changes when any normalized field changes', () => {
  const { createPrivateAddressBookDraftPayloadDigest } = loadTypeScriptModule('index.ts');
  const hash = (input) => createHash('sha256').update(input, 'utf8').digest('hex');
  const baseline = {
    contact: '张三',
    phone: '13800138000',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
    remark: '',
  };
  const original = createPrivateAddressBookDraftPayloadDigest(baseline, hash);
  assert.equal(original.ok, true);

  for (const [field, value] of Object.entries({
    contact: '李四',
    phone: '13900139000',
    community: '湘阴村',
    detailAddress: '2号楼202室',
    remark: '请先电话联系',
  })) {
    const changed = createPrivateAddressBookDraftPayloadDigest({ ...baseline, [field]: value }, hash);
    assert.equal(changed.ok, true, field);
    assert.notEqual(changed.digest, original.digest, field);
  }
});

test('F09 normalized address draft payload digest rejects invalid input before hashing and rejects malformed digest output', () => {
  const { createPrivateAddressBookDraftPayloadDigest } = loadTypeScriptModule('index.ts');
  let hashCalls = 0;
  const hash = () => {
    hashCalls += 1;
    return 'a'.repeat(64);
  };
  const invalidDraft = createPrivateAddressBookDraftPayloadDigest({
    contact: '张三',
    phone: 'not-a-phone',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
  }, hash);

  assert.deepEqual(invalidDraft, { ok: false, reason: 'invalid-draft' });
  assert.equal(hashCalls, 0);

  const invalidDigest = createPrivateAddressBookDraftPayloadDigest({
    contact: '张三',
    phone: '13800138000',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
  }, () => 'A'.repeat(64));
  assert.deepEqual(invalidDigest, { ok: false, reason: 'invalid-sha256-output' });
});

test('F09 address command parser normalizes create, update, and delete payloads with their required version boundary', () => {
  const { parsePrivateAddressBookCommand } = loadTypeScriptModule('index.ts');
  const draft = {
    contact: ' 张三 ',
    phone: '13800138000',
    community: ' 湘阴渡社区 ',
    detailAddress: ' 1号楼101室 ',
  };

  assert.deepEqual(parsePrivateAddressBookCommand({
    operation: 'create',
    expectedDefaultPointerRevision: 0,
    payload: { draft, makeDefault: true },
  }), {
    ok: true,
    value: {
      operation: 'create',
      expectedDefaultPointerRevision: 0,
      payload: {
        draft: {
          contact: '张三',
          phone: '13800138000',
          community: '湘阴渡社区',
          detailAddress: '1号楼101室',
          remark: '',
        },
        makeDefault: true,
      },
    },
  });

  assert.deepEqual(parsePrivateAddressBookCommand({
    operation: 'update',
    expectedVersion: 3,
    expectedDefaultPointerRevision: 5,
    payload: { addressId: 'addr-1', draft, makeDefault: false },
  }), {
    ok: true,
    value: {
      operation: 'update',
      expectedVersion: 3,
      expectedDefaultPointerRevision: 5,
      payload: {
        addressId: 'addr-1',
        draft: {
          contact: '张三',
          phone: '13800138000',
          community: '湘阴渡社区',
          detailAddress: '1号楼101室',
          remark: '',
        },
        makeDefault: false,
      },
    },
  });

  assert.deepEqual(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: 4,
    expectedDefaultPointerRevision: 6,
    payload: { addressId: 'addr-1' },
  }), {
    ok: true,
    value: {
      operation: 'delete',
      expectedVersion: 4,
      expectedDefaultPointerRevision: 6,
      payload: { addressId: 'addr-1' },
    },
  });
});

test('F09 command payload digest hashes normalized operation, target, default choice, and expected version without exposing address data', () => {
  const { createPrivateAddressBookCommandPayloadDigest } = loadTypeScriptModule('index.ts');
  const hashInputs = [];
  const hash = (input) => {
    hashInputs.push(input);
    return createHash('sha256').update(input, 'utf8').digest('hex');
  };
  const first = createPrivateAddressBookCommandPayloadDigest({
    operation: 'update',
    expectedVersion: 3,
    expectedDefaultPointerRevision: 7,
    payload: {
      addressId: 'addr-1',
      draft: {
        contact: ' 张三 ',
        phone: '13800138000',
        community: ' 湘阴渡社区 ',
        detailAddress: ' 1号楼101室 ',
      },
      makeDefault: true,
    },
  }, hash);
  const same = createPrivateAddressBookCommandPayloadDigest({
    payload: {
      makeDefault: true,
      draft: {
        detailAddress: '1号楼101室',
        community: '湘阴渡社区',
        phone: '13800138000',
        contact: '张三',
      },
      addressId: 'addr-1',
    },
    expectedVersion: 3,
    expectedDefaultPointerRevision: 7,
    operation: 'update',
  }, hash);

  assert.deepEqual(first, { ok: true, digest: first.digest });
  assert.match(first.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(same, first);
  assert.equal(hashInputs[0], hashInputs[1]);
  assert.equal(hashInputs[0], '["o2o.f09.private-address-book-command",1,{"expectedDefaultPointerRevision":7,"expectedVersion":3,"operation":"update","payload":{"addressId":"addr-1","draft":{"community":"湘阴渡社区","contact":"张三","detailAddress":"1号楼101室","phone":"13800138000","remark":""},"makeDefault":true}}]');
  assert.doesNotMatch(JSON.stringify(first), /张三|13800138000|湘阴渡社区|101室/);

  const differentCases = [
    { operation: 'update', expectedVersion: 4, expectedDefaultPointerRevision: 7, payload: { addressId: 'addr-1', draft: { contact: '张三', phone: '13800138000', community: '湘阴渡社区', detailAddress: '1号楼101室' }, makeDefault: true } },
    { operation: 'update', expectedVersion: 3, expectedDefaultPointerRevision: 8, payload: { addressId: 'addr-2', draft: { contact: '张三', phone: '13800138000', community: '湘阴渡社区', detailAddress: '1号楼101室' }, makeDefault: true } },
    { operation: 'update', expectedVersion: 3, expectedDefaultPointerRevision: 7, payload: { addressId: 'addr-1', draft: { contact: '张三', phone: '13800138000', community: '湘阴渡社区', detailAddress: '1号楼101室' }, makeDefault: false } },
    { operation: 'delete', expectedVersion: 3, expectedDefaultPointerRevision: 7, payload: { addressId: 'addr-1' } },
  ];
  for (const input of differentCases) {
    const result = createPrivateAddressBookCommandPayloadDigest(input, hash);
    assert.equal(result.ok, true);
    assert.notEqual(result.digest, first.digest);
  }
});

test('F09 command parser and digest reject ambiguous or malformed commands before hashing', () => {
  const { createPrivateAddressBookCommandPayloadDigest, parsePrivateAddressBookCommand } = loadTypeScriptModule('index.ts');
  let hashCalls = 0;
  const hash = () => {
    hashCalls += 1;
    return 'a'.repeat(64);
  };
  const validDraft = { contact: '张三', phone: '13800138000', community: '湘阴渡社区', detailAddress: '1号楼101室' };
  const invalidInputs = [
    null,
    { operation: 'unknown', payload: {} },
    { operation: 'create', expectedVersion: 1, payload: { draft: validDraft, makeDefault: false } },
    { operation: 'create', payload: { draft: validDraft, makeDefault: true } },
    { operation: 'create', expectedDefaultPointerRevision: 0, payload: { draft: validDraft, makeDefault: false } },
    { operation: 'create', payload: { draft: validDraft, makeDefault: 'false' } },
    { operation: 'create', payload: { draft: validDraft, makeDefault: false, ownerId: 'client-asserted' } },
    { operation: 'update', payload: { addressId: 'addr-1', draft: validDraft, makeDefault: false } },
    { operation: 'update', expectedVersion: 1, expectedDefaultPointerRevision: 0, payload: { addressId: ' ', draft: validDraft, makeDefault: false } },
    { operation: 'update', expectedVersion: Number.NaN, expectedDefaultPointerRevision: 0, payload: { addressId: 'addr-1', draft: validDraft, makeDefault: false } },
    { operation: 'delete', expectedVersion: 1, expectedDefaultPointerRevision: 0, payload: { addressId: 'addr-1', ownerId: 'client-asserted' } },
  ];
  for (const operation of ['update', 'delete']) {
    const payload = operation === 'update'
      ? { addressId: 'addr-1', draft: validDraft, makeDefault: false }
      : { addressId: 'addr-1' };
    for (const expectedVersion of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      invalidInputs.push({ operation, expectedVersion, expectedDefaultPointerRevision: 0, payload });
    }
    for (const expectedDefaultPointerRevision of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      invalidInputs.push({ operation, expectedVersion: 1, expectedDefaultPointerRevision, payload });
    }
  }

  for (const input of invalidInputs) {
    assert.equal(parsePrivateAddressBookCommand(input).ok, false);
    assert.equal(createPrivateAddressBookCommandPayloadDigest(input, hash).ok, false);
  }
  assert.equal(parsePrivateAddressBookCommand({
    operation: 'delete',
    expectedVersion: Number.MAX_SAFE_INTEGER,
    expectedDefaultPointerRevision: Number.MAX_SAFE_INTEGER,
    payload: { addressId: 'addr-1' },
  }).ok, true);
  assert.deepEqual(parsePrivateAddressBookCommand({ operation: 'delete', expectedVersion: 1, expectedDefaultPointerRevision: 0, payload: {} }), {
    ok: false,
    reason: { code: 'missing-field', field: 'payload.addressId' },
  });
  assert.deepEqual(parsePrivateAddressBookCommand({ operation: 'create', payload: { makeDefault: false } }), {
    ok: false,
    reason: { code: 'missing-field', field: 'payload.draft' },
  });
  assert.deepEqual(parsePrivateAddressBookCommand({ operation: 'create', payload: { draft: validDraft } }), {
    ok: false,
    reason: { code: 'missing-field', field: 'payload.makeDefault' },
  });
  assert.equal(createPrivateAddressBookCommandPayloadDigest({
    operation: 'create',
    payload: { draft: validDraft, makeDefault: false },
  }, () => 'A'.repeat(64)).reason, 'invalid-sha256-output');
  assert.equal(hashCalls, 0);
});

test('F09 saving a default address replaces the pointer; turning off the current default clears it', () => {
  const { applyPrivateAddressBookDefaultOnSave } = loadTypeScriptModule('index.ts');
  const existing = { defaultAddressId: 'addr-old' };

  assert.deepEqual(applyPrivateAddressBookDefaultOnSave(existing, 'addr-new', true), { defaultAddressId: 'addr-new' });
  assert.deepEqual(applyPrivateAddressBookDefaultOnSave(existing, 'addr-old', false), { defaultAddressId: null });
  assert.equal(applyPrivateAddressBookDefaultOnSave(existing, 'addr-other', false), existing);
  assert.deepEqual(applyPrivateAddressBookDefaultOnSave({ defaultAddressId: null }, 'addr-new', false), { defaultAddressId: null });
});

test('F09 private address-book entry draft parser rejects malformed, incomplete, and client-asserted fields', () => {
  const { parsePrivateAddressBookEntryDraft } = loadTypeScriptModule('contracts/private-address-book.ts');
  const valid = {
    contact: '张三',
    phone: '13800138000',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
  };

  for (const input of [null, undefined, [], 'entry', 1]) {
    assert.deepEqual(parsePrivateAddressBookEntryDraft(input), {
      ok: false,
      reason: { code: 'not-object' },
    });
  }

  for (const field of ['contact', 'phone', 'community', 'detailAddress']) {
    const input = { ...valid };
    delete input[field];
    assert.deepEqual(parsePrivateAddressBookEntryDraft(input), {
      ok: false,
      reason: { code: 'missing-field', field },
    });
  }

  const inherited = Object.assign(Object.create({ contact: '张三' }), valid);
  delete inherited.contact;
  assert.deepEqual(parsePrivateAddressBookEntryDraft(inherited), {
    ok: false,
    reason: { code: 'missing-field', field: 'contact' },
  });

  for (const field of ['ownerId', 'addressId', 'defaultAddressId', 'isDefault']) {
    assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, [field]: 'client-asserted' }), {
      ok: false,
      reason: { code: 'unexpected-field', field },
    });
  }
});

test('F09 private address-book entry draft parser reports field-specific validation failures', () => {
  const { parsePrivateAddressBookEntryDraft } = loadTypeScriptModule('contracts/private-address-book.ts');
  const valid = {
    contact: '张三',
    phone: '13800138000',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
  };

  assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, phone: '123' }), {
    ok: false,
    reason: { code: 'invalid-field', field: 'phone', fieldReason: 'not-eleven-digits' },
  });
  assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, contact: '   ' }), {
    ok: false,
    reason: { code: 'invalid-field', field: 'contact', fieldReason: 'empty' },
  });
  assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, remark: 7 }), {
    ok: false,
    reason: { code: 'invalid-field', field: 'remark', fieldReason: 'not-string' },
  });
  assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, remark: '注'.repeat(101) }), {
    ok: false,
    reason: { code: 'invalid-field', field: 'remark', fieldReason: 'too-long' },
  });
  assert.deepEqual(parsePrivateAddressBookEntryDraft({ ...valid, remark: '  请先电话联系  ' }), {
    ok: true,
    value: { ...valid, remark: '请先电话联系' },
  });
});

test('F09 selecting a validated address creates a detached four-field task snapshot without remark or address-book metadata', () => {
  const {
    createPrivateAddressBookTaskSnapshot,
    parsePrivateAddressBookEntryDraft,
  } = loadTypeScriptModule('contracts/private-address-book.ts');
  const parsed = parsePrivateAddressBookEntryDraft({
    contact: ' 张三 ',
    phone: '13800138000',
    community: ' 湘阴渡社区 ',
    detailAddress: ' 1号楼101室 ',
    remark: ' 请先电话联系 ',
  });
  assert.equal(parsed.ok, true);

  const source = Object.assign({}, parsed.value, {
    addressId: 'address-book-row-1',
    ownerId: 'owner-1',
    isDefault: true,
  });
  const snapshot = createPrivateAddressBookTaskSnapshot(source);

  assert.deepEqual(snapshot, {
    contact: '张三',
    phone: '13800138000',
    community: '湘阴渡社区',
    detailAddress: '1号楼101室',
  });
  assert.notEqual(snapshot, source);
  assert.equal(source.remark, '请先电话联系');
  source.contact = '修改后的联系人';
  assert.equal(snapshot.contact, '张三');
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'community',
    'contact',
    'detailAddress',
    'phone',
  ]);
});

test('F09 contact text is trimmed and measured by Unicode code points', () => {
  const { validatePrivateAddressBookText } = loadTypeScriptModule('contracts/private-address-book.ts');

  assert.deepEqual(validatePrivateAddressBookText('contact', '  张三🛠  '), {
    ok: true,
    value: '张三🛠',
    characterCount: 3,
  });
});

test('F09 address-book text fields enforce only their documented code-point limits', () => {
  const { validatePrivateAddressBookText } = loadTypeScriptModule('contracts/private-address-book.ts');

  for (const [field, text, limit] of [
    ['contact', '张'.repeat(20), 20],
    ['contact', '🛠'.repeat(20), 20],
    ['detailAddress', '路'.repeat(200), 200],
    ['remark', '注'.repeat(100), 100],
  ]) {
    assert.deepEqual(validatePrivateAddressBookText(field, text), {
      ok: true,
      value: text,
      characterCount: limit,
    });
  }

  for (const [field, text] of [
    ['contact', '张'.repeat(21)],
    ['contact', '🛠'.repeat(21)],
    ['detailAddress', '路'.repeat(201)],
    ['remark', '注'.repeat(101)],
  ]) {
    assert.deepEqual(validatePrivateAddressBookText(field, text), {
      ok: false,
      reason: 'too-long',
    });
  }

  const emojiWithModifier = '🧑🏽';
  assert.deepEqual(validatePrivateAddressBookText('contact', emojiWithModifier.repeat(10)), {
    ok: true,
    value: emojiWithModifier.repeat(10),
    characterCount: 20,
  });
  assert.deepEqual(validatePrivateAddressBookText('contact', emojiWithModifier.repeat(11)), {
    ok: false,
    reason: 'too-long',
  });

  assert.deepEqual(validatePrivateAddressBookText('community', '村'.repeat(201)), {
    ok: true,
    value: '村'.repeat(201),
    characterCount: 201,
  });
});

test('F09 required text rejects blank and non-string values while optional remark may be absent', () => {
  const { validatePrivateAddressBookText } = loadTypeScriptModule('contracts/private-address-book.ts');

  for (const field of ['contact', 'community', 'detailAddress']) {
    assert.deepEqual(validatePrivateAddressBookText(field, '  \t\n '), {
      ok: false,
      reason: 'empty',
    });
    for (const input of [null, 7, {}, []]) {
      assert.deepEqual(validatePrivateAddressBookText(field, input), {
        ok: false,
        reason: 'not-string',
      });
    }
  }

  assert.deepEqual(validatePrivateAddressBookText('remark', undefined), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validatePrivateAddressBookText('remark', '  '), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validatePrivateAddressBookText('postalCode', '123'), {
    ok: false,
    reason: 'unknown-field',
  });
});

test('F02 repair and other public text projection trims and returns only allowlisted public text', () => {
  const { parseRepairOtherPublicTextProjection } = loadTypeScriptModule('contracts/repair-other-public-text.ts');
  const input = {
    title: '  冰箱维修  ',
    description: '  冷藏室不制冷  ',
    business: '  家电维修  ',
    community: '  湘阴渡社区  ',
    landmark: '  2栋旁  ',
    privateDetailedAddress: '湘阴渡社区2栋101室',
    phone: '13800138000',
    ownerId: 'owner-private',
  };

  assert.deepEqual(parseRepairOtherPublicTextProjection(input), {
    ok: true,
    value: {
      title: '冰箱维修',
      description: '冷藏室不制冷',
      business: '家电维修',
      community: '湘阴渡社区',
      landmark: '2栋旁',
    },
  });
  assert.deepEqual(input, {
    title: '  冰箱维修  ',
    description: '  冷藏室不制冷  ',
    business: '  家电维修  ',
    community: '  湘阴渡社区  ',
    landmark: '  2栋旁  ',
    privateDetailedAddress: '湘阴渡社区2栋101室',
    phone: '13800138000',
    ownerId: 'owner-private',
  });
});

test('F02 repair and other public text projection handles optional landmark without inventing it', () => {
  const { parseRepairOtherPublicTextProjection } = loadTypeScriptModule('contracts/repair-other-public-text.ts');

  assert.deepEqual(parseRepairOtherPublicTextProjection({
    title: '电脑维修',
    description: '无法开机',
    business: '维修',
    community: '湘阴村',
  }), {
    ok: true,
    value: {
      title: '电脑维修',
      description: '无法开机',
      business: '维修',
      community: '湘阴村',
    },
  });
});

test('F02 repair and other public text projection rejects absent, inherited, blank, or mistyped required text', () => {
  const { parseRepairOtherPublicTextProjection } = loadTypeScriptModule('contracts/repair-other-public-text.ts');
  const valid = {
    title: '电脑维修',
    description: '无法开机',
    business: '维修',
    community: '湘阴村',
  };

  for (const input of [null, undefined, [], 'request', 1]) {
    assert.deepEqual(parseRepairOtherPublicTextProjection(input), {
      ok: false,
      reason: { code: 'not-object' },
    });
  }

  for (const field of ['title', 'description', 'business', 'community']) {
    const input = { ...valid };
    delete input[field];
    assert.deepEqual(parseRepairOtherPublicTextProjection(input), {
      ok: false,
      reason: { code: 'missing-field', field },
    });

    assert.deepEqual(parseRepairOtherPublicTextProjection({ ...valid, [field]: ' \t\n ' }), {
      ok: false,
      reason: { code: 'invalid-field', field, fieldReason: 'empty' },
    });

    assert.deepEqual(parseRepairOtherPublicTextProjection({ ...valid, [field]: 7 }), {
      ok: false,
      reason: { code: 'invalid-field', field, fieldReason: 'not-string' },
    });
  }

  const inheritedTitle = Object.assign(Object.create({ title: '电脑维修' }), {
    description: '无法开机',
    business: '维修',
    community: '湘阴村',
  });
  assert.deepEqual(parseRepairOtherPublicTextProjection(inheritedTitle), {
    ok: false,
    reason: { code: 'missing-field', field: 'title' },
  });

  assert.deepEqual(parseRepairOtherPublicTextProjection({ ...valid, landmark: 7 }), {
    ok: false,
    reason: { code: 'invalid-field', field: 'landmark', fieldReason: 'not-string' },
  });
});

test('F02 public text validates trimmed field limits using Unicode code points', () => {
  const { validateRepairOtherPublicText } = loadTypeScriptModule('contracts/repair-other-public-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F02[^\n]*标题1—30、说明1—1000[^\n]*地标0—50/);
  assert.deepEqual(validateRepairOtherPublicText('title', `  ${'🛠'.repeat(30)}  `), {
    ok: true,
    value: '🛠'.repeat(30),
    characterCount: 30,
  });
  assert.deepEqual(validateRepairOtherPublicText('description', 'a'.repeat(1_000)), {
    ok: true,
    value: 'a'.repeat(1_000),
    characterCount: 1_000,
  });
  assert.deepEqual(validateRepairOtherPublicText('landmark', '  '), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateRepairOtherPublicText('landmark', '🧭'.repeat(50)), {
    ok: true,
    value: '🧭'.repeat(50),
    characterCount: 50,
  });
  assert.deepEqual(validateRepairOtherPublicText('title', '🛠'.repeat(31)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateRepairOtherPublicText('description', 'a'.repeat(1_001)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateRepairOtherPublicText('landmark', '🧭'.repeat(51)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateRepairOtherPublicText('title', ' e\u0301 '), {
    ok: true,
    value: 'e\u0301',
    characterCount: 2,
  });
});

test('F02 public text rejects invalid inputs and treats an omitted landmark as optional', () => {
  const { validateRepairOtherPublicText } = loadTypeScriptModule('contracts/repair-other-public-text.ts');

  assert.deepEqual(validateRepairOtherPublicText('category', '维修'), {
    ok: false,
    reason: 'unknown-field',
  });
  assert.deepEqual(validateRepairOtherPublicText('title', 1), {
    ok: false,
    reason: 'not-string',
  });
  assert.deepEqual(validateRepairOtherPublicText('title', ' \t\n '), {
    ok: false,
    reason: 'empty',
  });
  assert.deepEqual(validateRepairOtherPublicText('description', ''), {
    ok: false,
    reason: 'empty',
  });
  assert.deepEqual(validateRepairOtherPublicText('landmark', undefined), {
    ok: true,
    value: '',
    characterCount: 0,
  });
});

test('F03 required category and community text is trimmed and rejects blank or non-string input', () => {
  const { validateIdleListingRequiredText } = loadTypeScriptModule('contracts/idle-listing-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F03[^\n]*标题1—30、说明1—1000、分类、村\/社区/);
  assert.deepEqual(validateIdleListingRequiredText('category', '  家居用品  '), {
    ok: true,
    value: '家居用品',
  });
  assert.deepEqual(validateIdleListingRequiredText('category', 'x'.repeat(2_000)), {
    ok: true,
    value: 'x'.repeat(2_000),
  });
  assert.deepEqual(validateIdleListingRequiredText('community', ' 湘阴渡社区 '), {
    ok: true,
    value: '湘阴渡社区',
  });
  assert.deepEqual(validateIdleListingRequiredText('category', '  '), {
    ok: false,
    reason: 'empty',
  });
  assert.deepEqual(validateIdleListingRequiredText('community', null), {
    ok: false,
    reason: 'not-string',
  });
  assert.deepEqual(validateIdleListingRequiredText('community', undefined), {
    ok: false,
    reason: 'not-string',
  });
  assert.deepEqual(validateIdleListingRequiredText('landmark', 'nearby'), {
    ok: false,
    reason: 'unknown-field',
  });

  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'idle-listing-text.ts'), 'utf8');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F02 and F03 public image count accepts the inclusive zero-to-nine range', () => {
  const { validatePublicImageCount } = loadTypeScriptModule('contracts/public-image-count.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F02[^\n]*公开图片0—9选填/);
  assert.match(prd, /F03[^\n]*图片0—9/);

  for (const count of [0, 1, 9]) {
    assert.deepEqual(validatePublicImageCount(count), {
      ok: true,
      value: count,
    });
  }
});

test('F02 and F03 public image count rejects non-integers and values outside the PRD range', () => {
  const { validatePublicImageCount } = loadTypeScriptModule('contracts/public-image-count.ts');

  for (const count of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
    assert.deepEqual(validatePublicImageCount(count), {
      ok: false,
      reason: 'not-integer',
    });
  }

  for (const count of [-1, 10]) {
    assert.deepEqual(validatePublicImageCount(count), {
      ok: false,
      reason: 'out-of-range',
    });
  }
});

test('F04 errand attachment count accepts only the inclusive zero-to-nine count range', () => {
  const { validateErrandAttachmentCount } = loadTypeScriptModule('contracts/errand-attachment-count.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const f04 = ownership.fieldGroups.find((fieldGroup) => fieldGroup.prdFieldId === 'F04');
  const attachmentDecision = ownership.unresolved.find((item) => item.id === 'errand-attachment-visibility');

  assert.match(prd, /\| F04 \|[^\n]*附件0—9/);
  assert.match(f04.snapshotRule, /附件发布前仅发布者可见，正式选定后仅发布者和已选服务者可见，未选申请候选不可见/);
  assert.match(f04.snapshotRule, /未结争议期间仅保留争议处理所需的双方访问/);
  assert.match(f04.snapshotRule, /任务结束且无未结争议后（如有争议则结案后）立即撤权/);
  assert.match(attachmentDecision.impact, /shared 纯授权判定已实现并通过合成用例/);
  assert.match(attachmentDecision.impact, /服务端身份解析、争议关联读取、授权\/撤权及上传\/读取路径仍未实现或验证/);

  for (const count of [0, 1, 9]) {
    assert.deepEqual(validateErrandAttachmentCount(count), {
      ok: true,
      value: count,
    });
  }
});

test('F04 errand attachment count rejects non-integers and values outside the PRD range', () => {
  const { validateErrandAttachmentCount } = loadTypeScriptModule('contracts/errand-attachment-count.ts');

  for (const count of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
    assert.deepEqual(validateErrandAttachmentCount(count), {
      ok: false,
      reason: 'not-integer',
    });
  }

  for (const count of [-1, 10]) {
    assert.deepEqual(validateErrandAttachmentCount(count), {
      ok: false,
      reason: 'out-of-range',
    });
  }
});

test('F04 errand service fee requires a positive PRD-bounded exact yuan amount', () => {
  const { parseErrandServiceFee } = loadTypeScriptModule('contracts/errand-service-fee.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /金额最多2位小数、上限99,999\.99元/);
  assert.match(prd, /\| F04 \|[^\n]*正数服务费/);
  assert.match(prd, /跑腿由发布者填写明确的正数服务费/);

  for (const [input, valueFen] of [['0.01', 1], ['1', 100], ['99999.99', 9_999_999]]) {
    assert.deepEqual(parseErrandServiceFee(input), {
      ok: true,
      valueFen,
    });
  }
});

test('F04 errand service fee rejects zero, malformed, imprecise, over-limit, and non-string values', () => {
  const { parseErrandServiceFee } = loadTypeScriptModule('contracts/errand-service-fee.ts');
  const invalidInputs = [
    [0, 'not-decimal-string'],
    [null, 'not-decimal-string'],
    [undefined, 'not-decimal-string'],
    ['', 'invalid-format'],
    [' 1', 'invalid-format'],
    ['0', 'not-positive'],
    ['0.00', 'not-positive'],
    ['-1', 'invalid-format'],
    ['1.001', 'too-precise'],
    ['100000', 'out-of-range'],
  ];

  for (const [input, reason] of invalidInputs) {
    assert.deepEqual(parseErrandServiceFee(input), {
      ok: false,
      reason,
    });
  }
});

test('F04 service-fee validator reuses the exact-fen parser without defining transaction or transport behavior', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'errand-service-fee.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/errand-service-fee';/);
  assert.match(source, /parseCnyFen/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F05 errand advance terms require a positive capped amount only when the applicant is willing to advance', () => {
  const { parseErrandAdvanceTerms } = loadTypeScriptModule('contracts/errand-advance-terms.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /\| F05 \|[^\n]*跑腿只读接受发布者正数服务费和是否垫付、愿垫付的正数上限/);
  assert.match(prd, /跑腿仍按已确认申请的是否垫付与正数上限规则/);

  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: false }), {
    ok: true,
    value: { willingToAdvance: false, advanceLimitFen: null },
  });
  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: false, advanceLimitYuan: 'invalid-but-irrelevant' }), {
    ok: true,
    value: { willingToAdvance: false, advanceLimitFen: null },
  });
  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: true, advanceLimitYuan: '0.01' }), {
    ok: true,
    value: { willingToAdvance: true, advanceLimitFen: 1 },
  });
  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: true, advanceLimitYuan: '99999.99' }), {
    ok: true,
    value: { willingToAdvance: true, advanceLimitFen: 9_999_999 },
  });
});

test('F05 errand advance terms reject malformed objects, willingness, and invalid required caps', () => {
  const { parseErrandAdvanceTerms } = loadTypeScriptModule('contracts/errand-advance-terms.ts');

  for (const input of [null, [], 'not-an-object']) {
    assert.deepEqual(parseErrandAdvanceTerms(input), {
      ok: false,
      reason: { code: 'not-object' },
    });
  }
  assert.deepEqual(parseErrandAdvanceTerms({ advanceLimitYuan: '1' }), {
    ok: false,
    reason: { code: 'missing-field', field: 'willingToAdvance' },
  });
  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: 'yes', advanceLimitYuan: '1' }), {
    ok: false,
    reason: { code: 'invalid-willingness' },
  });
  assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: true }), {
    ok: false,
    reason: { code: 'missing-field', field: 'advanceLimitYuan' },
  });
  for (const [advanceLimitYuan, reason] of [
    ['0', 'not-positive'],
    ['0.00', 'not-positive'],
    ['', 'invalid-format'],
    ['1.001', 'too-precise'],
    ['100000', 'out-of-range'],
    [1, 'not-decimal-string'],
  ]) {
    assert.deepEqual(parseErrandAdvanceTerms({ willingToAdvance: true, advanceLimitYuan }), {
      ok: false,
      reason: { code: 'invalid-advance-limit', reason },
    });
  }
});

test('F05 advance-terms parser accepts only its own allowlisted fields and stays a pure shared contract', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'errand-advance-terms.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const inherited = Object.create({ willingToAdvance: true });
  inherited.advanceLimitYuan = '1';

  assert.match(contractsIndex, /export \* from '\.\/errand-advance-terms';/);
  assert.deepEqual(loadTypeScriptModule('contracts/errand-advance-terms.ts').parseErrandAdvanceTerms(inherited), {
    ok: false,
    reason: { code: 'missing-field', field: 'willingToAdvance' },
  });
  assert.deepEqual(loadTypeScriptModule('contracts/errand-advance-terms.ts').parseErrandAdvanceTerms({
    willingToAdvance: false,
    clientOwnerId: 'forged',
  }), {
    ok: false,
    reason: { code: 'unexpected-field', field: 'clientOwnerId' },
  });
  assert.match(source, /parseErrandServiceFee/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F06 objection text validates each PRD range after trimming with Unicode code-point counts', () => {
  const { validateCancellationOrDeliveryDisputeText } = loadTypeScriptModule('contracts/order-objection-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /\| F06 \|[^\n]*取消\/交付异议说明1—500及0—9图片/);
  assert.match(prd, /\| F06 \|[^\n]*闲置不同意取消1—300/);
  assert.match(prd, /\| F06 \|[^\n]*延期\/解除不同意理由0—300/);

  assert.deepEqual(validateCancellationOrDeliveryDisputeText('cancellationOrDeliveryDisputeDescription', `  ${'😀'.repeat(500)}  `), {
    ok: true,
    value: '😀'.repeat(500),
    characterCount: 500,
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('idleCancellationDisagreementReason', ' 原因 '), {
    ok: true,
    value: '原因',
    characterCount: 2,
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('deferOrReleaseDisagreementReason', undefined), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('deferOrReleaseDisagreementReason', '  '), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('deferOrReleaseDisagreementReason', '😀'.repeat(300)), {
    ok: true,
    value: '😀'.repeat(300),
    characterCount: 300,
  });
});

test('F06 objection text rejects required empty values, over-limit values, and invalid input shapes', () => {
  const { validateCancellationOrDeliveryDisputeText } = loadTypeScriptModule('contracts/order-objection-fields.ts');

  for (const field of ['cancellationOrDeliveryDisputeDescription', 'idleCancellationDisagreementReason']) {
    assert.deepEqual(validateCancellationOrDeliveryDisputeText(field, '  '), { ok: false, reason: 'empty' });
    assert.deepEqual(validateCancellationOrDeliveryDisputeText(field, undefined), { ok: false, reason: 'not-string' });
  }
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('cancellationOrDeliveryDisputeDescription', '😀'.repeat(501)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('idleCancellationDisagreementReason', '😀'.repeat(301)), {
    ok: false,
    reason: 'too-long',
  });
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('deferOrReleaseDisagreementReason', '😀'.repeat(301)), {
    ok: false,
    reason: 'too-long',
  });
  for (const input of [null, 1, {}, []]) {
    assert.deepEqual(validateCancellationOrDeliveryDisputeText('deferOrReleaseDisagreementReason', input), {
      ok: false,
      reason: 'not-string',
    });
  }
  assert.deepEqual(validateCancellationOrDeliveryDisputeText('unsupported', 'reason'), {
    ok: false,
    reason: 'unknown-field',
  });
});

test('F06 cancellation and delivery dispute image count is an integer from zero through nine', () => {
  const { validateCancellationOrDeliveryDisputeImageCount } = loadTypeScriptModule('contracts/order-objection-fields.ts');

  for (const count of [0, 1, 9]) {
    assert.deepEqual(validateCancellationOrDeliveryDisputeImageCount(count), { ok: true, value: count });
  }
  for (const count of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
    assert.deepEqual(validateCancellationOrDeliveryDisputeImageCount(count), { ok: false, reason: 'not-integer' });
  }
  for (const count of [-1, 10]) {
    assert.deepEqual(validateCancellationOrDeliveryDisputeImageCount(count), { ok: false, reason: 'out-of-range' });
  }
});

test('F09 default-address pointer models zero or one ASCII-safe address id', () => {
  const { parsePrivateAddressBookDefaultPointer } = loadTypeScriptModule('contracts/private-address-book.ts');

  assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId: null }), {
    ok: true,
    value: { defaultAddressId: null },
  });
  assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId: 'address-a' }), {
    ok: true,
    value: { defaultAddressId: 'address-a' },
  });
  assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId: 'address-b' }), {
    ok: true,
    value: { defaultAddressId: 'address-b' },
  });
  assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId: 'Address_09-a' }), {
    ok: true,
    value: { defaultAddressId: 'Address_09-a' },
  });
});

test('F09 default-address pointer rejects malformed, inherited, blank, or untrusted fields', () => {
  const { parsePrivateAddressBookDefaultPointer } = loadTypeScriptModule('contracts/private-address-book.ts');
  const inherited = Object.create({ defaultAddressId: 'address-a' });

  for (const input of [null, undefined, [], 'address-a', 1]) {
    assert.deepEqual(parsePrivateAddressBookDefaultPointer(input), {
      ok: false,
      reason: { code: 'not-object' },
    });
  }
  assert.deepEqual(parsePrivateAddressBookDefaultPointer(inherited), {
    ok: false,
    reason: { code: 'missing-field' },
  });
  for (const defaultAddressId of ['', '  ', ' address-c ', '地址甲', 'address/a', 1, false, undefined]) {
    assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId }), {
      ok: false,
      reason: { code: 'invalid-address-id' },
    });
  }
  assert.deepEqual(parsePrivateAddressBookDefaultPointer({ defaultAddressId: null, ownerId: 'forged' }), {
    ok: false,
    reason: { code: 'unexpected-field', field: 'ownerId' },
  });
});

test('F09 deleting the current default clears only the pointer and never promotes another address', () => {
  const { clearPrivateAddressBookDefaultOnDelete } = loadTypeScriptModule('contracts/private-address-book.ts');
  const currentDefault = { defaultAddressId: 'address-a' };

  assert.deepEqual(clearPrivateAddressBookDefaultOnDelete(currentDefault, 'address-a'), {
    defaultAddressId: null,
  });
  assert.deepEqual(clearPrivateAddressBookDefaultOnDelete(currentDefault, 'address-b'), currentDefault);
  assert.deepEqual(clearPrivateAddressBookDefaultOnDelete({ defaultAddressId: null }, 'address-a'), {
    defaultAddressId: null,
  });
});

test('F09 default-address helpers remain pure and explicitly do not prove ownership or atomic deletion', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'private-address-book.ts'), 'utf8');

  assert.match(source, /defaultAddressId/);
  assert.match(source, /does not verify address ownership or atomic deletion/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('yuan decimal strings convert to integer fen without floating point', () => {
  const { parseCnyFen, formatCnyFen } = loadTypeScriptModule('contracts/money.ts');
  const examples = [
    ['0', 0, '0.00'],
    ['0.01', 1, '0.01'],
    ['1.2', 120, '1.20'],
    ['99999.99', 9_999_999, '99999.99'],
  ];

  for (const [input, expectedFen, expectedText] of examples) {
    const parsed = parseCnyFen(input);
    assert.deepEqual(parsed, { ok: true, value: expectedFen });
    assert.equal(formatCnyFen(parsed.value), expectedText);
  }
});

test('yuan decimal parser rejects unknown, imprecise, malformed, negative, and over-limit input', () => {
  const { parseCnyFen } = loadTypeScriptModule('contracts/money.ts');
  const invalidInputs = [
    null,
    undefined,
    1.01,
    '1e2',
    ' 1.00',
    '+1.00',
    '-0.01',
    '1.001',
    '100000.00',
    '1,000.00',
    '.50',
  ];

  for (const input of invalidInputs) {
    assert.equal(parseCnyFen(input).ok, false, `expected rejection for ${String(input)}`);
  }
  assert.deepEqual(parseCnyFen('100000.00'), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(parseCnyFen('1.001'), { ok: false, reason: 'too-precise' });
  assert.deepEqual(parseCnyFen('01.00'), { ok: true, value: 100 });
});

test('F03 idle listing price accepts face-to-face negotiation or a positive PRD-bounded yuan amount', () => {
  const { parseIdleListingPrice } = loadTypeScriptModule('contracts/idle-listing-price.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F03[^\n]*明确价格须大于0且≤99,999\.99\/最多2位小数，或面议/);
  assert.deepEqual(parseIdleListingPrice('面议'), {
    ok: true,
    value: { kind: 'negotiable' },
  });
  assert.deepEqual(parseIdleListingPrice('0.01'), {
    ok: true,
    value: { kind: 'fixed', amountFen: 1 },
  });
  assert.deepEqual(parseIdleListingPrice('1.2'), {
    ok: true,
    value: { kind: 'fixed', amountFen: 120 },
  });
  assert.deepEqual(parseIdleListingPrice('99999.99'), {
    ok: true,
    value: { kind: 'fixed', amountFen: 9_999_999 },
  });
});

test('F03 idle listing price rejects zero, malformed, over-precise, out-of-range, and non-string values', () => {
  const { parseIdleListingPrice } = loadTypeScriptModule('contracts/idle-listing-price.ts');

  for (const input of [null, undefined, 1, {}, []]) {
    assert.deepEqual(parseIdleListingPrice(input), { ok: false, reason: 'not-string' });
  }
  for (const input of ['0', '0.00']) {
    assert.deepEqual(parseIdleListingPrice(input), { ok: false, reason: 'not-positive' });
  }
  assert.deepEqual(parseIdleListingPrice('100000.00'), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(parseIdleListingPrice('1.001'), { ok: false, reason: 'too-precise' });
  for (const input of ['', ' 面议 ', ' 1.00', '+1.00', '-0.01', '1,000.00', '.50']) {
    assert.deepEqual(parseIdleListingPrice(input), { ok: false, reason: 'invalid-format' });
  }
});

test('F03 idle listing price validator reuses the pure exact-fen parser without widening into storage or platform behavior', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'idle-listing-price.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/idle-listing-price';/);
  assert.match(source, /parseCnyFen/);
  assert.match(source, /does not specify that behavior/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F03 idle listing text trims edge whitespace and counts Unicode code points at title, description, and landmark limits', () => {
  const { validateIdleListingText } = loadTypeScriptModule('contracts/idle-listing-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /\| F03 \|[^\n]*标题1—30、说明1—1000[^\n]*地标0—50选填/);
  assert.deepEqual(validateIdleListingText('title', '  闲置😀  '), {
    ok: true,
    value: '闲置😀',
    characterCount: 3,
  });
  assert.deepEqual(validateIdleListingText('title', '😀'.repeat(30)), {
    ok: true,
    value: '😀'.repeat(30),
    characterCount: 30,
  });
  assert.deepEqual(validateIdleListingText('description', '😀'.repeat(1000)), {
    ok: true,
    value: '😀'.repeat(1000),
    characterCount: 1000,
  });
  assert.deepEqual(validateIdleListingText('landmark', undefined), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateIdleListingText('landmark', '  '), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateIdleListingText('landmark', '😀'.repeat(50)), {
    ok: true,
    value: '😀'.repeat(50),
    characterCount: 50,
  });
});

test('F03 idle listing text rejects blank required values, over-limit text, and non-string optional landmarks', () => {
  const { validateIdleListingText } = loadTypeScriptModule('contracts/idle-listing-text.ts');

  assert.deepEqual(validateIdleListingText('title', ' \t\n '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateIdleListingText('description', ''), { ok: false, reason: 'empty' });
  assert.deepEqual(validateIdleListingText('title', '😀'.repeat(31)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateIdleListingText('description', '😀'.repeat(1001)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateIdleListingText('landmark', '😀'.repeat(51)), { ok: false, reason: 'too-long' });
  for (const input of [null, 1, {}, []]) {
    assert.deepEqual(validateIdleListingText('landmark', input), { ok: false, reason: 'not-string' });
  }
  assert.deepEqual(validateIdleListingText('invalid', 'value'), { ok: false, reason: 'unknown-field' });
});

test('F03 idle listing text validator remains pure and has no platform or persistence behavior', () => {
  const sourcePath = path.join(sharedRoot, 'contracts', 'idle-listing-text.ts');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, 'utf8') : '';

  assert.match(contractsIndex, /export \* from '\.\/idle-listing-text';/);
  assert.match(source, /Array\.from\(value\)\.length/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('request envelope separates untrusted client data from trusted server context', () => {
  const commandSource = fs.readFileSync(path.join(sharedRoot, 'contracts', 'command.ts'), 'utf8');
  const resultSource = fs.readFileSync(path.join(sharedRoot, 'contracts', 'result.ts'), 'utf8');
  const combined = `${commandSource}\n${resultSource}`;

  for (const requiredToken of ['operationKey', 'objectId', 'expectedVersion', 'payload', 'actorId', 'receivedAtEpochMs']) {
    assert.ok(combined.includes(requiredToken), `missing contract element ${requiredToken}`);
  }
  for (const outcome of ['succeeded', 'rejected', 'failed', 'processing', 'unknown']) {
    assert.ok(resultSource.includes(`'${outcome}'`), `missing result outcome ${outcome}`);
  }

  const clientEnvelope = commandSource.match(/export interface CommandEnvelope[\s\S]*?\n}/)?.[0];
  assert.ok(clientEnvelope, 'CommandEnvelope declaration must exist');
  assert.doesNotMatch(clientEnvelope, /actorId|receivedAtEpochMs|serverTime|role|amountFen/);
  assert.doesNotMatch(combined, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\./);
});

test('trusted command context parser checks the adapter-provided shape without establishing trust', () => {
  const { parseTrustedCommandContext } = loadTypeScriptModule('contracts/command.ts');
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'command.ts'), 'utf8');
  const input = { actorId: 'actor-1', receivedAtEpochMs: 1_800_000_000_000, requestId: 'request-1' };

  assert.match(source, /does not authenticate an actor/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
  assert.deepEqual(parseTrustedCommandContext(input), { ok: true, value: input });
  assert.deepEqual(parseTrustedCommandContext({ actorId: 'actor-1', receivedAtEpochMs: 0, requestId: 'request-1' }), {
    ok: true,
    value: { actorId: 'actor-1', receivedAtEpochMs: 0, requestId: 'request-1' },
  });
  assert.deepEqual(parseTrustedCommandContext({ ...input, role: 'admin' }), {
    ok: false,
    reason: { code: 'unexpected-field', field: 'role' },
  });
});

test('trusted command context parser rejects malformed, incomplete, blank, and non-finite facts', () => {
  const { parseTrustedCommandContext } = loadTypeScriptModule('contracts/command.ts');
  const valid = { actorId: 'actor-1', receivedAtEpochMs: 1_800_000_000_000, requestId: 'request-1' };

  for (const input of [null, undefined, [], 'context', 1]) {
    assert.deepEqual(parseTrustedCommandContext(input), { ok: false, reason: { code: 'not-object' } });
  }
  assert.deepEqual(parseTrustedCommandContext(Object.create(valid)), {
    ok: false,
    reason: { code: 'missing-field', field: 'actorId' },
  });
  assert.deepEqual(parseTrustedCommandContext({ ...valid, actorId: '   ' }), {
    ok: false,
    reason: { code: 'empty-field', field: 'actorId' },
  });
  assert.deepEqual(parseTrustedCommandContext({ ...valid, requestId: '' }), {
    ok: false,
    reason: { code: 'empty-field', field: 'requestId' },
  });
  for (const receivedAtEpochMs of ['now', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(parseTrustedCommandContext({ ...valid, receivedAtEpochMs }), {
      ok: false,
      reason: { code: 'invalid-field-type', field: 'receivedAtEpochMs' },
    });
  }
});

test('command envelope parser narrows only the documented generic structure', () => {
  const { parseCommandEnvelope } = loadTypeScriptModule('contracts/command.ts');
  const payload = { nested: [1, true, null] };
  const input = {
    protocolVersion: 1,
    requestId: 'req-1',
    objectId: 'object-1',
    operation: 'module-owned-operation',
    operationKey: 'op-key-1',
    expectedVersion: 3,
    payload,
  };

  assert.deepEqual(parseCommandEnvelope(input), { ok: true, value: input });
  const withoutExpectedVersion = { ...input };
  delete withoutExpectedVersion.expectedVersion;
  assert.deepEqual(parseCommandEnvelope(withoutExpectedVersion), { ok: true, value: withoutExpectedVersion });
  assert.deepEqual(parseCommandEnvelope({ ...input, payload: null }), {
    ok: true,
    value: { ...input, payload: null },
  });
  assert.deepEqual(parseCommandEnvelope({ ...input, operation: 'future-module-operation' }).ok, true);
});

test('command envelope parser rejects non-object inputs and missing own required fields', () => {
  const { parseCommandEnvelope } = loadTypeScriptModule('contracts/command.ts');
  const valid = {
    protocolVersion: 1,
    requestId: 'req-1',
    objectId: 'object-1',
    operation: 'operation-1',
    operationKey: 'op-key-1',
    payload: {},
  };

  for (const input of [null, undefined, [], 'command', 1]) {
    assert.deepEqual(parseCommandEnvelope(input), { ok: false, reason: { code: 'not-object' } });
  }

  for (const field of ['protocolVersion', 'requestId', 'objectId', 'operation', 'operationKey', 'payload']) {
    const input = { ...valid };
    delete input[field];
    assert.deepEqual(parseCommandEnvelope(input), {
      ok: false,
      reason: { code: 'missing-field', field },
    });
  }

  const inherited = Object.assign(Object.create({ requestId: 'inherited' }), valid);
  delete inherited.requestId;
  assert.deepEqual(parseCommandEnvelope(inherited), {
    ok: false,
    reason: { code: 'missing-field', field: 'requestId' },
  });
});

test('command envelope parser rejects malformed types, unsupported version, empty identifiers, and untrusted extra fields', () => {
  const { parseCommandEnvelope } = loadTypeScriptModule('contracts/command.ts');
  const valid = {
    protocolVersion: 1,
    requestId: 'req-1',
    objectId: 'object-1',
    operation: 'operation-1',
    operationKey: 'op-key-1',
    payload: {},
  };

  assert.deepEqual(parseCommandEnvelope({ ...valid, protocolVersion: 2 }), {
    ok: false,
    reason: { code: 'unsupported-protocol-version' },
  });
  for (const field of ['requestId', 'objectId', 'operation', 'operationKey']) {
    assert.deepEqual(parseCommandEnvelope({ ...valid, [field]: '' }), {
      ok: false,
      reason: { code: 'empty-field', field },
    });
    assert.deepEqual(parseCommandEnvelope({ ...valid, [field]: '   ' }), {
      ok: false,
      reason: { code: 'empty-field', field },
    });
    assert.deepEqual(parseCommandEnvelope({ ...valid, [field]: 1 }), {
      ok: false,
      reason: { code: 'invalid-field-type', field },
    });
  }
  assert.deepEqual(parseCommandEnvelope({ ...valid, expectedVersion: '3' }), {
    ok: false,
    reason: { code: 'invalid-field-type', field: 'expectedVersion' },
  });
  assert.deepEqual(parseCommandEnvelope({ ...valid, payload: undefined }), {
    ok: false,
    reason: { code: 'invalid-field-type', field: 'payload' },
  });
  for (const expectedVersion of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.deepEqual(parseCommandEnvelope({ ...valid, expectedVersion }), {
      ok: false,
      reason: { code: 'invalid-field-type', field: 'expectedVersion' },
    });
  }
  for (const field of ['actorId', 'role', 'amountFen', 'receivedAtEpochMs', 'serverTime', 'paymentConfirmed']) {
    assert.deepEqual(parseCommandEnvelope({ ...valid, [field]: 'forged' }), {
      ok: false,
      reason: { code: 'unexpected-field', field },
    });
  }
});

test('idempotency reuse replays the original outcome only for a matching validated payload', () => {
  const { resolveIdempotencyReuse } = loadTypeScriptModule('contracts/idempotency.ts');
  const originalOutcomes = [
    { status: 'succeeded', requestId: 'original-success', value: { version: 2 } },
    { status: 'rejected', requestId: 'original-rejected', error: { category: 'business-rejected', code: 'RULE', requestId: 'original-rejected' } },
    { status: 'failed', requestId: 'original-failed', error: { category: 'dependency-failure', code: 'DEPENDENCY', requestId: 'original-failed' } },
    { status: 'processing', requestId: 'original-processing' },
    { status: 'unknown', requestId: 'original-unknown' },
  ];

  for (const originalResult of originalOutcomes) {
    assert.deepEqual(resolveIdempotencyReuse('same', originalResult), {
      outcome: 'replay',
      originalResult,
    });
  }

  assert.deepEqual(resolveIdempotencyReuse('different', originalOutcomes[0]), {
    outcome: 'reject',
    reason: 'payload-mismatch',
  });
});

test('idempotency document IDs use the confirmed versioned SHA-256 encoding and exact operation key', () => {
  const { createIdempotencyDocumentId } = loadTypeScriptModule('contracts/idempotency.ts');
  const input = {
    trustedScope: 'tenant/A|actor:17',
    operation: 'provider.profile.update',
    operationKey: '  client-42  ',
  };
  const sha256Utf8Hex = (serializedInput) => createHash('sha256').update(serializedInput, 'utf8').digest('hex');

  const result = createIdempotencyDocumentId(input, sha256Utf8Hex);
  assert.deepEqual(result, {
    ok: true,
    documentId: 'idem_v1_d53848e3c8063e4a92267c77f8e96c05d0bf6b39b0f4421bb083fcd755bf966b',
  });
  assert.deepEqual(createIdempotencyDocumentId(input, sha256Utf8Hex), result);

  const trimmedKeyResult = createIdempotencyDocumentId({ ...input, operationKey: 'client-42' }, sha256Utf8Hex);
  assert.equal(trimmedKeyResult.ok, true);
  assert.notEqual(trimmedKeyResult.documentId, result.documentId);

  const delimiterLeft = createIdempotencyDocumentId({
    trustedScope: 'a|b', operation: 'c', operationKey: 'd',
  }, sha256Utf8Hex);
  const delimiterRight = createIdempotencyDocumentId({
    trustedScope: 'a', operation: 'b|c', operationKey: 'd',
  }, sha256Utf8Hex);
  assert.equal(delimiterLeft.ok, true);
  assert.equal(delimiterRight.ok, true);
  assert.notEqual(delimiterLeft.documentId, delimiterRight.documentId);

  assert.deepEqual(createIdempotencyDocumentId({ ...input, operationKey: '   ' }, sha256Utf8Hex), {
    ok: false,
    reason: 'empty-operation-key',
  });
  assert.deepEqual(createIdempotencyDocumentId(input, () => 'not-a-sha256-digest'), {
    ok: false,
    reason: 'invalid-sha256-output',
  });
});

test('idempotency reuse is a shared pure contract and does not invent storage or transport APIs', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'idempotency.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const sharedIndex = fs.readFileSync(path.join(sharedRoot, 'index.ts'), 'utf8');

  assert.match(contractsIndex, /export \* from '\.\/idempotency';/);
  assert.match(sharedIndex, /export \* from '\.\/contracts';/);
  assert.match(source, /IdempotencyPayloadComparison/);
  assert.match(source, /CommandResult/);
  assert.match(source, /createIdempotencyDocumentId/);
  assert.match(source, /IDEMPOTENCY_DOCUMENT_ID_PREFIX/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\s*\.|\bwx\s*\.|fetch\s*\(|collection\s*\(|from ['"]node:crypto['"]/);
});

test('SP08 records deterministic document ID plus add as selected but unproven physical idempotency candidate', () => {
  const mappingPath = path.join(root, 'docs', 'sp08-idempotency-physical-mapping-20261106.json');
  const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'));
  const mappingMarkdown = fs.readFileSync(path.join(root, 'docs', 'sp08-idempotency-physical-mapping-20261106.md'), 'utf8');
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.equal(mapping.taskId, 'SP08');
  assert.equal(mapping.status, 'selected-candidate-runtime-unverified');
  assert.equal(mapping.decision.strategy, 'deterministic-document-id-plus-add');
  assert.equal(mapping.decision.createOperation, 'add');
  assert.match(mapping.decision.scope, /trusted server-derived actor\/ownership.*allowlisted operation.*operationKey/i);
  assert.match(mapping.decision.storedBinding, /normalized per-operation payload digest.*original command result/i);
  assert.match(mapping.decision.transactionBoundary, /idempotency claim.*business write.*same transaction/i);
  assert.ok(mapping.decision.prohibitedApproaches.includes('set-as-exclusive-claim'));
  assert.ok(mapping.decision.prohibitedApproaches.includes('application-check-then-write'));
  assert.equal(mapping.decision.idEncoding.prefix, 'idem_v1_');
  assert.equal(mapping.decision.idEncoding.algorithm, 'SHA-256');
  assert.equal(mapping.decision.idEncoding.operationKeySemantics, 'exact validated original string; surrounding whitespace is preserved; all-whitespace is rejected');
  assert.equal(mapping.decision.idEncoding.payloadIncluded, false);
  assert.ok(mapping.decision.idEncoding.localVerification.includes('Node adapter: SHA-256 of UTF-8 ASCII known vector'));
  assert.ok(mapping.decision.idEncoding.localVerification.includes('Node adapter: SHA-256 of UTF-8 Chinese plus emoji known vector'));
  assert.equal(
    mapping.decision.payloadEncodingUtility.status,
    'shared-pure-serializer-and-f09-command-digest-implemented; local-reuse-decision-helper-tested; server-transaction-unconnected',
  );
  assert.equal(mapping.decision.payloadEncodingUtility.path, 'packages/shared/src/contracts/canonical-json.ts');
  assert.equal(mapping.decision.payloadEncodingUtility.f09DraftDigestPath, 'packages/shared/src/contracts/private-address-book-draft-digest.ts');
  assert.deepEqual(mapping.decision.payloadEncodingUtility.f09DraftDigestContract.normalizedFields, [
    'community', 'contact', 'detailAddress', 'phone', 'remark',
  ]);
  assert.equal(mapping.decision.payloadEncodingUtility.f09CommandDigestPath, 'packages/shared/src/contracts/private-address-book-command-digest.ts');
  assert.deepEqual(mapping.decision.payloadEncodingUtility.f09CommandDigestContract.operations, ['create', 'update', 'delete']);
  assert.equal(mapping.decision.payloadEncodingUtility.f09CommandDigestContract.expectedVersion, 'Required and finite for update/delete; absent for create; the local decision helper compares it with a caller-supplied finite current-version projection for new commands after idempotency replay/mismatch resolution; no persisted read or transactional enforcement is connected');
  assert.equal(mapping.decision.payloadEncodingUtility.f09VersionPreconditionPath, 'packages/shared/src/contracts/private-address-book.ts#compareExpectedVersion');
  assert.equal(mapping.decision.payloadEncodingUtility.f09VersionPreconditionTest, 'tests/sp08-f09-version-precondition.test.cjs');
  assert.equal(mapping.decision.payloadEncodingUtility.f09VersionPreconditionStatus, 'local-pure-comparison-and-decision-order-tested; persisted-read-and-transactional-server-enforcement-unproven');
  assert.match(mapping.decision.payloadEncodingUtility.f09VersionPreconditionContract, /exact equality returns matches and inequality returns conflict/);
  assert.equal(mapping.decision.payloadEncodingUtility.f09ReuseDecisionPath, 'apps/cloud-functions/src/application/private-address-book-idempotency.ts');
  assert.equal(mapping.decision.payloadEncodingUtility.f09ReuseDecisionTest, 'tests/sp08-f09-idempotency-reuse.test.cjs');
  assert.equal(mapping.decision.payloadEncodingUtility.f09ReuseDecisionStatus, 'local-composition-with-update-delete-version-gate-tested; production-handler-and-transaction-unproven');
  assert.ok(mapping.decision.payloadEncodingUtility.f09ReuseDecisionContract.includes('same-key/same-digest replays the stored result after result-envelope parsing'));
  assert.ok(mapping.decision.payloadEncodingUtility.f09ReuseDecisionContract.includes('new update/delete compares the expected version with a caller-supplied current-version projection only after existing idempotency outcomes are resolved'));
  assert.ok(mapping.decision.payloadEncodingUtility.limits.includes('No production handler wiring, authenticated scope derivation, owner-scoped lookup, business-write transaction, or target-runtime proof'));
  assert.ok(mapping.decision.payloadEncodingUtility.reuseSurvey.decision.includes('strict rejection contract'));
  assert.ok(!mapping.unresolved.includes('deterministic-document-id-encoding-and-versioning'));
  assert.ok(mapping.unresolved.includes('other-operation-payload-normalization-and-equivalence'));
  assert.ok(mapping.unresolved.includes('f09-server-side-command-digest-comparison-and-transaction-integration'));
  assert.ok(mapping.unresolved.includes('collection-and-retention-policy'));
  assert.ok(mapping.runtimeProof.requiredCases.includes('simultaneous-add-same-deterministic-id-has-one-winner'));
  assert.ok(mapping.runtimeProof.requiredCases.includes('same-payload-replays-exact-original-result'));
  assert.ok(mapping.runtimeProof.requiredCases.includes('different-payload-same-key-is-rejected'));
  assert.ok(mapping.runtimeProof.requiredCases.includes('lost-response-recovers-through-same-key-query'));
  assert.equal(mapping.runtimeProof.status, 'not-proven');
  assert.equal(mapping.cloudMutationsPerformed, false);
  assert.match(mappingMarkdown, /DATABASE_DUPLICATE_WRITE/);
  assert.match(mappingMarkdown, /docs\.cloudbase\.net\/database\/transaction/);
  assert.match(mappingMarkdown, /idem_v1_/);
  assert.match(mappingMarkdown, /`operationKey` 使用已通过命令解析的原始字符串/);
  assert.match(mappingMarkdown, /完整的 F09 本地命令载荷摘要构件/);
  assert.match(mappingMarkdown, /canonical-json\.ts/);
  assert.match(mappingMarkdown, /private-address-book-draft-digest\.ts/);
  assert.match(mappingMarkdown, /private-address-book-idempotency\.ts/);
  assert.match(mappingMarkdown, /同键同摘要/);
  assert.match(mappingMarkdown, /不证明 CloudBase 产品函数/);
  assert.match(mappingMarkdown, /不是匿名化或保密机制/);

  const sdkAudit = mapping.cloudBaseSdkAudit;
  assert.equal(sdkAudit.sourceKind, 'exact-npm-tarball-inspection');
  assert.deepEqual(sdkAudit.packages.map(({ name, version, license }) => ({ name, version, license })), [
    { name: '@cloudbase/node-sdk', version: '3.18.7', license: 'MIT' },
    { name: '@cloudbase/database', version: '1.4.3', license: 'ISC' },
  ]);
  assert.equal(sdkAudit.packages[0].enginesNode, '>=12');
  assert.equal(sdkAudit.packages[0].dependencies['@cloudbase/database'], '1.4.3');
  assert.match(sdkAudit.packages[0].tarballSha256, /^[A-F0-9]{64}$/);
  assert.match(sdkAudit.packages[1].tarballSha256, /^[A-F0-9]{64}$/);
  assert.ok(sdkAudit.sourceObservations.includes('database 1.4.3 collection.add returns a truthy-code result instead of throwing'));
  assert.ok(sdkAudit.sourceObservations.includes('database 1.4.3 runTransaction awaits callback success before attempting commit'));
  assert.equal(sdkAudit.localAdapter.path, 'apps/cloud-functions/src/adapters/cloudbase-add-result.ts');
  assert.equal(sdkAudit.localAdapter.sdkDependencyAdded, true);
  assert.equal(sdkAudit.localAdapter.sdkDependencyVersion, '3.18.7');
  assert.equal(sdkAudit.localAdapter.sdkIntegrationTest.test, 'tests/sp08-node-idempotency-adapter.test.cjs');
  assert.equal(sdkAudit.localAdapter.sdkIntegrationTest.transport, 'in-process SDK requester stub');
  assert.deepEqual(sdkAudit.localAdapter.sdkIntegrationTest.cases, [
    'transaction add sends the requested _id and transactionId',
    'confirmed add receipt passes the adapter and the transaction commits',
    'truthy-code add result is rejected and the SDK wrapper requests rollback',
  ]);
  assert.equal(sdkAudit.localAdapter.sdkIntegrationTest.executedNodeVersion, '20.19.5');
  assert.equal(sdkAudit.localAdapter.sdkIntegrationTest.cloudCalls, false);
  assert.equal(sdkAudit.localAdapter.sdkIntegrationTest.targetCloudBaseRuntimeProven, false);
  const cloudFunctionsPackage = JSON.parse(fs.readFileSync(path.join(root, 'apps/cloud-functions/package.json'), 'utf8'));
  const rootLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(cloudFunctionsPackage.dependencies['@cloudbase/node-sdk'], '3.18.7');
  assert.equal(rootLock.packages['node_modules/@cloudbase/node-sdk'].version, '3.18.7');
  assert.equal(rootLock.packages['node_modules/@cloudbase/database'].version, '1.4.3');
  assert.equal(sdkAudit.limits.includes('No target CloudBase runtime or concurrent transaction proof'), true);
  assert.match(mappingMarkdown, /3\.18\.7/);
  assert.match(mappingMarkdown, /1\.4\.3/);
  assert.match(mappingMarkdown, /没有证明目标 CloudBase 运行时/);

  assert.ok(progress.scope.includes('deterministic-document-id-add-idempotency-persistence-candidate'));
  assert.ok(progress.scope.includes('f09-private-address-book-command-payload-digest-normalization'));
  assert.ok(progress.notProven.includes('other-operation-payload-normalization-and-equivalence'));
  assert.ok(progress.notProven.includes('f09-server-side-command-digest-comparison-and-transaction-integration'));
  assert.ok(!progress.notProven.includes('idempotency-payload-normalization-and-equivalence-per-operation'));
  assert.equal(progress.evidence.f09CommandPayloadDigestContractValidation.source, 'packages/shared/src/contracts/private-address-book-command-digest.ts');
  assert.deepEqual(progress.evidence.f09CommandPayloadDigestContractValidation.operations, ['create', 'update', 'delete']);
  assert.equal(progress.evidence.f09CommandPayloadDigestContractValidation.cloudMutationsPerformed, false);
  assert.equal(progress.evidence.f09VersionPreconditionComparisonValidation.source, 'packages/shared/src/contracts/private-address-book.ts#compareExpectedVersion');
  assert.equal(progress.evidence.f09VersionPreconditionComparisonValidation.focusedTestsPassed, 3);
  assert.equal(progress.evidence.f09VersionPreconditionComparisonValidation.serverConflictEnforcementProven, false);
  assert.equal(progress.evidence.f09VersionPreconditionComparisonValidation.cloudMutationsPerformed, false);
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.source, 'apps/cloud-functions/src/application/private-address-book-idempotency.ts');
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.test, 'tests/sp08-f09-idempotency-reuse.test.cjs');
  assert.deepEqual(progress.evidence.f09LocalIdempotencyDecisionValidation.cases, [
    'new-claim-candidate-omits-address-payload',
    'same-key-same-digest-replays-parsed-result-envelope',
    'same-key-different-digest-rejects',
    'malformed-command-or-stored-outcome-rejects',
    'trusted-scope-operation-and-key-separate-deterministic-id',
    'new-update-requires-matching-owner-scoped-address-version',
    'same-key-replay-precedes-current-version-comparison',
    'malformed-current-address-version-rejects',
  ]);
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.currentVersionSource, 'caller-supplied semantic projection expected from an owner-scoped lookup; not read or verified by this helper');
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.transactionalCompareAndWriteProven, false);
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.productionHandlerConnected, false);
  assert.equal(progress.evidence.f09LocalIdempotencyDecisionValidation.cloudMutationsPerformed, false);
  assert.ok(progress.notProven.includes('deterministic-id-add-concurrent-collision-transaction-and-recovery-runtime-proof'));
  assert.ok(progress.notProven.includes('atomic-idempotency-claim-with-business-write'));
  assert.ok(progress.notProven.includes('unknown-outcome-same-request-query-and-recovery'));
  assert.ok(progress.notProven.includes('physical-indexes-and-uniqueness'));
  assert.equal(progress.productAcceptancePassed, false);
  assert.equal(progress.cloudMutationsPerformed, false);
});

test('SP08 progress record keeps this local contract slice distinct from cloud/product acceptance', () => {
  const record = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.equal(record.taskId, 'SP08');
  assert.equal(record.status, 'in-progress');
  assert.equal(record.productAcceptancePassed, false);
  assert.equal(record.cloudMutationsPerformed, false);
  assert.ok(record.scope.includes('shared-idempotency-reuse-decision'));
  assert.ok(record.scope.includes('f09-private-address-book-command-payload-digest-normalization'));
  assert.ok(record.scope.includes('command-envelope-runtime-structure-validation'));
  assert.ok(record.scope.includes('trusted-command-context-runtime-shape-validation'));
  assert.ok(record.scope.includes('command-result-runtime-shape-validation'));
  assert.ok(record.scope.includes('f09-private-address-book-phone-shape-validation'));
  assert.ok(record.scope.includes('f09-private-address-book-text-shape-validation'));
  assert.ok(record.scope.includes('f09-private-address-book-entry-draft-payload-validation'));
  assert.ok(record.scope.includes('f09-private-address-book-default-pointer-and-delete-transition'));
  assert.ok(record.scope.includes('f09-selected-address-detached-task-snapshot-copy'));
  assert.deepEqual(record.evidence.f09TaskSnapshotCorrectionValidation.fields, [
    'contact',
    'phone',
    'community',
    'detailAddress',
  ]);
  assert.equal(record.evidence.f09TaskSnapshotCorrectionValidation.remarkIncluded, false);
  assert.equal(record.evidence.f09TaskSnapshotCorrectionValidation.cloudMutationsPerformed, false);
  assert.ok(record.scope.includes('f02-repair-other-public-text-projection'));
  assert.ok(record.scope.includes('f02-repair-other-text-length-validation'));
  assert.ok(record.scope.includes('f02-repair-other-public-image-count-validation'));
  assert.ok(record.scope.includes('f03-idle-listing-price-field-validation'));
  assert.ok(record.scope.includes('f03-idle-listing-text-length-validation'));
  assert.ok(record.scope.includes('f03-idle-listing-required-category-community-text-shape-validation'));
  assert.ok(record.scope.includes('f04-errand-attachment-count-validation'));
  assert.ok(record.scope.includes('f04-errand-positive-service-fee-validation'));
  assert.ok(record.scope.includes('f07-provider-profile-display-name-and-service-intro-text-validation'));
  assert.ok(record.scope.includes('f01-f07-provider-license-image-count-validation'));
  assert.ok(record.scope.includes('f01-account-profile-nickname-and-optional-wechat-id-text-validation'));
  assert.ok(record.scope.includes('f12-report-appeal-text-reason-and-image-count-validation'));
  assert.ok(record.sources.some((source) => source.path === 'docs/prd.md' && typeof source.reference === 'string' && source.reference.includes('F01: nickname required 1-20')));
  assert.ok(record.notProven.includes('command-result-business-outcome-evidence'));
  assert.ok(record.notProven.includes('remaining-module-specific-command-validation'));
  assert.ok(!record.notProven.includes('f02-repair-other-text-length-validation-and-character-count-rule'));
  assert.ok(!record.notProven.includes('f03-idle-listing-title-and-description-length-validation'));
  assert.ok(record.notProven.includes('atomic-idempotency-claim-with-business-write'));
  assert.ok(record.notProven.includes('other-operation-payload-normalization-and-equivalence'));
  assert.ok(record.notProven.includes('f09-server-side-command-digest-comparison-and-transaction-integration'));
  assert.equal(record.evidence.f09LocalIdempotencyDecisionValidation.productionHandlerConnected, false);
  assert.ok(!record.notProven.includes('idempotency-payload-normalization-and-equivalence-per-operation'));
  assert.ok(record.notProven.includes('business-transaction-concurrency'));
  assert.ok(record.notProven.includes('physical-indexes-and-uniqueness'));
  assert.ok(record.reuseDecision.f03IdleListingPrice.includes('parseCnyFen'));
  assert.ok(record.reuseDecision.f03IdleListingText.includes('Unicode 码点'));
  assert.ok(record.reuseDecision.f03IdleListingRequiredText.includes('String.trim()'));
  assert.ok(record.reuseDecision.f03IdleListingRequiredText.includes('没有给出允许类别目录'));
  assert.ok(record.reuseDecision.f02RepairOtherText.includes('Unicode 码点'));
  assert.ok(record.reuseDecision.f04ErrandAttachmentCount.includes('validateIntegerCountInRange'));
  assert.ok(record.reuseDecision.f04ErrandAttachmentCount.includes('不推断附件媒体类型、公开范围或上传/读取权限'));
  assert.ok(record.reuseDecision.f04ErrandServiceFee.includes('parseCnyFen'));
  assert.ok(record.reuseDecision.f07ProviderProfileText.includes('Unicode码点'));
  assert.ok(record.reuseDecision.f07ProviderProfileText.includes('仍归 SP14'));
  assert.ok(record.reuseDecision.f01AccountProfileText.includes('Array.from()'));
  assert.ok(record.reuseDecision.f01AccountProfileText.includes('Unicode 码点'));
  assert.ok(record.reuseDecision.f01AccountProfileText.includes('微信号格式'));
  assert.ok(record.reuseDecision.f12ReportAppealFields.includes('validateIntegerCountInRange'));
  assert.ok(record.reuseDecision.f12ReportAppealFields.includes('Unicode 码点'));
  assert.ok(record.reuseDecision.f12ReportAppealFields.includes('不新增运行依赖'));
  assert.equal(record.evidence.idleListingPriceValidation, 'packages/shared/src/contracts/idle-listing-price.ts#parseIdleListingPrice');
  assert.equal(record.evidence.idleListingTextValidation, 'packages/shared/src/contracts/idle-listing-text.ts#validateIdleListingText');
  assert.equal(record.evidence.idleListingRequiredTextValidation, 'packages/shared/src/contracts/idle-listing-text.ts#validateIdleListingRequiredText');
  assert.equal(record.evidence.repairOtherPublicTextValidation, 'packages/shared/src/contracts/repair-other-public-text.ts#validateRepairOtherPublicText');
  assert.equal(record.evidence.errandAttachmentCountValidation, 'packages/shared/src/contracts/errand-attachment-count.ts#validateErrandAttachmentCount');
  assert.equal(record.evidence.errandServiceFeeValidation, 'packages/shared/src/contracts/errand-service-fee.ts#parseErrandServiceFee');
  assert.equal(record.evidence.integerCountRangeHelper, 'packages/shared/src/contracts/integer-count-range.ts#validateIntegerCountInRange');
  assert.equal(record.evidence.providerProfileTextValidation, 'packages/shared/src/contracts/provider-profile-text.ts#validateProviderProfileText');
  assert.equal(record.evidence.providerLicenseImageCountValidation, 'packages/shared/src/contracts/provider-license-image-count.ts#validateProviderLicenseImageCount');
  assert.equal(record.evidence.accountProfileTextValidation, 'packages/shared/src/contracts/account-profile-text.ts#validateAccountProfileText');
  assert.ok(record.evidence.limitations.includes('F01/F07营业执照图片计数校验仅为字段数量边界'));
  assert.equal(record.evidence.f09CommandPayloadDigestContractValidation.source, 'packages/shared/src/contracts/private-address-book-command-digest.ts');
  assert.deepEqual(record.evidence.f09CommandPayloadDigestContractValidation.operations, ['create', 'update', 'delete']);
  assert.equal(record.evidence.f09CommandPayloadDigestContractValidation.cloudMutationsPerformed, false);
  assert.equal(record.evidence.f09VersionPreconditionComparisonValidation.source, 'packages/shared/src/contracts/private-address-book.ts#compareExpectedVersion');
  assert.equal(record.evidence.f09VersionPreconditionComparisonValidation.serverConflictEnforcementProven, false);
  assert.ok(record.evidence.f01AccountProfileTextLimitation.includes('SP09'));
  assert.ok(record.evidence.f07Limitation.includes('SP09'));
  assert.ok(record.evidence.f07Limitation.includes('SP14'));
  assert.equal(record.evidence.reportReasonValidation, 'packages/shared/src/contracts/report-appeal-fields.ts#validateReportReason');
  assert.equal(record.evidence.reportSupplementalTextValidation, 'packages/shared/src/contracts/report-appeal-fields.ts#validateReportSupplementalText');
  assert.equal(record.evidence.reportImageCountValidation, 'packages/shared/src/contracts/report-appeal-fields.ts#validateReportImageCount');
  assert.equal(record.evidence.appealStatementValidation, 'packages/shared/src/contracts/report-appeal-fields.ts#validateAppealStatement');
  assert.equal(record.evidence.operationsActionReasonValidation, 'packages/shared/src/contracts/report-appeal-fields.ts#validateOperationsActionReason');
  assert.ok(record.notProven.includes('f12-case-access-and-moderation-workflow'));
  assert.ok(record.evidence.f12Limitation.includes('SP12'));
});

test('SP08 database capability map distinguishes documented platform limits from synthetic probe evidence', () => {
  const map = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-database-capability-map-20261105.json'), 'utf8'));

  assert.equal(map.taskId, 'SP08');
  assert.equal(map.productAcceptancePassed, false);
  assert.equal(map.cloudMutationsPerformed, false);
  assert.equal(map.selectedDatabase.mode, 'document');
  assert.equal(map.transaction.documented.serverSideOnly, true);
  assert.equal(map.transaction.documented.maxDurationSeconds, 10);
  assert.equal(map.transaction.documented.queryMethods.includes('where'), false);
  assert.equal(map.indexes.documented.uniqueIndex.supported, true);
  assert.equal(map.indexes.documented.uniqueIndex.missingFieldTreatedAsNull, true);
  assert.equal(map.transaction.syntheticProbe.commit.allDocumentsVisible, true);
  assert.equal(map.transaction.syntheticProbe.rollback.noPartialWrites, true);
  assert.equal(map.transaction.syntheticProbe.concurrentIncrement.finalValue, 2);
  assert.equal(map.transaction.syntheticProbe.concurrentIncrement.businessScenariosRepresented, false);
  assert.ok(map.stillUnproven.includes('product-data-access-paths-and-physical-indexes'));
  assert.ok(map.stillUnproven.includes('business-invariant-concurrency'));
  assert.ok(map.sources.some((source) => source.url === 'https://docs.cloudbase.net/database/transaction'));
  assert.ok(map.sources.some((source) => source.url === 'https://docs.cloudbase.net/database/data-index'));
});

test('SP08 logical ownership map covers PRD field groups without pretending to define physical schemas', () => {
  const map = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const backend = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'backend-architecture-contract-20261103.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));
  const ownershipMarkdown = fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.md'), 'utf8');
  const confirmedScope = fs.readFileSync(path.join(root, 'docs', 'v1-scope-confirmed-20261026.md'), 'utf8');
  const qualityContract = fs.readFileSync(path.join(root, 'docs', 'v1-quality-acceptance-20261027.md'), 'utf8');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.equal(map.taskId, 'SP08');
  assert.equal(map.status, 'logical-draft');
  assert.equal(map.physicalSchemaDefined, false);
  assert.equal(map.cloudMutationsPerformed, false);
  assert.deepEqual(map.fieldGroups.map((group) => group.prdFieldId), Array.from({ length: 22 }, (_, index) => `F${String(index + 1).padStart(2, '0')}`));
  assert.ok(map.fieldGroups.every((group) => (
    group.ownerModule
    && Array.isArray(group.publicView)
    && Array.isArray(group.conditionalView)
    && Array.isArray(group.privateView)
    && group.snapshotRule
  )));
  assert.ok(map.snapshots.some((snapshot) => snapshot.id === 'public-request-projection' && snapshot.versioned === true));
  assert.ok(map.snapshots.some((snapshot) => snapshot.id === 'selected-address' && snapshot.editAfterSelectionChangesPriorSnapshot === false));
  assert.ok(map.snapshots.some((snapshot) => snapshot.id === 'rating-publication' && snapshot.onlyApprovedVersionIsPublic === true));
  assert.ok(map.unresolved.some((item) => item.id === 'errand-attachment-visibility'));
  const f04 = map.fieldGroups.find((group) => group.prdFieldId === 'F04');
  const f11 = map.fieldGroups.find((group) => group.prdFieldId === 'F11');
  assert.ok(f04.conditionalView.some((view) => view.includes('附件发布前仅发布者可见；正式选定后仅发布者和已选服务者可见，未选申请候选不可见')));
  assert.match(f04.snapshotRule, /附件发布前仅发布者可见，正式选定后仅发布者和已选服务者可见，未选申请候选不可见/);
  const publicRequestProjection = map.snapshots.find((snapshot) => snapshot.id === 'public-request-projection');
  assert.match(publicRequestProjection.rule, /F04附件发布前仅发布者可见；正式选定后仅发布者和已选服务者可见，未选候选不可见/);
  assert.doesNotMatch(publicRequestProjection.rule, /F04附件.*未定/);
  assert.match(map.unresolved.find((item) => item.id === 'errand-attachment-visibility').impact, /角色与访问生命周期规则已确认.*shared 纯授权判定已实现.*服务端身份解析.*授权\/撤权及上传\/读取路径仍未实现或验证.*待E03/);
  assert.ok(f11.conditionalView.some((view) => view.includes('仅相关申请/履约角色可见')));
  assert.ok(f11.publicView.some((view) => view.includes('不暴露具体时段/忙碌信息')));
  assert.match(f11.snapshotRule, /仅相关申请\/履约角色可见/);
  assert.match(map.unresolved.find((item) => item.id === 'provider-schedule-view').impact, /逻辑读者范围已确认.*页面\/阶段\/字段.*SP14/);
  const f08 = map.fieldGroups.find((group) => group.prdFieldId === 'F08');
  assert.equal(f08.releaseScope, 'first-edition');
  assert.match(f08.source, /v1-scope-confirmed-20261026/);
  assert.doesNotMatch(f08.snapshotRule, /第二版延后|PRD 延后业务边界/);
  assert.match(confirmedScope, /V11—V13广告放到首版/);
  assert.match(ownershipMarkdown, /F08.*广告.*首版范围/);
  const f20 = map.fieldGroups.find((group) => group.prdFieldId === 'F20');
  assert.match(f20.snapshotRule, /实际支出凭据仅当前必要双方可见/);
  assert.match(f20.snapshotRule, /不自动给运营旧凭据权限/);
  assert.doesNotMatch(f20.snapshotRule, /必要运营可读/);
  assert.match(prd, /每实际支出项目凭据.*仅当前必要双方可看.*不自动给运营旧凭据权限/);
  const feeAndEvidence = map.snapshots.find((snapshot) => snapshot.id === 'fee-and-evidence');
  assert.match(feeAndEvidence.rule, /F20.*不自动给运营旧凭据权限/);
  assert.match(feeAndEvidence.rule, /F21.*必要处置范围/);
  assert.doesNotMatch(feeAndEvidence.rule, /F20.*必要运营可读/);
  const activityCoupon = map.nonFieldObjects.find((object) => object.id === 'activity-coupon');
  assert.equal(activityCoupon.ownerModule, '活动券');
  assert.equal(activityCoupon.ownerTask, 'SP25');
  assert.equal(activityCoupon.physicalMappingStatus, 'not-mapped');
  assert.ok(activityCoupon.sourceReferences.some((source) => source.includes('backend-architecture-contract-20261103.md')));
  assert.ok(activityCoupon.sourceReferences.some((source) => source.includes('v1-scope-confirmed-20261026.md')));
  assert.match(activityCoupon.logicalRules, /每个微信账号每个活动最多?限领1张/);
  assert.match(activityCoupon.logicalRules, /(?:该|所属)商家核销1次/);
  assert.match(activityCoupon.logicalRules, /已领取.*固定有效期/);
  assert.match(activityCoupon.unresolvedInputs.join(' '), /物理.*读写集.*并发/);
  assert.match(ownershipMarkdown, /非 F01–F22 字段对象的逻辑来源/);
  assert.match(ownershipMarkdown, /活动券不新增 PRD 字段组/);
  assert.match(qualityContract, /QC08 最后一张券与限领/);
  assert.match(qualityContract, /QC09 核销归属换码与过期/);
  assert.match(qualityContract, /QC10 一次核销与未知重放/);
  assert.ok(map.decisions.some((decision) => (
    decision.id === 'f04-authorized-participant-attachments'
    && decision.status === 'confirmed'
    && decision.selectedOption === 'publisher-selected-provider-lifecycle'
    && decision.decision.includes('未选申请候选不可见')
    && decision.decision.includes('任务结束且无未结争议后')
    && decision.deferredImplementation.includes('具体保留/删除期限')
  )));
  assert.ok(map.decisions.some((decision) => (
    decision.id === 'f11-schedule-related-roles-only'
    && decision.status === 'confirmed'
    && decision.selectedOption === 'related-application-fulfillment-roles-only'
  )));
  const f22 = map.fieldGroups.find((group) => group.prdFieldId === 'F22');
  const bm11 = backend.modules.find((module) => module.id === 'BM11');
  const bm17 = backend.modules.find((module) => module.id === 'BM17');
  assert.equal(f22.ownerModule, 'BM17');
  assert.equal(f22.ownerTask, 'SP24');
  assert.deepEqual(f22.ownerSlices.map((slice) => slice.ownerModule), ['BM11', 'BM17']);
  assert.ok(map.decisions.some((decision) => (
    decision.id === 'merchant-post-rule-owner'
    && decision.status === 'confirmed'
    && decision.ownerModule === 'BM17'
    && decision.ownerTask === 'SP24'
  )));
  assert.equal(map.unresolved.some((item) => item.id === 'merchant-post-rule-owner'), false);
  assert.match(bm17.owns, /主帖草稿.*审核版本.*公开版本替换.*风险下架/);
  assert.match(bm17.publicInterface, /BM11/);
  assert.doesNotMatch(`${bm11.owns} ${bm11.publicInterface}`, /主帖|内容审核版本|风险下架/);
  assert.equal(backend.version, '1.1');
  assert.equal(backend.validation.contractChecks.modules, 16);
  assert.equal(backend.validation.amendmentChecks.modules, 17);
  assert.equal(backend.validation.amendmentChecks.acceptanceItems, 16);
  assert.equal(backend.validation.amendmentChecks.productAcceptanceExecuted, false);
  assert.equal(progress.status, 'in-progress');
  assert.equal(progress.productAcceptancePassed, false);
  assert.equal(progress.cloudMutationsPerformed, false);
  assert.equal(progress.evidence.merchantPostRuleOwnershipDecision.ownerModule, 'BM17');
  assert.ok(map.unresolved.some((item) => item.id === 'retention-and-erasure-periods'));
  assert.ok(map.sources.some((source) => source.path === 'docs/prd.md' && source.reference.includes('F01-F22')));
  assert.ok(map.sources.some((source) => source.path === 'docs/backend-architecture-contract-20261103.md' && source.reference.includes('Section 3')));
});

test('F12 report reasons match the PRD options without inventing wire codes', () => {
  const { REPORT_REASON_OPTIONS, validateReportReason } = loadTypeScriptModule('contracts/report-appeal-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F12[^\r\n]*举报原因必选：疑似诈骗、虚假信息、违规内容、骚扰\/隐私泄露、服务\/费用争议、其他/);
  assert.deepEqual(REPORT_REASON_OPTIONS, ['疑似诈骗', '虚假信息', '违规内容', '骚扰/隐私泄露', '服务/费用争议', '其他']);
  for (const reason of REPORT_REASON_OPTIONS) {
    assert.deepEqual(validateReportReason(reason), { ok: true, value: reason });
  }
  assert.deepEqual(validateReportReason('spam'), { ok: false, reason: 'unknown-reason' });
  assert.deepEqual(validateReportReason(undefined), { ok: false, reason: 'not-string' });
});

test('F12 optional report details are empty for non-other reasons and required for other', () => {
  const { validateReportSupplementalText } = loadTypeScriptModule('contracts/report-appeal-fields.ts');

  assert.deepEqual(validateReportSupplementalText(undefined, '疑似诈骗'), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateReportSupplementalText('  ', '虚假信息'), {
    ok: true,
    value: '',
    characterCount: 0,
  });
  assert.deepEqual(validateReportSupplementalText('  补充说明  ', '虚假信息'), {
    ok: true,
    value: '补充说明',
    characterCount: 4,
  });
  assert.deepEqual(validateReportSupplementalText(undefined, '其他'), { ok: false, reason: 'empty' });
  assert.deepEqual(validateReportSupplementalText('  ', '其他'), { ok: false, reason: 'empty' });
  assert.deepEqual(validateReportSupplementalText('说明', 'unsupported'), {
    ok: false,
    reason: 'invalid-report-reason',
  });
  assert.deepEqual(validateReportSupplementalText(null, '疑似诈骗'), { ok: false, reason: 'not-string' });
});

test('F12 text limits trim edges and count Unicode code points for reports, appeals, and operator reasons', () => {
  const {
    validateReportSupplementalText,
    validateAppealStatement,
    validateOperationsActionReason,
  } = loadTypeScriptModule('contracts/report-appeal-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');

  assert.match(prd, /F12[^\r\n]*补充0—1000、图片0—9选填[^\r\n]*申诉说明1—1000必填[^\r\n]*运营动作理由1—1000必填/);
  for (const validate of [validateAppealStatement, validateOperationsActionReason]) {
    assert.deepEqual(validate('  😀  '), { ok: true, value: '😀', characterCount: 1 });
    assert.deepEqual(validate('😀'.repeat(1000)), {
      ok: true,
      value: '😀'.repeat(1000),
      characterCount: 1000,
    });
    assert.deepEqual(validate('😀'.repeat(1001)), { ok: false, reason: 'too-long' });
    assert.deepEqual(validate('  '), { ok: false, reason: 'empty' });
    assert.deepEqual(validate(undefined), { ok: false, reason: 'not-string' });
  }
  const combinedText = 'e\u0301' + '😀'.repeat(998);
  assert.deepEqual(validateReportSupplementalText(combinedText, '其他'), {
    ok: true,
    value: combinedText,
    characterCount: 1000,
  });
  assert.deepEqual(validateReportSupplementalText('😀'.repeat(1001), '虚假信息'), {
    ok: false,
    reason: 'too-long',
  });
});

test('F12 report image count reuses the shared inclusive integer range 0 through 9', () => {
  const { validateReportImageCount } = loadTypeScriptModule('contracts/report-appeal-fields.ts');

  for (const count of [0, 1, 9]) {
    assert.deepEqual(validateReportImageCount(count), { ok: true, value: count });
  }
  for (const count of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
    assert.deepEqual(validateReportImageCount(count), { ok: false, reason: 'not-integer' });
  }
  for (const count of [-1, 10]) {
    assert.deepEqual(validateReportImageCount(count), { ok: false, reason: 'out-of-range' });
  }
});

test('F12 shared validators export only local field checks, without defining case access or transitions', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'report-appeal-fields.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/report-appeal-fields';/);
  assert.equal(typeof shared.validateReportReason, 'function');
  assert.equal(typeof shared.validateReportSupplementalText, 'function');
  assert.equal(typeof shared.validateReportImageCount, 'function');
  assert.equal(typeof shared.validateAppealStatement, 'function');
  assert.equal(typeof shared.validateOperationsActionReason, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(/);
});

test('F14 rating score validation applies the same inclusive integer range to each dimension', () => {
  const { validateRatingScore } = loadTypeScriptModule('contracts/rating-score-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));

  assert.match(prd, /F14[^\r\n]*态度\/效率\/沟通各1—5整数/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F14').ownerTask, 'SP21');
  for (const field of ['attitude', 'efficiency', 'communication']) {
    assert.deepEqual(validateRatingScore(field, 1), { ok: true, value: 1 });
    assert.deepEqual(validateRatingScore(field, 5), { ok: true, value: 5 });
    for (const value of [0, 6]) {
      assert.deepEqual(validateRatingScore(field, value), { ok: false, reason: 'out-of-range' });
    }
    for (const value of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
      assert.deepEqual(validateRatingScore(field, value), { ok: false, reason: 'not-integer' });
    }
  }
  assert.deepEqual(validateRatingScore('overall', 5), { ok: false, reason: 'unknown-field' });
});

test('F14 shared rating validator is a field-only check without defaults, transport, or platform access', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'rating-score-fields.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/rating-score-fields';/);
  assert.equal(typeof shared.validateRatingScore, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(|\bdefault\b/);
});

test('F15 rating image count accepts the inclusive integer range from zero through three', () => {
  const { validateRatingImageCount } = loadTypeScriptModule('contracts/rating-image-count.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F15[^\r\n]*图片选填0—3张JPEG\/PNG单张最多5MB/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F15').ownerTask, 'SP21');
  assert.ok(progress.scope.includes('f15-rating-image-count-validation'));
  assert.ok(progress.reuseDecision.f15RatingImageCount.includes('validateIntegerCountInRange'));
  assert.equal(progress.evidence.ratingImageCountValidation, 'packages/shared/src/contracts/rating-image-count.ts#validateRatingImageCount');
  assert.ok(progress.evidence.f15Limitation.includes('SP21'));
  for (const count of [0, 1, 3]) {
    assert.deepEqual(validateRatingImageCount(count), { ok: true, value: count });
  }
  for (const count of [-1, 4]) {
    assert.deepEqual(validateRatingImageCount(count), { ok: false, reason: 'out-of-range' });
  }
  for (const count of [null, undefined, '1', {}, [], NaN, Infinity, 1.5]) {
    assert.deepEqual(validateRatingImageCount(count), { ok: false, reason: 'not-integer' });
  }
});

test('F15 shared image count validator does not infer media validation or platform behavior', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'rating-image-count.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/rating-image-count';/);
  assert.equal(typeof shared.validateRatingImageCount, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(|uploadFile|downloadFile|JPEG|PNG|MB/);
});

test('F15 optional rating text accepts omission and blank as no text, and validates 1-300 Unicode code points when present', () => {
  const { validateRatingText } = loadTypeScriptModule('contracts/rating-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F15[^\r\n]*文字选填，填时1—300字符/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F15').ownerTask, 'SP21');
  assert.ok(progress.scope.includes('f15-rating-text-validation'));
  assert.ok(progress.reuseDecision.f15RatingText.includes('Array.from'));
  assert.equal(progress.evidence.ratingTextValidation, 'packages/shared/src/contracts/rating-text.ts#validateRatingText');
  assert.ok(progress.evidence.f15TextLimitation.includes('SP21'));

  assert.deepEqual(validateRatingText(undefined), { ok: true, value: '', characterCount: 0 });
  assert.deepEqual(validateRatingText('   \n '), { ok: true, value: '', characterCount: 0 });
  assert.deepEqual(validateRatingText('  好  '), { ok: true, value: '好', characterCount: 1 });
  assert.deepEqual(validateRatingText('🛠'.repeat(300)), {
    ok: true,
    value: '🛠'.repeat(300),
    characterCount: 300,
  });
  assert.deepEqual(validateRatingText('🛠'.repeat(301)), { ok: false, reason: 'too-long' });
  for (const value of [null, 1, {}, []]) {
    assert.deepEqual(validateRatingText(value), { ok: false, reason: 'not-string' });
  }
});

test('F15 shared rating text validator is a field-only check without moderation, transport, or platform access', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'rating-text.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/rating-text';/);
  assert.equal(typeof shared.validateRatingText, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(|uploadFile|downloadFile|moderation|review/);
});

test('F16 required rating response text trims and validates 1-300 Unicode code points', () => {
  const { validateRatingResponseText } = loadTypeScriptModule('contracts/rating-response-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F16 \| 一次回应 \| 关联原有效评分方向与被评对象；文字必填1—300字符，不配图/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F16').ownerTask, 'SP21');
  assert.ok(progress.scope.includes('f16-rating-response-text-validation'));
  assert.ok(progress.reuseDecision.f16RatingResponseText.includes('Unicode 码点'));
  assert.equal(progress.evidence.ratingResponseTextValidation, 'packages/shared/src/contracts/rating-response-text.ts#validateRatingResponseText');
  assert.ok(progress.evidence.f16RatingResponseTextLimitation.includes('SP21'));

  assert.deepEqual(validateRatingResponseText(undefined), { ok: false, reason: 'required' });
  assert.deepEqual(validateRatingResponseText('  \n '), { ok: false, reason: 'required' });
  assert.deepEqual(validateRatingResponseText('  好  '), { ok: true, value: '好', characterCount: 1 });
  assert.deepEqual(validateRatingResponseText('🛠'.repeat(300)), {
    ok: true,
    value: '🛠'.repeat(300),
    characterCount: 300,
  });
  assert.deepEqual(validateRatingResponseText('🛠'.repeat(301)), { ok: false, reason: 'too-long' });
  for (const value of [null, 1, {}, []]) {
    assert.deepEqual(validateRatingResponseText(value), { ok: false, reason: 'not-string' });
  }
});

test('F16 shared rating response text validator stays field-only', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'rating-response-text.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/rating-response-text';/);
  assert.equal(typeof shared.validateRatingResponseText, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(|uploadFile|downloadFile|moderation|review|publish/);
});

test('F17 AI organization text trims and validates each required field by Unicode code points', () => {
  const { validateAiOrganizationText } = loadTypeScriptModule('contracts/ai-organization-text.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F17 \| 文字AI整理 \| 四类业务，本次文字1—1000；候选标题1—30、说明1—1000/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F17').ownerTask, 'SP31-SP32');
  assert.ok(progress.scope.includes('f17-ai-organization-text-validation'));
  assert.ok(progress.reuseDecision.f17AiOrganizationText.includes('Unicode 码点'));
  assert.equal(progress.evidence.aiOrganizationTextValidation, 'packages/shared/src/contracts/ai-organization-text.ts#validateAiOrganizationText');
  assert.ok(progress.evidence.f17AiOrganizationTextLimitation.includes('SP31–SP32'));

  assert.deepEqual(validateAiOrganizationText('inputText', '  🛠  '), {
    ok: true,
    value: '🛠',
    characterCount: 1,
  });
  assert.deepEqual(validateAiOrganizationText('inputText', 'x'.repeat(1_000)), {
    ok: true,
    value: 'x'.repeat(1_000),
    characterCount: 1_000,
  });
  assert.deepEqual(validateAiOrganizationText('inputText', 'x'.repeat(1_001)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateAiOrganizationText('candidateTitle', '🛠'.repeat(30)), {
    ok: true,
    value: '🛠'.repeat(30),
    characterCount: 30,
  });
  assert.deepEqual(validateAiOrganizationText('candidateTitle', 'x'.repeat(31)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateAiOrganizationText('candidateDescription', '🛠'.repeat(1_000)), {
    ok: true,
    value: '🛠'.repeat(1_000),
    characterCount: 1_000,
  });
  assert.deepEqual(validateAiOrganizationText('candidateDescription', 'x'.repeat(1_001)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateAiOrganizationText('inputText', ' \t\n '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateAiOrganizationText('candidateTitle', 'e\u0301'), {
    ok: true,
    value: 'e\u0301',
    characterCount: 2,
  });
  for (const value of [undefined, null, 1, {}, []]) {
    assert.deepEqual(validateAiOrganizationText('inputText', value), { ok: false, reason: 'not-string' });
  }
  assert.deepEqual(validateAiOrganizationText('candidate', 'x'), { ok: false, reason: 'unknown-field' });
});

test('F17 AI organization text validator remains a pure field contract, without model or lifecycle behavior', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'ai-organization-text.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/ai-organization-text';/);
  assert.equal(typeof shared.validateAiOrganizationText, 'function');
  assert.doesNotMatch(source, /\bimport\b|\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|fetch\s*\(|collection\s*\(|uploadFile|downloadFile|cloud\.callFunction/);
});

test('F18 dashboard date-range contract uses canonical Shanghai calendar dates and previous-day cutoff', () => {
  const { validateDashboardDateRange } = loadTypeScriptModule('contracts/dashboard-date-range.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /原统计日期为Asia\/Shanghai完整自然日，结束不晚于前一日，默认最近7个完整自然日/);
  assert.match(prd, /DT02 \| 日期反序\/今天结束日期\/跨午夜、任务延迟、部分汇总失败/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F18').ownerTask, 'SP33');
  assert.ok(progress.scope.includes('f18-dashboard-date-range-field-validation'));
  assert.equal(progress.evidence.dashboardDateRangeValidation, 'packages/shared/src/contracts/dashboard-date-range.ts#validateDashboardDateRange');
  assert.ok(progress.evidence.f18DashboardDateRangeLimitation.includes('SP33'));
  assert.equal(progress.evidence.f18Validation.focusedPassed, 2);
  assert.equal(progress.evidence.f18Validation.planRegressionPassed, 46);
  assert.equal(progress.evidence.f18Validation.fullRegressionPassed, 1732);
  assert.equal(progress.evidence.f18Validation.ownDeclarationCheck, 'no-declarations-found-compiler-not-executed');

  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-11-01', endDate: '2026-11-05' }, '2026-11-06'), {
    ok: true,
    startDate: '2026-11-01',
    endDate: '2026-11-05',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-11-05', endDate: '2026-11-05' }, '2026-11-06'), {
    ok: true,
    startDate: '2026-11-05',
    endDate: '2026-11-05',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2000-01-01', endDate: '2020-12-31' }, '2026-11-06'), {
    ok: true,
    startDate: '2000-01-01',
    endDate: '2020-12-31',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-11-01', endDate: '2026-11-06' }, '2026-11-06'), {
    ok: false,
    reason: 'end-date-not-before-today',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-11-04', endDate: '2026-11-03' }, '2026-11-06'), {
    ok: false,
    reason: 'start-after-end',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2024-02-29', endDate: '2024-02-29' }, '2024-03-01'), {
    ok: true,
    startDate: '2024-02-29',
    endDate: '2024-02-29',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-02-29', endDate: '2026-02-29' }, '2026-03-02'), {
    ok: false,
    reason: 'invalid-date',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-1-01', endDate: '2026-01-02' }, '2026-01-03'), {
    ok: false,
    reason: 'invalid-date',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-01-01', endDate: '2026-01-02' }, '2026-02-30'), {
    ok: false,
    reason: 'invalid-today',
  });
  assert.deepEqual(validateDashboardDateRange({ startDate: '2026-01-01', endDate: '2026-01-02', ownerId: 'forged' }, '2026-01-03'), {
    ok: false,
    reason: 'unexpected-field',
  });
  for (const value of [undefined, null, 1, [], '2026-01-01']) {
    assert.deepEqual(validateDashboardDateRange(value, '2026-01-03'), { ok: false, reason: 'not-object' });
  }
  assert.deepEqual(validateDashboardDateRange({ startDate: 20260101, endDate: '2026-01-02' }, '2026-01-03'), {
    ok: false,
    reason: 'invalid-date',
  });
});

test('F18 dashboard date-range validator stays pure and does not choose report defaults or perform queries', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'dashboard-date-range.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/dashboard-date-range';/);
  assert.equal(typeof shared.validateDashboardDateRange, 'function');
  assert.deepEqual(source.match(/^import .*;$/gm), ["import { isValidCalendarDate } from './civil-calendar-date';"]);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|Date\.now|Intl\.|fetch\s*\(|collection\s*\(|cloud\.callFunction|aggregate\s*\(/);
});

test('shared calendar validation rejects impossible birth-date shapes without choosing an age cutoff', () => {
  const { isValidCalendarDate } = loadTypeScriptModule('contracts/civil-calendar-date.ts');
  assert.equal(isValidCalendarDate('2000-02-29'), true);
  assert.equal(isValidCalendarDate('2024-02-29'), true);
  for (const value of ['1900-02-29', '2100-02-29', '2024-04-31', '0000-01-01', '2024-2-29',
    '2024-02-29T00:00', '2024-02-29Z', undefined, null]) {
    assert.equal(isValidCalendarDate(value), false);
  }
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'civil-calendar-date.ts'), 'utf8');
  assert.doesNotMatch(source, /\bimport\b|\bwindow\b|\bdocument\b|\bwx\b|Date\.|Intl\./);
});

test('F19 service start and expiry fields validate Beijing civil date-times only', () => {
  const { validateBeijingServiceTimeRange } = loadTypeScriptModule('contracts/beijing-service-time-range.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F19 \| 服务时间与到期\/延期[\s\S]*维修\/跑腿\/其它开始日期时间＋服务到期/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F19').ownerTask, 'SP18-SP20');
  assert.ok(progress.scope.includes('f19-beijing-service-time-range-field-validation'));
  assert.equal(progress.evidence.beijingServiceTimeRangeValidation, 'packages/shared/src/contracts/beijing-service-time-range.ts#validateBeijingServiceTimeRange');
  assert.equal(progress.evidence.f19ServiceTimeRangeLimitation.selectedFormatOption, 1);
  assert.equal(progress.evidence.f19ServiceTimeRangeLimitation.ownerTask, 'SP18-SP20');
  assert.equal(progress.evidence.f19ServiceTimeRangeLimitation.productAcceptancePassed, false);
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2024-02-29T23:59',
    endDateTime: '2024-03-01T00:00',
  }), {
    ok: true,
    startDateTime: '2024-02-29T23:59',
    endDateTime: '2024-03-01T00:00',
  });
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2026-11-06T09:00',
    endDateTime: '2026-11-06T10:30',
  }), {
    ok: true,
    startDateTime: '2026-11-06T09:00',
    endDateTime: '2026-11-06T10:30',
  });
  for (const startDateTime of [
    '0000-01-01T00:00',
    '2023-02-29T12:00',
    '2026-04-31T12:00',
    '2026-13-01T12:00',
    '2026-01-01T24:00',
    '2026-01-01T12:60',
    '2026-01-01T12:00:00',
    '2026-01-01T12:00Z',
    ' 2026-01-01T12:00',
  ]) {
    assert.deepEqual(validateBeijingServiceTimeRange({
      startDateTime,
      endDateTime: '2026-12-01T00:00',
    }), { ok: false, reason: 'invalid-start-date-time' });
  }
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2026-01-01T12:00',
    endDateTime: '2026-02-30T12:00',
  }), { ok: false, reason: 'invalid-end-date-time' });
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2026-01-01T12:00',
    endDateTime: '2026-01-01T12:00',
  }), { ok: false, reason: 'start-not-before-end' });
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2026-01-02T00:00',
    endDateTime: '2026-01-01T23:59',
  }), { ok: false, reason: 'start-not-before-end' });
  assert.deepEqual(validateBeijingServiceTimeRange({
    startDateTime: '2026-01-01T12:00',
    endDateTime: '2026-01-01T13:00',
    timezone: 'UTC',
  }), { ok: false, reason: 'unexpected-field' });
  for (const value of [undefined, null, 1, [], '2026-01-01T12:00']) {
    assert.deepEqual(validateBeijingServiceTimeRange(value), { ok: false, reason: 'not-object' });
  }
  assert.deepEqual(validateBeijingServiceTimeRange({ startDateTime: 202601011200, endDateTime: '2026-01-02T12:00' }), {
    ok: false,
    reason: 'invalid-start-date-time',
  });
  assert.deepEqual(validateBeijingServiceTimeRange({ startDateTime: '2026-01-01T12:00' }), {
    ok: false,
    reason: 'invalid-end-date-time',
  });
});

test('F19 Beijing service time validator stays pure and does not implement transaction lifecycle rules', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'beijing-service-time-range.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/beijing-service-time-range';/);
  assert.equal(typeof shared.validateBeijingServiceTimeRange, 'function');
  assert.deepEqual(source.match(/^import .*;$/gm), ["import { isValidCalendarDate } from './civil-calendar-date';"]);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|Date\.now|Date\.parse|Intl\.|fetch\s*\(|collection\s*\(|cloud\.callFunction/);
  assert.match(source, /local wall-clock string/);
});

test('F20 fee fields validate bounded scalar values without defining fee-plan lifecycle', () => {
  const {
    parseFeeItemAmount,
    validateActualExpenseProofCount,
    validateFeeItemName,
    validateFeeItemNote,
    validateFeePlanItemCount,
    validateFeeStageName,
  } = loadTypeScriptModule('contracts/fee-stage-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /F20 \| 分阶段费用及材料凭据 \| 阶段编号\/建立顺序\/名称，可同名；每份1—20项，名称1—30、服务费或实际支出、明确金额、备注0—300；实际支出凭据每项0—3张/);
  assert.equal(ownership.fieldGroups.find((group) => group.prdFieldId === 'F20').ownerTask, 'SP18-SP20');
  assert.ok(progress.scope.includes('f20-fee-stage-scalar-field-validation'));
  assert.equal(progress.evidence.feeStageScalarFieldsValidation, 'packages/shared/src/contracts/fee-stage-fields.ts#F20 field validators');
  assert.equal(progress.evidence.f20FeeFieldsLimitation.ownerTask, 'SP18-SP20');
  assert.equal(progress.evidence.f20FeeFieldsLimitation.productAcceptancePassed, false);

  assert.deepEqual(validateFeePlanItemCount(1), { ok: true, value: 1 });
  assert.deepEqual(validateFeePlanItemCount(20), { ok: true, value: 20 });
  assert.deepEqual(validateFeePlanItemCount(0), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(validateFeePlanItemCount(21), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(validateFeePlanItemCount(1.5), { ok: false, reason: 'not-integer' });

  assert.deepEqual(validateFeeStageName(` ${'阶'.repeat(30)} `), { ok: true, value: '阶'.repeat(30), characterCount: 30 });
  assert.deepEqual(validateFeeStageName('阶'), { ok: true, value: '阶', characterCount: 1 });
  assert.deepEqual(validateFeeStageName('😀'.repeat(30)), { ok: true, value: '😀'.repeat(30), characterCount: 30 });
  assert.deepEqual(validateFeeStageName('阶'.repeat(31)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateFeeItemName('维修'), { ok: true, value: '维修', characterCount: 2 });
  assert.deepEqual(validateFeeItemName('项'.repeat(30)), { ok: true, value: '项'.repeat(30), characterCount: 30 });
  assert.deepEqual(validateFeeItemName('项'.repeat(31)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateFeeItemName('  '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateFeeItemName(1), { ok: false, reason: 'not-string' });

  assert.deepEqual(validateFeeItemNote(undefined), { ok: true, value: '', characterCount: 0 });
  assert.deepEqual(validateFeeItemNote('   '), { ok: true, value: '', characterCount: 0 });
  assert.deepEqual(validateFeeItemNote('😀'.repeat(300)), { ok: true, value: '😀'.repeat(300), characterCount: 300 });
  assert.deepEqual(validateFeeItemNote('字'.repeat(301)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateFeeItemNote(null), { ok: false, reason: 'not-string' });

  assert.deepEqual(parseFeeItemAmount('0'), { ok: true, value: 0 });
  assert.deepEqual(parseFeeItemAmount('99999.99'), { ok: true, value: 9_999_999 });
  assert.deepEqual(parseFeeItemAmount(undefined), { ok: false, reason: 'required' });
  assert.deepEqual(parseFeeItemAmount(''), { ok: false, reason: 'required' });
  assert.deepEqual(parseFeeItemAmount(' '), { ok: false, reason: 'invalid-format' });
  assert.deepEqual(parseFeeItemAmount(0), { ok: false, reason: 'not-decimal-string' });
  assert.deepEqual(parseFeeItemAmount('1.001'), { ok: false, reason: 'too-precise' });
  assert.deepEqual(parseFeeItemAmount('100000'), { ok: false, reason: 'out-of-range' });

  assert.deepEqual(validateActualExpenseProofCount(0), { ok: true, value: 0 });
  assert.deepEqual(validateActualExpenseProofCount(3), { ok: true, value: 3 });
  assert.deepEqual(validateActualExpenseProofCount(4), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(validateActualExpenseProofCount(2.5), { ok: false, reason: 'not-integer' });
});

test('F20 fee scalar validators stay pure and leave authorization, versions, proofs, and totals to SP18-SP20', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'fee-stage-fields.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/fee-stage-fields';/);
  assert.equal(typeof shared.parseFeeItemAmount, 'function');
  assert.equal(typeof shared.validateActualExpenseProofCount, 'function');
  assert.equal(typeof shared.validateFeeItemName, 'function');
  assert.equal(typeof shared.validateFeeItemNote, 'function');
  assert.equal(typeof shared.validateFeePlanItemCount, 'function');
  assert.equal(typeof shared.validateFeeStageName, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|Date\.now|fetch\s*\(|collection\s*\(|cloud\.callFunction|uploadFile|downloadFile/);
  assert.match(source, /Unicode code points/);
  assert.match(source, /fee proposal lifecycle/i);
});

test('F21 commission basis reduction and billing dispute reasons validate only 1–500 Unicode code points', () => {
  const {
    validateCommissionBasisReductionReason,
    validateBillingDisputeReason,
  } = loadTypeScriptModule('contracts/commission-billing-fields.ts');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const quality = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'v1-quality-acceptance-20261027.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));

  assert.match(prd, /申请原因必填1—500/);
  assert.match(prd, /填争议佣金金额及1—500字符原因/);
  const f21Ownership = ownership.fieldGroups.find((group) => group.prdFieldId === 'F21');
  assert.equal(f21Ownership.ownerModule, 'split-by-fact');
  assert.match(f21Ownership.ownerTask, /SP17/);
  assert.match(f21Ownership.ownerTask, /SP29/);
  assert.match(f21Ownership.ownerTask, /SP30/);
  assert.ok(quality.requirements.find((requirement) => requirement.id === 'F21').tasks.includes('SP17'));
  assert.ok(quality.requirements.find((requirement) => requirement.id === 'F21').tasks.includes('SP29'));
  assert.ok(quality.requirements.find((requirement) => requirement.id === 'F21').tasks.includes('SP30'));
  assert.ok(progress.scope.includes('f21-commission-billing-reason-field-validation'));
  assert.equal(progress.evidence.f21CommissionBillingReasonValidation, 'packages/shared/src/contracts/commission-billing-fields.ts#F21 reason validators');
  assert.equal(progress.evidence.f21CommissionBillingLimitation.productAcceptancePassed, false);

  for (const validate of [validateCommissionBasisReductionReason, validateBillingDisputeReason]) {
    assert.deepEqual(validate('  😀  '), { ok: true, value: '😀', characterCount: 1 });
    assert.deepEqual(validate('字'.repeat(500)), {
      ok: true,
      value: '字'.repeat(500),
      characterCount: 500,
    });
    assert.deepEqual(validate('😀'.repeat(500)), {
      ok: true,
      value: '😀'.repeat(500),
      characterCount: 500,
    });
    assert.deepEqual(validate('字'.repeat(501)), { ok: false, reason: 'too-long' });
    assert.deepEqual(validate('  '), { ok: false, reason: 'empty' });
    assert.deepEqual(validate(undefined), { ok: false, reason: 'not-string' });
  }
});

test('F21 reason validators stay pure and leave fee, bill, payment, refund, authorization, and transitions to their owner tasks', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'commission-billing-fields.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const shared = loadTypeScriptModule('index.ts');

  assert.match(contractsIndex, /export \* from '\.\/commission-billing-fields';/);
  assert.equal(typeof shared.validateCommissionBasisReductionReason, 'function');
  assert.equal(typeof shared.validateBillingDisputeReason, 'function');
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|Date\.now|fetch\s*\(|collection\s*\(|cloud\.callFunction|payment|refund/i);
  assert.match(source, /SP17.*SP29.*SP30/s);
});

test('F22 merchant-post scalar fields validate required Unicode text and image count boundaries', () => {
  const {
    validateMerchantPostText,
    validateMerchantPostImageCount,
  } = loadTypeScriptModule('contracts/merchant-post-fields.ts');

  assert.deepEqual(validateMerchantPostText('title', ` ${'题'.repeat(20)} `), {
    ok: true,
    value: '题'.repeat(20),
    characterCount: 20,
  });
  assert.deepEqual(validateMerchantPostText('title', '题'), {
    ok: true,
    value: '题',
    characterCount: 1,
  });
  assert.deepEqual(validateMerchantPostText('title', '😀'.repeat(20)), {
    ok: true,
    value: '😀'.repeat(20),
    characterCount: 20,
  });
  assert.deepEqual(validateMerchantPostText('title', '题'.repeat(21)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateMerchantPostText('body', '😀'.repeat(1_000)), {
    ok: true,
    value: '😀'.repeat(1_000),
    characterCount: 1_000,
  });
  assert.deepEqual(validateMerchantPostText('body', '字'), {
    ok: true,
    value: '字',
    characterCount: 1,
  });
  assert.deepEqual(validateMerchantPostText('body', '字'.repeat(1_001)), { ok: false, reason: 'too-long' });
  assert.deepEqual(validateMerchantPostText('body', '  '), { ok: false, reason: 'empty' });
  assert.deepEqual(validateMerchantPostText('title', undefined), { ok: false, reason: 'not-string' });
  assert.deepEqual(validateMerchantPostText('phone', '123'), { ok: false, reason: 'unknown-field' });

  assert.deepEqual(validateMerchantPostImageCount(1), { ok: true, value: 1 });
  assert.deepEqual(validateMerchantPostImageCount(9), { ok: true, value: 9 });
  assert.deepEqual(validateMerchantPostImageCount(0), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(validateMerchantPostImageCount(10), { ok: false, reason: 'out-of-range' });
  assert.deepEqual(validateMerchantPostImageCount(1.5), { ok: false, reason: 'not-integer' });
  assert.deepEqual(validateMerchantPostImageCount(undefined), { ok: false, reason: 'not-integer' });
});

test('F22 scalar validation keeps BM17 lifecycle implementation and product acceptance assigned to SP24', () => {
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'merchant-post-fields.ts'), 'utf8');
  const contractsIndex = fs.readFileSync(path.join(sharedRoot, 'contracts', 'index.ts'), 'utf8');
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const ownership = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-object-ownership-map-20261105.json'), 'utf8'));
  const quality = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'v1-quality-acceptance-20261027.json'), 'utf8'));
  const progress = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'sp08-data-request-contract-progress-20261105.json'), 'utf8'));
  const shared = loadTypeScriptModule('index.ts');
  const f22Ownership = ownership.fieldGroups.find((group) => group.prdFieldId === 'F22');

  assert.match(prd, /F22[^\n]*1—9张审核图片[^\n]*标题必填≤20个可见字符、正文必填≤1,000个可见字符/);
  assert.equal(f22Ownership.ownerModule, 'BM17');
  assert.equal(f22Ownership.ownerTask, 'SP24');
  assert.deepEqual(quality.requirements.find((requirement) => requirement.id === 'F22').tasks, ['SP24']);
  assert.ok(progress.scope.includes('f22-merchant-post-scalar-field-validation'));
  assert.equal(progress.evidence.f22MerchantPostScalarValidation, 'packages/shared/src/contracts/merchant-post-fields.ts#F22 scalar field validators');
  assert.equal(progress.evidence.f22MerchantPostScalarLimitation.productAcceptancePassed, false);
  assert.equal(progress.evidence.f22MerchantPostScalarLimitation.ownerTask, 'SP24');
  assert.match(contractsIndex, /export \* from '\.\/merchant-post-fields';/);
  assert.equal(typeof shared.validateMerchantPostText, 'function');
  assert.equal(typeof shared.validateMerchantPostImageCount, 'function');
  assert.match(source, /SP24/);
  assert.match(source, /Unicode code points/);
  assert.doesNotMatch(source, /\bany\b|\bwindow\b|\bdocument\b|\bwx\s*\.|Date\.now|fetch\s*\(|collection\s*\(|cloud\.callFunction|uploadFile|downloadFile/i);
});

const { publishErrandRequest, queryErrandPublication, prepareErrandPublicationAttempt, ERRAND_TASK_TYPES } = loadTypeScriptModule('index.ts');
const command = {
  protocolVersion: 1, requestId: 'request-1', objectId: 'demand-1', operationKey: 'publish-1', operation: 'errand.publish',
  payload: {
    title: '代取包裹', description: '帮忙取送包裹', community: '幸福社区', taskType: ERRAND_TASK_TYPES[0],
    serviceFeeYuan: '12.30', startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00',
    pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', recipientPhone: '13800138000', attachmentAssetIds: [],
  },
};

function setup({ failAudit = false, loseReceipt = false, allow = true } = {}) {
  const store = { original: new Map(), public: new Map(), private: new Map(), audit: new Map() };
  const sha256Utf8Hex = (value) => createHash('sha256').update(value).digest('hex');
  const bindings = async ({ appId, openId }) => [{ appId, openId, accountId: openId }];
  const identity = (openId) => ({ expectedWechatAppId: 'app', readVerifiedWechatIdentity: async () => ({ appId: 'app', openId }) });
  const stage = (collection) => async (pending, key, record) => {
    pending.push({ collection, key, record });
  };
  const query = (accountId) => ({
    ...identity(accountId), sha256Utf8Hex, findWechatAccountBindings: bindings,
    readOriginal: async (key) => store.original.get(key) ?? null,
  });
  const write = {
    ...identity('owner-a'), sha256Utf8Hex,
    findWechatAccountBindingsForWrite: async (_transaction, verified) => bindings(verified),
    readAccountQualificationForWrite: async (_transaction, accountId) => ({
      accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 18 },
    }),
    readAccountControl: async (_transaction, accountId) => ({ accountId, revision: 1 }),
    updateAccountControlIfCurrent: async () => 1,
    nowMilliseconds: () => 1000,
    canPublish: async (_transaction, accountId, selection) => {
      assert.equal(accountId, 'owner-a');
      assert.deepEqual(selection, { community: '幸福社区', taskType: ERRAND_TASK_TYPES[0] });
      return allow;
    },
    readOriginal: async (_transaction, key) => store.original.get(key) ?? null,
    insertOriginal: stage('original'),
    insertPublic: stage('public'),
    insertPrivate: stage('private'),
    insertAudit: async (...args) => {
      if (failAudit) throw new Error('audit-write-failed');
      await stage('audit')(...args);
    },
    runAtomic: async (work) => {
      const pending = [];
      const result = await work(pending);
      if (pending.some(({ collection, key }) => store[collection].has(key))) throw new Error('write-conflict');
      for (const { collection, key, record } of pending) store[collection].set(key, record);
      if (loseReceipt) throw new Error('commit-receipt-lost');
      return result;
    },
  };
  return { store, write, query };
}

const published = { kind: 'published', objectId: 'demand-1', requestId: 'request-1' };
const replayed = { ...published, kind: 'replayed' };

test('F04 separates private data and returns the original result only within the trusted account', async () => {
  const { store, write, query } = setup();
  assert.deepEqual(await publishErrandRequest(command, write), { kind: 'handled', result: published });
  const publicRecord = store.public.get(command.objectId);
  assert.equal(publicRecord.status, 'open');
  assert.equal(publicRecord.version, 1);
  for (const field of ['pickupAddress', 'deliveryAddress', 'recipientPhone', 'attachmentAssetIds', 'accountId']) {
    assert.equal(Object.hasOwn(publicRecord, field), false);
  }
  assert.deepEqual(store.private.get(command.objectId), {
    accountId: 'owner-a', pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', recipientPhone: '13800138000', attachmentAssetIds: [],
  });
  assert.deepEqual([...store.audit.values()], [{
    operation: 'errand.publish', occurredAtMs: 1000, accountId: 'owner-a', objectId: 'demand-1', requestId: 'request-1',
  }]);
  assert.deepEqual(await publishErrandRequest({ ...command, requestId: 'retry' }, write), { kind: 'handled', result: replayed });
  assert.deepEqual(await queryErrandPublication(command, query('owner-a')), replayed);
  assert.deepEqual(await queryErrandPublication(command, query('owner-b')), { kind: 'unknown', requestId: 'request-1' });
  const altered = { ...command, payload: { ...command.payload, deliveryAddress: '另一地址' } };
  assert.deepEqual(await publishErrandRequest(altered, write), { kind: 'handled', result: { kind: 'payload-mismatch' } });
  assert.deepEqual(await queryErrandPublication(altered, query('owner-a')), { kind: 'payload-mismatch' });
  assert.deepEqual(Object.values(store).map((records) => records.size), [1, 1, 1, 1]);
});

test('F04 rolls back a failed write and treats a lost commit receipt as queryable', async () => {
  const failed = setup({ failAudit: true });
  await assert.rejects(publishErrandRequest(command, failed.write), /audit-write-failed/);
  assert.deepEqual(Object.values(failed.store).map((records) => records.size), [0, 0, 0, 0]);
  assert.deepEqual(await queryErrandPublication(command, failed.query('owner-a')), { kind: 'unknown', requestId: 'request-1' });

  const lost = setup({ loseReceipt: true });
  await assert.rejects(publishErrandRequest(command, lost.write), /commit-receipt-lost/);
  assert.deepEqual(await queryErrandPublication(command, lost.query('owner-a')), replayed);
  assert.deepEqual(Object.values(lost.store).map((records) => records.size), [1, 1, 1, 1]);
});

test('F04 concurrent same-key publication commits one record set', async () => {
  const { store, write, query } = setup();
  const results = await Promise.allSettled([publishErrandRequest(command, write), publishErrandRequest(command, write)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.match(rejected.reason.message, /write-conflict/);
  assert.deepEqual(Object.values(store).map((records) => records.size), [1, 1, 1, 1]);
  assert.deepEqual(await queryErrandPublication(command, query('owner-a')), replayed);
});

test('F04 stops attachment-bearing and restricted publications before persisting data', async () => {
  const { store, write } = setup({ allow: false });
  assert.deepEqual(await publishErrandRequest(command, write), { kind: 'handled', result: { kind: 'publication-denied' } });
  const withAttachment = { ...command, payload: { ...command.payload, attachmentAssetIds: ['asset-1'] } };
  assert.deepEqual(await publishErrandRequest(withAttachment, write), { kind: 'invalid-command', reason: 'errand-attachments-disabled' });
  assert.deepEqual(Object.values(store).map((records) => records.size), [0, 0, 0, 0]);
});

test('F04 client shares one submission and recovers a network failure by querying the same command', async () => {
  const calls = [];
  const success = { status: 'succeeded', requestId: command.requestId, objectId: command.objectId };
  const attempt = prepareErrandPublicationAttempt(command, {
    invoke: async (event) => {
      calls.push(event);
      if (event.mode === 'publish') throw new Error('network disconnected');
      return success;
    },
  });
  assert.equal(attempt.ok, true);
  const first = attempt.submit();
  assert.equal(attempt.submit(), first);
  assert.deepEqual(await first, success);
  assert.deepEqual(calls, [{ mode: 'publish', command }, { mode: 'query', command }]);
  assert.equal(calls[0].command, calls[1].command);
});

test('F04 client keeps an uncertain publication unknown and permits a later read-only query', async () => {
  const calls = [];
  const success = { status: 'succeeded', requestId: command.requestId, objectId: command.objectId };
  const replies = [{ ...success, objectId: 'other-demand' }, { status: 'rejected', requestId: command.requestId, code: 'identity-denied' }, success];
  const attempt = prepareErrandPublicationAttempt(command, {
    invoke: async ({ mode }) => {
      calls.push(mode);
      return replies.shift();
    },
  });
  assert.equal(attempt.ok, true);
  assert.deepEqual(await attempt.submit(), { status: 'unknown', requestId: command.requestId });
  assert.deepEqual(await attempt.queryOriginal(), success);
  assert.deepEqual(calls, ['publish', 'query', 'query']);
});

test('F04 client stops attachment-bearing input locally and never retries a definitive rejection', async () => {
  const withAttachment = { ...command, payload: { ...command.payload, attachmentAssetIds: ['asset-1'] } };
  assert.deepEqual(prepareErrandPublicationAttempt(withAttachment, {
    invoke: async () => assert.fail('attachment-bearing input must not reach transport'),
  }), { ok: false, reason: 'errand-attachments-disabled' });

  const calls = [];
  const rejected = { status: 'rejected', requestId: command.requestId, code: 'publication-denied' };
  const attempt = prepareErrandPublicationAttempt(command, {
    invoke: async ({ mode }) => {
      calls.push(mode);
      return rejected;
    },
  });
  assert.equal(attempt.ok, true);
  assert.deepEqual(await attempt.submit(), rejected);
  assert.deepEqual(await attempt.submit(), rejected);
  assert.deepEqual(calls, ['publish']);
});

test('F04 WeChat adapter calls the configured function and reads its result without replaying publication', async () => {
  const { createWechatErrandPublicationTransport } = loadTypeScriptModule('../../wechat-adapter/src/index.ts');
  const calls = [];
  const success = { status: 'succeeded', requestId: command.requestId, objectId: command.objectId };
  const cloud = {
    async callFunction(options) {
      assert.equal(this, cloud);
      calls.push(options);
      return options.data.mode === 'publish' ? { data: success } : { result: success };
    },
  };
  assert.throws(() => createWechatErrandPublicationTransport(cloud, ' '), /ERRAND_PUBLICATION_INVALID_FUNCTION_NAME/);
  const transport = createWechatErrandPublicationTransport(cloud, 'testErrandPublication');
  const attempt = prepareErrandPublicationAttempt(command, transport);
  assert.equal(attempt.ok, true);
  assert.deepEqual(await attempt.submit(), success);
  assert.deepEqual(calls, [
    { name: 'testErrandPublication', data: { mode: 'publish', command } },
    { name: 'testErrandPublication', data: { mode: 'query', command } },
  ]);
});

test('F04 review follows the community catalog and separates public from private draft fields', () => {
  const { EMPTY_ERRAND_PUBLICATION_DRAFT, readErrandPublicationCommunities, reviewErrandPublicationDraft } = loadTypeScriptModule('index.ts');
  const communities = readErrandPublicationCommunities('["幸福社区", " 幸福社区 ", 1]');
  assert.deepEqual(communities, ['幸福社区']);
  assert.deepEqual(readErrandPublicationCommunities('invalid'), []);
  const draft = {
    ...EMPTY_ERRAND_PUBLICATION_DRAFT, ...command.payload,
    startDate: '2026-12-01', startTime: '09:00', endDate: '2026-12-03', endTime: '18:00',
  };
  assert.deepEqual(reviewErrandPublicationDraft({ ...draft, community: '未配置社区' }, communities), { ok: false, reason: 'invalid-community' });
  const pickup = reviewErrandPublicationDraft(draft, communities);
  assert.equal(pickup.ok, true);
  assert.deepEqual(pickup.value.privateProjection.attachmentAssetIds, []);
  assert.equal(pickup.value.privateProjection.pickupAddress, draft.pickupAddress);
  assert.equal(Object.hasOwn(pickup.value.publicProjection, 'deliveryAddress'), false);
  assert.equal(Object.hasOwn(pickup.value.publicProjection, 'recipientPhone'), false);
  const purchase = reviewErrandPublicationDraft({
    ...draft, taskType: ERRAND_TASK_TYPES[1], purchaseDescription: '蔬菜', goodsEstimateYuan: '20',
  }, communities);
  assert.equal(purchase.ok, true);
  assert.equal(purchase.value.publicProjection.goodsEstimateFen, 2000);
  assert.equal(Object.hasOwn(purchase.value.privateProjection, 'pickupAddress'), false);
});

test('F04 WeChat platform helpers keep environment selection explicit and use 16 random bytes', async () => {
  const { createWechatPublicationId, createWechatErrandPublicationTransport } = loadTypeScriptModule('../../wechat-adapter/src/index.ts');
  assert.equal(await createWechatPublicationId({ getRandomValues: async ({ length }) => {
    assert.equal(length, 16);
    return { randomValues: Uint8Array.from({ length }, (_, index) => index).buffer };
  } }), 'errand_000102030405060708090a0b0c0d0e0f');
  await assert.rejects(createWechatPublicationId({ getRandomValues: async () => ({ randomValues: new ArrayBuffer(0) }) }), /INVALID_RANDOM_BYTES/);
  const transport = createWechatErrandPublicationTransport({ callFunction: async (options) => {
    assert.deepEqual(options.config, { env: 'isolated-env' });
    return { result: 'response' };
  } }, 'testFunction', 'isolated-env');
  assert.equal(await transport.invoke({ mode: 'query', command }), 'response');
});
