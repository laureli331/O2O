import { selectionAccessGrants, selectionNoticeRecipients, type SelectionAccessScope } from '../../../../packages/shared/src/contracts/selection-effects';
import { requireSingleDocumentAddReceipt } from './cloudbase-add-result';
import { readCloudBaseTransactionDocument as read, type CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { localTx02SelectionCollections } from './request-selection-cloudbase-records';
import type { SelectionSubmitPorts, SelectionTransaction } from './request-selection-cloudbase-submit';
import { sha256Utf8Hex } from './sha256-utf8';
import { validLinkedWithdrawalReceipt, type RepairProposalNotice } from '../../../../packages/shared/src/application/repair-linked-proposal';
import type { InboxNotice } from '../../../../packages/shared/src/application/notification-inbox';
import type { RepairAuthorization } from '../../../../packages/shared/src/application/repair-trade-contact';

export const localTx02EffectsCollections = {
  grants: 'sp08_tx02_local_grants',
  outbox: 'sp08_tx02_local_outbox',
  notices: 'sp08_tx02_local_notices',
} as const;

const { demands, applications } = localTx02SelectionCollections;
const { grants, outbox, notices } = localTx02EffectsCollections;
const tradeCollection = 'sp08_selection_trades';

export interface SelectionPrivateRead {
  readonly tradeId: string;
  readonly objectId: string;
  readonly round: number;
  readonly viewerId: string;
  readonly subjectId: string;
  readonly scope: SelectionAccessScope;
}

export function createLocalSelectionEffects(authorization?: RepairAuthorization) {
  return {
    async insertAuthorization(tx, tradeId, trade, context) {
      if (authorization && ((context.kind !== 'repair' && authorization.initialSourceId !== undefined)
        || (authorization.initialSourceId && authorization.initialSourceId !== trade.demandRevisionId))) {
        throw new Error('SELECTION_AUTHORIZATION_MISMATCH');
      }
      for (const grant of selectionAccessGrants(context.kind, trade, !!authorization?.initialSourceId)) {
        const id = grantId(tradeId, grant.viewerId, grant.scope);
        const contactVersion = grant.subjectId === trade.publisherAccountId ? authorization?.publisherContactVersion : authorization?.applicantContactVersion;
        await insert(tx, grants, id, { ...grant, tradeId, objectId: trade.objectId, round: trade.round,
          ...(authorization ? { contactVersion } : {}),
          ...(authorization && grant.scope === 'fulfillment-address' ? { initialSourceId: authorization.initialSourceId } : {}),
          sourceVersion: context.sourceVersion, state: 'active', grantedAtMs: context.confirmedAtMs });
      }
    },
    async insertNotificationIntent(tx, tradeId, trade, context) {
      const accounts = await readCurrentCandidates(tx, trade.objectId, trade.round, trade.applicationId, trade.applicantAccountId);
      for (const { recipientId, result } of selectionNoticeRecipients(trade, accounts)) {
        const channel = 'in-app';
        const eventKey = stableKey('selection-event', tradeId, context.sourceVersion, result);
        const id = stableKey('outbox', eventKey, recipientId, channel);
        await insert(tx, outbox, id, { tradeId, objectId: trade.objectId, round: trade.round, sourceVersion: context.sourceVersion,
          eventKey, recipientId, channel, result, requestId: context.requestId, state: 'pending', createdAtMs: context.confirmedAtMs });
      }
    },
  } satisfies Pick<SelectionSubmitPorts, 'insertAuthorization' | 'insertNotificationIntent'>;
}

/** Reads a candidate roster supplied by the future SP16 writer, using only exact-key reads inside TX02. */
async function readCurrentCandidates(tx: SelectionTransaction, objectId: string, round: number, winnerId: string, winnerAccountId: string) {
  const demand = await read(tx, demands, objectId, { _id: true, round: true, applicationIds: true });
  const ids: unknown = demand?.applicationIds;
  if (demand?._id !== objectId || demand.round !== round || !Array.isArray(ids) || !ids.every(identifier)
    || !ids.includes(winnerId) || new Set(ids).size !== ids.length) throw new Error('SELECTION_ROSTER_UNCONFIRMED');
  const accounts: string[] = [];
  for (const id of ids) {
    const application = await read(tx, applications, id, { _id: true, objectId: true, round: true, status: true, applicantAccountId: true });
    if (application?._id !== id || application.objectId !== objectId || application.round !== round || !identifier(application.applicantAccountId)
      || (id === winnerId && (application.status !== 'selected' || application.applicantAccountId !== winnerAccountId))) {
      throw new Error('SELECTION_ROSTER_UNCONFIRMED');
    }
    if (id !== winnerId && application.status === 'active') accounts.push(application.applicantAccountId);
  }
  return accounts;
}

export async function authorizeLocalSelectionPrivateRead(view: CloudBaseDocumentReadPort, tradeId: unknown, viewerId: string, scope: unknown) {
  if (!identifier(tradeId) || (scope !== 'trade-contact' && scope !== 'fulfillment-address')) return null;
  const trade = await read(view, tradeCollection, tradeId, { _id: true, objectId: true, round: true, publisherAccountId: true,
    applicantAccountId: true, contactAccessVersion: true });
  if (trade?._id !== tradeId || !identifier(trade.objectId) || typeof trade.round !== 'number' || !Number.isSafeInteger(trade.round)
    || trade.round < 1 || !identifier(trade.publisherAccountId) || !identifier(trade.applicantAccountId)
    || trade.publisherAccountId === trade.applicantAccountId || trade.contactAccessVersion !== undefined) return null;
  const { objectId, round, publisherAccountId, applicantAccountId } = trade;
  if (viewerId !== publisherAccountId && viewerId !== applicantAccountId) return null;
  const demand = await read(view, demands, objectId, { _id: true, round: true, ownerAccountId: true, status: true, kind: true, version: true });
  if (demand?._id !== objectId || demand.round !== round || demand.ownerAccountId !== publisherAccountId
    || demand.status !== 'selected' || (demand.kind !== 'repair' && demand.kind !== 'errand')) return null;
  const allowed = selectionAccessGrants(demand.kind, { publisherAccountId, applicantAccountId })
    .find((grant) => grant.viewerId === viewerId && grant.scope === scope);
  if (!allowed) return null;
  const grant = await readLocalSelectionGrant(view, tradeId, viewerId, scope);
  if (!grant || grant.contactVersion !== undefined || grant.revokedAt != null || grant.tradeId !== tradeId || grant.objectId !== objectId || grant.round !== round || grant.viewerId !== viewerId
    || grant.subjectId !== allowed.subjectId || grant.scope !== scope || grant.state !== 'active'
    || typeof grant.sourceVersion !== 'number' || !Number.isSafeInteger(grant.sourceVersion) || grant.sourceVersion < 2
    || typeof demand.version !== 'number' || !Number.isSafeInteger(demand.version) || grant.sourceVersion > demand.version) return null;
  return { ...allowed, tradeId, objectId, round } satisfies SelectionPrivateRead;
}

export async function readLocalSelectionGrant(view: CloudBaseDocumentReadPort, tradeId: string, viewerId: string, scope: SelectionAccessScope) {
  const id = grantId(tradeId, viewerId, scope);
  const grant = await read(view, grants, id);
  return grant?._id === id ? grant : null;
}

const lifecycleSummaries = { 'trade-ended': '交易已正常结束', 'trade-cancelled': '交易已取消', 'phone-changed': '对方已更新联系电话',
  'cancel-requested': '对方提出取消交易', 'cancel-declined': '对方拒绝取消交易',
  'objection-raised': '对方提交或补充异议', 'release-requested': '对方提出解除异议',
  'objection-released': '对方确认解除异议', 'release-declined': '对方拒绝解除异议' } as const;
const proposalSummaries = { 'change-proposed': '对方提出履约内容变更', 'fee-proposed': '对方提出费用方案',
  'change-withdrawn': '对方撤回履约内容变更', 'fee-withdrawn': '对方撤回费用方案',
  'linked-withdrawn': '对方已撤回关联的履约内容和费用方案' } as const;
const proposalEvents = { 'trade.proposeChange': 'change-proposed', 'fee.propose': 'fee-proposed',
  'trade.withdrawChange': 'change-withdrawn', 'fee.withdraw': 'fee-withdrawn' } as const;
const feeSummaries = { 'fee-approved': '费用方案已同意', 'fee-rejected': '费用方案已拒绝' } as const;
type LifecycleResult = keyof typeof lifecycleSummaries;
function lifecycleResult(value: unknown): value is LifecycleResult {
  return typeof value === 'string' && Object.hasOwn(lifecycleSummaries, value);
}
function feeResult(value: unknown): value is keyof typeof feeSummaries {
  return typeof value === 'string' && Object.hasOwn(feeSummaries, value);
}

function proposalResult(value: unknown): value is keyof typeof proposalSummaries {
  return typeof value === 'string' && Object.hasOwn(proposalSummaries, value);
}

export async function insertRepairProposalNotice(tx: SelectionTransaction, source: RepairProposalNotice) {
  const result = source.linkedWithdrawal ? 'linked-withdrawn' : proposalEvents[source.operation];
  const eventKey = stableKey('repair-proposal', source.proposalId, source.version, source.linkedWithdrawal ? source.operation : result);
  const id = stableKey('outbox', eventKey, source.recipientId, 'in-app');
  await insert(tx, outbox, id, { tradeId: source.tradeId, objectId: source.objectId, round: source.round,
    receiptId: source.receiptId, proposalId: source.proposalId, sourceVersion: source.version, requestId: source.requestId,
    eventKey, recipientId: source.recipientId, channel: 'in-app', result, state: 'pending', createdAtMs: source.at });
}

export async function insertRepairFeeNotice(tx: SelectionTransaction, source: { tradeId: string; objectId: string; round: number;
  receiptId: string; feeId: string; recipientId: string; state: '已生效' | '拒绝'; version: number; at: number; requestId: string }) {
  const result = source.state === '已生效' ? 'fee-approved' : 'fee-rejected';
  const eventKey = stableKey('repair-fee', source.tradeId, source.receiptId, result, source.recipientId);
  const id = stableKey('outbox', eventKey, source.recipientId, 'in-app');
  await insert(tx, outbox, id, { tradeId: source.tradeId, objectId: source.objectId, round: source.round,
    receiptId: source.receiptId, feeId: source.feeId, sourceVersion: source.version, requestId: source.requestId,
    eventKey, recipientId: source.recipientId, channel: 'in-app', result, state: 'pending', createdAtMs: source.at });
}

export async function insertRepairLifecycleNotice(tx: SelectionTransaction, trade: { _id: string; objectId: string; round: number },
  result: LifecycleResult, recipientId: string, sourceVersion: number, createdAtMs: number, requestId: string, receiptId?: string) {
  const eventKey = stableKey('repair-lifecycle', trade._id, sourceVersion, result, recipientId);
  const id = stableKey('outbox', eventKey, recipientId, 'in-app');
  await insert(tx, outbox, id, { tradeId: trade._id, objectId: trade.objectId, round: trade.round,
    sourceVersion, eventKey, recipientId, channel: 'in-app', result, requestId, state: 'pending', createdAtMs,
    ...(receiptId ? { receiptId } : {}) });
}

export async function insertErrandObjectionNotice(tx: SelectionTransaction, trade: { _id: string; objectId: string; round: number },
  result: 'objection-raised' | 'release-requested' | 'objection-released' | 'release-declined',
  recipientId: string, sourceVersion: number, createdAtMs: number, requestId: string, receiptId: string) {
  const eventKey = stableKey('errand-objection', trade._id, sourceVersion, result, recipientId);
  const id = stableKey('outbox', eventKey, recipientId, 'in-app');
  await insert(tx, outbox, id, { tradeId: trade._id, objectId: trade.objectId, round: trade.round,
    sourceVersion, eventKey, recipientId, channel: 'in-app', result, requestId, receiptId, state: 'pending', createdAtMs });
}

async function validNotice(tx: SelectionTransaction, intent: Record<string, unknown>, repairReceiptCollection?: string) {
  const { tradeId, objectId, round, recipientId, result, sourceVersion, eventKey } = intent;
  if (!identifier(tradeId) || !identifier(objectId) || !identifier(recipientId) || !positive(round) || !positive(sourceVersion)
    || !identifier(eventKey) || intent.channel !== 'in-app' || stableKey('outbox', eventKey, recipientId, 'in-app') !== intent._id) return false;
  if (proposalResult(result)) {
    const { receiptId, proposalId, requestId, createdAtMs } = intent;
    const linked = result === 'linked-withdrawn';
    const withdrawn = linked || result === 'change-withdrawn' || result === 'fee-withdrawn';
    if (!repairReceiptCollection || typeof receiptId !== 'string' || !/^idem_v1_[a-f0-9]{64}$/.test(receiptId)
      || !identifier(proposalId) || (linked ? sourceVersion !== 2 && sourceVersion !== 3 : sourceVersion !== (withdrawn ? 2 : 1))
      || !identifier(requestId) || !positive(createdAtMs)) return false;
    const receipt = await read(tx, repairReceiptCollection, receiptId, {
      _id: true, operation: true, objectId: true, accountId: true, requestId: true, proposedAt: true, tradeVersion: true,
      tradeId: true, withdrawnAt: true, value: true, round: true, demandId: true, digest: true,
      standalone: true, changeId: true, version: true, feeVersionId: true, changeVersion: true, feeId: true, feeVersion: true,
    });
    if (!receipt || receipt._id !== receiptId || receipt.requestId !== requestId || !positive(receipt.tradeVersion)) return false;
    const isChange = linked ? receipt.operation === 'trade.withdrawChange' : result === 'change-proposed' || result === 'change-withdrawn';
    const action = isChange ? 'trade.withdrawChange' : 'fee.withdraw';
    if (eventKey !== stableKey('repair-proposal', proposalId, sourceVersion, linked ? action : result)) return false;
    if (withdrawn) {
      if (linked ? !await validLinkedWithdrawalReceipt(receipt, key => read(tx, repairReceiptCollection, key)) || receipt.round !== round || receipt.demandId !== objectId
        || (isChange ? receipt.changeVersion : receipt.feeVersion) !== sourceVersion
        || receipt.digest !== sha256Utf8Hex(JSON.stringify([sourceVersion - 1]))
        : receipt.changeId !== undefined || receipt.feeId !== undefined || receipt.changeVersion !== undefined || receipt.feeVersion !== undefined) return false;
      const value = receipt.value;
      if (receipt.operation !== action || receipt.objectId !== proposalId
        || receipt.tradeId !== tradeId || receipt.withdrawnAt !== createdAtMs || typeof value !== 'object' || !value
        || !('state' in value) || value.state !== '撤回' || !('version' in value) || value.version !== sourceVersion
        || (isChange ? !('tradeVersion' in value) || value.tradeVersion !== receipt.tradeVersion : 'tradeVersion' in value)) return false;
    } else {
      if (receipt.objectId !== tradeId || receipt.proposedAt !== createdAtMs
        || receipt.operation !== (isChange ? 'trade.proposeChange' : 'fee.propose')
        || proposalId !== receiptId + (isChange ? '_change' : '_fee')) return false;
      const sourceId = isChange ? receipt.changeId : receipt.standalone === true ? receipt.feeVersionId : receipt.feeId;
      const version = receipt.standalone === true ? receipt.version : isChange ? receipt.changeVersion : receipt.feeVersion;
      if (sourceId !== proposalId || version !== sourceVersion || (receipt.standalone !== true && receipt.standalone !== undefined)) return false;
    }
    const trade = await read(tx, tradeCollection, tradeId, { _id: true, contactAccessVersion: true, objectId: true,
      round: true, version: true, publisherAccountId: true, applicantAccountId: true });
    if (!trade || trade._id !== tradeId || trade.contactAccessVersion !== 1 || trade.objectId !== objectId || trade.round !== round
      || !positive(trade.version) || trade.version < receipt.tradeVersion || receipt.accountId === recipientId) return false;
    return (trade.publisherAccountId === receipt.accountId && trade.applicantAccountId === recipientId)
      || (trade.applicantAccountId === receipt.accountId && trade.publisherAccountId === recipientId);
  }
  if (feeResult(result)) {
    if (!repairReceiptCollection || typeof intent.receiptId !== 'string' || !/^idem_v1_[a-f0-9]{64}$/.test(intent.receiptId)
      || !identifier(intent.feeId) || !identifier(intent.requestId) || !positive(intent.createdAtMs)
      || eventKey !== stableKey('repair-fee', tradeId, intent.receiptId, result, recipientId)) return false;
    const receipt = await read(tx, repairReceiptCollection, intent.receiptId,
      { _id: true, operation: true, tradeId: true, objectId: true, requestId: true, accountId: true, decidedAt: true, value: true });
    if (!receipt || receipt._id !== intent.receiptId || receipt.operation !== 'fee.decide' || receipt.tradeId !== tradeId
      || receipt.objectId !== intent.feeId || receipt.requestId !== intent.requestId || receipt.decidedAt !== intent.createdAtMs
      || !identifier(receipt.accountId) || typeof receipt.value !== 'object' || !receipt.value || !('version' in receipt.value)
      || receipt.value.version !== sourceVersion || !('state' in receipt.value)
      || receipt.value.state !== (result === 'fee-approved' ? '已生效' : '拒绝')) return false;
    const trade = await read(tx, tradeCollection, tradeId);
    if (!trade || trade._id !== tradeId || trade.contactAccessVersion !== 1 || trade.objectId !== objectId || trade.round !== round
      || !identifier(trade.publisherAccountId) || !identifier(trade.applicantAccountId)
      || trade.publisherAccountId === trade.applicantAccountId) return false;
    const parties = [trade.publisherAccountId, trade.applicantAccountId];
    return parties.includes(recipientId) && parties.includes(receipt.accountId);
  }
  if (!lifecycleResult(result)) {
    return sourceVersion >= 2 && (result === 'selection-confirmed' || result === 'selected' || result === 'not-selected')
      && stableKey('selection-event', tradeId, sourceVersion, result) === eventKey;
  }
  if (['objection-raised', 'release-requested', 'objection-released', 'release-declined'].includes(result)) {
    if (!repairReceiptCollection || typeof intent.receiptId !== 'string' || !/^idem_v1_[a-f0-9]{64}$/.test(intent.receiptId)
      || eventKey !== stableKey('errand-objection', tradeId, sourceVersion, result, recipientId)) return false;
    const receipt = await read(tx, repairReceiptCollection, intent.receiptId);
    const trade = await read(tx, tradeCollection, tradeId);
    const operation = result === 'objection-raised' ? 'trade.raiseObjection' : result === 'release-requested' ? 'trade.requestRelease' : 'trade.decideChange';
    return !!receipt && receipt.errandObjection === true && receipt.tradeId === tradeId && receipt.tradeVersion === sourceVersion
      && receipt.operation === operation && receipt.requestId === intent.requestId && receipt.accountId !== recipientId
      && !!trade && trade.objectId === objectId && trade.round === round && positive(trade.version) && trade.version >= sourceVersion
      && ((trade.publisherAccountId === recipientId && trade.applicantAccountId === receipt.accountId)
        || (trade.applicantAccountId === recipientId && trade.publisherAccountId === receipt.accountId));
  }
  if (eventKey !== stableKey('repair-lifecycle', tradeId, sourceVersion, result, recipientId)) return false;
  const trade = await read(tx, tradeCollection, tradeId);
  if (!trade || trade._id !== tradeId || trade.contactAccessVersion !== 1 || trade.objectId !== objectId || trade.round !== round
    || (trade.publisherAccountId !== recipientId && trade.applicantAccountId !== recipientId)) return false;
  if (result === 'cancel-requested' || result === 'cancel-declined') {
    if (!repairReceiptCollection || typeof intent.receiptId !== 'string' || !/^idem_v1_[a-f0-9]{64}$/.test(intent.receiptId)
      || !positive(trade.version) || trade.version < sourceVersion) return false;
    const receipt = await read(tx, repairReceiptCollection, intent.receiptId);
    return !!receipt && receipt.requestId === intent.requestId && receipt.accountId !== recipientId
      && (receipt.accountId === trade.publisherAccountId || receipt.accountId === trade.applicantAccountId)
      && receipt.operation === (result === 'cancel-requested' ? 'trade.requestCancel' : 'trade.decideChange')
      && (result === 'cancel-requested' ? receipt.objectId === tradeId : receipt.value !== undefined)
      && typeof receipt.value === 'object' && receipt.value !== null
      && 'state' in receipt.value && (result === 'cancel-requested' ? 'changeId' in receipt.value && receipt.value.state === 'pending'
        : 'tradeId' in receipt.value && receipt.value.tradeId === tradeId && receipt.value.state === 'declined');
  }
  if (result === 'phone-changed') {
    const grant = await readLocalSelectionGrant(tx, tradeId, recipientId, 'trade-contact');
    const subject = recipientId === trade.publisherAccountId ? trade.applicantAccountId : trade.publisherAccountId;
    return !!grant && grant.tradeId === tradeId && grant.viewerId === recipientId && grant.subjectId === subject
      && grant.scope === 'trade-contact' && positive(grant.contactVersion) && grant.contactVersion >= sourceVersion;
  }
  return (trade.terminalVersion ?? trade.version) === sourceVersion && positive(trade.version) && trade.version >= sourceVersion
    && trade.state === (result === 'trade-ended' ? 'ended' : 'cancelled') && trade.endedAt === intent.createdAtMs;
}

/** Internal consumer; the caller runs this in its own transaction over committed intents. */
export async function deliverLocalSelectionNotice(tx: SelectionTransaction, id: string, deliveredAtMs: number, repairReceiptCollection?: string) {
  if (!identifier(id) || !Number.isSafeInteger(deliveredAtMs) || deliveredAtMs < 0) throw new Error('SELECTION_INVALID_NOTICE_DELIVERY');
  const intent = await read(tx, outbox, id);
  if (!intent) return 'not-found';
  if ('eventType' in intent) throw new Error('SELECTION_INVALID_NOTICE_DELIVERY');
  const { tradeId, objectId, round, recipientId, result, state } = intent;
  if (intent._id !== id || !await validNotice(tx, intent, repairReceiptCollection)) throw new Error('SELECTION_INVALID_NOTICE_INTENT');
  const messageId = stableKey('notice', id);
  if (state === 'delivered') {
    const message = await read(tx, notices, messageId);
    if (message?._id !== messageId || message.intentId !== id || message.recipientId !== recipientId
      || message.objectId !== objectId || message.round !== round || message.result !== result
      || message.tradeId !== (result === 'not-selected' ? undefined : tradeId)) {
      throw new Error('SELECTION_NOTICE_DELIVERY_UNCONFIRMED');
    }
    return 'replayed';
  }
  if (state !== 'pending') throw new Error('SELECTION_INVALID_NOTICE_INTENT');
  await insert(tx, notices, messageId, { intentId: id, recipientId, objectId, round, result,
    ...(result !== 'not-selected' ? { tradeId } : {}), createdAtMs: deliveredAtMs, readAtMs: null });
  const receipt = await tx.collection(outbox).doc(id).update({ state: 'delivered', deliveredAtMs });
  if (typeof receipt !== 'object' || receipt === null || !('updated' in receipt) || receipt.updated !== 1
    || ('code' in receipt && receipt.code)) throw new Error('SELECTION_NOTICE_DELIVERY_UNCONFIRMED');
  return 'delivered';
}

/** Verify the delivered event and recipient before exposing a selection notice. */
export async function readVerifiedSelectionNotice(tx: SelectionTransaction, id: string, account: string, repairReceiptCollection?: string): Promise<InboxNotice | null> {
  if (!/^sel_notice_[a-f0-9]{64}$/.test(id)) return null;
  const n = await read(tx, notices, id);
  if (!n || n._id !== id || n.recipientId !== account || !identifier(n.intentId)
    || !identifier(n.objectId) || !positive(n.round) || !positive(n.createdAtMs)
    || stableKey('notice', n.intentId) !== id) return null;
  const i = await read(tx, outbox, n.intentId);
  if (!i || i._id !== n.intentId || 'eventType' in i || i.state !== 'delivered' || i.channel !== 'in-app'
    || i.recipientId !== account || i.objectId !== n.objectId || i.round !== n.round
    || i.result !== n.result || !identifier(i.tradeId) || i.deliveredAtMs !== n.createdAtMs || !await validNotice(tx, i, repairReceiptCollection)
    || n.tradeId !== (i.result === 'not-selected' ? undefined : i.tradeId)) return null;
  const version = n.version === undefined && n.readAtMs === null ? 1 : n.version;
  if (!((version === 1 && n.readAtMs === null)
    || (version === 2 && positive(n.readAtMs) && n.readAtMs >= n.createdAtMs))) return null;
  const summaries = { ...lifecycleSummaries, ...feeSummaries, ...proposalSummaries, 'selection-confirmed': '已确认选人', selected: '你的申请已选中', 'not-selected': '本轮申请未选中' };
  if (!lifecycleResult(i.result) && !feeResult(i.result) && !proposalResult(i.result) && i.result !== 'selection-confirmed' && i.result !== 'selected' && i.result !== 'not-selected') return null;
  return { noticeId: id, version, template: i.result, summary: summaries[i.result],
    generatedAt: n.createdAtMs, ...(n.readAtMs === null ? {} : { readAt: n.readAtMs }) };
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

async function insert(tx: SelectionTransaction, collection: string, id: string, fields: object) {
  const receipt = requireSingleDocumentAddReceipt(await tx.collection(collection).add({ ...fields, _id: id }), 'transaction');
  if (receipt.documentId !== id) throw new Error('SELECTION_EFFECT_INSERT_UNCONFIRMED');
}

function stableKey(namespace: string, ...parts: (string | number)[]) {
  return `sel_${namespace}_${sha256Utf8Hex(JSON.stringify([namespace, 1, ...parts]))}`;
}

function grantId(tradeId: string, viewerId: string, scope: SelectionAccessScope) {
  return stableKey('grant', tradeId, viewerId, scope);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
