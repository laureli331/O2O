import { createHmac, timingSafeEqual } from 'node:crypto';
import { readOwnRepairWithdrawalNotice, isWithdrawalNoticeId } from '../../../../packages/shared/src/application/repair-withdrawal-notice';
import type { InboxPorts } from '../../../../packages/shared/src/application/notification-inbox';
import type { AccountWriteControlStore } from '../../../../packages/shared/src/application/claim-account-write-control';
import { createCloudBaseWithdrawalNoticePorts, type WithdrawalNoticeCollections } from './repair-withdrawal-notice-cloudbase';
import { readVerifiedSelectionNotice } from './request-selection-cloudbase-effects';
import { createCloudBasePrivateAddressBookTransactionRunner, type CloudBaseF09TransactionDatabase } from './private-address-book-cloudbase-transaction-runner';
import { readCloudBaseTransactionDocument } from './private-address-book-cloudbase-transaction-document-reader';
import type { SelectionTransaction } from './request-selection-cloudbase-submit';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { sha256Utf8Hex } from './sha256-utf8';

export interface InboxConfiguration {
  readonly collections: WithdrawalNoticeCollections & { readonly idempotency: string };
  readonly nowMilliseconds: () => number;
  readonly cursorKey: string;
  readonly pageSize: number;
  readonly scanLimit: number;
}

interface OwnerQuery {
  where(filter: object): OwnerQuery;
  orderBy(field: string, direction: 'desc'): OwnerQuery;
  skip(offset: number): OwnerQuery;
  limit(limit: number): OwnerQuery;
  field(projection: object): OwnerQuery;
  get(): Promise<unknown>;
}

export async function readAccountRowIds(tx: SelectionTransaction, collection: string, field: string, account: string, offset: number, limit: number) {
  const table = tx.collection(collection) as unknown as OwnerQuery;
  const result = await table.where({ [field]: account }).orderBy('_id', 'desc').skip(offset).limit(limit)
    .field({ _id: true, [field]: true }).get();
  if (!record(result) || !Array.isArray(result.data) || result.data.length > limit) throw new Error('INBOX_INVALID_QUERY');
  return result.data.map((row: unknown) => {
    if (!record(row) || row[field] !== account || typeof row._id !== 'string' || !row._id) throw new Error('INBOX_INVALID_QUERY');
    return row._id;
  });
}

export function createAccountCursor(key: string) {
  function signature(account: string, body: string) {
    return createHmac('sha256', key).update(JSON.stringify([account, body])).digest('base64url');
  }
  return {
    encode(account: string, fields: readonly unknown[]) {
      const body = Buffer.from(JSON.stringify(fields)).toString('base64url');
      return body + '.' + signature(account, body);
    },
    decode(account: string, cursor: string): unknown {
      try {
        if (cursor.length > 1024) return null;
        const parts = cursor.split('.');
        if (parts.length !== 2) return null;
        const [body, mac] = parts;
        if (!body || !mac || !/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]{43}$/.test(mac)) return null;
        const expected = Buffer.from(signature(account, body)), actual = Buffer.from(mac);
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
        return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      } catch { return null; }
    },
  };
}

