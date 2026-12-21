'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { ENVIRONMENT_ID, run } = require('./sp08-selection-acceptance-probe.cjs');
const { requireSingleDocumentAddReceipt } = require('../apps/cloud-functions/src/adapters/cloudbase-add-result.ts');
const {
  CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN,
  createCloudBasePrivateAddressBookTransactionRunner,
} = require('../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner.ts');
const { dependencies } = require('../apps/cloud-functions/package.json');

const sdkName = '@cloudbase/node-sdk';
const expectedSdk = dependencies[sdkName];
const hex64 = /^[a-f0-9]{64}$/;
const hex32 = /^[a-f0-9]{32}$/;
const duplicateCode = 'DATABASE_DUPLICATE_WRITE';
const logicalConflict = new Error(duplicateCode);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const cloudBaseCodes = new Set([
  duplicateCode, 'DATABASE_COLLECTION_NOT_EXIST', 'DATABASE_INVALID_OPERRATOR',
  'DATABASE_PERMISSION_DENIED', 'DATABASE_REQUEST_FAILED', 'DATABASE_RESOURCE_ISOLATED',
  'DATABASE_TIMEOUT', 'DATABASE_TRANSACTION_CONFLICT', 'DATABASE_TRANSACTION_FAIL',
]);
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

function ownValue(source, key) {
  if (!source || typeof source !== 'object') return undefined;
  try {
    return Object.getOwnPropertyDescriptor(source, key)?.value;
  } catch {
    return undefined;
  }
}

function captureCloudBaseFields(step, value) {
  const code = ownValue(value, 'code');
  const requestId = ownValue(value, 'requestId') ?? ownValue(value, 'RequestId');
  if (code && code !== 'CLOUDBASE_ADD_UNCONFIRMED') {
    step.cloudBaseCode = cloudBaseCodes.has(code) ? code : 'unrecognized';
  }
  if (typeof requestId === 'string' && uuid.test(requestId)) step.requestId = requestId;
  return value;
}

async function runWithCloudBase(db, runId, log, verifySameRound) {
  const operations = [];

  async function inspect(details, work) {
    const step = { ...details, status: 'ok', transactionOutcome: 'not-applicable' };
    operations.push(step);
    try {
      return await work(value => captureCloudBaseFields(step, value));
    } catch (error) {
      step.status = 'failed';
      captureCloudBaseFields(step, error);
      if (safeErrors.has(error?.message)) step.probeCode = error.message;
      if (!step.cloudBaseCode && error?.code === 'CLOUDBASE_ADD_UNCONFIRMED') step.probeCode = error.code;
      throw error;
    }
  }

  async function runAtomic(work, phase) {
    const firstStep = operations.length;
    let transactionOutcome = 'unknown';
    let workFailure;
    const lifecycle = (operation, call) => inspect({ phase, operation }, async capture => capture(await call()));
    const runner = createCloudBasePrivateAddressBookTransactionRunner({
      async startTransaction() {
        const transaction = await lifecycle('database.startTransaction', () => db.startTransaction());
        if (transaction === null || typeof transaction !== 'object' || Array.isArray(transaction)) return transaction;
        return new Proxy(transaction, {
          get(target, key) {
            const value = Reflect.get(target, key, target);
            if (typeof value !== 'function') return value;
            if (key === 'commit') return () => lifecycle('database.commitTransaction', () => value.call(target));
            if (key === 'rollback') return () => lifecycle('database.abortTransaction', () => value.call(target));
            return value.bind(target);
          },
        });
      },
    });
    try {
      await runner(async transaction => {
        try {
          await work(transaction);
        } catch (error) {
          workFailure = { error };
          throw error;
        }
      });
      transactionOutcome = 'committed';
    } catch (error) {
      // The shared runner rethrows the original callback error only after confirming rollback.
      if (workFailure && error === workFailure.error) {
        transactionOutcome = 'rolled-back';
      } else {
        const terminalStep = operations.at(-1);
        terminalStep.status = 'failed';
        terminalStep.probeCode = CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN;
      }
      throw error;
    } finally {
      for (const step of operations.slice(firstStep)) step.transactionOutcome = transactionOutcome;
    }
  }

  try {
    return await run(db, runId, {
      inspect,
      runAtomic,
      requireAddReceipt: requireReceipt,
      normalizeAddError: error => error?.code === duplicateCode ? logicalConflict : error,
      isLogicalConflict: error => error === logicalConflict,
      retainRunMarker: true,
      verifySameRound,
    });
  } finally {
    if (operations.length > 0) log(JSON.stringify({ event: 'fr00-20-database-diagnostics', operations }));
  }
}

function createEntry({ config, loadSdk = require, now = Date.now, execute = runWithCloudBase, log = console.info, verifySameRound = true }) {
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
      return await execute(db, config.runId, log, verifySameRound);
    } catch (error) {
      return {
        ok: false,
        code: error?.code === CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN ? error.code
          : safeErrors.has(error?.message) ? error.message : 'probe-outcome-unconfirmed',
      };
    }
  };
}

const config = {
  tokenDigest: process.env.FR00_20_TOKEN_DIGEST,
  runId: process.env.FR00_20_RUN_ID,
  expiresAt: Number(process.env.FR00_20_EXPIRES_AT),
};
const main = createEntry({ config });
// The deployed handler selects the scenario. An invocation cannot opt out of the conflict check.
const verifySecondRoundAndRollback = createEntry({ config, verifySameRound: false });
module.exports = { createEntry, main, verifySecondRoundAndRollback };
