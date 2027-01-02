import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { parseTradeObjectionCommand } from '../contracts/repair-public-command';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { readErrandTradeBinding } from './errand-trade-read';
import { errandReviewId, errandReviewWindow } from './errand-accounting';
import type { RepairLifecycleFacts } from './repair-lifecycle';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const next = (v: unknown) => positive(v) && v < Number.MAX_SAFE_INTEGER ? v + 1 : null;
const same = (expected: Row, actual: unknown) => row(actual) && Object.entries(expected).every(([k,v]) => JSON.stringify(actual[k]) === JSON.stringify(v));

export interface ErrandObjectionPorts<T> extends AccountWriteControlStore<T>, Pick<RepairLifecycleFacts<T>, 'readLifecycle' | 'readChange' | 'updateChange'> {
  readonly binding: Parameters<typeof readErrandTradeBinding<T>>[0];
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, value: object) => Promise<void>;
  readonly readObjection: (tx: T, id: string) => Promise<unknown>;
  readonly writeObjection: (tx: T, id: string, value: Row, exists: boolean) => Promise<void>;
  readonly insertNote: (tx: T, id: string, value: Row) => Promise<void>;
  readonly readNote: (tx: T, id: string) => Promise<unknown>;
  readonly createChange: (tx: T, id: string, value: object) => Promise<void>;
  readonly updateTrade: (tx: T, id: string, value: object) => Promise<void>;
  readonly readReview: (tx: T, id: string) => Promise<unknown>;
  readonly readRatingForEligibility: (tx: T, eligibilityId: string) => Promise<unknown>;
  readonly readCommission: (tx: T, tradeId: string) => Promise<unknown>;
  readonly updateReview: (tx: T, id: string, value: object) => Promise<void>;
  readonly notify: (tx: T, trade: { _id: string; objectId: string; round: number }, event: 'objection-raised' | 'release-requested' | 'objection-released' | 'release-declined', recipient: string, version: number, at: number, requestId: string, receiptId: string) => Promise<void>;
  readonly sha256: IdempotencySha256Utf8Hex;
}

export async function updateErrandReviewDisputeState<T>(
  p: Pick<ErrandObjectionPorts<T>, 'readReview' | 'readRatingForEligibility' | 'updateReview' | 'sha256'>,
  tx: T, trade: Row, paused: boolean, at: number,
) {
  if (!id(trade._id) || !positive(at)) throw Error('ERRAND_REVIEW_SOURCE_INVALID');
  for (const direction of ['publisher', 'applicant'] as const) {
    const key = errandReviewId(trade._id, direction, p.sha256);
    const review = await p.readReview(tx, key);
    if (review === null) continue;
    if (!row(review) || review._id !== key || !row(review.source) || review.source.type !== 'trade'
      || review.source.id !== trade._id || !next(review.version)) throw Error('ERRAND_REVIEW_SOURCE_INVALID');
    const rating = await p.readRatingForEligibility(tx, key);
    if (rating !== null) {
      if (!row(rating) || !id(rating._id) || rating.eligibilityId !== key) throw Error('ERRAND_RATING_SOURCE_INVALID');
      continue;
    }
    if (paused && review.state === 'active') {
      const patch = { state: 'paused', version: Number(review.version) + 1, updatedAt: at };
      await p.updateReview(tx, key, patch);
      if (!same(patch, await p.readReview(tx, key))) throw Error('ERRAND_REVIEW_UNCONFIRMED');
    } else if (!paused && review.state === 'paused') {
      if (!Number.isSafeInteger(at + errandReviewWindow)) throw Error('ERRAND_REVIEW_TIME_INVALID');
      const patch = { state: 'active', resumedAt: at, expiresAt: at + errandReviewWindow, version: Number(review.version) + 1, updatedAt: at };
      await p.updateReview(tx, key, patch);
      if (!same(patch, await p.readReview(tx, key))) throw Error('ERRAND_REVIEW_UNCONFIRMED');
    }
  }
}

