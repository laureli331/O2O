const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sharedRoot = path.join(root, 'packages', 'shared', 'src');
function load(relativePath, cache = new Map()) {
  const filePath = path.resolve(sharedRoot, relativePath.endsWith('.ts') ? relativePath : `${relativePath}.ts`);
  if (cache.has(filePath)) return cache.get(filePath);
  const source = fs.readFileSync(filePath, 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  cache.set(filePath, module.exports);
  new Function('exports', 'require', 'module', javascript)(module.exports, (specifier) => {
    assert.ok(specifier.startsWith('.'));
    const resolved = path.resolve(path.dirname(filePath), specifier);
    return load(path.relative(sharedRoot, fs.existsSync(`${resolved}.ts`) ? `${resolved}.ts` : path.join(resolved, 'index.ts')), cache);
  }, module);
  cache.set(filePath, module.exports);
  return module.exports;
}

const { parseRequestApplicationCommand, matchesCurrentErrandApplicationTerms, REQUEST_APPLICATION_BOUNDARY } = load('contracts/request-application-command.ts');
const { parseRequestSelectionCommand, matchesCurrentSelectionFacts, REQUEST_SELECTION_BOUNDARY } = load('contracts/request-selection-command.ts');
const { calculateCommissionFen, CURRENT_COMMISSION_POLICY } = load('contracts/commission-policy.ts');
const { createIdempotencyDocumentId, createRequestSelectionRoundDocumentId, resolveIdempotencyReuse } = load('contracts/idempotency.ts');
const { resolveAccountIdentity } = load('application/resolve-account-identity.ts');
const { queryRequestSelection, submitRequestSelection } = load('application/request-selection-service.ts');

test('selection round candidate document IDs are stable, domain-separated, and independent of operation keys', () => {
  const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
  const first = createRequestSelectionRoundDocumentId('demand-A', 1, digest);
  assert.equal(first.ok, true);
  assert.equal(first.documentId.length, 'selround_v1_'.length + 64);
  assert.deepEqual(createRequestSelectionRoundDocumentId('demand-A', 1, digest), first);
  assert.notEqual(createRequestSelectionRoundDocumentId('demand-B', 1, digest).documentId, first.documentId);
  assert.notEqual(createRequestSelectionRoundDocumentId('demand-A', 2, digest).documentId, first.documentId);
  assert.notEqual(createIdempotencyDocumentId({ trustedScope: 'publisher', operation: 'request.select', operationKey: 'k' }, digest).documentId, first.documentId);
  assert.equal(createRequestSelectionRoundDocumentId(' ', 1, digest).reason, 'empty-object-id');
  assert.equal(createRequestSelectionRoundDocumentId('d', 0, digest).reason, 'invalid-round');
  assert.equal(createRequestSelectionRoundDocumentId('d', Number.MAX_SAFE_INTEGER + 1, digest).reason, 'invalid-round');
  assert.equal(createRequestSelectionRoundDocumentId('d', 1, () => 'bad').reason, 'invalid-sha256-output');
});

test('FR00-21 indexed TX02 write boundary matches the shared repair and errand flow', async (context) => {
  const { transactions } = require('../docs/sp08-tx-bi-source-mapping-20261111.json');
  const { orderedPorts } = transactions.find(({ id }) => id === 'TX02').physicalReadWriteSet.writeBoundary;
  const command = { protocolVersion: 1, requestId: 'original', objectId: 'd', operation: 'request.select',
    operationKey: 'original-key', expectedVersion: 1, payload: { applicationId: 'a', acceptedTimeVersion: 1 } };
  const demand = { objectId: 'd', ownerAccountId: 'owner', round: 1, version: 1, openForSelection: true };

  for (const demandKind of ['repair', 'errand']) {
    await context.test(demandKind, async () => {
      const selection = demandKind === 'repair' ? { ...command, payload: { ...command.payload,
        applicationVersion: 1, applicationRevisionId: 'application-revision-1' } } : command;
      const facts = { demandKind, demandId: 'd', applicationDemandId: 'd', applicationId: 'a', applicationActorId: 'provider',
        demandVersion: 1, timeVersion: 1, applicationAcceptedDemandVersion: 1, applicationAcceptedTimeVersion: 1,
        serviceStartsAtEpochMs: 200, serviceExpiresAtEpochMs: 300, applicationIsActive: true };
      if (demandKind === 'errand') Object.assign(facts, { errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3' });
      else Object.assign(facts, { repairRoundId: 'round-1', repairDemandRevisionId: 'demand-revision-1',
        repairApplicationRevisionId: 'application-revision-1', repairApplicationVersion: 1 });
      const calls = [];
      const transaction = {};
      let accountId = 'owner';
      const handlers = {
        findBindingsForWrite: (principal) => [{ ...principal, accountId }],
        readDemandForWrite: () => demand,
        readOriginalForWrite: () => null,
        readPublisherQualification: () => ({ accountId, phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } }),
        readSelectionFacts: () => facts,
        readAccountControl: () => ({ accountId, revision: 0 }),
        updateAccountControlIfCurrent: () => 1,
        selectDemandIfCurrent: () => 1,
        selectApplicationIfCurrent: () => 1,
        insertTrade(trade) {
          assert.deepEqual(trade, { objectId: 'd', round: 1, publisherAccountId: 'owner', applicationId: 'a',
            applicantAccountId: 'provider', commissionPolicyVersion: CURRENT_COMMISSION_POLICY.version,
            commissionTerms: CURRENT_COMMISSION_POLICY.terms[demandKind],
            ...(demandKind === 'repair' ? { roundId: 'round-1', demandRevisionId: 'demand-revision-1',
              applicationRevisionId: 'application-revision-1', applicationVersion: 1 } : {}) });
          return 'trade-1';
        },
        insertAuthorization: () => {},
        insertNotificationIntent: () => {},
        insertOriginal: () => {},
      };
      const ports = {
        expectedWechatAppId: 'app',
        readVerifiedWechatIdentity: async () => ({ appId: 'app', openId: 'publisher' }),
        sha256Utf8Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
        nowMilliseconds: () => 100,
        async runAtomic(work) {
          calls.push('begin');
          const result = await work(transaction);
          calls.push('commit');
          return result;
        },
        ...Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, (view, ...args) => {
          assert.equal(view, transaction);
          calls.push(name);
          return handler(...args);
        }])),
      };
      assert.equal((await submitRequestSelection(null, ports)).kind, 'invalid-command');
      assert.deepEqual(calls, []);
      assert.deepEqual(await submitRequestSelection(selection, ports),
        { kind: 'selected', requestId: 'original', round: 1, transactionId: 'trade-1' });
      assert.deepEqual(calls.splice(0), ['begin', ...orderedPorts, 'commit']);

      accountId = 'other';
      assert.deepEqual(await submitRequestSelection(selection, ports), { kind: 'forbidden' });
      assert.deepEqual(calls.splice(0), ['begin', 'findBindingsForWrite', 'readDemandForWrite', 'commit']);

      accountId = 'owner';
      if (demandKind === 'repair') facts.applicationAcceptedTimeVersion = 2;
      else facts.acceptedErrandFeeYuan = '12.31';
      assert.deepEqual(await submitRequestSelection(selection, ports), { kind: 'stale-or-invalid' });
      assert.deepEqual(calls, ['begin', 'findBindingsForWrite', 'readDemandForWrite', 'readOriginalForWrite', 'readPublisherQualification', 'readSelectionFacts', 'commit']);
    });
  }
});

