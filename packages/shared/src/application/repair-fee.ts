import { parseRepairFeeRequest } from '../contracts/repair-public-command';
import { parseOperationResultQuery } from '../contracts/operation-result-query';
import { createIdempotencyDocumentId, type IdempotencySha256Utf8Hex } from '../contracts/idempotency';
import { isCnyFen } from '../contracts/money';
import { evaluateAccountQualification } from '../contracts/account-qualification';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { hasVerifiedRepairTermsRevision, preservesRepairTermsSource } from './repair-trade-contact';
import { finishOrdinaryDecision, ordinaryScope, type LinkedProposalPorts } from './repair-linked-proposal';
import { buildRepairMainCommission, coversRepairSupplement, finishRepairSupplementAdmission, hasRepairSupplementAdmission, readRepairFeeObjections,
  readRepairSupplementActive, repairRevisionWindow,
  repairSupplementAdmission, repairSupplementWindow, supplementEligibility, supplementSnapshot, type RepairSupplementStore } from './repair-supplement';

type Row = Record<string, unknown>;
type Decide = Extract<NonNullable<ReturnType<typeof parseRepairFeeRequest>>, { operation: 'decide' }>;
interface LinkedContentDecision {
  readonly changeId: string;
  readonly changeVersion: number;
  readonly baseTermsId: string;
  readonly initialTermsId: string;
  readonly termsRevision: number;
  readonly content: string;
}
const stateLabel: Readonly<Record<string, string>> = {
  pending: '待确认', effective: '已生效', superseded: '已替换', rejected: '拒绝', withdrawn: '撤回',
  expired: '超时', closed: '因交易取消关闭',
};
export interface RepairFeePorts<T> {
  readonly readStage: (tx: T, id: string) => Promise<unknown>;
  readonly readFee: (tx: T, id: string) => Promise<unknown>;
  readonly listFeeVersions: (tx: T, stageId: string, beforeRevision?: number) => Promise<unknown>;
  /** Opaque cursors must be authenticated or stored with both the account and stage scope. */
  readonly encodeCursor: (accountId: string, stageId: string, beforeRevision: number) => string;
  readonly decodeCursor: (accountId: string, stageId: string, cursor: string) => unknown;
  readonly readDecisionFacts: (tx: T, tradeId: string, feeId: string) => Promise<unknown>;
  /** Applies the exact decision in this transaction, including the linked change and appended terms when present. */
  readonly applyDecision: (tx: T, input: { tradeId: string; tradeVersion: number; stageId: string; feeId: string;
    feeVersion: number; actor: string; decision: Decide['decision']; reason?: string; at: number; requestId: string;
    linkedContent?: LinkedContentDecision; amounts?: { serviceFen: number; expenseFen: number } }) => Promise<unknown>;
  readonly readSettlement: (tx: T, tradeId: string) => Promise<unknown>;
}
/** Local isolated trial only. Regular settlement and historical reads have their own authorization. */
export interface SingleRepairTradeTrial {
  readonly tradeId: string;
  readonly feeId: string;
  readonly publisherId: string;
  readonly applicantId: string;
  readonly operationKey: string;
  readonly requestId: string;
  readonly decisionDigest: string;
}

// Keep the historical receipt encoding, including null array entries for omitted fields.
export function repairFeeDecisionDigest(command: Decide, sha256: IdempotencySha256Utf8Hex) {
  return sha256(JSON.stringify([command.expectedVersion, command.decision, command.reason, command.linkedChangeVersion]));
}

export function trialDecisionSnapshot(trial: SingleRepairTradeTrial, command: Decide, sha256: IdempotencySha256Utf8Hex) {
  if (trial.requestId !== command.requestId || trial.feeId !== command.objectId || trial.operationKey !== command.operationKey
    || trial.decisionDigest !== repairFeeDecisionDigest(command, sha256)) return null;
  const { decision, reason, linkedChangeVersion, ...envelope } = command;
  return Object.freeze({ protocolVersion: 1, ...envelope, payload: Object.freeze({ decision,
    ...(reason === undefined ? {} : { reason }),
    ...(linkedChangeVersion === undefined ? {} : { linkedChangeVersion }) }) });
}

