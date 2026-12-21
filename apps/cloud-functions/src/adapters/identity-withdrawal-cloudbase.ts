import { createIdempotencyDocumentId } from '../../../../packages/shared/src/contracts/idempotency';
import type { VerifiedWechatIdentity } from '../../../../packages/shared/src/application/resolve-account-identity';
import type { AccountWriteControlStore } from '../../../../packages/shared/src/application/claim-account-write-control';
import { identityReceiptLifetimeMs, type IdentityWithdrawalDependencies, type IdentityWithdrawalIntent } from '../entrypoints/identity-withdrawal-event';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import type { CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { createCloudBasePrivateAddressBookTransactionRunner, type CloudBaseF09Transaction } from './private-address-book-cloudbase-transaction-runner';
import { sha256Utf8Hex } from './sha256-utf8';

export const sp09IdentityCollections = {
  bindings: 'sp09_wechat_bindings',
  controls: 'sp09_account_controls',
  qualifications: 'sp09_identity_qualifications',
  freeAi: 'sp09_free_ai_dedup_months',
  receipts: 'sp09_identity_cleanup_results',
} as const;

type Collections = Record<keyof typeof sp09IdentityCollections, string>;
type Row = Record<string, unknown>;

interface Document {
  get(): Promise<unknown>;
  update(data: Row): Promise<unknown>;
  set(data: Row): Promise<unknown>;
  remove(): Promise<unknown>;
}

interface Query {
  orderBy(key: string, direction: 'asc'): Query;
  limit(count: number): Query;
  get(): Promise<unknown>;
  remove(): Promise<unknown>;
}

interface Session {
  collection(name: string): {
    doc(id: string): Document;
    add(data: Row): Promise<unknown>;
    where(match: Row): Query;
  };
}

export interface CloudBaseIdentityTransaction extends Session, CloudBaseF09Transaction {}
export interface CloudBaseIdentityDatabase<T extends CloudBaseIdentityTransaction> extends Session {
  readonly command: { lte(value: number): unknown };
  startTransaction(): Promise<T>;
}

export function sp09BindingDocumentId(identity: VerifiedWechatIdentity) {
  return sha256Utf8Hex(JSON.stringify(['sp09.wechat-binding', 1, identity.appId, identity.openId]));
}

export function sp09FreeAiMonthDocumentId(subject: string, month: string) {
  return sha256Utf8Hex(JSON.stringify(['sp09.free-ai-month', 1, subject, month]));
}

/** Common SP09 document access for withdrawal and authorized business transactions. */
export function createCloudBaseSp09AccountAccess<T extends {
  collection(name: string): { doc(id: string): { get(): Promise<unknown>; update(data: Row): Promise<unknown> } };
}>(
  collections: Pick<Collections, 'bindings' | 'controls' | 'qualifications'>,
) {
  const control = (tx: T, accountId: string) => read(tx, collections.controls, accountId, true);
  const writeControl: AccountWriteControlStore<T> = {
    readAccountControl: control,
    async updateAccountControlIfCurrent(tx, accountId, expected, next) {
      const current = await control(tx, accountId);
      if (current?.accountId !== accountId || current.revision !== expected) return 0;
      return response(await tx.collection(collections.controls).doc(accountId).update({ revision: next })).updated;
    },
  };

  async function readBinding(session: CloudBaseDocumentReadPort, principal: VerifiedWechatIdentity, transaction: boolean) {
    const item = await read(session, collections.bindings, sp09BindingDocumentId(principal), transaction);
    return item?.active === true ? [item] : [];
  }

  return {
    writeControl,
    readBinding,
    readQualification: (session: T, accountId: string, transaction: boolean) =>
      read(session, collections.qualifications, accountId, transaction),
  };
}

export function createCloudBaseIdentityWithdrawal<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>,
  collections: Collections,
  identity: Pick<IdentityWithdrawalDependencies<T>, 'expectedWechatAppId' | 'readVerifiedWechatIdentity' | 'clock'>,
) {
  if (new Set(Object.values(collections)).size !== 5 || Object.values(collections).some(name => !/^[a-z][a-z0-9_]*$/.test(name))) {
    throw new Error('SP09_IDENTITY_COLLECTIONS_INVALID');
  }
  const runAtomic = createCloudBasePrivateAddressBookTransactionRunner(db);
  const { writeControl, readBinding, readQualification } = createCloudBaseSp09AccountAccess<Session>(collections);

  function transactionPorts(intent: IdentityWithdrawalIntent) {
    const id = createIdempotencyDocumentId({ trustedScope: intent.accountId,
      operation: 'withdraw-identity-consent', operationKey: intent.operationId }, sha256Utf8Hex);
    if (!id.ok) throw new Error('SP09_IDENTITY_RECEIPT_ID_INVALID');
    const claimId = id.documentId;
    return {
      ...writeControl,
      runAtomic,
      async claimCleanup(tx: T) {
        const previous = await read(tx, collections.receipts, claimId, true);
        if (previous) {
          return previous.operationId === intent.operationId && previous.credentialDigest === intent.credentialDigest
            && previous.status === 'completed' ? 'already-completed' as const : 'rejected' as const;
        }
        const principal = await identity.readVerifiedWechatIdentity();
        if (!principal || typeof principal !== 'object' || !('appId' in principal) || !('openId' in principal)
          || principal.appId !== identity.expectedWechatAppId || typeof principal.openId !== 'string') return 'rejected' as const;
        const [linked] = await readBinding(tx, { appId: identity.expectedWechatAppId, openId: principal.openId }, true);
        const current = await read(tx, collections.qualifications, intent.accountId, true);
        return linked?.accountId === intent.accountId && linked.appId === principal.appId && linked.openId === principal.openId
          && current?.accountId === intent.accountId && current.identityVersion === intent.identityVersion
          && row(current.identity) && current.identity.state === 'verified' ? 'claimed' as const : 'rejected' as const;
      },
      async applyCleanup(tx: T) {
        const current = await read(tx, collections.qualifications, intent.accountId, true);
        if (current?.accountId !== intent.accountId || current.identityVersion !== intent.identityVersion) return false;
        const now = identity.clock();
        if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - identityReceiptLifetimeMs) return false;
        if (current.freeAiDedupSubject !== undefined) {
          if (typeof current.freeAiDedupSubject !== 'string' || !/^[0-9a-f]{64}$/.test(current.freeAiDedupSubject)) return false;
          const month = new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);
          const freeId = sp09FreeAiMonthDocumentId(current.freeAiDedupSubject, month);
          const usage = await read(tx, collections.freeAi, freeId, true);
          if (usage !== null && (usage.month !== month || usage.subject !== current.freeAiDedupSubject
            || response(await tx.collection(collections.freeAi).doc(freeId).remove()).deleted !== 1)) return false;
        }
        // Replace the qualification record so age and evidence fields cannot survive a shallow update.
        const replacement = response(await tx.collection(collections.qualifications).doc(intent.accountId).set({
          accountId: intent.accountId, identityVersion: intent.identityVersion, phoneVerification: current.phoneVerification,
          identity: { state: 'expired' },
        }));
        if (replacement.updated !== 1) return false;
        const added = requireSingleDocumentAddReceipt(await tx.collection(collections.receipts).add({
          _id: claimId, operationId: intent.operationId, status: 'completed', credentialDigest: intent.credentialDigest,
          completedAtMs: now, expiresAtMs: now + identityReceiptLifetimeMs,
        }), 'transaction');
        return added.documentId === claimId;
      },
    };
  }

  const dependencies: IdentityWithdrawalDependencies<T> = {
    ...identity, transactionPorts,
    readQualification: (accountId) => readQualification(db, accountId, false),
    findWechatAccountBindings: (principal) => readBinding(db, principal, false),
    async readReceiptByOperation(operationId) {
      const found = list(await db.collection(collections.receipts).where({ operationId }).limit(2).get());
      return found.length === 1 && found[0].operationId === operationId ? found[0] : null;
    },
  };

  return { dependencies, runAtomic, ...writeControl,
    findWechatAccountBindingsForWrite: (tx: T, key: VerifiedWechatIdentity) => readBinding(tx, key, true),
    readAccountQualificationForWrite: (tx: T, accountId: string) => readQualification(tx, accountId, true),
  };
}

