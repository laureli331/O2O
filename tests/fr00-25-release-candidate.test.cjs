'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, readdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { buildCandidatePackages } = require('../tools/fr00-25-release/build.cjs');
const budget = require('../tools/fr00-25-release/budget.cjs');
const { calculateNotificationRouteBudget } = require('../tools/fr00-69-notification-route-budget.cjs');

test('FR00-25/29/62/67 builds isolated candidates that fail closed by default', async () => {
  const root = mkdtempSync(join(tmpdir(), 'o2o-fr00-25-package-test-'));
  const output = buildCandidatePackages(root);
  const manifest = JSON.parse(readFileSync(join(output, 'candidate-manifest.json'), 'utf8'));
  assert.equal(manifest.deployable, false);
  assert.equal(manifest.cloudOperationsAuthorized, false);
  assert.deepEqual(manifest.budget, budget);
  assert.equal(manifest.budgetScope, 'historical-FR00-25-only');
  assert.deepEqual(manifest.candidateBudget, { routes: 4, packages: 5, denials: 7, warm: 3,
    invocations: 88, sdk: 742, expectedOperations: 1040, reserveOperations: 1046 });
  assert.equal(manifest.inboxBudgetScope, 'historical-FR00-68-only');
  assert.deepEqual(manifest.notificationRouteBudget, calculateNotificationRouteBudget());
  assert.deepEqual(manifest.packages.map(({ name }) => name), ['fr00Tx02Submit25', 'fr00Tx02Query25', 'fr00Tx02Notice25', 'fr00Tx02Write29', 'fr00Tx02WriteQuery62',
    'fr00Tx02WithdrawNotice67', 'fr00Tx02WithdrawNoticeQuery67', 'fr00Tx02WithdrawNoticeRead67',
    'fr00InboxList68', 'fr00InboxRead68', 'fr00InboxReadQuery68', 'fr00NotificationRouter69', 'fr00ApiGateway70', 'fr00RepairApiGateway71']);
  const database = { startTransaction() { assert.fail('unverified invocation must not access the database'); } };
  const options = {
    readVerifiedInvocation: (value) => value,
    readVerifiedInternalInvocation: (value) => value,
    nowMilliseconds: () => 100,
    recovery: { runReadOnly() { assert.fail('unverified invocation must not open the recovery view'); } },
  };

  for (const target of manifest.packages) {
    const directory = join(output, target.name);
    assert.deepEqual(readdirSync(directory).sort(), ['index.js', 'package.json']);
    const bundle = require(join(directory, 'index.js'));
    for (const [file, hash] of Object.entries(target.files)) {
      assert.equal(createHash('sha256').update(readFileSync(join(directory, file))).digest('hex'), hash);
    }
    assert.equal(require(join(directory, 'package.json')).dependencies['@cloudbase/node-sdk'],
      require('../apps/cloud-functions/package.json').dependencies['@cloudbase/node-sdk']);
    assert.deepEqual(await bundle.main({ scope: 'tx02-notice-consume', appId: 'wx2414399d423dfb65' }),
      { status: 'rejected', code: 'runtime-verification-unavailable' });
    const environmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
    if (target.name === 'fr00RepairApiGateway71') {
      assert.throws(() => bundle.bindLocalRuntime(database, { ...options, collections: { idempotency: 'i' } },
        { collections: { idempotency: 'i' }, repair: { collections: {} }, query: {}, selection: {} }), /REPAIR_GATEWAY_INVALID_CONFIGURATION/);
      continue;
    }
    if (target.name === 'fr00ApiGateway70') {
      const gateway = bundle.bindLocalRuntime(database, { ...options, control: {}, cursorKey: 'synthetic-test-key-32-bytes-or-more',
        pageSize: 2, scanLimit: 10, collections: { demands: 'd', applications: 'a', applicationRevisions: 'ar',
          revisions: 'r', rounds: 'rd', outbox: 'sp08_tx02_local_outbox', notices: 'sp08_tx02_local_notices', idempotency: 'i' } });
      const response = await gateway.http('POST', '/api/v1/notification/list', '{}', null);
      assert.equal(response.statusCode, 400);
      assert.deepEqual(JSON.parse(response.body), { error: { code: 'INVALID_REQUEST_ENVELOPE' } });
      continue;
    }
    if (target.name === 'fr00NotificationRouter69') {
      const router = bundle.bindLocalRuntime(database, { ...options, control: {}, cursorKey: 'synthetic-test-key-32-bytes-or-more',
        pageSize: 2, scanLimit: 10, collections: { demands: 'd', applications: 'a', applicationRevisions: 'ar',
          revisions: 'r', rounds: 'rd', outbox: 'sp08_tx02_local_outbox', notices: 'sp08_tx02_local_notices', idempotency: 'i' } });
      assert.equal(await router.cloud(null, null), null);
      assert.deepEqual(await router.http('GET', '/api/v1/notification/list',
        { protocolVersion: 1, requestId: 'r', objectId: 'me', operation: 'list', payload: {} }, null),
      { status: 'rejected', requestId: 'r', error: { category: 'invalid-input', code: 'INVALID_OBJECT', requestId: 'r' } });
      continue;
    }
    if (target.name.startsWith('fr00Inbox')) {
      const handle = bundle.bindLocalRuntime(database, { ...options, cursorKey: 'synthetic-test-key-32-bytes-or-more',
        pageSize: 2, scanLimit: 10, collections: { demands: 'd', applications: 'a', applicationRevisions: 'ar',
          revisions: 'r', rounds: 'rd', outbox: 'sp08_tx02_local_outbox', notices: 'sp08_tx02_local_notices', idempotency: 'i' },
        ...(target.name === 'fr00InboxRead68' ? { control: {} } : {}) });
      assert.deepEqual(await handle(null, null), { kind: 'forbidden' });
      continue;
    }
    if (target.name.startsWith('fr00Tx02WithdrawNotice')) {
      const handle = bundle.bindLocalRuntime(database, { ...options, collections: {
        demands: 'd', applications: 'a', applicationRevisions: 'ar', revisions: 'r', rounds: 'rd', outbox: 'o', notices: 'n',
      } });
      assert.deepEqual(await handle('invalid', null), { status: 'rejected', code: 'unverified-invocation' });
      continue;
    }
    if (target.name === 'fr00Tx02WriteQuery62') {
      let attempts = 0;
      const query = bundle.bindLocalRuntime({
        readVerifiedInvocation: (value) => value,
        runReadOnly() { attempts += 1; throw new Error('synthetic private diagnostic'); },
        findBindingsForRead() { assert.fail('unexpected binding read'); },
        idempotencyCollection: 'i', sha256Utf8Hex: (text) => createHash('sha256').update(text).digest('hex'),
      });
      const valid = { environmentId, appId: 'wx2414399d423dfb65', openId: 'synthetic', source: 'wechat-mini-program' };
      const command = { protocolVersion: 1, requestId: 'q', operationKey: 'q', objectId: 'q', operation: 'repair.apply',
        expectedVersion: 1, payload: { acceptedTimeVersion: 1 } };
      assert.deepEqual(await query(command, { ...valid, environmentId: 'wrong' }), { kind: 'forbidden' });
      assert.equal(attempts, 0);
      assert.deepEqual(await query(command, valid), { kind: 'unknown' });
      assert.equal(attempts, 1);
      continue;
    }
    if (target.name === 'fr00Tx02Write29') {
      let attempts = 0;
      const writeDb = { startTransaction() { attempts += 1; throw new Error('must not access database'); } };
      const writeOptions = { ...options, expectedEnvironmentId: environmentId };
      const writeHandle = bundle.bindLocalRuntime(writeDb, { demands: 'd', demandPrivate: 'dp', applications: 'a', applicationPrivate: 'ap', idempotency: 'i' },
        { nowMilliseconds: () => 1, nowEpochMilliseconds: () => 1, toEpochMilliseconds: () => 1 }, (text) => createHash('sha256').update(text).digest('hex'), writeOptions);
      assert.deepEqual(await writeHandle({}, { environmentId: 'wrong-env', appId: 'wx2414399d423dfb65', openId: 'synthetic', source: 'wechat-mini-program' }),
        { status: 'rejected', code: 'unverified-invocation' });
      assert.deepEqual(await writeHandle({}, { environmentId, appId: 'wx2414399d423dfb65', openId: 'synthetic', source: 'wechat-mini-program' }),
        { status: 'rejected', code: 'invalid-command' });
      assert.equal(attempts, 0);
      continue;
    }
    const handle = bundle.bindLocalRuntime(database, options);
    assert.deepEqual(await handle({ scope: 'tx02-notice-consume' }, null), { status: 'rejected', code: 'unverified-invocation' });
    if (target.name === 'fr00Tx02Notice25') {
      assert.deepEqual(await handle('malformed', { environmentId, scope: 'tx02-notice-consume' }),
        { status: 'rejected', code: 'invalid-intent-id' });
      let attempts = 0;
      const unavailable = bundle.bindLocalRuntime({ startTransaction() { attempts += 1; throw new Error('private database diagnostic'); } }, options);
      assert.deepEqual(await unavailable(`sel_outbox_${'a'.repeat(64)}`, { environmentId, scope: 'tx02-notice-consume' }),
        { status: 'unknown' });
      assert.equal(attempts, 1);
    } else {
      assert.deepEqual(await handle(null, { environmentId, appId: 'wx2414399d423dfb65', openId: 'synthetic', source: 'wechat-mini-program' }),
        { status: 'rejected', code: 'invalid-command' });
    }
  }
});

test('FR00-25 prices the bounded call matrix with margin and a zero cash ceiling', () => {
  assert.deepEqual(budget.calls, { submit: 32, query: 32, notice: 20 });
  assert.equal(budget.totalCalls, 84);
  assert.equal(budget.limits.maxCashYuan, 0);
  assert.equal(budget.limits.postgresBillingBuckets, Math.ceil(budget.limits.windowMinutes / 5) + 2);
  assert.equal(budget.estimatedPointsRoundedUp, 157);
  assert.equal(budget.limits.resourcePointReserve, 200);
});
