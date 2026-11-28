const assert = require('node:assert/strict');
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
function command(operation, payload, expectedVersion = 4) {
  return { protocolVersion: 1, requestId: 'r1', objectId: 'd1', operation, operationKey: 'k1', expectedVersion, payload };
}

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
  const parsed = parseRequestSelectionCommand({ protocolVersion: 1, requestId: 's', objectId: 'd', operation: 'request.select', operationKey: 'k', expectedVersion: 5, payload: { applicationId: 'a', acceptedTimeVersion: 3 } });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const facts = { demandId: 'd', applicationDemandId: 'd', demandVersion: 5, timeVersion: 3, applicationAcceptedDemandVersion: 5, applicationAcceptedTimeVersion: 3, serviceStartsAtEpochMs: 2_000_000, serviceExpiresAtEpochMs: 2_100_000, trustedNowEpochMs: 1_000_000, applicationId: 'a', applicationIsActive: true, applicationActorId: 'provider', demandKind: 'repair' };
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
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandId: 'another-demand' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, serviceExpiresAtEpochMs: 721 * 60 * 60 * 1000 + 1_000_000 }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, serviceExpiresAtEpochMs: 720 * 60 * 60 * 1000 + 1_000_000 }), true);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.3' }), true);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.31' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', errandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', errandFeeYuan: 'bad', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', errandFeeYuan: '12.30', acceptedErrandFeeYuan: 'bad' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, facts), true);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'errand', demandVersion: 7, applicationAcceptedDemandVersion: 5, errandFeeYuan: '12.30', acceptedErrandFeeYuan: '12.30' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'other' }), false);
  assert.equal(matchesCurrentSelectionFacts(parsed.value, { ...facts, demandKind: 'invalid' }), false);
  assert.match(REQUEST_SELECTION_BOUNDARY.evidence, /physical indexes/);
  assert.match(REQUEST_SELECTION_BOUNDARY.commissionLock, /30 CNY per-service cap/);
});