/** Local text-only candidate. The locked terms are a source reference, never a fee-version ID. */
export function createErrandObjectionService<T>(p: ErrandObjectionPorts<T>) {
  const hash = (value: unknown) => {
    const digest = p.sha256(JSON.stringify(value));
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('ERRAND_OBJECTION_HASH_INVALID');
    return digest;
  };
  return async function execute(input: unknown, lookup: boolean) {
    const command = lookup ? null : parseTradeObjectionCommand(input);
    const query = lookup ? parseOperationResultQuery(input) : null;
    const envelope = command ?? query;
    if (!envelope || (query && (query.payload.module !== 'trade' || !['raiseObjection', 'requestRelease', 'decideChange'].includes(query.payload.originalOperation)))) return undefined;
    const operation = command?.operation ?? query?.payload.originalOperation;
    const key = command?.operationKey ?? query?.payload.originalOperationKey;
    if (!operation || !key) return undefined;
    const reject = (code: string, category: 'forbidden' | 'business-rejected' = 'business-rejected') =>
      ({ status: 'rejected', requestId: envelope.requestId, error: { requestId: envelope.requestId, category, code } } as const);
    return p.runAtomic(async tx => {
      const actor = await p.resolveAccount(tx);
      if (!actor) return reject('ACCESS_DENIED', 'forbidden');
      const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([actor, envelope.objectId]), operation: 'public.trade.' + operation, operationKey: key }, p.sha256);
      if (!claim.ok) throw Error('ERRAND_OBJECTION_KEY_INVALID');
      const receiptId = claim.documentId;
      const prior = await p.readReceipt(tx, receiptId);
      if (prior !== null) {
        if (!row(prior) || prior._id !== receiptId || prior.accountId !== actor || prior.objectId !== envelope.objectId
          || prior.operation !== 'trade.' + operation || prior.errandObjection !== true) return undefined;
        if (!id(prior.requestId) || !id(prior.tradeId) || !positive(prior.tradeVersion) || !row(prior.value)
          || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest)) return reject('RESULT_NOT_VISIBLE');
        const trade = await p.binding.readTrade(tx, prior.tradeId);
        if (!row(trade) || trade._id !== prior.tradeId || !positive(trade.version) || trade.version < prior.tradeVersion
          || (trade.publisherAccountId !== actor && trade.applicantAccountId !== actor)) return reject('RESULT_NOT_VISIBLE');
        let value: Row;
        if (operation === 'raiseObjection') {
          const v = prior.value;
          const note = await p.readNote(tx, receiptId + '_objection_note');
          if (envelope.objectId !== prior.tradeId || !id(v.objectionId) || !positive(v.version) || !positive(v.receivedAt)
            || v.state !== '有效' || !row(note) || note.tradeId !== prior.tradeId || note.objectionId !== v.objectionId
            || note.authorId !== actor || note.receivedAt !== v.receivedAt || note.objectionVersion !== v.version)
            return reject('RESULT_NOT_VISIBLE');
          value = { objectionId: v.objectionId, version: v.version, receivedAt: v.receivedAt, state: '有效' };
        } else {
          const v = prior.value;
          const changeId = operation === 'requestRelease' ? receiptId + '_release' : envelope.objectId;
          const change = await p.readChange(tx, changeId);
          if (!row(change) || change._id !== changeId || change.tradeId !== prior.tradeId || change.kind !== 'release'
            || change.errandObjection !== true) return reject('RESULT_NOT_VISIBLE');
          if (operation === 'requestRelease') {
            if (v.changeId !== changeId || v.version !== 1 || !positive(v.coveredVersion)
              || change.authorId !== actor || change.objectionId !== envelope.objectId || change.coveredVersion !== v.coveredVersion)
              return reject('RESULT_NOT_VISIBLE');
            value = { changeId, version: 1, coveredVersion: v.coveredVersion };
          } else {
            if (v.changeId !== changeId || !positive(v.version) || (v.state !== 'approved' && v.state !== 'declined')
              || v.tradeVersion !== prior.tradeVersion || v.termsId !== trade.termsId || v.dueAt !== trade.dueAt
              || change.reviewerId !== actor || change.version !== v.version
              || change.state !== (v.state === 'approved' ? 'approved' : 'closed')) return reject('RESULT_NOT_VISIBLE');
            value = { changeId, state: v.state, version: v.version, tradeVersion: prior.tradeVersion, termsId: v.termsId, dueAt: v.dueAt };
          }
        }
        // requestId and operationKey are transport metadata and are excluded from the command digest.
        const canonical = command && hash([command.operation, command.objectId, command.expectedVersion,
          command.operation === 'raiseObjection' ? [command.kind, command.body, command.feeVersionId ?? null]
            : command.operation === 'requestRelease' ? command.lastNoteSeq : [command.decision, command.reason ?? null]]);
        if (command && canonical !== prior.digest) return reject('OPERATION_KEY_CONFLICT');
        const original = { status: 'succeeded', requestId: prior.requestId, value } as const;
        return lookup ? { status: 'succeeded', requestId: envelope.requestId, value: { original } } as const : original;
      }
      if (!command) {
        if (operation === 'requestRelease') return { status: 'unknown', requestId: envelope.requestId } as const;
        if (operation === 'raiseObjection' && await readErrandTradeBinding(p.binding, tx, envelope.objectId, actor, true))
          return { status: 'unknown', requestId: envelope.requestId } as const;
        return undefined;
      }
      let tradeId = envelope.objectId;
      let change: Row | null = null;
      if (command.operation === 'requestRelease') {
        const objection = await p.readObjection(tx, envelope.objectId);
        if (!row(objection) || objection._id !== envelope.objectId || !id(objection.tradeId) || objection.errandObjection !== true) return undefined;
        tradeId = objection.tradeId;
      } else if (command.operation === 'decideChange') {
        const value = await p.readChange(tx, envelope.objectId);
        if (!row(value) || value.kind !== 'release' || !id(value.tradeId) || value.errandObjection !== true) return undefined;
        change = value;
        tradeId = value.tradeId;
      }
      const binding = await readErrandTradeBinding(p.binding, tx, tradeId, actor, true);
      if (!binding) return undefined;
      const trade = binding.trade;
      const parties = [binding.publisher, binding.applicant];
      if (!parties.includes(actor)) return reject('ACCESS_DENIED', 'forbidden');
      const at = p.binding.nowMilliseconds();
      const facts = await p.readLifecycle(tx, tradeId);
      if (!positive(at) || !row(facts) || facts.complete !== true || facts.tradeId !== tradeId || facts.tradeVersion !== trade.version
        || facts.termsId !== trade.termsId || typeof facts.protected !== 'boolean' || !positive(facts.effectiveDeadline)
        || facts.effectiveDeadline < Number(trade.dueAt) || facts.openObjectionId !== trade.openObjectionId
        || facts.feeObjectionId !== trade.feeObjectionId) return reject('OBJECTION_UNCONFIRMED');
      const tradeVersion = next(trade.version);
      if (!tradeVersion) return reject('CHANGE_SUPERSEDED');
      let value: Row;
      let event: 'objection-raised' | 'release-requested' | 'objection-released' | 'release-declined';
      let recipient = actor === binding.publisher ? binding.applicant : binding.publisher;
      let objectionId: string;
      if (command.operation === 'raiseObjection') {
        if (trade.state !== 'active' || trade.version !== command.expectedVersion) return reject('OBJECTION_TOO_LATE');
        if (command.kind === '费用' && await p.readCommission(tx, tradeId) !== null) return reject('OBJECTION_TOO_LATE');
        // Both initial locked-service scopes use the verified protected deadline. Fees additionally require an unformed commission.
        const deadline = facts.effectiveDeadline;
        if (!positive(deadline) || at > deadline || at < Number(trade.confirmedAt)
          || (command.kind === '交付' && command.feeVersionId !== undefined)
          || (command.kind === '费用' && command.feeVersionId !== undefined)) return reject('OBJECTION_TOO_LATE');
        const pointer = command.kind === '交付' ? 'openObjectionId' : 'feeObjectionId';
        const existingId = trade[pointer];
        const rawExisting = id(existingId) ? await p.readObjection(tx, existingId) : null;
        if (existingId != null && (!row(rawExisting) || rawExisting._id !== existingId || rawExisting.tradeId !== tradeId
          || rawExisting.kind !== command.kind || rawExisting.errandObjection !== true || !['active', 'releasing'].includes(String(rawExisting.state))
          || !positive(rawExisting.lastNoteSeq) || !next(rawExisting.version) || rawExisting.sourceTermsId !== trade.termsId
          || !parties.includes(String(rawExisting.openedBy)) || !positive(rawExisting.receivedAt)
          || !positive(rawExisting.effectiveDeadline) || rawExisting.receivedAt > rawExisting.effectiveDeadline
          || (command.kind === '费用' && (!row(rawExisting.feeSource) || rawExisting.feeSource.type !== 'locked-service-terms'
            || rawExisting.feeSource.id !== trade.termsId || rawExisting.feeSource.serviceFeeFen !== binding.terms.serviceFeeFen))))
          return reject('OBJECTION_UNCONFIRMED');
        const existing = row(rawExisting) ? rawExisting : null;
        objectionId = id(existingId) ? existingId : receiptId + '_objection';
        const version = existing ? Number(existing.version) + 1 : 1;
        const seq = existing ? Number(existing.lastNoteSeq) + 1 : 1;
        if (!positive(seq)) return reject('OBJECTION_UNCONFIRMED');
        for (const party of parties) await claimAccountWriteControl(tx, party, p);
        if (existing && id(existing.releaseId)) {
          const pending = await p.readChange(tx, existing.releaseId);
          if (!row(pending) || pending.kind !== 'release' || pending.state !== 'pending' || pending.objectionId !== objectionId
            || !positive(pending.version) || await p.updateChange(tx, existing.releaseId, pending.version, 'closed', at) !== 1) throw Error('ERRAND_RELEASE_UNCONFIRMED');
        }
        const note = { _id: receiptId + '_objection_note', objectionId, tradeId, seq, objectionVersion: version,
          authorId: actor, body: command.body, receivedAt: at, version: 1 };
        await p.insertNote(tx, note._id, note);
        const summary = { _id: objectionId, tradeId, errandObjection: true, kind: command.kind, sourceTermsId: trade.termsId,
          ...(command.kind === '费用' ? { feeSource: { type: 'locked-service-terms', id: trade.termsId, serviceFeeFen: binding.terms.serviceFeeFen } } : {}),
          openedBy: existing ? existing.openedBy : actor, receivedAt: existing ? existing.receivedAt : at,
          effectiveDeadline: existing ? existing.effectiveDeadline : deadline, version, lastNoteSeq: seq, state: 'active', releaseId: null };
        await p.writeObjection(tx, objectionId, summary, !!existing);
        await p.updateTrade(tx, tradeId, { [pointer]: objectionId, version: tradeVersion });
        if (command.kind === '交付') await updateErrandReviewDisputeState(p, tx, trade, true, at);
        if (!same(note, await p.readNote(tx, note._id)) || !same(summary, await p.readObjection(tx, objectionId))
          || !same({ version: tradeVersion, [pointer]: objectionId }, await p.binding.readTrade(tx, tradeId))) throw Error('ERRAND_OBJECTION_UNCONFIRMED');
        value = { objectionId, version, receivedAt: at, state: '有效' };
        event = 'objection-raised';
      } else {
        objectionId = command.operation === 'requestRelease' ? envelope.objectId : String(change?.objectionId ?? '');
        const objection = id(objectionId) ? await p.readObjection(tx, objectionId) : null;
        if (!row(objection) || objection._id !== objectionId || objection.tradeId !== tradeId || objection.errandObjection !== true
          || objection.sourceTermsId !== trade.termsId || (objection.kind !== '交付' && objection.kind !== '费用')
          || !positive(objection.lastNoteSeq) || !next(objection.version)
          || !parties.includes(String(objection.openedBy)) || !positive(objection.receivedAt)
          || !positive(objection.effectiveDeadline) || objection.receivedAt > objection.effectiveDeadline
          || (objection.kind === '费用' && (!row(objection.feeSource) || objection.feeSource.type !== 'locked-service-terms'
            || objection.feeSource.id !== trade.termsId || objection.feeSource.serviceFeeFen !== binding.terms.serviceFeeFen))
          || trade[objection.kind === '交付' ? 'openObjectionId' : 'feeObjectionId'] !== objectionId) return reject('OBJECTION_CHANGED');
        if (command.operation === 'requestRelease') {
          if (objection.state !== 'active' || objection.releaseId != null || objection.version !== command.expectedVersion
            || objection.lastNoteSeq !== command.lastNoteSeq) return reject('OBJECTION_CHANGED');
          const changeId = receiptId + '_release';
          const proposal = { _id: changeId, tradeId, kind: 'release', state: 'pending', version: 1, errandObjection: true,
            objectionId, coveredVersion: objection.version, lastNoteSeq: objection.lastNoteSeq, authorId: actor, reviewerId: recipient,
            baseTermsId: trade.termsId, receivedAt: at };
          for (const party of parties) await claimAccountWriteControl(tx, party, p);
          await p.createChange(tx, changeId, proposal);
          await p.writeObjection(tx, objectionId, { ...objection, state: 'releasing', releaseId: changeId }, true);
          await p.updateTrade(tx, tradeId, { version: tradeVersion });
          if (!same(proposal, await p.readChange(tx, changeId))
            || !same({ state: 'releasing', releaseId: changeId }, await p.readObjection(tx, objectionId)))
            throw Error('ERRAND_RELEASE_UNCONFIRMED');
          value = { changeId, version: 1, coveredVersion: objection.version };
          event = 'release-requested';
        } else {
          if (!change || change._id !== envelope.objectId || change.reviewerId !== actor || change.authorId === actor
            || !parties.includes(String(change.authorId)) || change.state !== 'pending' || change.version !== command.expectedVersion
            || change.baseTermsId !== trade.termsId || objection.state !== 'releasing' || objection.releaseId !== change._id
            || change.coveredVersion !== objection.version || change.lastNoteSeq !== objection.lastNoteSeq) return reject('CHANGE_SUPERSEDED');
          for (const party of parties) await claimAccountWriteControl(tx, party, p);
          const agree = command.decision === '同意';
          if (await p.updateChange(tx, envelope.objectId, command.expectedVersion, agree ? 'approved' : 'closed', at, command.reason) !== 1)
            throw Error('ERRAND_RELEASE_UNCONFIRMED');
          await p.writeObjection(tx, objectionId, { ...objection, state: agree ? 'resolved' : 'active', releaseId: null,
            version: Number(objection.version) + 1, ...(agree ? { resolvedAt: at } : {}) }, true);
          const pointer = objection.kind === '交付' ? 'openObjectionId' : 'feeObjectionId';
          await p.updateTrade(tx, tradeId, { version: tradeVersion, ...(agree ? { [pointer]: null } : {}) });
          if (agree && objection.kind === '交付' && trade.state === 'ended') await updateErrandReviewDisputeState(p, tx, trade, false, at);
          if (!same({ state: agree ? 'approved' : 'closed', version: command.expectedVersion + 1 }, await p.readChange(tx, envelope.objectId))
            || !same({ state: agree ? 'resolved' : 'active', releaseId: null, version: Number(objection.version) + 1 },
              await p.readObjection(tx, objectionId))
            || (agree && !same({ [pointer]: null }, await p.binding.readTrade(tx, tradeId)))) throw Error('ERRAND_RELEASE_UNCONFIRMED');
          recipient = String(change.authorId);
          value = { changeId: envelope.objectId, state: agree ? 'approved' : 'declined', version: command.expectedVersion + 1,
            tradeVersion, termsId: trade.termsId, dueAt: trade.dueAt };
          event = agree ? 'objection-released' : 'release-declined';
        }
      }
      const digest = hash([command.operation, command.objectId, command.expectedVersion,
        command.operation === 'raiseObjection' ? [command.kind, command.body, command.feeVersionId ?? null]
          : command.operation === 'requestRelease' ? command.lastNoteSeq : [command.decision, command.reason ?? null]]);
      const receipt = { _id: receiptId, accountId: actor, objectId: envelope.objectId, operation: 'trade.' + operation,
        requestId: envelope.requestId, digest, errandObjection: true, tradeId, tradeVersion, value };
      await p.createReceipt(tx, receiptId, receipt);
      await p.notify(tx, { _id: tradeId, objectId: binding.demand._id as string, round: Number(trade.round) },
        event, recipient, tradeVersion, at, envelope.requestId, receiptId);
      if (!same(receipt, await p.readReceipt(tx, receiptId)) || !same({ version: tradeVersion }, await p.binding.readTrade(tx, tradeId)))
        throw Error('ERRAND_OBJECTION_UNCONFIRMED');
      return { status: 'succeeded', requestId: envelope.requestId, value } as const;
    });
  };
}
