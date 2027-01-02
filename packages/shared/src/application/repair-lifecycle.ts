import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { contactVersion, hasVerifiedRepairTermsRevision, permittedFields, type ContactReadPorts } from './repair-trade-contact';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { parseRepairLifecycleCommand } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { selectionAccessGrants } from '../contracts/selection-effects';
import { validatePrivateAddressBookPhone } from '../contracts/private-address-book';
import type { CommandResult } from '../contracts/result';
import { readErrandTradeBinding } from './errand-trade-read';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Command = NonNullable<ReturnType<typeof parseRepairLifecycleCommand>>;
type Row = Record<string, unknown>;
type Notice = 'phone-changed' | 'trade-cancelled' | 'trade-ended' | 'cancel-requested' | 'cancel-declined';
type Trade = { _id: string; objectId: string; round: number; publisherAccountId: string; applicantAccountId: string };

export interface RepairLifecycleFacts<T> {
  /** These facts must cover the current transaction, including protection and pending fee decisions. */
  readonly readLifecycle: (tx: T, tradeId: string) => Promise<unknown>;
  readonly readChange: (tx: T, changeId: string) => Promise<unknown>;
  readonly updateChange: (tx: T, changeId: string, version: number, state: 'approved' | 'closed', at: number,
    declineReason?: string) => Promise<unknown>;
  readonly createChange?: (tx: T, id: string, fields: object) => Promise<void>;
  readonly recordErrandTerminal?: (tx: T, roundId: string, tradeId: string, state: 'ended' | 'cancelled') => Promise<void>;
  /** Complete account scope, including all affected trades and other outstanding authorizations. */
  readonly readAccountScope: (tx: T, accountId: string) => Promise<unknown>;
  readonly verifyPhone: (tx: T, accountId: string, code: string) => Promise<unknown>;
  readonly updatePhone: (tx: T, accountId: string, version: number, contactVersion: number, phone: string, verifiedAt: number) => Promise<unknown>;
  readonly cancellationFee?: {
    readonly read: (tx: T, feeId: string) => Promise<unknown>;
    /** Close the exact pending version and preserve its history in this transaction. */
    readonly close: (tx: T, feeId: string, tradeId: string, version: number, at: number, changeId: string) => Promise<unknown>;
  };
}

interface Ports<T> extends ContactReadPorts<T>, AccountWriteControlStore<T>, RepairLifecycleFacts<T> {
  readonly errand?: Pick<RepairPublicGatewayPorts<T>, 'sha256' | 'readApplicationRevision'> & {
    readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
  };
  readonly captureFirstFeeAtEnd?: (tx: T, trade: Row, terminalVersion: number) => Promise<'unknown' | 'pending' | null>;
  readonly recordErrandReviews?: (tx: T, trade: Row, at: number) => Promise<void>;
  readonly sha256: IdempotencySha256Utf8Hex;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly updateTrade: (tx: T, id: string, fields: object) => Promise<void>;
  readonly updateGrant: (tx: T, id: string, fields: object) => Promise<void>;
  readonly notify: (tx: T, trade: Trade, result: Notice, recipient: string, version: number, at: number, requestId: string, receiptId?: string) => Promise<void>;
}

function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function next(v: unknown) { return positive(v) && v < Number.MAX_SAFE_INTEGER ? v + 1 : null; }
function reject(requestId: string, code: string): CommandResult<never> {
  return { status: 'rejected', requestId, error: { requestId, category: 'forbidden', code } };
}