test('selection use case rolls back partial writes and recovers a committed result through read-only ports', async () => {
  const demand = { objectId: 'd', ownerAccountId: 'owner', round: 1, version: 1, openForSelection: true };
  let committed = { demand, writes: [], receipts: new Map(), revision: 0 };
  let openId = 'publisher';
  let internalAccount = 'owner';
  let writeRuns = 0;
  const identity = {
    expectedWechatAppId: 'app',
    readVerifiedWechatIdentity: async () => ({ appId: 'app', openId }),
    sha256Utf8Hex: (value) => createHash('sha256').update(value, 'utf8').digest('hex'),
  };
  const findBindings = (_view, principal) => [{ ...principal, accountId: principal.openId === 'publisher' ? internalAccount : 'other' }];
  const command = { protocolVersion: 1, requestId: 'original', objectId: 'd', operation: 'request.select',
    operationKey: 'original-key', expectedVersion: 1, payload: { applicationId: 'a', acceptedTimeVersion: 1 } };
  let differentApplication = false;
  let failure;
  const submit = (input = command, beforeCommit) => submitRequestSelection(input, {
    ...identity,
    nowMilliseconds: () => 100,
    async runAtomic(work) {
      writeRuns += 1;
      const previous = committed;
      const staged = structuredClone(committed);
      const result = await work(staged);
      if (failure === 'before-commit') throw new Error('simulated rollback');
      await beforeCommit?.();
      if (committed !== previous) throw new Error('simulated concurrent commit conflict');
      committed = staged;
      if (failure === 'after-commit') throw new Error('simulated response lost');
      return result;
    },
    findBindingsForWrite: findBindings,
    readDemandForWrite: (transaction) => transaction.demand,
    readOriginalForWrite: (transaction, id) => transaction.receipts.get(id) ?? null,
    readPublisherQualification: () => ({ accountId: 'owner', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } }),
    readSelectionFacts: (_transaction, current, applicationId) => ({
      demandId: 'd', applicationDemandId: 'd', demandVersion: current.version, timeVersion: 1,
      applicationAcceptedDemandVersion: 1, applicationAcceptedTimeVersion: 1, serviceStartsAtEpochMs: 200,
      serviceExpiresAtEpochMs: 300, applicationId: differentApplication ? 'different' : applicationId,
      applicationIsActive: true, applicationActorId: 'provider',
      demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3',
    }),
    readAccountControl: (transaction, accountId) => ({ accountId, revision: transaction.revision }),
    updateAccountControlIfCurrent(transaction, accountId, revision, next) {
      assert.equal(transaction.revision, revision);
      assert.equal(accountId, 'owner');
      transaction.revision = next;
      return 1;
    },
    selectDemandIfCurrent(transaction, snapshot) {
      assert.equal(transaction.demand, snapshot);
      transaction.demand = { ...snapshot, openForSelection: false, version: snapshot.version + 1 };
      transaction.writes.push('demand');
      return 1;
    },
    selectApplicationIfCurrent(transaction) {
      if (failure === 'conflict') return 0;
      transaction.writes.push('application');
      return 1;
    },
    insertTrade(transaction, trade) {
      assert.deepEqual(trade, { objectId: 'd', round: 1, publisherAccountId: 'owner', applicationId: input.payload.applicationId,
        applicantAccountId: 'provider', commissionPolicyVersion: CURRENT_COMMISSION_POLICY.version,
        commissionTerms: CURRENT_COMMISSION_POLICY.terms.errand });
      transaction.writes.push('trade');
      return 'trade-1';
    },
    insertAuthorization: (transaction) => transaction.writes.push('authorization'),
    insertNotificationIntent: (transaction) => transaction.writes.push('notification'),
    insertOriginal(transaction, id, record) {
      assert.equal(transaction.receipts.has(id), false);
      transaction.receipts.set(id, record);
    },
  });
  const query = (input = command) => queryRequestSelection(input, {
    ...identity,
    runReadOnly: (work) => work(structuredClone(committed)),
    findBindingsForRead: findBindings,
    readAuthorizedOriginal: (view, accountId, objectId, id) => view.demand.ownerAccountId === accountId && view.demand.objectId === objectId
      ? { kind: 'allowed', original: view.receipts.get(id) ?? null } : { kind: 'forbidden' },
  });

  openId = 'visitor';
  assert.deepEqual(await submit(), { kind: 'forbidden' });
  openId = 'publisher';
  differentApplication = true;
  assert.deepEqual(await submit(), { kind: 'stale-or-invalid' });
  differentApplication = false;
  failure = 'conflict';
  await assert.rejects(submit(), /SELECTION_WRITE_CONFLICT/);
  failure = 'before-commit';
  await assert.rejects(submit(), /simulated rollback/);
  assert.deepEqual([committed.demand, committed.writes, committed.revision], [demand, [], 0]);
  assert.deepEqual(await query(), { kind: 'unknown', requestId: 'original' });

  let markReady;
  let allowCommit;
  const losingSnapshotReady = new Promise((resolve) => { markReady = resolve; });
  const allowLosingCommit = new Promise((resolve) => { allowCommit = resolve; });
  failure = undefined;
  const losingCommand = { ...command, operationKey: 'competing-key', payload: { applicationId: 'b', acceptedTimeVersion: 1 } };
  const losingSubmit = submit(losingCommand, () => { markReady(); return allowLosingCommit; });
  await Promise.race([losingSnapshotReady, losingSubmit]);
  failure = 'after-commit';
  await assert.rejects(submit(), /simulated response lost/);
  failure = undefined;
  allowCommit();
  await assert.rejects(losingSubmit, /simulated concurrent commit conflict/);
  assert.deepEqual(await query(losingCommand), { kind: 'unknown', requestId: 'original' });
  const result = { kind: 'replayed', requestId: 'original', round: 1, transactionId: 'trade-1' };
  assert.deepEqual(await submit(), result);
  const writesBeforeLookup = writeRuns;
  assert.deepEqual(await query({ ...command, requestId: 'lookup' }), result);
  assert.deepEqual(await query({ ...command, expectedVersion: 2 }), { kind: 'payload-mismatch' });
  const [id, receipt] = committed.receipts.entries().next().value;
  committed.receipts.set(id, { ...receipt, objectId: 'other' });
  await assert.rejects(query(), /SELECTION_INVALID_ORIGINAL/);
  committed.receipts.set(id, receipt);
  committed.demand = { ...demand, round: 2, version: 3 };
  assert.deepEqual(await query(), result);
  internalAccount = 'other';
  assert.deepEqual(await query(), { kind: 'forbidden' });
  assert.equal(writeRuns, writesBeforeLookup);
  assert.deepEqual(committed.writes, ['demand', 'application', 'trade', 'authorization', 'notification']);
  assert.equal(committed.receipts.size, 1);
  assert.equal(committed.revision, 1);
});

