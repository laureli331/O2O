'use strict';
const assert = require('node:assert/strict');
const { join } = require('node:path');
const test = require('node:test');
const { buildSync } = require('esbuild');

const { outputFiles: [bundle] } = buildSync({ stdin: { resolveDir: join(__dirname, '..'), contents: `
  export * from './apps/cloud-functions/src/entrypoints/request-writes-local.ts';
  export * from './packages/shared/src/application/run-new-qualified-request-command.ts';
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
const { createLocalRequestWriteEntrypoint } = loaded.exports;
const qualification = { accountId: 'account-a', phoneVerification: 'verified', identity: { state: 'verified', completedYears: 26 } };
function harness(facts) {
  const seen = [];
  const handler = createLocalRequestWriteEntrypoint({ expectedWechatAppId: 'wx1234567890abcdef', expectedEnvironmentId: 'env-a',
    readVerifiedInvocation: () => facts, expectedAccountWriteControlCollection: 'controls',
    readVerifiedWechatIdentity: async () => ({ appId: 'wx1234567890abcdef', openId: 'openid' }),
    runAtomic: async (work) => work({}), findWechatAccountBindingsForWrite: async (_tx, identity) => [{ ...identity, accountId: 'account-a' }],
    readAccountQualificationForWrite: async () => qualification, readAccountControl: async () => ({ accountId: 'account-a', revision: 0 }),
    updateAccountControlIfCurrent: async () => 1,
    persist: async (_tx, accountId, command) => { seen.push([accountId, command.kind]); return 'ok'; } });
  return { handler, seen };
}
const verified = { source: 'wechat-mini-program', appId: 'wx1234567890abcdef', environmentId: 'env-a', openId: 'openid' };
const commands = [
  { protocolVersion: 1, requestId: 'r1', objectId: 'd1', operationKey: 'k1', operation: 'repair.publish', payload: { title: '社区服务', description: '请帮忙处理', business: 'repair', repairCategory: '家电', community: '幸福社区', imageAssetIds: [], startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T16:00' } },
  { protocolVersion: 1, requestId: 'r2', objectId: 'd2', operationKey: 'k2', operation: 'errand.publish', payload: { title: '社区服务', description: '请帮忙处理', taskType: '取送物品', community: '幸福社区', serviceFeeYuan: '12.30', attachmentAssetIds: [], pickupAddress: '小区驿站', deliveryAddress: '幸福社区东门', startDateTime: '2026-12-21T16:00', endDateTime: '2026-12-22T16:00' } },
  { protocolVersion: 1, requestId: 'r3', objectId: 'd1', operationKey: 'k3', operation: 'repair.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1 } },
  { protocolVersion: 1, requestId: 'r4', objectId: 'd2', operationKey: 'k4', operation: 'errand.apply', expectedVersion: 1, payload: { acceptedTimeVersion: 1, acceptedServiceFeeYuan: '10', advanceTerms: { willingToAdvance: false } } },
];
test('rejects unverified invocation before persistence', async () => {
  const f = harness({ ...verified, environmentId: 'wrong' });
  assert.deepEqual(await f.handler(commands[0], {}), { status: 'rejected', code: 'unverified-invocation' });
  assert.equal(f.seen.length, 0);
});
test('verified invocation sends all four parsed operations through shared gate', async () => {
  const f = harness(verified);
  for (const command of commands) {
    const result = await f.handler(command, {});
    assert.equal(result.status, 'succeeded', `${command.operation}: ${JSON.stringify(result)}`);
  }
  assert.deepEqual(f.seen.map((row) => row[1]), ['repair-publication', 'errand-publication', 'application', 'application']);
});