interface Ports<T> extends RepairFeePorts<T>, AccountWriteControlStore<T> {
  readonly trial?: SingleRepairTradeTrial & { readonly readQualification: (tx: T, accountId: string) => Promise<unknown> };
  readonly proposal?: LinkedProposalPorts<T>;
  readonly supplement?: RepairSupplementStore<T>;
  readonly readContactVersion?: (tx: T, id: string) => Promise<unknown>;
  readonly readFile?: (tx: T, id: string) => Promise<unknown>;
  readonly mayReadProof?: (tx: T, accountId: string, tradeId: string, feeId: string, proofId: string, version: number, revision: number) => Promise<boolean>;
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly resolveAccount: (tx: T) => Promise<string | null>;
  readonly readTrade: (tx: T, id: string) => Promise<unknown>;
  readonly readTerms: (tx: T, id: string) => Promise<unknown>;
  readonly readChange?: (tx: T, id: string) => Promise<unknown>;
  readonly readReceipt: (tx: T, id: string) => Promise<unknown>;
  readonly createReceipt: (tx: T, id: string, row: object) => Promise<void>;
  readonly notify: (tx: T, evidence: { tradeId: string; objectId: string; round: number; receiptId: string; feeId: string;
    recipientId: string; state: '已生效' | '拒绝'; version: number; at: number; requestId: string }) => Promise<void>;
  readonly nowMilliseconds: () => number;
  readonly sha256: IdempotencySha256Utf8Hex;
}
function row(v: unknown): v is Row { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function id(v: unknown): v is string { return typeof v === 'string' && !!v && v.trim() === v; }
function positive(v: unknown): v is number { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function amount(v: unknown) { return v === undefined || isCnyFen(v); }
function text(v: unknown, limit: number): v is string { return id(v) && Array.from(v).length <= limit; }

export function settlementProjection(value: unknown) {
  if (!row(value) || (value.state !== '待定' && value.state !== '待确认' && value.state !== '补费中'
    && value.state !== '异议中' && value.state !== '可计佣') || !amount(value.serviceFen) || !amount(value.expenseFen)
    || value.saleFen !== undefined || (value.firstEffectiveAt !== undefined && !positive(value.firstEffectiveAt))
    || (value.supplementUntil !== undefined && (!positive(value.supplementUntil) || !positive(value.firstEffectiveAt)
      || value.supplementUntil <= value.firstEffectiveAt))) return null;
  const { state, serviceFen, expenseFen, firstEffectiveAt, supplementUntil } = value;
  return { state, ...(serviceFen === undefined ? {} : { serviceFen }), ...(expenseFen === undefined ? {} : { expenseFen }),
    ...(firstEffectiveAt === undefined ? {} : { firstEffectiveAt }), ...(supplementUntil === undefined ? {} : { supplementUntil }) };
}

export function createRepairFeeService<T>(p: Ports<T>) {
  const trial = p.trial;
  function inTrial(trade: Row) {
    return !trial || (trade._id === trial.tradeId && trade.state === 'ended'
      && trade.publisherAccountId === trial.publisherId && trade.applicantAccountId === trial.applicantId);
  }

  async function qualified(tx: T, account: string) {
    return !trial || evaluateAccountQualification(account, await trial.readQualification(tx, account)).qualified;
  }

  async function linkedContent(tx: T, trade: Row, fee: Row, facts: Row, command: Decide, account: string, other: string, now: number) {
    const changeId = fee.linkedChangeId;
    const baseTermsId = trade.termsId;
    if (trade.state !== 'active' || !p.readChange || !id(changeId) || facts.linkedChangeId !== changeId
      || !id(baseTermsId) || !positive(command.linkedChangeVersion) || command.linkedChangeVersion >= Number.MAX_SAFE_INTEGER
      || facts.linkedChangeVersion !== command.linkedChangeVersion) return null;
    const proposal = await p.readChange(tx, changeId);
    const base = await p.readTerms(tx, baseTermsId);
    if (!row(proposal) || proposal._id !== changeId || proposal.tradeId !== trade._id || proposal.kind !== 'content'
      || proposal.state !== 'pending' || proposal.version !== command.linkedChangeVersion || proposal.baseTermsId !== baseTermsId
      || proposal.feeVersionId !== fee._id || proposal.expectedFeeVersion !== fee.version
      || proposal.authorId !== other || proposal.reviewerId !== account || !positive(proposal.receivedAt)
      || !positive(trade.confirmedAt) || proposal.receivedAt < trade.confirmedAt || proposal.receivedAt > now
      || (proposal.expiresAt !== undefined && (!positive(proposal.expiresAt) || now >= proposal.expiresAt))
      || !row(proposal.proposal) || Object.keys(proposal.proposal).length !== 1 || !id(proposal.proposal.content)
      || !row(base) || base._id !== baseTermsId || base.tradeId !== trade._id || base.demandId !== trade.objectId
      || base.demandRevisionId !== trade.demandRevisionId || base.dueAt !== trade.dueAt || base.policyId !== trade.policyId
      || !positive(base.revision) || base.revision >= Number.MAX_SAFE_INTEGER || !await hasVerifiedRepairTermsRevision(tx, trade, base, p.readTerms)) return null;
    const initialTermsId = base.revision === 1 ? baseTermsId : trade.initialTermsId;
    if (!id(initialTermsId)) return null;
    const link: LinkedContentDecision = { changeId, changeVersion: command.linkedChangeVersion, baseTermsId, initialTermsId,
      termsRevision: base.revision + 1, content: proposal.proposal.content };
    return { link, base };
  }

  async function verifyContent(tx: T, trade: Row, updated: Row, linked: NonNullable<Awaited<ReturnType<typeof linkedContent>>>,
    feeId: string, feeVersion: number, account: string, other: string, approved: boolean, now: number) {
    const { link, base } = linked;
    const change = await p.readChange?.(tx, link.changeId);
    const old = await p.readTerms(tx, link.baseTermsId);
    if (!row(change) || change._id !== link.changeId || change.tradeId !== trade._id || change.kind !== 'content'
      || change.feeVersionId !== feeId || change.expectedFeeVersion !== feeVersion || change.baseTermsId !== link.baseTermsId
      || change.authorId !== other || change.reviewerId !== account || change.decidedAt !== now
      || change.version !== link.changeVersion + 1 || change.state !== (approved ? 'approved' : 'rejected')
      || !row(old) || old._id !== base._id || old.version !== base.version || old.revision !== base.revision
      || old.content !== base.content || old.changeId !== base.changeId || old.effectiveAt !== base.effectiveAt
      || old.initialTermsId !== base.initialTermsId || !preservesRepairTermsSource(base, old)) return false;
    if (!approved) return updated.termsId === link.baseTermsId && updated.initialTermsId === trade.initialTermsId;
    if (!id(updated.termsId) || updated.termsId === link.baseTermsId || updated.termsId === link.initialTermsId
      || updated.initialTermsId !== link.initialTermsId) return false;
    const terms = await p.readTerms(tx, updated.termsId);
    return row(terms) && terms._id === updated.termsId && terms.revision === link.termsRevision && terms.version === 1
      && terms.changeId === link.changeId && terms.initialTermsId === link.initialTermsId && terms.content === link.content
      && terms.effectiveAt === now && preservesRepairTermsSource(base, terms);
  }

  async function scope(tx: T, stageId: string, account: string) {
    const stage = await p.readStage(tx, stageId);
    if (!row(stage) || stage._id !== stageId || !id(stage.tradeId)) return null;
    const trade = await p.readTrade(tx, stage.tradeId);
    if (!row(trade) || trade._id !== stage.tradeId || trade.contactAccessVersion !== 1 || !positive(trade.version)
      || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId
      || (trade.publisherAccountId !== account && trade.applicantAccountId !== account)) return null;
    return { stage, trade, tradeId: stage.tradeId, tradeVersion: trade.version,
      other: account === trade.publisherAccountId ? trade.applicantAccountId : trade.publisherAccountId };
  }

  async function history(tx: T, account: string, stageId: string, cursor: unknown, requestId: string) {
    const current = await scope(tx, stageId, account);
    if (!current) return rejected(requestId, 'STAGE_NOT_VISIBLE');
    const before = id(cursor) ? p.decodeCursor(account, stageId, cursor) : undefined;
    if (cursor !== undefined && !positive(before)) return rejected(requestId, 'INVALID_CURSOR', 'invalid-input');
    const page = await p.listFeeVersions(tx, stageId, positive(before) ? before : undefined);
    if (!row(page) || !Array.isArray(page.rows) || page.rows.length > 50 || typeof page.more !== 'boolean'
      || (page.more && page.rows.length === 0)) throw new Error('FEE_HISTORY_UNCONFIRMED');
    const items = [];
    let previous = positive(before) ? before : Infinity;
    const seen = new Set<string>();
    for (const fee of page.rows) {
      if (!row(fee) || !id(fee._id) || seen.has(fee._id) || fee.stageId !== stageId || fee.tradeId !== current.tradeId || !positive(fee.version)
        || !positive(fee.revision) || fee.revision >= previous || !id(fee.state) || !Object.hasOwn(stateLabel, fee.state)
        || !text(fee.name, 30) || typeof fee.willingToAdvance !== 'boolean' || !amount(fee.advanceLimitFen)
        || !isCnyFen(fee.serviceFen) || !isCnyFen(fee.expenseFen) || (fee.expiresAt !== undefined && !positive(fee.expiresAt))
        || !Array.isArray(fee.items) || !fee.items.length || fee.items.length > 20) throw new Error('FEE_HISTORY_UNCONFIRMED');
      seen.add(fee._id);
      previous = fee.revision;
      const lines = [];
      for (const line of fee.items) {
        if (!row(line) || line.lineNo !== lines.length + 1 || !text(line.name, 30) || !isCnyFen(line.amountFen)
          || (line.kind !== '服务费' && line.kind !== '实际支出')
          || (line.note !== undefined && (typeof line.note !== 'string' || Array.from(line.note).length > 300))) {
          throw new Error('FEE_HISTORY_UNCONFIRMED');
        }
        const proofIds = [];
        if (p.mayReadProof && current.trade.state === 'active' && current.trade.endedAt == null
          && (fee.state === 'pending' || fee.state === 'effective') && line.kind === '实际支出'
          && Array.isArray(line.proofIds) && line.proofIds.length <= 3 && line.proofIds.every(id)) {
          for (const proof of new Set(line.proofIds)) {
            if (await p.mayReadProof(tx, account, current.tradeId, fee._id, proof, fee.version, fee.revision) === true) proofIds.push(proof);
          }
        }
        lines.push({ lineNo: line.lineNo, name: line.name, kind: line.kind, amountFen: line.amountFen,
          ...(line.note === undefined ? {} : { note: line.note }), ...(proofIds.length ? { proofIds } : {}) });
      }
      items.push({ feeVersionId: fee._id, stageId, version: fee.version, revision: fee.revision, name: fee.name,
        state: stateLabel[fee.state], items: lines, willingToAdvance: fee.willingToAdvance, serviceFen: fee.serviceFen, expenseFen: fee.expenseFen,
        ...(fee.advanceLimitFen === undefined ? {} : { advanceLimitFen: fee.advanceLimitFen }),
        ...(fee.expiresAt === undefined ? {} : { expiresAt: fee.expiresAt }) });
    }
    return { status: 'succeeded', requestId, value: { items,
      ...(page.more ? { nextCursor: p.encodeCursor(account, stageId, previous) } : {}) } } as const;
  }

  function ordinaryPorts() {
    return p.proposal?.ordinary && p.readContactVersion && p.readChange
      ? { ...p, proposal: p.proposal, readContactVersion: p.readContactVersion, readChange: p.readChange } : null;
  }

  async function decide(tx: T, account: string, objectId: string, requestId: string, key: string, command?: Decide, admit = false) {
    const digest = command && repairFeeDecisionDigest(command, p.sha256);
    if (trial && (trial.applicantId !== account || trial.feeId !== objectId || trial.operationKey !== key
      || (command && (trial.requestId !== requestId || trial.decisionDigest !== digest)))) return rejected(requestId, 'FEE_NOT_VISIBLE');
    const fee = await p.readFee(tx, objectId);
    if (!row(fee) || fee._id !== objectId || !id(fee.stageId) || !id(fee.tradeId) || fee.approverId !== account
      || (trial && fee.tradeId !== trial.tradeId)) {
      return rejected(requestId, 'FEE_NOT_VISIBLE');
    }
    const current = await scope(tx, fee.stageId, account);
    if (!current || current.tradeId !== fee.tradeId || fee.authorId !== current.other || !inTrial(current.trade)) {
      return rejected(requestId, 'FEE_NOT_VISIBLE');
    }
    if (command && !await qualified(tx, account)) {
      // A committed admission still needs reconciliation if the next transaction loses qualification.
      if (current.trade.supplementDecisionAdmissionId != null) return { status: 'unknown', requestId } as const;
      return rejected(requestId, 'ACCESS_DENIED');
    }
    const claim = createIdempotencyDocumentId({ trustedScope: JSON.stringify([account, objectId]), operation: 'public.fee.decide', operationKey: key }, p.sha256);
    if (!claim.ok) throw new Error('FEE_KEY_UNCONFIRMED');
    const prior = await p.readReceipt(tx, claim.documentId);
    if (prior !== null) {
      if (!row(prior) || prior._id !== claim.documentId || prior.operation !== 'fee.decide' || prior.accountId !== account
        || prior.objectId !== objectId || prior.tradeId !== fee.tradeId || prior.stageId !== fee.stageId || !id(prior.requestId)
        || (trial && (prior.requestId !== trial.requestId || prior.digest !== trial.decisionDigest))
        || typeof prior.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prior.digest) || !row(prior.value)
        || !positive(prior.value.version) || !positive(fee.version) || fee.version < prior.value.version
        || (prior.value.state !== '已生效' && prior.value.state !== '拒绝')) return rejected(requestId, 'FEE_NOT_VISIBLE');
      if (command && prior.digest !== digest) return rejected(requestId, 'OPERATION_KEY_CONFLICT', 'business-rejected');
      const settlement = settlementProjection(prior.value.settlement);
      if (!settlement) return rejected(requestId, 'FEE_NOT_VISIBLE');
      const original = { status: 'succeeded', requestId: prior.requestId, value: { state: prior.value.state, version: prior.value.version, settlement } } as const;
      return command ? original : { status: 'succeeded', requestId, value: { original } } as const;
    }
    if (!command) return { status: 'unknown', requestId } as const;
    const { trade, tradeId, tradeVersion, stage } = current;
    const now = p.nowMilliseconds();
    const store = trade.state === 'ended' ? p.supplement : undefined;
    const supplement = store && positive(now) ? supplementEligibility(trade, await p.readSettlement(tx, tradeId), now) : null;
    const input = { id: claim.documentId, actor: account, digest: digest ?? '', operation: 'fee.decide' as const,
      target: objectId, version: command.expectedVersion, requestId, at: now, operationKey: key,
      payload: [command.expectedVersion, command.decision, command.reason ?? null, command.linkedChangeVersion ?? null] };
    const pendingAdmission = store && trade.supplementDecisionAdmissionId != null
      ? await repairSupplementAdmission(store, tx, trade, input, false) : null;
    if (typeof pendingAdmission === 'string') return rejected(requestId,
      pendingAdmission === 'conflict' ? 'OPERATION_KEY_CONFLICT' : 'SUPPLEMENT_REQUEST_PENDING', 'business-rejected');
    const receivedAt = pendingAdmission?.at ?? now;
    const existingCommission = store ? await store.readCommission(tx, tradeId) : null;
    if (!positive(now) || !digest || !/^[a-f0-9]{64}$/.test(digest) || fee.state !== 'pending' || fee.version !== command.expectedVersion
      || trade.pendingFeeId !== objectId || tradeVersion >= Number.MAX_SAFE_INTEGER
      || (trade.state !== 'active' && trade.state !== 'cancelled' && (!supplement || existingCommission !== null)) || !id(trade.termsId)
      || (fee.expiresAt !== undefined && (!positive(fee.expiresAt) || receivedAt > fee.expiresAt))
      || (supplement && (supplement.until === null ? stage.activeVersionId !== undefined || fee.supplementSubmittedAt !== undefined
        : !positive(fee.supplementSubmittedAt) || fee.supplementSubmittedAt > supplement.until
          || fee.expiresAt !== fee.supplementSubmittedAt + repairRevisionWindow
          || stage.activeVersionId !== supplement.settlement.supplementActiveFeeId))) {
      return rejected(requestId, 'FEE_VERSION_STALE', 'version-conflict');
    }
    const factsVersion = supplement && trade.pendingFeeIdAtEnd === objectId && trade.terminalVersion === tradeVersion ? tradeVersion - 1 : tradeVersion;
    const facts = await p.readDecisionFacts(tx, tradeId, objectId);
    if (!row(facts) || facts.tradeId !== tradeId || facts.tradeVersion !== factsVersion || facts.feeId !== objectId
      || facts.feeVersion !== command.expectedVersion || facts.termsId !== trade.termsId
      || facts.complete !== true || facts.decideAllowed !== true) return rejected(requestId, 'FEE_FACTS_UNCONFIRMED', 'business-rejected');
    const linked = facts.kind === 'linked-content' ? await linkedContent(tx, trade, fee, facts, command, account, current.other, now) : null;
    const independent = facts.kind === 'independent-ordinary' && command.linkedChangeVersion === undefined
      && fee.linkedChangeId == null && facts.linkedChangeId == null;
    if (!independent && !linked) return rejected(requestId, 'FEE_FACTS_UNCONFIRMED', 'business-rejected');
    const managed = p.proposal?.ordinary || facts.baseFeeVersionId !== undefined || stage.stageNo !== undefined;
    const ports = ordinaryPorts();
    const ordinary = ports ? await ordinaryScope(ports, tx, trade, fee, receivedAt, !!supplement) : null;
    if ((managed || supplement) && !ordinary) {
      return rejected(requestId, 'FEE_FACTS_UNCONFIRMED', 'business-rejected');
    }
    if (admit && !supplement) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
    if (store && supplement && admit) {
      if (!pendingAdmission) {
        await claimAccountWriteControl(tx, account, p);
        await claimAccountWriteControl(tx, current.other, p);
        const accepted = await repairSupplementAdmission(store, tx, trade, input, true);
        if (typeof accepted === 'string' || !supplementSnapshot({ ...trade, supplementDecisionAdmissionId: accepted.id }, await p.readTrade(tx, tradeId))) {
          throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
        }
      }
      return { status: 'admitted', requestId } as const;
    }
    if (store && supplement && !pendingAdmission) throw new Error('SUPPLEMENT_ADMISSION_UNCONFIRMED');
    const objection = store && supplement ? readRepairFeeObjections(await store.readFeeObjections(tx, tradeId), tradeId, supplement.until) : null;
    if (store && !objection) throw new Error('SUPPLEMENT_OBJECTION_UNCONFIRMED');
    if (pendingAdmission) requestId = pendingAdmission.requestId;
    await claimAccountWriteControl(tx, account, p);
    await claimAccountWriteControl(tx, current.other, p);
    if (await p.applyDecision(tx, { tradeId, tradeVersion, stageId: fee.stageId, feeId: objectId, feeVersion: command.expectedVersion,
      actor: account, decision: command.decision, reason: command.reason, at: now, requestId,
      ...(linked ? { linkedContent: linked.link } : {}), ...(ordinary ? { amounts: ordinary.amounts } : {}) }) !== 1) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
    const approved = command.decision === '同意';
    const settlementPatch: Row = supplement ? approved ? {
      state: objection?.blocking ? '异议中' : '补费中', supplementActiveFeeId: objectId,
      ...(supplement.until === null ? { firstEffectiveAt: now, supplementUntil: now + repairSupplementWindow } : {}),
    } : supplement.until === null ? { state: '待定' } : {} : {};
    if (store && Object.keys(settlementPatch).length) await store.updateSettlement(tx, tradeId, settlementPatch);
    if (store && pendingAdmission) await finishRepairSupplementAdmission(store, tx, tradeId, pendingAdmission.id, 'fee.decide', now);
    const after = await p.readFee(tx, objectId);
    const updated = await scope(tx, fee.stageId, account);
    const settlementRow = await p.readSettlement(tx, tradeId);
    const settlement = settlementProjection(settlementRow);
    const state = approved ? 'effective' : 'rejected';
    const version = command.expectedVersion + 1;
    if (!row(after) || after._id !== objectId || after.tradeId !== tradeId || after.stageId !== fee.stageId
      || after.approverId !== account || after.authorId !== fee.authorId || after.linkedChangeId !== fee.linkedChangeId
      || after.version !== version || after.state !== state
      || !updated || updated.tradeId !== tradeId || updated.tradeVersion !== tradeVersion + 1
      || updated.trade.state !== trade.state || updated.other !== current.other || updated.trade.pendingFeeId !== null
      || (pendingAdmission && (updated.trade.supplementDecisionAdmissionId !== null
        || updated.trade.supplementObjectionAdmissionId !== trade.supplementObjectionAdmissionId
        || updated.trade.endedAt !== trade.endedAt || updated.trade.firstFeeAtEnd !== trade.firstFeeAtEnd
        || JSON.stringify(updated.trade.commissionTerms) !== JSON.stringify(trade.commissionTerms)))
      || updated.trade.dueAt !== trade.dueAt || updated.trade.demandRevisionId !== trade.demandRevisionId
      || updated.trade.roundId !== trade.roundId || updated.trade.policyId !== trade.policyId
      || (linked ? !await verifyContent(tx, trade, updated.trade, linked, objectId, command.expectedVersion, account, current.other, approved, now)
        : updated.trade.termsId !== trade.termsId || updated.trade.initialTermsId !== trade.initialTermsId)
      || updated.stage.activeVersionId !== (approved ? objectId : stage.activeVersionId)
      || !row(settlementRow) || settlementRow.tradeId !== tradeId || settlementRow.termsId !== updated.trade.termsId || !settlement) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
    if (!id(trade.objectId) || !positive(trade.round) || updated.trade.objectId !== trade.objectId || updated.trade.round !== trade.round) {
      throw new Error('FEE_NOTICE_SOURCE_UNCONFIRMED');
    }
    if (ports && ordinary) {
      if (JSON.stringify(after.items) !== JSON.stringify(fee.items) || after.serviceFen !== fee.serviceFen
        || after.expenseFen !== fee.expenseFen || after.name !== fee.name || after.revision !== fee.revision
        || after.willingToAdvance !== fee.willingToAdvance || after.advanceLimitFen !== fee.advanceLimitFen) {
        throw new Error('FEE_DECISION_UNCONFIRMED');
      }
      await finishOrdinaryDecision(ports, tx, ordinary, updated.trade, approved, now, { settlement: settlementPatch });
    }
    const value = { state: approved ? '已生效' as const : '拒绝' as const, version, settlement };
    const receipt = { _id: claim.documentId, accountId: account, objectId,
      tradeId, stageId: fee.stageId, operation: 'fee.decide', requestId, digest, decidedAt: now, value };
    await p.createReceipt(tx, claim.documentId, receipt);
    if (ordinary && JSON.stringify(await p.readReceipt(tx, claim.documentId)) !== JSON.stringify(receipt)) {
      throw new Error('FEE_DECISION_UNCONFIRMED');
    }
    for (const recipientId of [account, current.other]) {
      await p.notify(tx, { tradeId, objectId: trade.objectId, round: trade.round, receiptId: claim.documentId, feeId: objectId,
        recipientId, state: value.state, version, at: now, requestId });
    }
    return { status: 'succeeded', requestId, value } as const;
  }

  async function scan(tradeId: string, guard?: (tx: T) => Promise<'allowed' | 'deferred' | 'rejected'>) {
    return p.runAtomic(async tx => {
      const permission = await guard?.(tx);
      if (permission && permission !== 'allowed') return { status: permission };
      const store = p.supplement;
      const trade = await p.readTrade(tx, tradeId);
      if (trial && (!row(trade) || !inTrial(trade) || !await qualified(tx, trial.publisherId)
        || !await qualified(tx, trial.applicantId))) return { status: 'rejected' } as const;
      const now = p.nowMilliseconds();
      const deferred = { status: 'deferred' } as const;
      if (!store || !row(trade) || trade._id !== tradeId || trade.contactAccessVersion !== 1 || !positive(now)
        || !positive(trade.version) || trade.version >= Number.MAX_SAFE_INTEGER || !id(trade.publisherAccountId)
        || !id(trade.applicantAccountId) || trade.publisherAccountId === trade.applicantAccountId) return deferred;
      const eligibility = supplementEligibility(trade, await p.readSettlement(tx, tradeId), now);
      if (!eligibility?.until || hasRepairSupplementAdmission(trade)) return deferred;
      const active = await readRepairSupplementActive(p, tx, tradeId, eligibility.settlement);
      if (!active) throw new Error('SUPPLEMENT_ACTIVE_FEE_UNCONFIRMED');
      const prior = await store.readCommission(tx, tradeId);
      if (prior !== null) {
        const projected = row(prior) && positive(prior.formedAt) && prior.formedAt > eligibility.until && prior.formedAt <= now
          ? buildRepairMainCommission(trade, eligibility.settlement, prior.formedAt) : null;
        if (!projected || !supplementSnapshot(projected, prior) || trade.pendingFeeId != null) throw new Error('SUPPLEMENT_COMMISSION_UNCONFIRMED');
        return { status: 'succeeded', value: projected } as const;
      }
      const objection = readRepairFeeObjections(await store.readFeeObjections(tx, tradeId), tradeId, eligibility.until);
      if (!objection) throw new Error('SUPPLEMENT_OBJECTION_UNCONFIRMED');
      const pendingId = trade.pendingFeeId;
      const pending = id(pendingId) ? await p.readFee(tx, pendingId) : null;
      if (pendingId != null && (!row(pending) || pending._id !== pendingId || pending.tradeId !== tradeId || pending.state !== 'pending'
        || pending.stageId !== active.stage._id || !positive(pending.supplementSubmittedAt) || pending.supplementSubmittedAt > eligibility.until
        || !positive(pending.expiresAt) || pending.expiresAt !== pending.supplementSubmittedAt + repairRevisionWindow)) {
        throw new Error('SUPPLEMENT_PENDING_FEE_UNCONFIRMED');
      }
      const expired = row(pending) && positive(pending.expiresAt) && now > pending.expiresAt ? pending : null;
      const commission = now > eligibility.until && (!pending || expired) && !objection.blocking
        ? buildRepairMainCommission(trade, eligibility.settlement, now) : null;
      if (!expired && !commission) return deferred;
      const coveredDeadline = expired && positive(expired.expiresAt)
        ? (commission ? Math.max(expired.expiresAt, eligibility.until) : expired.expiresAt) : eligibility.until;
      if (trial && !store.ordering) return deferred;
      if (store.ordering && !await coversRepairSupplement(store.ordering, tx, tradeId, coveredDeadline, now)) return deferred;
      for (const party of [trade.publisherAccountId, trade.applicantAccountId]) await claimAccountWriteControl(tx, party, p);
      const tradePatch = { version: trade.version + 1, ...(expired ? { pendingFeeId: null } : {}) };
      if (expired) {
        const ports = ordinaryPorts();
        const ordinary = ports && positive(expired.expiresAt) ? await ordinaryScope(ports, tx, trade, expired, expired.expiresAt, true) : null;
        const patch = { state: 'expired', version: Number(expired.version) + 1, closedAt: now, closeReason: 'supplement-revision-timeout' };
        if (!ordinary || !ports?.proposal.ordinary || await ports.proposal.ordinary.updateFee(tx, ordinary.feeId, patch) !== 1
          || !supplementSnapshot({ ...expired, ...patch }, await p.readFee(tx, ordinary.feeId))) throw new Error('SUPPLEMENT_FEE_EXPIRY_UNCONFIRMED');
        await store.updateTrade(tx, tradeId, tradePatch);
        const updated = await p.readTrade(tx, tradeId);
        if (!row(updated) || !supplementSnapshot({ ...trade, ...tradePatch }, updated)) throw new Error('SUPPLEMENT_TRADE_UNCONFIRMED');
        await finishOrdinaryDecision(ports, tx, ordinary, updated, false, now, { expired: true });
      } else {
        // Include the same trade row as admission in the durable write set.
        const clear = { supplementDecisionAdmissionId: null, supplementObjectionAdmissionId: null };
        await store.updateTrade(tx, tradeId, clear);
        if (!supplementSnapshot({ ...trade, ...clear }, await p.readTrade(tx, tradeId))) throw new Error('SUPPLEMENT_TRADE_UNCONFIRMED');
      }
      if (commission) {
        await store.insertCommission(tx, tradeId, commission);
        await store.updateSettlement(tx, tradeId, { state: '可计佣' });
        if (!supplementSnapshot(commission, await store.readCommission(tx, tradeId))
          || !supplementSnapshot({ ...eligibility.settlement, state: '可计佣' }, await p.readSettlement(tx, tradeId))) {
          throw new Error('SUPPLEMENT_COMMISSION_UNCONFIRMED');
        }
        return { status: 'succeeded', value: commission } as const;
      }
      return { status: 'expired' } as const;
    });
  }

  async function execute(input: unknown, lookup: boolean, admit = false) {
    const query = lookup ? parseOperationResultQuery(input) : null;
    const request = lookup ? null : parseRepairFeeRequest(input);
    const envelope = request ?? query;
    if (!envelope || (query && (query.payload.module !== 'fee' || query.payload.originalOperation !== 'decide'))) return null;
    return p.runAtomic(async tx => {
      const { requestId, objectId } = envelope;
      const account = await p.resolveAccount(tx);
      if (!account) return rejected(requestId, 'ACCESS_DENIED');
      if (request?.operation === 'history') return history(tx, account, objectId, request.cursor, requestId);
      if (request?.operation === 'decide') return decide(tx, account, objectId, requestId, request.operationKey, request, admit);
      if (query) return decide(tx, account, objectId, requestId, query.payload.originalOperationKey);
      return null;
    });
  }
  return { execute, scan };
}

function rejected(requestId: string, code: string, category: 'forbidden' | 'invalid-input' | 'business-rejected' | 'version-conflict' = 'forbidden') {
  return { status: 'rejected', requestId, error: { requestId, category, code } } as const;
}