test('FR00-09 selection model recovers the committed round and leaves competing writes out', async (context) => {
  for (const kind of ['repair', 'errand']) {
    for (const winner of ['a', 'b']) {
      await context.test(`${kind}: ${winner} commits first`, async () => {
        const appId = 'test-app';
        const bindings = new Map([['publisher', 'owner'], ['visitor', 'outsider']]);
        const demands = new Map([['d', { owner: 'owner', round: 1, version: 1, open: true }],
          ['other-demand', { owner: 'owner', round: 1, version: 1, open: true }]]);
        const applications = new Map([
          ['a', { demandId: 'd', acceptedVersion: 1 }],
          ['b', { demandId: 'd', acceptedVersion: 1 }],
          ['other-application', { demandId: 'other-demand', acceptedVersion: 1 }],
        ]);
        const rounds = new Map();
        const receipts = new Map();
        let writeAttempts = 0;
        const hash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
        const intent = (applicationId, overrides = {}) => ({ protocolVersion: 1,
          requestId: `request-${applicationId}`, objectId: 'd', operation: 'request.select',
          operationKey: `key-${applicationId}`, expectedVersion: 1,
          payload: { applicationId, acceptedTimeVersion: 1, ...(kind === 'repair'
            ? { applicationVersion: 1, applicationRevisionId: `revision-${applicationId}` } : {}) }, ...overrides });

        async function authorize(input, openId) {
          const parsed = parseRequestSelectionCommand(input);
          if (!parsed.ok) return null;
          const { value: command } = parsed;
          const account = await resolveAccountIdentity({ expectedWechatAppId: appId,
            readVerifiedWechatIdentity: async () => ({ appId, openId }),
            findWechatAccountBindings: async (identity) => bindings.has(identity.openId)
              ? [{ ...identity, accountId: bindings.get(identity.openId) }] : [],
          });
          const demand = demands.get(command.objectId);
          if (account.kind !== 'resolved' || demand?.owner !== account.accountId) return null;
          const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account.accountId, command.objectId]),
            operation: command.operation, operationKey: command.operationKey }, hash);
          assert.equal(claim.ok, true);
          const digest = hash(JSON.stringify([command.expectedVersion, command.payload.applicationId,
            command.payload.acceptedTimeVersion]));
          return { command, demand, claimId: claim.documentId, digest };
        }

        function reuse(receipt, digest) {
          const result = resolveIdempotencyReuse(receipt.digest === digest ? 'same' : 'different', receipt.result);
          return result.outcome === 'replay' ? result.originalResult : result.reason;
        }

        async function lookup(input, openId) {
          const scope = await authorize(input, openId);
          if (!scope) return 'forbidden';
          const receipt = receipts.get(scope.claimId);
          return receipt ? reuse(receipt, scope.digest) : 'unknown';
        }

        // Stage competing writes from the same snapshot, then let the test choose commit order.
        async function stage(input, openId) {
          const scope = await authorize(input, openId);
          if (!scope) return 'forbidden';
          const { command, demand, claimId, digest } = scope;
          const receipt = receipts.get(claimId);
          if (receipt) return reuse(receipt, digest);
          const { applicationId } = command.payload;
          const application = applications.get(applicationId);
          const matches = demand.open && application && matchesCurrentSelectionFacts(command, {
            demandId: command.objectId, applicationDemandId: application.demandId,
            demandVersion: demand.version, timeVersion: 1, applicationAcceptedDemandVersion: application.acceptedVersion,
            applicationAcceptedTimeVersion: 1, serviceStartsAtEpochMs: 200, serviceExpiresAtEpochMs: 300,
            trustedNowEpochMs: 100, applicationId, applicationIsActive: applications.has(applicationId),
            applicationActorId: 'provider', demandKind: kind,
            ...(kind === 'repair' ? { repairApplicationVersion: 1, repairApplicationRevisionId: `revision-${applicationId}` } : {}),
            errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3',
          });
          if (!matches) return 'stale-or-invalid';
          const roundKey = JSON.stringify([command.objectId, demand.round]);
          const result = { status: 'succeeded', requestId: command.requestId,
            value: { transactionId: `trade-${demand.round}-${applicationId}`, round: demand.round } };
          return (failure) => {
            writeAttempts += 1;
            if (rounds.has(roundKey) || demands.get(command.objectId) !== demand) return 'conflict';
            const staged = { transactionId: result.value.transactionId, applicationId,
              authorization: { applicationId }, commission: CURRENT_COMMISSION_POLICY.terms[kind],
              notification: { transactionId: result.value.transactionId } };
            if (failure === 'before-commit') return 'unknown';
            rounds.set(roundKey, staged);
            receipts.set(claimId, { digest, result });
            demands.set(command.objectId, { ...demand, open: false, version: demand.version + 1 });
            return failure === 'after-commit' ? 'unknown' : result;
          };
        }

        assert.equal(await stage(intent(winner), 'visitor'), 'forbidden');
        assert.equal(await stage(intent('other-application'), 'publisher'), 'stale-or-invalid');
        assert.equal(writeAttempts, 0);
        assert.equal((await stage(intent(winner), 'publisher'))('before-commit'), 'unknown');
        assert.equal(await lookup(intent(winner), 'publisher'), 'unknown');
        assert.deepEqual([rounds.size, receipts.size, demands.get('d').version], [0, 0, 1]);

        const [first, second] = await Promise.all([stage(intent(winner), 'publisher'),
          stage(intent(winner === 'a' ? 'b' : 'a'), 'publisher')]);
        assert.equal(first('after-commit'), 'unknown');
        assert.equal(second(), 'conflict');
        const beforeLookup = writeAttempts;
        const original = await lookup(intent(winner, { requestId: 'lookup' }), 'publisher');
        assert.deepEqual(original, { status: 'succeeded', requestId: `request-${winner}`,
          value: { transactionId: `trade-1-${winner}`, round: 1 } });
        assert.deepEqual(await stage(intent(winner), 'publisher'), original);
        assert.equal(await lookup(intent(winner, { objectId: 'other-demand' }), 'publisher'), 'unknown');
        assert.equal(await lookup(intent(winner, { payload: { applicationId: 'different', acceptedTimeVersion: 1 } }),
          'publisher'), 'payload-mismatch');
        bindings.set('publisher', 'outsider');
        assert.equal(await lookup(intent(winner), 'publisher'), 'forbidden');
        bindings.set('publisher', 'owner');
        assert.equal(writeAttempts, beforeLookup);
        assert.deepEqual([...rounds.values()], [{ transactionId: `trade-1-${winner}`, applicationId: winner,
          authorization: { applicationId: winner }, commission: CURRENT_COMMISSION_POLICY.terms[kind],
          notification: { transactionId: `trade-1-${winner}` } }]);
        assert.equal(receipts.size, 1);

        demands.set('d', { owner: 'owner', round: 2, version: 3, open: true });
        assert.deepEqual(await lookup(intent(winner), 'publisher'), original);
        assert.equal(await stage(intent('stale', { payload: { applicationId: winner, acceptedTimeVersion: 1 } }),
          'publisher'), 'stale-or-invalid');
        assert.equal(await stage(intent(winner, { operationKey: 'new-round-key', expectedVersion: 3 }),
          'publisher'), 'stale-or-invalid');
        applications.set('new-application', { demandId: 'd', acceptedVersion: 3 });
        const next = await stage(intent('new-application', { expectedVersion: 3 }), 'publisher');
        assert.equal(next().value.round, 2);
        assert.deepEqual([rounds.size, receipts.size], [2, 2]);
      });
    }
  }
});

