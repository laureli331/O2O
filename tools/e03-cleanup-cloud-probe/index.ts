import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { runAccountIdentityCleanup } from '../../packages/shared/src/application/run-account-identity-cleanup';
import { resolveIdentityCleanupReceipt } from '../../packages/shared/src/application/resolve-identity-cleanup-receipt';
import { resolveQualifiedAccount } from '../../packages/shared/src/application/resolve-qualified-account';
import { createCloudBasePrivateAddressBookTransactionRunner } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';
import type { CloudBaseF09Transaction } from '../../apps/cloud-functions/src/adapters/private-address-book-cloudbase-transaction-runner';

export const environmentId = 'o2o-f09-pg-test-d2fdhy2c3aaa4c3a';
const binding = 'e03_ix_bind_probe';
const receipt = 'e03_ix_receipt_probe';
const facts = 'e03_cleanup_facts_probe';
const weekMs = 7 * 24 * 60 * 60 * 1000;
const digestPattern = /^[a-f0-9]{64}$/;
type Row = Record<string, unknown>;
type ProbeCollection = typeof binding | typeof receipt | typeof facts;

interface Session {
  collection(name: ProbeCollection): {
    add(data: Row): Promise<unknown>;
    doc(id: string): { get(): Promise<unknown>; update(data: Row): Promise<unknown>; remove(): Promise<unknown> };
  };
}

interface Transaction extends Session, CloudBaseF09Transaction {}
interface Database extends Session { startTransaction(): Promise<Transaction> }

