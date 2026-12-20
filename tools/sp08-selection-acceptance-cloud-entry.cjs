'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { ENVIRONMENT_ID, run } = require('./sp08-selection-acceptance-probe.cjs');
const { requireSingleDocumentAddReceipt } = require('../apps/cloud-functions/src/adapters/cloudbase-add-result.ts');
const {
  createCloudBasePrivateAddressBookTransactionRunner,
} = require('../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts');
const { dependencies } = require('../apps/cloud-functions/package.json');

const sdkName = '@cloudbase/node-sdk';
const expectedSdk = dependencies[sdkName];
const hex64 = /^[a-f0-9]{64}$/;
const hex32 = /^[a-f0-9]{32}$/;
const duplicateCode = 'DATABASE_DUPLICATE_WRITE';
const logicalConflict = new Error(duplicateCode);
const safeErrors = new Set([
  'run-id-collision', 'read-unconfirmed', 'read-id-mismatch', 'insert-id-mismatch',
  'commit-readback-unconfirmed', 'logical-unique-index-not-enforced', 'winning-trade-changed',
  'second-round-unconfirmed', 'rollback-unconfirmed', 'rollback-readback-present',
  'cleanup-ownership-unconfirmed', 'cleanup-remove-unconfirmed', 'cleanup-readback-present',
]);

function tokenMatches(token, digest) {
  if (typeof token !== 'string' || !hex64.test(token) || typeof digest !== 'string' || !hex64.test(digest)) return false;
  return timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(digest, 'hex'));
}

function requireReceipt(result, mode) {
  if (result?.code === duplicateCode) throw logicalConflict;
  return requireSingleDocumentAddReceipt(result, mode);
}

function runWithCloudBase(db, runId) {
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(db);
  return run(db, runId, {
    runAtomic: work => runAtomic(transaction => work({
      collection(name) {
        const collection = transaction.collection(name);
        return {
          async add(document) {
            try { return await collection.add(document); }
            catch (error) {
              if (error?.code === duplicateCode) throw logicalConflict;
              throw error;
            }
          },
        };
      },
    })),
    requireAddReceipt: requireReceipt,
    isLogicalConflict: error => error === logicalConflict,
    retainRunMarker: true,
  });
}

function createEntry({ config, loadSdk = require, now = Date.now, execute = runWithCloudBase }) {
  return async function main(event) {
    const time = now();
    if (!event || typeof event !== 'object' || Array.isArray(event)
      || Object.keys(event).some(key => !['token', 'tcbContext'].includes(key))
      || !Object.hasOwn(event, 'token') || !tokenMatches(event.token, config.tokenDigest)
      || typeof config.runId !== 'string' || !hex32.test(config.runId)
      || !Number.isSafeInteger(config.expiresAt) || config.expiresAt <= time
      || config.expiresAt - time > 30 * 60 * 1000) return { ok: false, code: 'probe-unauthorized' };

    try {
      const sdk = loadSdk(sdkName);
      const { version } = loadSdk(sdkName + '/package.json');
      const { TCB_ENV, SCF_NAMESPACE } = sdk.getCloudbaseContext();
      const environment = TCB_ENV || SCF_NAMESPACE;
      if (environment !== ENVIRONMENT_ID || (TCB_ENV && SCF_NAMESPACE && TCB_ENV !== SCF_NAMESPACE)
        || version !== expectedSdk) return { ok: false, code: 'runtime-mismatch' };

      const db = sdk.init({ env: ENVIRONMENT_ID }).database();
      return await execute(db, config.runId);
    } catch (error) {
      return {
        ok: false,
        code: error?.code === 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN' ? error.code
          : safeErrors.has(error?.message) ? error.message : 'probe-outcome-unconfirmed',
      };
    }
  };
}

const main = createEntry({
  config: {
    tokenDigest: process.env.FR00_20_TOKEN_DIGEST,
    runId: process.env.FR00_20_RUN_ID,
    expiresAt: Number(process.env.FR00_20_EXPIRES_AT),
  },
});
module.exports = { createEntry, main };