test('the shared launch commission trial matches the release acceptance plan', () => {
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'first-release-plan-20261123.json'), 'utf8'));
  assert.deepEqual(plan.commissionTrial, {
    policyVersion: CURRENT_COMMISSION_POLICY.version,
    ...CURRENT_COMMISSION_POLICY.firstReleaseTrial,
  });
});
function command(operation, payload, expectedVersion = 4) {
  return { protocolVersion: 1, requestId: 'r1', objectId: 'd1', operation, operationKey: 'k1', expectedVersion, payload };
}

test('approved commission rates and caps match the PRD and apply at the fen boundary', () => {
  const prd = fs.readFileSync(path.join(root, 'docs', 'prd.md'), 'utf8');
  const labels = { errand: '跑腿', repair: '维修', idle: '闲置', other: '其它' };
  const { terms } = CURRENT_COMMISSION_POLICY;
  for (const [business, { rateBasisPoints, capFen }] of Object.entries(terms)) {
    const cap = capFen === null ? '不封顶' : `每笔交易${capFen / 100}元`;
    assert.ok(prd.includes(`| ${labels[business]} | ${rateBasisPoints / 100}% | ${cap} |`));
  }

  assert.equal(calculateCommissionFen(1000, terms.errand), 30);
  assert.equal(calculateCommissionFen(100_000, terms.repair), 5000);
  assert.equal(calculateCommissionFen(200_000, terms.other), 4000);
  assert.equal(calculateCommissionFen(49_974, terms.idle), 999);
  assert.equal(calculateCommissionFen(49_975, terms.idle), 1000);
  assert.equal(calculateCommissionFen(50_000, terms.idle), 1000);
  assert.equal(calculateCommissionFen(300_000, terms.idle), 1000);
  assert.equal(calculateCommissionFen(0, terms.idle), 0);
  assert.throws(() => calculateCommissionFen(undefined, terms.idle), RangeError);
});