/** Runs one bounded, repeatable sweep using an indexed cutoff and conditional deletes. */
export function createCloudBaseIdentityReceiptSweep<T extends CloudBaseIdentityTransaction>(
  db: CloudBaseIdentityDatabase<T>, receipts: string, clock: () => number, batchSize = 100,
) {
  if (!/^[a-z][a-z0-9_]*$/.test(receipts) || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error('SP09_RECEIPT_SWEEP_CONFIG_INVALID');
  }
  return async () => {
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('SP09_RECEIPT_SWEEP_CLOCK_INVALID');
    const table = db.collection(receipts);
    const atCutoff = () => table.where({ expiresAtMs: db.command.lte(now) }).orderBy('expiresAtMs', 'asc');
    const due = list(await atCutoff().limit(batchSize).get());
    let deleted = 0;
    let failed = 0;
    for (const entry of due) {
      try {
        const expiry = expiration(entry, now);
        if (typeof entry._id !== 'string' || entry._id.length === 0 || entry.status !== 'completed') throw new Error('invalid-receipt');
        const result = response(await table.where({ _id: entry._id, expiresAtMs: expiry, status: 'completed' }).remove());
        if (result.deleted !== 0 && result.deleted !== 1) throw new Error('unconfirmed-delete');
        deleted += result.deleted;
      } catch { failed += 1; }
    }
    const [oldest] = list(await atCutoff().limit(1).get());
    const backlogMs = oldest ? now - expiration(oldest, now) : 0;
    return { scanned: due.length, deleted, failed, backlogMs, alert: backlogMs > 10 * 60 * 1000 };
  };
}

function expiration(entry: Row, now: number) {
  if (typeof entry.expiresAtMs !== 'number' || !Number.isSafeInteger(entry.expiresAtMs)
    || entry.expiresAtMs < 0 || entry.expiresAtMs > now) throw new Error('SP09_RECEIPT_SWEEP_INVALID_EXPIRY');
  return entry.expiresAtMs;
}

async function read(session: CloudBaseDocumentReadPort, collection: string, id: string, transaction: boolean) {
  let reply: unknown;
  try { reply = await session.collection(collection).doc(id).get(); } catch (error) {
    if (row(error) && error.code === 'DOCUMENT_NOT_FOUND') return null;
    throw error;
  }
  if (row(reply) && reply.code === 'DOCUMENT_NOT_FOUND') return null;
  let value = response(reply).data;
  if (!transaction && !Array.isArray(value)) throw new Error('SP09_IDENTITY_READ_UNCONFIRMED');
  if (Array.isArray(value) && value.length <= 1) value = value[0] ?? null;
  if (value === null) return null;
  if (!row(value) || value._id !== id) throw new Error('SP09_IDENTITY_READ_UNCONFIRMED');
  return value;
}

function list(value: unknown): Row[] {
  const { data } = response(value);
  if (!Array.isArray(data) || !data.every(row)) throw new Error('SP09_IDENTITY_QUERY_UNCONFIRMED');
  return data;
}

function response(value: unknown): Row {
  if (!row(value) || value.code) throw new Error('SP09_IDENTITY_SDK_RECEIPT_UNCONFIRMED');
  return value;
}

function row(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