function row(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function equalDigest(left: string, right: string) {
  return digestPattern.test(left) && digestPattern.test(right)
    && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

function result(value: unknown): Row {
  if (!row(value) || value.code) throw new Error('sdk-result-unconfirmed');
  return value;
}

async function read(session: Session, collection: ProbeCollection, id: string, transactional = false): Promise<Row | null> {
  let reply: unknown;
  try {
    reply = await session.collection(collection).doc(id).get();
  } catch (error) {
    if (row(error) && error.code === 'DOCUMENT_NOT_FOUND') return null;
    throw error;
  }
  if (row(reply) && reply.code === 'DOCUMENT_NOT_FOUND') return null;
  const { data } = result(reply);
  if (transactional ? data === null : Array.isArray(data) && data.length === 0) return null;
  const document: unknown = transactional ? data : Array.isArray(data) && data.length === 1 ? data[0] : null;
  if (!row(document) || document._id !== id) throw new Error('read-unconfirmed');
  return document;
}

async function insert(session: Session, collection: ProbeCollection, id: string, data: Row) {
  if (result(await session.collection(collection).add({ ...data, _id: id })).id !== id) {
    throw new Error('insert-unconfirmed');
  }
}

async function update(session: Session, collection: ProbeCollection, id: string, data: Row) {
  return result(await session.collection(collection).doc(id).update(data)).updated;
}

export function createProbe(config: {
  environment: string | undefined;
  runId: string;
  tokenDigest: string;
  authorizationExpiresAt: number;
  timerName: string;
}, openDatabase: () => Database, clock = Date.now) {
  const run = config.runId;
  const operationId = `${run}-unlink`;
  const expiredId = `${run}-expired`;
  const readyId = `${run}-ready`;
  const bindingId = `${run}-binding`;
  const qualificationId = `${run}-qualification`;
  const accountId = `${run}-account`;
  const reboundAccount = `${run}-rebound`;
  const principal = { appId: 'e03-synthetic-app', openId: run };
  const operation = { accountId, operationId, kind: 'withdraw-identity-consent' } as const;
  const forcedRollback = new Error('expected-probe-rollback');
  const owned = (record: Row | null) => record?.probeRun === run;
  const scoped = () => config.environment === environmentId && /^e03c-[0-9a-f]{32}$/.test(run);

  async function runUnlink(db: Database, now: number) {
    const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(db);
    const credential = randomBytes(32).toString('hex');
    const query = { credential, operationId };
    const lookup = (input: unknown, data: unknown, time = now) =>
      resolveIdentityCleanupReceipt(input, data, time, { sha256Hex: digest, equalDigest });
    const qualification = () => read(db, facts, qualificationId);
    const currentBinding = () => read(db, binding, bindingId);
    const currentReceipt = () => read(db, receipt, operationId);
    const qualified = () => resolveQualifiedAccount({
      expectedWechatAppId: principal.appId,
      readVerifiedWechatIdentity: async () => principal,
      findWechatAccountBindings: async () => {
        const current = await currentBinding();
        return owned(current) && current?.active === true ? [current] : [];
      },
      readAccountQualificationFacts: async (id) => id === accountId ? qualification() : null,
    });
    const publicBadge = async () => {
      const current = await qualification();
      return owned(current) && row(current?.identity) && current.identity.state === 'verified';
    };

    // The first insert reserves this run. A repeated test invocation cannot overwrite fixtures.
    await insert(db, facts, accountId, { probeRun: run, accountId, revision: 1 });
    await insert(db, binding, bindingId, { probeRun: run, ...principal, accountId, active: true, identityVersion: 1 });
    await insert(db, facts, qualificationId, {
      probeRun: run, accountId, identityVersion: 1, phoneVerification: 'verified',
      identity: { state: 'verified', completedYears: 25 },
    });

    const unlink = (rollback: boolean) => runAccountIdentityCleanup(operation, {
      runAtomic,
      async claimCleanup(transaction) {
        const current = await read(transaction, facts, qualificationId, true);
        if (!owned(current) || current?.accountId !== accountId || current.identityVersion !== 1) return 'rejected';
        if (current.completedOperationId === operationId && row(current.identity) && current.identity.state === 'expired') {
          return 'already-completed';
        }
        const owner = await read(transaction, binding, bindingId, true);
        return owned(owner) && owner?.accountId === accountId && owner.active === true && owner.identityVersion === 1
          ? 'claimed' : 'rejected';
      },
      async readAccountControl(transaction) {
        const control = await read(transaction, facts, accountId, true);
        return owned(control) ? control : null;
      },
      async updateAccountControlIfCurrent(transaction, id, expected, next) {
        const control = await read(transaction, facts, id, true);
        if (!owned(control) || control?.revision !== expected) return 0;
        return update(transaction, facts, id, { revision: next });
      },
      async applyCleanup(transaction) {
        if (await update(transaction, binding, bindingId, { active: false }) !== 1
          || await update(transaction, facts, qualificationId, {
            identity: { state: 'expired' }, completedOperationId: operationId,
          }) !== 1) return false;
        await insert(transaction, receipt, operationId, {
          probeRun: run, operationId, status: 'completed', credentialDigest: digest(credential),
          completedAtMs: now, expiresAtMs: now + weekMs,
        });
        if (rollback) throw forcedRollback;
        return true;
      },
    });

    const initiallyQualified = (await qualified()).kind === 'qualified' && await publicBadge();
    try {
      await unlink(true);
      throw new Error('rollback-not-exercised');
    } catch (error) {
      if (error !== forcedRollback) throw error;
    }
    const rolledBack = (await qualified()).kind === 'qualified' && await publicBadge()
      && await currentReceipt() === null && (await read(db, facts, accountId))?.revision === 1;
    const completed = await unlink(false) === 'completed';
    const unbound = (await qualified()).kind === 'identity-denied' && !await publicBadge();
    const replayed = await unlink(false) === 'already-completed'
      && (await read(db, facts, accountId))?.revision === 2;
    const saved = await currentReceipt();
    const statusOnly = JSON.stringify(lookup(query, saved)) === '{"status":"completed"}';
    const atExpiry = lookup(query, saved, now + weekMs - 1).status === 'completed'
      && lookup(query, saved, now + weekMs).status === 'unavailable';
    if (await update(db, binding, bindingId, { active: true, accountId: reboundAccount, identityVersion: 2 }) !== 1) {
      throw new Error('test-rebind-unconfirmed');
    }
    const onRebind = await qualified();
    const reboundDenied = onRebind.kind === 'qualification-denied'
      && lookup({ operationId }, saved).status === 'unavailable' && !await publicBadge();
    const wrongProofDenied = lookup({ operationId, credential: randomBytes(32).toString('hex') }, saved).status === 'unavailable';
    const checks = { initiallyQualified, rolledBack, completed, unbound, replayed, statusOnly, atExpiry, reboundDenied, wrongProofDenied };
    if (Object.values(checks).every(Boolean)) {
      await insert(db, receipt, expiredId, {
        operationId: expiredId, probeRun: run, status: 'completed', credentialDigest: digest(randomBytes(32).toString('hex')),
        completedAtMs: now - weekMs - 1000, expiresAtMs: now - 1000,
      });
      await insert(db, facts, readyId, { probeRun: run, receiptOperationId: operationId, expiredId });
    }
    return { ok: Object.values(checks).every(Boolean), checks };
  }

  async function expiry(db: Database, now: number, remove: boolean) {
    const ready = await read(db, facts, readyId);
    const active = await read(db, receipt, operationId);
    if (!owned(ready) || ready?.receiptOperationId !== operationId || ready.expiredId !== expiredId
      || !owned(active) || active?.operationId !== operationId
      || typeof active.expiresAtMs !== 'number' || active.expiresAtMs <= now) {
      return { ok: false, code: 'fixtures-unconfirmed' };
    }
    const expired = await read(db, receipt, expiredId);
    if (expired === null) return { ok: true, activePresent: true, expiredPresent: false, deleted: 0 };
    if (!owned(expired) || expired.operationId !== expiredId || expired.status !== 'completed'
      || typeof expired.expiresAtMs !== 'number' || !Number.isSafeInteger(expired.expiresAtMs) || expired.expiresAtMs > now) {
      return { ok: false, code: 'expired-fixture-unconfirmed' };
    }
    if (!remove) return { ok: true, activePresent: true, expiredPresent: true, deleted: 0 };
    const deletion = result(await db.collection(receipt).doc(expiredId).remove());
    if ((deletion.deleted !== 1 && deletion.deleted !== 0) || await read(db, receipt, expiredId) !== null
      || !owned(await read(db, receipt, operationId))) throw new Error('delete-unconfirmed');
    return { ok: true, activePresent: true, expiredPresent: false, deleted: deletion.deleted };
  }

  return async (event: unknown) => {
    if (!scoped() || !row(event)) return { ok: false, code: 'scope-rejected' };
    const now = clock();
    if (!Number.isSafeInteger(now) || now < weekMs || !Number.isSafeInteger(config.authorizationExpiresAt)
      || now >= config.authorizationExpiresAt) return { ok: false, code: 'authorization-expired' };
    // Timer input only activates the fixed run's expiry check. It cannot supply a time, ID or collection.
    const timer = event.Type === 'Timer' && event.TriggerName === config.timerName && config.timerName.length > 0;
    if (!timer && (typeof event.token !== 'string' || !digestPattern.test(event.token)
      || !equalDigest(digest(event.token), config.tokenDigest) || (event.mode !== 'run' && event.mode !== 'inspect'))) {
      return { ok: false, code: 'unauthorized' };
    }
    try {
      const db = openDatabase();
      return timer || event.mode === 'inspect' ? await expiry(db, now, timer) : await runUnlink(db, now);
    } catch (error) {
      const known = new Set(['sdk-result-unconfirmed', 'read-unconfirmed', 'insert-unconfirmed', 'delete-unconfirmed',
        'ACCOUNT_WRITE_CONTROL_UNCONFIRMED', 'ACCOUNT_IDENTITY_CLEANUP_UNCONFIRMED']);
      return { ok: false, code: error instanceof Error && known.has(error.message) ? error.message : 'probe-unconfirmed' };
    }
  };
}