test('recalculations use the original locked commission terms across a policy change', () => {
  const lockedRepair = { rateBasisPoints: 1500, capFen: 3000 };
  const lockedIdle = { rateBasisPoints: 100, capFen: 2000 };
  assert.equal(calculateCommissionFen(100_000, lockedRepair), 3000);
  assert.equal(calculateCommissionFen(300_000, lockedIdle), 2000);
  assert.equal(calculateCommissionFen(100_000, lockedIdle), 1000);
});

test('repair application accepts optional estimate and bounded explanation without claiming a formal fee', () => {
  const result = parseRequestApplicationCommand(command('repair.apply', { explanation: '可周末上门', estimatedServiceFeeYuan: '0', acceptedTimeVersion: 2 }));
  assert.equal(result.ok, true);
  assert.equal(result.value.estimatedServiceFeeFen, 0);
  assert.equal(parseRequestApplicationCommand(command('repair.apply', { estimatedServiceFeeYuan: '1.001', acceptedTimeVersion: 2 })).ok, false);
  assert.equal(parseRequestApplicationCommand(command('repair.apply', { explanation: '修'.repeat(301), acceptedTimeVersion: 2 })).ok, false);
});

test('errand application repeats publisher fee and accepted time version, with conditional applicant advance terms', () => {
  const accepted = parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '12.30', acceptedTimeVersion: 7, advanceTerms: { willingToAdvance: true, advanceLimitYuan: '80' } }));
  assert.equal(accepted.ok, true);
  assert.equal(accepted.value.acceptedServiceFeeFen, 1230);
  assert.equal(accepted.value.advanceTerms.advanceLimitFen, 8000);
  assert.equal(parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '0', acceptedTimeVersion: 7, advanceTerms: { willingToAdvance: false } })).ok, false);
  assert.equal(parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '12', acceptedTimeVersion: 7, advanceTerms: { willingToAdvance: true } })).ok, false);
  assert.equal(parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '12', acceptedTimeVersion: 7, advanceTerms: { willingToAdvance: false, unrecognized: 'different-payload' } })).ok, false);
  assert.equal(parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '12', acceptedTimeVersion: 0, advanceTerms: { willingToAdvance: false } })).ok, false);
});

