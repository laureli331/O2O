import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createIdentityWithdrawalEvent } from '../../apps/cloud-functions/src/entrypoints/identity-withdrawal-event';
import { protectIdentityWithdrawal } from '../../apps/cloud-functions/src/adapters/identity-withdrawal-envelope';
import { createCloudBaseIdentityReceiptSweep, createCloudBaseIdentityWithdrawal,
  sp09BindingDocumentId, type CloudBaseIdentityDatabase, type CloudBaseIdentityTransaction,
} from '../../apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase';
import { createCloudBasePrivateAddressBookTransactionRunner } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import { requireSingleDocumentAddReceipt } from '../../apps/cloud-functions/src/adapters/cloudbase-add-result';
import { collections, environmentId } from './index';

const hex = /^[a-f0-9]{64}$/;
const timer = 'sp09ReceiptCadence';
export const cadenceCollection = 'e03_sp09_cadence_receipts';

export function createProtectedLiveIsolation<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>, runtime: Parameters<typeof createLiveIsolation<T>>[1],
  config: Parameters<typeof createLiveIsolation<T>>[2] & { envelopePrivateKeyPem: string },
  report: (aggregate: object) => void, clock = Date.now,
) {
  const handle = createLiveIsolation(db, runtime, config, report, clock);
  const protectedEvent = protectIdentityWithdrawal(config.envelopePrivateKeyPem, async event => {
    if (row(event) && event.Type === 'Timer') return { status: 'unavailable' };
    return handle(event);
  });
  return async (event: unknown) => row(event) && event.Type === 'Timer' && event.TriggerName === timer
    ? handle(event)
    : protectedEvent(event);
}

export function createLiveIsolation<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>, runtime: {
    environment: string | undefined; appId: string; getWechatContext: () => unknown;
  }, config: { run: string; operatorDigest: string; signingKey: string; expiresAt: number; releaseAt: number },
  report: (aggregate: object) => void, clock = Date.now,
) {
  const valid = runtime.environment === environmentId && /^wx[0-9a-f]{16}$/.test(runtime.appId)
    && /^[a-f0-9]{32}$/.test(config.run) && hex.test(config.operatorDigest) && hex.test(config.signingKey)
    && Number.isSafeInteger(config.expiresAt) && Number.isSafeInteger(config.releaseAt) && config.expiresAt > config.releaseAt;
  const gateId = `sp09-live-${config.run}`;
  const backlogId = `${gateId}-backlog`;
  const dueId = `${gateId}-due`;
  const activeId = `${gateId}-active`;
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(db);

  return async (event: unknown) => {
    const now = clock();
    if (!valid || !Number.isSafeInteger(now) || now >= config.expiresAt || !row(event)) return { status: 'unavailable' };
    const context = runtime.getWechatContext();
    const principal = row(context) && context.APPID === runtime.appId && typeof context.OPENID === 'string' && context.OPENID !== ''
      ? { appId: runtime.appId, openId: createHmac('sha256', Buffer.from(config.signingKey, 'hex'))
        .update(JSON.stringify([config.run, context.APPID, context.OPENID])).digest('hex') } : null;

    if (event.Type === 'Timer' && event.TriggerName === timer && !principal) {
      try {
        const metrics = await createCloudBaseIdentityReceiptSweep(scopedCadence(now), cadenceCollection, () => now)();
        report({ event: 'SP09_RECEIPT_CADENCE', run: config.run, occurredAtMs: now, ...metrics });
        if (metrics.alert) report({ event: 'SP09_RECEIPT_BACKLOG_OVER_10M', run: config.run, backlogMs: metrics.backlogMs });
        return { status: 'checked', ...metrics };
      } catch { return { status: 'unavailable' }; }
    }

    if (event.mode === 'seed-cadence') {
      if (principal || !authorized(event.token)) return { status: 'unavailable' };
      try {
        await runAtomic(async tx => {
          for (const [id, expiresAtMs] of [[backlogId, now - 11 * 60_000], [dueId, now], [activeId, config.expiresAt + 60_000]] as const) {
            await insert(tx, cadenceCollection, { _id: id, operationId: id, run: config.run, status: 'completed', expiresAtMs });
          }
        });
        return { status: 'seeded' };
      } catch { return { status: 'unavailable' }; }
    }

    if (!principal) return { status: 'unavailable' };
    const accountId = `sp09-test-${principal.openId}`;
    try {
      if (event.mode === 'enroll') {
        if (!authorized(event.token)) return { status: 'rejected' };
        await runAtomic(async tx => {
          await insert(tx, collections.controls, { _id: gateId, accountId });
          await insert(tx, collections.controls, { _id: accountId, accountId, revision: 1 });
          await insert(tx, collections.bindings, { _id: sp09BindingDocumentId(principal), ...principal, accountId, active: true });
          await insert(tx, collections.qualifications, { _id: accountId, accountId, identityVersion: 1, phoneVerification: 'verified',
            identity: { state: 'verified', completedYears: 25 } });
        });
        return { status: 'enrolled' };
      }
      const gate = await db.collection(collections.controls).doc(gateId).get();
      if (!row(gate) || gate.code || !Array.isArray(gate.data) || gate.data.length !== 1
        || !row(gate.data[0]) || gate.data[0].accountId !== accountId) return { status: 'unavailable' };
      const scoped = createCloudBaseIdentityWithdrawal(db, collections, {
        expectedWechatAppId: runtime.appId, readVerifiedWechatIdentity: async () => principal, clock,
      });
      return await createIdentityWithdrawalEvent(scoped.dependencies, config.signingKey)(event);
    } catch { return { status: 'unavailable' }; }
  };

  function authorized(token: unknown) {
    return typeof token === 'string' && hex.test(token) && timingSafeEqual(
      createHash('sha256').update(token).digest(), Buffer.from(config.operatorDigest, 'hex'),
    );
  }

  function scopedCadence(now: number): CloudBaseIdentityDatabase<T> {
    return { command: db.command, startTransaction: () => db.startTransaction(), collection(name) {
      if (name !== cadenceCollection) throw new Error('fixture-scope');
      const table = db.collection(name);
      return { add: value => table.add(value), doc: id => table.doc(id), where(match) {
        const query = table.where({ ...match, run: config.run });
        return { get: () => query.get(), limit: n => query.limit(n), orderBy: (key, direction) => query.orderBy(key, direction),
          async remove() {
            if ((match._id !== dueId && match._id !== backlogId) || (match._id === backlogId && now < config.releaseAt)) {
              throw new Error('synthetic-deletion-delay');
            }
            return query.remove();
          } };
      } };
    } };
  }
}

async function insert(tx: CloudBaseIdentityTransaction, name: string, value: Record<string, unknown>) {
  if (requireSingleDocumentAddReceipt(await tx.collection(name).add(value), 'transaction').documentId !== value._id) {
    throw new Error('fixture-insert');
  }
}

function row(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