export function createRepairLifecycle<T>(p: Ports<T>) {
  async function activeTrade(tx: T, tradeId: string, now: number) {
    const trade = await p.readTrade(tx, tradeId);
    if (!row(trade) || trade._id !== tradeId || trade.contactAccessVersion !== 1 || trade.state !== 'active' || trade.endedAt != null
      || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
      || !id(trade.objectId) || !id(trade.roundId) || !id(trade.termsId) || !id(trade.demandRevisionId) || !id(trade.applicationId)
      || !positive(trade.round) || !positive(trade.version) || !positive(trade.confirmedAt) || !positive(trade.dueAt)
      || trade.confirmedAt > now || trade.confirmedAt >= trade.dueAt) return null;
    const demand = await p.readDemand(tx, trade.objectId);
    const terms = await p.readTerms(tx, trade.termsId);
    if (row(demand) && demand.kind === 'errand') {
      if (!p.errand || !await readErrandTradeBinding({ ...p, ...p.errand }, tx, tradeId, trade.publisherAccountId, true)) return null;
    } else {
      const round = await p.readRound(tx, trade.roundId);
      const selected = await p.readApplication(tx, trade.applicationId);
      if (!row(demand) || demand._id !== trade.objectId || demand.kind !== 'repair' || demand.status !== 'selected'
      || demand.ownerAccountId !== trade.publisherAccountId || demand.currentRoundId !== trade.roundId
      || demand.activeRevisionId !== trade.demandRevisionId || demand.round !== trade.round || !positive(demand.version)
      || !row(terms) || terms._id !== trade.termsId || terms.tradeId !== tradeId || terms.demandId !== trade.objectId
      || terms.demandRevisionId !== trade.demandRevisionId || terms.dueAt !== trade.dueAt
      || !await hasVerifiedRepairTermsRevision(tx, trade, terms, p.readTerms)
      || (terms.initialSourceId !== undefined && terms.initialSourceId !== trade.demandRevisionId)
      || !row(round) || round._id !== trade.roundId || round.demandId !== trade.objectId || round.revisionId !== trade.demandRevisionId
      || round.state !== 'selected' || round.selectedApplicationId !== trade.applicationId || round.roundNo !== trade.round
      || !row(selected) || selected._id !== trade.applicationId || selected.status !== 'selected' || selected.objectId !== trade.objectId
      || selected.applicantAccountId !== trade.applicantAccountId || selected.roundId !== trade.roundId
      || selected.acceptedDemandRevisionId !== trade.demandRevisionId || selected.activeRevisionId !== trade.applicationRevisionId
        || selected.version !== trade.applicationVersion) return null;
    }
    if (!row(demand) || !row(terms)) return null;
    const facts = await p.readLifecycle(tx, tradeId);
    if (!row(facts) || facts.complete !== true || facts.tradeId !== tradeId || facts.tradeVersion !== trade.version || facts.termsId !== trade.termsId
      || facts.openObjectionId !== trade.openObjectionId || facts.feeObjectionId !== trade.feeObjectionId
      || facts.pendingCancelId !== trade.pendingCancelId || facts.pendingExtensionId !== trade.pendingExtensionId
      || (facts.pendingFeeId ?? null) !== (trade.pendingFeeId ?? null) || (trade.pendingFeeId != null && facts.feeState !== 'pending')
      || typeof facts.protected !== 'boolean' || !positive(facts.effectiveDeadline) || facts.effectiveDeadline < trade.dueAt
      || (facts.feeState !== 'none' && facts.feeState !== 'pending')) return null;
    const parties = { _id: tradeId, objectId: trade.objectId, round: trade.round,
      publisherAccountId: trade.publisherAccountId, applicantAccountId: trade.applicantAccountId };
    if (demand.kind === 'repair' && !terms.initialSourceId && await p.readGrant(tx, tradeId, trade.applicantAccountId, 'fulfillment-address') !== null) return null;
    const grants = [];
    for (const expected of selectionAccessGrants(demand.kind === 'errand' ? 'errand' : 'repair', parties, !!terms.initialSourceId)) {
      const grant = await p.readGrant(tx, tradeId, expected.viewerId, expected.scope);
      if (!row(grant) || !id(grant._id) || grant.tradeId !== tradeId || grant.objectId !== trade.objectId || grant.round !== trade.round
        || grant.viewerId !== expected.viewerId || grant.subjectId !== expected.subjectId || grant.scope !== expected.scope
        || grant.sourceVersion !== demand.version || grant.grantedAtMs !== trade.confirmedAt || !positive(grant.contactVersion)
        || (expected.scope === 'fulfillment-address' && demand.kind === 'repair' && grant.initialSourceId !== terms.initialSourceId)
        || (grant.state !== 'active' && grant.state !== 'expired' && grant.state !== 'revoked')) return null;
      grants.push({ ...expected, id: grant._id, contactVersion: grant.contactVersion,
        needsRevocation: grant.state === 'active' && grant.revokedAt == null,
        active: grant.state === 'active' && grant.revokedAt == null && (grant.expiresAt == null || (positive(grant.expiresAt) && now < grant.expiresAt)) });
    }
    return { trade, parties, grants, facts, kind: demand.kind, dueAt: trade.dueAt, termsId: trade.termsId, version: trade.version };
  }

  async function close(tx: T, tradeId: string, now: number, requestId: string, decision?: { command: Command; actor: string }) {
    const current = await activeTrade(tx, tradeId, now);
    if (!current) return null;
    const { trade, parties, facts, grants } = current;
    const tradeVersion = next(current.version);
    if (!tradeVersion || (decision ? now > current.dueAt
      : facts.protected || now <= Number(facts.effectiveDeadline) || trade.openObjectionId != null)) return null;
    if (decision && trade.openObjectionId != null && !await permittedFields(p, tx, trade, decision.actor, now)) return null;
    const changes = [];
    for (const [kind, changeId] of [['cancel', trade.pendingCancelId], ['extension', trade.pendingExtensionId]] as const) {
      if (changeId == null) continue;
      if (!id(changeId)) return null;
      const change = await p.readChange(tx, changeId);
      if (!row(change) || change._id !== changeId || change.tradeId !== tradeId || change.kind !== kind
        || change.baseTermsId !== current.termsId || change.state !== 'pending' || !positive(change.version) || !next(change.version)
        || !positive(change.receivedAt) || change.receivedAt > now || change.receivedAt < Number(trade.confirmedAt)
        || !id(change.authorId) || ![parties.publisherAccountId, parties.applicantAccountId].includes(change.authorId)
        || !id(change.reviewerId) || ![parties.publisherAccountId, parties.applicantAccountId].includes(change.reviewerId)
        || change.authorId === change.reviewerId) return null;
      changes.push({ id: changeId, version: change.version, kind, reviewer: change.reviewerId, expiresAt: change.expiresAt,
        feeId: change.feeVersionId, feeVersion: change.expectedFeeVersion, keepIncurredFee: change.keepIncurredFee });
    }
    const cancel = changes.find(c => c.kind === 'cancel');
    if (decision && (!cancel || cancel.id !== decision.command.objectId || cancel.version !== decision.command.expectedVersion
      || cancel.reviewer !== decision.actor || (cancel.expiresAt !== undefined && (!positive(cancel.expiresAt) || now >= cancel.expiresAt)))) return null;
    let feeToClose: { id: string; version: number } | undefined;
    if (decision && cancel) {
      if (facts.feeState === 'pending') {
        const feeId = trade.pendingFeeId;
        if (!id(feeId) || cancel.feeId !== feeId || !positive(cancel.feeVersion) || !p.cancellationFee
          || (cancel.keepIncurredFee !== undefined && typeof cancel.keepIncurredFee !== 'boolean')) return null;
        const fee = await p.cancellationFee.read(tx, feeId);
        if (!row(fee) || fee._id !== feeId || fee.tradeId !== tradeId || fee.stageTradeId !== tradeId
          || fee.state !== 'pending' || fee.version !== cancel.feeVersion
          || (fee.incurrence !== 'all-incurred' && fee.incurrence !== 'not-all-incurred' && fee.incurrence !== 'unconfirmed')) return null;
        const keep = cancel.keepIncurredFee === true && decision.command.operation === 'trade.decideChange'
          && decision.command.keepIncurredFee === true && fee.incurrence === 'all-incurred';
        if (!keep) {
          if (!next(fee.version)) return null;
          feeToClose = { id: feeId, version: cancel.feeVersion };
        }
      } else if (cancel.feeId !== undefined || cancel.feeVersion !== undefined) return null;
    }
    for (const account of [parties.publisherAccountId, parties.applicantAccountId]) await claimAccountWriteControl(tx, account, p);
    if (feeToClose && p.cancellationFee && cancel) {
      if (await p.cancellationFee.close(tx, feeToClose.id, tradeId, feeToClose.version, now, cancel.id) !== 1) {
        throw new Error('REPAIR_FEE_CLOSURE_UNCONFIRMED');
      }
      const closed = await p.cancellationFee.read(tx, feeToClose.id);
      if (!row(closed) || closed._id !== feeToClose.id || closed.tradeId !== tradeId || closed.stageTradeId !== tradeId
        || closed.state !== 'closed' || closed.version !== feeToClose.version + 1 || closed.closedAt !== now
        || closed.closeReason !== 'trade-cancelled' || closed.closedByChangeId !== cancel.id) throw new Error('REPAIR_FEE_CLOSURE_UNCONFIRMED');
    }
    for (const change of changes) {
      if (await p.updateChange(tx, change.id, change.version, decision && change === cancel ? 'approved' : 'closed', now) !== 1) {
        throw new Error('REPAIR_CHANGE_UNCONFIRMED');
      }
    }
    const state = decision ? 'cancelled' : 'ended';
    const firstFeeAtEnd = !decision && current.kind === 'repair' ? await p.captureFirstFeeAtEnd?.(tx, trade, tradeVersion) : null;
    await p.updateTrade(tx, tradeId, { state, version: tradeVersion, terminalVersion: tradeVersion, endedAt: now, pendingCancelId: null, pendingExtensionId: null,
      ...(firstFeeAtEnd ? { firstFeeAtEnd, pendingFeeIdAtEnd: trade.pendingFeeId ?? null } : {}),
      ...(feeToClose ? { pendingFeeId: null } : {}) });
    if (id(trade.roundId) && current.kind === 'errand') {
      if (!p.recordErrandTerminal) throw Error('ERRAND_TERMINAL_UNAVAILABLE');
      await p.recordErrandTerminal(tx, trade.roundId, tradeId, state);
      if (!decision && p.recordErrandReviews) {
        const ended = await p.readTrade(tx, tradeId);
        if (!row(ended) || ended.state !== 'ended' || ended.endedAt !== now || ended.version !== tradeVersion) throw new Error('ERRAND_END_UNCONFIRMED');
        await p.recordErrandReviews(tx, ended, now);
      }
    }
    if (firstFeeAtEnd) {
      const ended = await p.readTrade(tx, tradeId);
      if (!row(ended) || ended.state !== 'ended' || ended.version !== tradeVersion || ended.endedAt !== now
        || ended.firstFeeAtEnd !== firstFeeAtEnd || ended.pendingFeeIdAtEnd !== (trade.pendingFeeId ?? null)) {
        throw new Error('REPAIR_FIRST_FEE_AT_END_UNCONFIRMED');
      }
    }
    for (const grant of grants) {
      if (grant.needsRevocation) await p.updateGrant(tx, grant.id, { state: 'revoked', revokedAt: now, reason: state });
    }
    for (const account of [parties.publisherAccountId, parties.applicantAccountId]) {
      await p.notify(tx, parties, decision ? 'trade-cancelled' : 'trade-ended', account, tradeVersion, now, requestId);
    }
    return { tradeId, state, tradeVersion, termsId: current.termsId, dueAt: current.dueAt, endedAt: now };
  }

  async function expire(tradeId: string, requestId: string) {
    return p.runAtomic(async tx => {
      const trade = await p.readTrade(tx, tradeId);
      if (row(trade) && trade._id === tradeId && trade.contactAccessVersion === 1 && trade.state === 'ended' && positive(trade.endedAt)) {
        return { state: 'ended', endedAt: trade.endedAt, blocked: false };
      }
      const now = p.nowMilliseconds();
      const result = positive(now) ? await close(tx, tradeId, now, requestId) : null;
      return result ? { state: result.state, endedAt: result.endedAt, blocked: false } : { state: 'blocked', blocked: true };
    });
  }

  async function changePhone(tx: T, command: Extract<Command, { operation: 'account.bindPhone' }>, account: string, now: number) {
    const meta = await p.readContactVersion(tx, account);
    const prior = contactVersion(meta, account);
    const version = next(command.expectedVersion), updated = next(prior);
    if (!row(meta) || meta.version !== command.expectedVersion || !prior || !version || !updated) return null;
    const scope = await p.readAccountScope(tx, account);
    if (!row(scope) || scope.accountId !== account || scope.contactVersion !== prior || scope.complete !== true
      || scope.otherAuthorizations !== false || !Array.isArray(scope.tradeIds) || !scope.tradeIds.every(id)
      || new Set(scope.tradeIds).size !== scope.tradeIds.length || !Array.isArray(scope.subjectGrantIds)
      || !scope.subjectGrantIds.every(id) || new Set(scope.subjectGrantIds).size !== scope.subjectGrantIds.length) return null;
    const remaining = new Set(scope.subjectGrantIds);
    const effects = [];
    for (const tradeId of scope.tradeIds) {
      const trade = await p.readTrade(tx, tradeId);
      if (!row(trade) || trade._id !== tradeId || trade.contactAccessVersion !== 1
        || (trade.publisherAccountId !== account && trade.applicantAccountId !== account)) return null;
      if ((trade.state === 'ended' || trade.state === 'cancelled') && positive(trade.endedAt)) continue;
      const current = await activeTrade(tx, tradeId, now);
      if (!current) return null;
      const affected = current.grants.filter(g => g.active && g.subjectId === account);
      if (affected.some(g => g.contactVersion !== prior || !remaining.delete(g.id))) return null;
      const contact = affected.find(g => g.scope === 'trade-contact');
      const viewer = account === current.parties.publisherAccountId ? current.parties.applicantAccountId : current.parties.publisherAccountId;
      const fields = await permittedFields(p, tx, current.trade, viewer, now);
      if (current.trade.openObjectionId !== undefined && !fields) return null;
      const notify = !!contact && !!fields?.includes('phone');
      if (notify && !contactVersion(await p.readContactVersion(tx, viewer), viewer)) return null;
      effects.push({ trade: current.parties, affected, notify });
    }
    if (remaining.size !== 0) return null;
    const proof = await p.verifyPhone(tx, account, command.phoneCode);
    if (!row(proof) || proof.accountId !== account || proof.authorized !== true || proof.verified !== true
      || !positive(proof.verifiedAt) || proof.verifiedAt > now || !positive(proof.expiresAt) || proof.expiresAt <= now
      || typeof proof.phone !== 'string' || proof.phone === command.phoneCode || !validatePrivateAddressBookPhone(proof.phone).ok) return null;
    await claimAccountWriteControl(tx, account, p);
    if (await p.updatePhone(tx, account, command.expectedVersion, prior, proof.phone, proof.verifiedAt) !== 1) throw new Error('PHONE_UPDATE_UNCONFIRMED');
    const current = await p.readContactVersion(tx, account);
    const value = await p.readVerifiedContact(tx, account, { phone: true, wechatHandle: false });
    if (!row(current) || current.version !== version || contactVersion(current, account) !== updated || !row(value)
      || value.accountId !== account || value.contactVersion !== updated || value.phone !== proof.phone || value.phoneVerifiedAt !== proof.verifiedAt) {
      throw new Error('PHONE_UPDATE_UNCONFIRMED');
    }
    for (const effect of effects) {
      for (const grant of effect.affected) await p.updateGrant(tx, grant.id, { contactVersion: updated });
      if (effect.notify) {
        const recipient = account === effect.trade.publisherAccountId ? effect.trade.applicantAccountId : effect.trade.publisherAccountId;
        await p.notify(tx, effect.trade, 'phone-changed', recipient, updated, now, command.requestId);
      }
    }
    return { version, contactVersion: updated, verifiedAt: proof.verifiedAt };
  }

  async function project(tx: T, actor: string, operation: string, objectId: string, value: unknown) {
    if (!row(value) || !positive(value.version)) return null;
    if (operation === 'account.bindPhone') {
      if (actor !== objectId || !positive(value.contactVersion) || !positive(value.verifiedAt)) return null;
      const meta = await p.readContactVersion(tx, actor);
      if (!row(meta) || meta.version !== value.version || contactVersion(meta, actor) !== value.contactVersion) return null;
      const contact = await p.readVerifiedContact(tx, actor, { phone: true, wechatHandle: false });
      if (!row(contact) || contact.accountId !== actor || contact.contactVersion !== value.contactVersion || contact.phoneVerifiedAt !== value.verifiedAt
        || typeof contact.phone !== 'string' || !validatePrivateAddressBookPhone(contact.phone).ok) return null;
      return { version: value.version, contactVersion: value.contactVersion, verifiedAt: value.verifiedAt,
        maskedPhone: contact.phone.slice(0, 3) + '****' + contact.phone.slice(-4) };
    }
    if (operation === 'trade.requestCancel') {
      if (!id(value.changeId) || value.state !== 'pending') return null;
      const change = await p.readChange(tx, value.changeId);
      return row(change) && change._id === value.changeId && change.tradeId === objectId && change.authorId === actor
        && positive(change.version) && change.version >= value.version ? { changeId: value.changeId, state: 'pending', version: value.version } : null;
    }
    if (!id(value.tradeId) || !id(value.termsId) || !positive(value.dueAt) || !positive(value.tradeVersion)) return null;
    const change = await p.readChange(tx, objectId);
    const trade = await p.readTrade(tx, value.tradeId);
    if (!row(change) || change._id !== objectId || change.reviewerId !== actor || change.tradeId !== value.tradeId
      || (value.state !== 'approved' && value.state !== 'cancelled' && value.state !== 'declined') || change.state !== (value.state === 'declined' ? 'closed' : 'approved')
      || change.version !== value.version || !row(trade) || trade._id !== value.tradeId
      || (value.state !== 'declined' && (trade.state !== 'cancelled' || (trade.terminalVersion ?? trade.version) !== value.tradeVersion))
      || !positive(trade.version) || trade.version < value.tradeVersion || trade.termsId !== value.termsId || trade.dueAt !== value.dueAt
      || (trade.publisherAccountId !== actor && trade.applicantAccountId !== actor)) return null;
    return { changeId: objectId, state: value.state === 'declined' ? 'declined' : 'approved', version: value.version, tradeVersion: value.tradeVersion, termsId: value.termsId, dueAt: value.dueAt };
  }

  async function execute(input: unknown, query: boolean): Promise<CommandResult<unknown> | null> {
    const original = query ? parseOperationResultQuery(input) : null;
    const command = query ? null : parseRepairLifecycleCommand(input);
    const envelope = original ?? command;
    if (!envelope) return null;
    const { requestId, objectId } = envelope;
    const operation = command?.operation ?? (original?.payload.module + '.' + original?.payload.originalOperation);
    if (operation !== 'account.bindPhone' && operation !== 'trade.decideChange' && operation !== 'trade.requestCancel') return reject(requestId, 'INVALID_OBJECT');
    return p.runAtomic(async tx => {
      const account = await p.resolveAccount(tx);
      if (!account || (operation === 'account.bindPhone' && objectId !== account)) return reject(requestId, 'ACCESS_DENIED');
      const operationKey = command?.operationKey ?? original?.payload.originalOperationKey;
      if (!operationKey) return reject(requestId, 'INVALID_OBJECT');
      const key = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, objectId]), operation: 'public.' + operation, operationKey }, p.sha256);
      if (!key.ok) throw new Error('REPAIR_INVALID_KEY');
      const digest = command ? p.sha256(JSON.stringify([operation, objectId, command.expectedVersion,
        command.operation === 'account.bindPhone' ? command.phoneCode : command.operation === 'trade.requestCancel'
          ? [command.reason, command.keepIncurredFee] : command.decision === '拒绝' ? [command.decision, command.reason] : command.keepIncurredFee])) : undefined;
      const prior = await p.readReceipt(tx, key.documentId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== key.documentId || prior.accountId !== account || prior.objectId !== objectId
          || prior.operation !== operation || !id(prior.requestId) || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest)) {
          return reject(requestId, 'RESULT_NOT_VISIBLE');
        }
        if (command && prior.digest !== digest) return reject(requestId, 'OPERATION_KEY_CONFLICT');
        const value = await project(tx, account, operation, objectId, prior.value);
        if (!value) return reject(requestId, 'RESULT_NOT_VISIBLE');
        const originalResult = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return query ? { status: 'succeeded', requestId, value: { original: originalResult } } : originalResult;
      }
      if (!command || !digest) return { status: 'unknown', requestId };
      const now = p.nowMilliseconds();
      if (!positive(now) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('REPAIR_INVALID_FACTS');
      let result;
      if (command.operation === 'account.bindPhone') {
        result = await changePhone(tx, command, account, now);
      } else if (command.operation === 'trade.requestCancel') {
        const current = await activeTrade(tx, objectId, now);
        if (!current || !p.createChange || ![current.parties.publisherAccountId, current.parties.applicantAccountId].includes(account)
          || current.version !== command.expectedVersion || current.trade.pendingCancelId != null || current.trade.pendingFeeId != null
          || now > current.dueAt || !next(current.version)) return reject(requestId, 'CANCEL_PENDING');
        const changeId = key.documentId + '_cancel';
        const reviewerId = account === current.parties.publisherAccountId ? current.parties.applicantAccountId : current.parties.publisherAccountId;
        for (const party of [account, reviewerId]) await claimAccountWriteControl(tx, party, p);
        await p.createChange(tx, changeId, { _id: changeId, tradeId: objectId, kind: 'cancel', state: 'pending', version: 1,
          baseTermsId: current.termsId, authorId: account, reviewerId, receivedAt: now, reason: command.reason,
          ...(command.keepIncurredFee === undefined ? {} : { keepIncurredFee: command.keepIncurredFee }) });
        await p.updateTrade(tx, objectId, { pendingCancelId: changeId, version: current.version + 1 });
        await p.notify(tx, current.parties, 'cancel-requested', reviewerId, current.version + 1, now, requestId, key.documentId);
        result = { changeId, state: 'pending', version: 1 };
      } else {
        const change = await p.readChange(tx, objectId);
        if (!row(change) || !id(change.tradeId) || change.reviewerId !== account) return reject(requestId, 'ACCESS_DENIED');
        if (command.decision === '拒绝') {
          const current = await activeTrade(tx, change.tradeId, now);
          if (!current || change._id !== objectId || current.trade.pendingCancelId !== objectId || change.kind !== 'cancel' || change.state !== 'pending'
            || change.baseTermsId !== current.termsId || change.version !== command.expectedVersion || !next(change.version)
            || !next(current.version) || !positive(change.receivedAt) || change.receivedAt < Number(current.trade.confirmedAt)
            || change.receivedAt > now || (change.expiresAt != null && (!positive(change.expiresAt) || now >= change.expiresAt))
            || change.authorId === account || ![current.parties.publisherAccountId, current.parties.applicantAccountId].includes(account)
            || ![current.parties.publisherAccountId, current.parties.applicantAccountId].includes(String(change.authorId)) || now > current.dueAt)
            return reject(requestId, 'CHANGE_SUPERSEDED');
          for (const party of [current.parties.publisherAccountId, current.parties.applicantAccountId]) await claimAccountWriteControl(tx, party, p);
          if (await p.updateChange(tx, objectId, command.expectedVersion, 'closed', now, command.reason) !== 1) throw Error('REPAIR_CHANGE_UNCONFIRMED');
          const declined = await p.readChange(tx, objectId);
          if (!row(declined) || declined.state !== 'closed' || declined.version !== command.expectedVersion + 1
            || declined.declineReason !== command.reason) throw Error('REPAIR_CHANGE_UNCONFIRMED');
          await p.updateTrade(tx, change.tradeId, { pendingCancelId: null, version: current.version + 1 });
          await p.notify(tx, current.parties, 'cancel-declined', String(change.authorId), current.version + 1, now, requestId, key.documentId);
          result = { tradeId: change.tradeId, state: 'declined', version: command.expectedVersion + 1,
            tradeVersion: current.version + 1, termsId: current.termsId, dueAt: current.dueAt };
        } else {
          const closed = await close(tx, change.tradeId, now, requestId, { command, actor: account });
          result = closed && { ...closed, state: 'approved', version: command.expectedVersion + 1 };
        }
      }
      if (!result) return reject(requestId, command.operation === 'account.bindPhone' ? 'PHONE_PROOF_INVALID' : 'CHANGE_SUPERSEDED');
      const value = await project(tx, account, operation, objectId, result);
      if (!value) throw new Error('REPAIR_LIFECYCLE_UNCONFIRMED');
      await p.createReceipt(tx, key.documentId, { _id: key.documentId, accountId: account, objectId, operation, requestId, digest, value: result });
      return { status: 'succeeded', requestId, value };
    });
  }

  return { execute, expire };
}