test('errand advance terms require an explicitly supplied cap when the applicant is willing', () => {
  const inheritedCap = Object.assign(Object.create({ advanceLimitYuan: '80' }), { willingToAdvance: true });
  const payload = { acceptedServiceFeeYuan: '12.30', acceptedTimeVersion: 7 };
  assert.deepEqual(parseRequestApplicationCommand(command('errand.apply', {
    ...payload, advanceTerms: inheritedCap,
  })), { ok: false, reason: 'invalid-advance-terms' });

  const unwilling = parseRequestApplicationCommand(command('errand.apply', {
    ...payload, advanceTerms: { willingToAdvance: false, advanceLimitYuan: '80' },
  }));
  assert.equal(unwilling.ok, true);
  assert.deepEqual(unwilling.value.advanceTerms, { willingToAdvance: false, advanceLimitFen: null });
  assert.deepEqual(unwilling.value.command.payload.advanceTerms, { willingToAdvance: false });
});

test('global demand version rejects stale fee acceptance after an amount change and ABA restoration', () => {
  const parsed = parseRequestApplicationCommand(command('errand.apply', { acceptedServiceFeeYuan: '12.30', acceptedTimeVersion: 7, advanceTerms: { willingToAdvance: false } }, 10));
  assert.equal(parsed.ok, true);
  if (!parsed.ok || parsed.value.kind !== 'errand') return;
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: '12.30', timeVersion: 7 }), true);
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: '12.3', timeVersion: 7 }), true);
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: '12', timeVersion: 7 }), false);
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: 'not-money', timeVersion: 7 }), false);
  const malformedAcceptedFee = { ...parsed.value.command, payload: { ...parsed.value.command.payload, acceptedServiceFeeYuan: '12.301' } };
  assert.equal(matchesCurrentErrandApplicationTerms(malformedAcceptedFee, { demandVersion: 10, serviceFeeYuan: '12.30', timeVersion: 7 }), false);
  // The fee changed and returned to the same value, but the monotonic demand version advanced.
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 12, serviceFeeYuan: '12', timeVersion: 7 }), false);
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: '15.00', timeVersion: 7 }), false);
  assert.equal(matchesCurrentErrandApplicationTerms(parsed.value.command, { demandVersion: 10, serviceFeeYuan: '12.30', timeVersion: 8 }), false);
});

test('contract records private applicant visibility and server-only transaction invariants', () => {
  assert.equal(REQUEST_APPLICATION_BOUNDARY.reads.otherApplicants, 'publisher-only');
  assert.match(REQUEST_APPLICATION_BOUNDARY.idempotency, /trusted actor/);
  assert.match(REQUEST_APPLICATION_BOUNDARY.ordering, /withdraw then reapply/);
  const source = fs.readFileSync(path.join(sharedRoot, 'contracts', 'request-application-command.ts'), 'utf8');
  assert.match(source, /not proof of DB isolation or authorization/);
  assert.doesNotMatch(source, /\bany\b/);
});