/** Candidate transaction queries require independent PG capability and ACL evidence. */
export function createCloudBaseInboxPorts(database: CloudBaseF09TransactionDatabase<SelectionTransaction>, c: InboxConfiguration,
  control?: AccountWriteControlStore<SelectionTransaction>): InboxPorts<SelectionTransaction> {
  const names = Object.values(c.collections);
  if (names.length !== 8 || names.some(n => typeof n !== 'string' || !n || n.trim() !== n)
    || new Set(names).size !== names.length || typeof c.cursorKey !== 'string' || Buffer.byteLength(c.cursorKey) < 32
    || !Number.isSafeInteger(c.pageSize) || c.pageSize < 1 || !Number.isSafeInteger(c.scanLimit)
    || c.scanLimit < c.pageSize || c.scanLimit >= Number.MAX_SAFE_INTEGER) throw new Error('INBOX_INVALID_CONFIGURATION');
  const run = createCloudBasePrivateAddressBookTransactionRunner(database);
  const withdrawal = createCloudBaseWithdrawalNoticePorts(database, {
    demands: c.collections.demands, applications: c.collections.applications, applicationRevisions: c.collections.applicationRevisions,
    revisions: c.collections.revisions, rounds: c.collections.rounds, outbox: c.collections.outbox, notices: c.collections.notices,
  }, sha256Utf8Hex, c.nowMilliseconds);
  // Selection notice storage currently has a fixed local candidate mapping.
  if (c.collections.notices !== 'sp08_tx02_local_notices' || c.collections.outbox !== 'sp08_tx02_local_outbox') {
    throw new Error('INBOX_SELECTION_MAPPING_UNCONFIRMED');
  }
  const cursorCodec = createAccountCursor(c.cursorKey);
  return {
    readAccountControl: (tx, account) => {
      if (!control) throw new Error('INBOX_WRITE_CONTROL_UNAVAILABLE');
      return control.readAccountControl(tx, account);
    },
    updateAccountControlIfCurrent: (tx, account, revision, next) => {
      if (!control) throw new Error('INBOX_WRITE_CONTROL_UNAVAILABLE');
      return control.updateAccountControlIfCurrent(tx, account, revision, next);
    },
    sha256: sha256Utf8Hex, now: c.nowMilliseconds, pageSize: c.pageSize, scanLimit: c.scanLimit,
    runAtomic: run, runReadOnly: run,
    listOwnerIds: (tx, account, offset, limit) => readAccountRowIds(tx, c.collections.notices, 'recipientId', account, offset, limit),
    async readVerified(tx, id, account) {
      if (!isWithdrawalNoticeId(id)) return readVerifiedSelectionNotice(tx, id, account, c.collections.idempotency);
      let n;
      try { n = await readOwnRepairWithdrawalNotice(tx, id, account, withdrawal); }
      catch (error) {
        if (error instanceof Error && (error.message === 'WITHDRAW_NOTICE_INVALID'
          || error.message === 'WITHDRAW_NOTICE_UNCONFIRMED')) return null;
        throw error;
      }
      if (!n || typeof n.version !== 'number' || typeof n.generatedAtMs !== 'number'
        || (n.readAtMs !== null && typeof n.readAtMs !== 'number')) return null;
      return { noticeId: n.noticeId, version: n.version, summary: n.summary, template: n.template,
        generatedAt: n.generatedAtMs, ...(n.readAtMs === null ? {} : { readAt: n.readAtMs }) };
    },
    async updateRead(tx, id, at, version) {
      const result = await tx.collection(c.collections.notices).doc(id).update({ readAtMs: at, version });
      if (!record(result) || result.updated !== 1 || result.code) throw new Error('INBOX_UNCONFIRMED_UPDATE');
    },
    readReceipt: (tx, id) => readCloudBaseTransactionDocument(tx, c.collections.idempotency, id),
    async createReceipt(tx, id, row) {
      const receipt = requireSingleDocumentAddReceipt(await tx.collection(c.collections.idempotency).add({ ...row, _id: id }), 'transaction');
      if (receipt.documentId !== id) throw new Error('INBOX_UNCONFIRMED_RECEIPT');
    },
    encodeCursor(account, unread, at, id) {
      return cursorCodec.encode(account, [1, unread, at, id]);
    },
    decodeCursor(account, unread, cursor) {
      try {
        const decoded = cursorCodec.decode(account, cursor);
        if (!Array.isArray(decoded) || decoded.length !== 4 || decoded[0] !== 1 || decoded[1] !== unread
          || !Number.isSafeInteger(decoded[2]) || decoded[2] < 1 || typeof decoded[3] !== 'string' || !decoded[3]) return null;
        return { at: decoded[2] as number, id: decoded[3] };
      } catch { return null; }
    },
  };
}
function record(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