test('selection command accepts only chosen application and time version as client intent', () => {
  const input = { protocolVersion: 1, requestId: 'sel1', objectId: 'd1', operation: 'request.select', operationKey: 'k1', expectedVersion: 5, payload: { applicationId: 'a1', acceptedTimeVersion: 3 } };
  const parsed = parseRequestSelectionCommand(input);
  assert.equal(parsed.ok, true);
  assert.equal(parseRequestSelectionCommand({ ...input, payload: { ...input.payload, applicantId: 'forged' } }).ok, false);
  for (const field of ['accountId', 'demandOwnerId', 'contactAuthorization', 'commissionPolicyVersion', 'trustedNowEpochMs']) {
    assert.deepEqual(parseRequestSelectionCommand({ ...input, [field]: 'client-value' }),
      { ok: false, reason: 'command-unexpected-field' }, field);
    assert.deepEqual(parseRequestSelectionCommand({ ...input, payload: { ...input.payload, [field]: 'client-value' } }),
      { ok: false, reason: 'unexpected-payload-field' }, field);
  }
  assert.equal(parseRequestSelectionCommand({ ...input, expectedVersion: undefined }).ok, false);
});

test('application and selection require their own acceptance fields', () => {
  const errand = {
    acceptedTimeVersion: 2,
    acceptedServiceFeeYuan: '12.30',
    advanceTerms: { willingToAdvance: false },
  };
  for (const [operation, payload, fields, parse] of [
    ['repair.apply', { acceptedTimeVersion: 2 }, { acceptedTimeVersion: 'invalid-time-version' }, parseRequestApplicationCommand],
    ['errand.apply', errand, {
      acceptedTimeVersion: 'invalid-time-version',
      acceptedServiceFeeYuan: 'invalid-accepted-service-fee',
      advanceTerms: 'invalid-advance-terms',
    }, parseRequestApplicationCommand],
    ['request.select', { applicationId: 'a1', acceptedTimeVersion: 2 }, {
      applicationId: 'invalid-application-id', acceptedTimeVersion: 'invalid-time-version',
    }, parseRequestSelectionCommand],
  ]) {
    assert.equal(parse(command(operation, payload)).ok, true);
    for (const [field, reason] of Object.entries(fields)) {
      const inherited = Object.assign(Object.create({ [field]: payload[field] }), payload);
      delete inherited[field];
      assert.deepEqual(parse(command(operation, inherited)), { ok: false, reason }, operation + '.' + field);
    }
  }
});

test('selection matcher requires active current application, future service window within 720h and exact errand fee', () => {
  const base = { protocolVersion: 1, requestId: 's', objectId: 'd', operation: 'request.select', operationKey: 'k', expectedVersion: 5, payload: { applicationId: 'a', acceptedTimeVersion: 3 } };
  const parsed = parseRequestSelectionCommand({ ...base, payload: { ...base.payload, applicationVersion: 1, applicationRevisionId: 'rev' } });
  const errandParsed = parseRequestSelectionCommand(base);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const facts = { demandId: 'd', applicationDemandId: 'd', demandVersion: 5, timeVersion: 3, applicationAcceptedDemandVersion: 5, applicationAcceptedTimeVersion: 3, serviceStartsAtEpochMs: 2_000_000, serviceExpiresAtEpochMs: 2_100_000, trustedNowEpochMs: 1_000_000, applicationId: 'a', applicationIsActive: true, applicationActorId: 'provider', demandKind: 'repair', repairApplicationVersion: 1, repairApplicationRevisionId: 'rev' };
  assert.equal(matchesCurrentSelectionFacts(parsed.value, facts), true);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationIsActive: false }), false);
  for (const applicationIsActive of ['false', 1, null, undefined]) {
    assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationIsActive }), false);
  }
  for (const applicationActorId of ['', '   ', null, undefined, 123]) {
    assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationActorId }), false);
  }
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationAcceptedTimeVersion: 2 }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandVersion: 7, applicationAcceptedDemandVersion: 5 }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationDemandId: 'another-demand' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, applicationId: 'another-application' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandId: 'another-demand' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, serviceExpiresAtEpochMs: 721 * 60 * 60 * 1000 + 1_000_000 }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, serviceExpiresAtEpochMs: 720 * 60 * 60 * 1000 + 1_000_000 }), true);
  const legacyErrandFacts = { ...facts, repairApplicationVersion: undefined, repairApplicationRevisionId: undefined };
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand',
    errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3' }), true);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...facts, demandKind: 'errand',
    errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3' }), true);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.31' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', errandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', errandFeeYuan: 'bad', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: 'bad' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, facts), true);
  assert.equal(matchesCurrentSelectionFacts(errandParsed.value, { ...legacyErrandFacts, demandKind: 'errand', demandVersion: 7, applicationAcceptedDemandVersion: 5, errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'other' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'invalid' }), false);
  assert.match(REQUEST_SELECTION_BOUNDARY.evidence, /physical indexes/);
  assert.equal(REQUEST_SELECTION_BOUNDARY.commissionPolicyVersion, CURRENT_COMMISSION_POLICY.version);
  assert.deepEqual(REQUEST_SELECTION_BOUNDARY.commissionTerms, {
    repair: { rateBasisPoints: 500, capFen: null },
    errand: { rateBasisPoints: 300, capFen: null },
  });
});

test('publication, application and selection share the same demand terms locally', async (context) => {
  const { parseRepairRequestPublicationCommand } = load('contracts/repair-request-publication.ts');
  const { parseErrandRequestPublicationCommand, ERRAND_TASK_TYPES } = load('contracts/errand-request-publication.ts');
  const serviceTime = { startDateTime: '2026-12-01T09:00', endDateTime: '2026-12-03T18:00' };
  const publications = [
    ['repair', parseRepairRequestPublicationCommand, {
      ...serviceTime, title: '修理水龙头', description: '水龙头漏水', business: 'repair',
      community: '幸福社区', repairCategory: '家电维修', imageAssetIds: [],
    }],
    ['errand', parseErrandRequestPublicationCommand, {
      ...serviceTime, title: '代取包裹', description: '帮忙取送包裹', taskType: ERRAND_TASK_TYPES[0],
      community: '幸福社区', serviceFeeYuan: '12.30', attachmentAssetIds: [],
      pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门',
    }],
  ];

  for (const [kind, parsePublication, payload] of publications) {
    await context.test(kind, () => {
      const publicationInput = command(kind + '.publish', payload);
      delete publicationInput.expectedVersion;
      const publication = parsePublication(publicationInput);
      assert.equal(publication.ok, true);
      assert.equal(publication.value.initialStatus, 'open');
      const published = publication.value.command;
      const initialTerms = { demandVersion: publication.value.initialVersion, timeVersion: 1 };
      const applicationBody = kind === 'errand'
        ? { acceptedServiceFeeYuan: '12.3', advanceTerms: { willingToAdvance: false } } : {};
      const applicationFor = ({ demandVersion, timeVersion }) => {
        const parsed = parseRequestApplicationCommand(command(kind + '.apply', {
          ...applicationBody, acceptedTimeVersion: timeVersion,
        }, demandVersion));
        assert.equal(parsed.ok, true);
        assert.equal(parsed.value.command.objectId, published.objectId);
        return parsed.value.command;
      };
      const selectionFor = ({ demandVersion, timeVersion }) => {
        const parsed = parseRequestSelectionCommand(command('request.select', {
          applicationId: 'application-1', acceptedTimeVersion: timeVersion,
          ...(kind === 'repair' ? { applicationVersion: 1, applicationRevisionId: 'application-revision-1' } : {}),
        }, demandVersion));
        assert.equal(parsed.ok, true);
        return parsed.value;
      };
      const factsFor = (current, application) => ({
        ...current,
        demandId: published.objectId,
        applicationDemandId: application.objectId,
        applicationAcceptedDemandVersion: application.expectedVersion,
        applicationAcceptedTimeVersion: application.payload.acceptedTimeVersion,
        serviceStartsAtEpochMs: Date.parse(published.payload.startDateTime + ':00+08:00'),
        serviceExpiresAtEpochMs: Date.parse(published.payload.endDateTime + ':00+08:00'),
        trustedNowEpochMs: Date.parse('2026-11-28T12:00:00+08:00'),
        applicationId: 'application-1',
        applicationIsActive: true,
        applicationActorId: 'provider',
        demandKind: kind,
        ...(kind === 'repair' ? { repairApplicationVersion: 1, repairApplicationRevisionId: 'application-revision-1' } : {}),
        errandFeeYuan: published.payload.serviceFeeYuan,
        acceptedErrandFeeYuan: application.payload.acceptedServiceFeeYuan,
      });

      const originalApplication = applicationFor(initialTerms);
      if (kind === 'errand') {
        assert.equal(matchesCurrentErrandApplicationTerms(originalApplication, {
          ...initialTerms, serviceFeeYuan: published.payload.serviceFeeYuan,
        }), true);
      }
      assert.equal(matchesCurrentSelectionFacts(
        selectionFor(initialTerms), factsFor(initialTerms, originalApplication),
      ), true);

      // The errand fee returned to the original amount, while the repair time changed.
      const changedTerms = {
        demandVersion: initialTerms.demandVersion + (kind === 'errand' ? 2 : 1),
        timeVersion: initialTerms.timeVersion + (kind === 'repair' ? 1 : 0),
      };
      const changedFacts = factsFor(changedTerms, originalApplication);
      if (kind === 'repair') changedFacts.serviceStartsAtEpochMs += 60 * 60 * 1000;
      assert.equal(matchesCurrentSelectionFacts(selectionFor(changedTerms), changedFacts), false);
      const refreshed = applicationFor(changedTerms);
      if (kind === 'errand') {
        const current = { ...changedTerms, serviceFeeYuan: published.payload.serviceFeeYuan };
        assert.equal(matchesCurrentErrandApplicationTerms(originalApplication, current), false);
        assert.equal(matchesCurrentErrandApplicationTerms(refreshed, current), true);
      }
      assert.equal(matchesCurrentSelectionFacts(selectionFor(changedTerms), {
        ...changedFacts,
        applicationAcceptedDemandVersion: refreshed.expectedVersion,
        applicationAcceptedTimeVersion: refreshed.payload.acceptedTimeVersion,
      }), true);
    });
  }
});
