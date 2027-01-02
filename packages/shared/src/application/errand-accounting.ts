import { calculateCommissionFen } from '../contracts/commission-policy';
import { isCnyFen } from '../contracts/money';
import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';
import { readErrandTradeBinding } from './errand-trade-read';
import type { RepairPublicGatewayPorts } from './repair-public-gateway';

type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
export const errandReviewWindow = 7 * 24 * 60 * 60 * 1000;

/** A verified identity check and its protected person key, read in the selection transaction. */
export interface ErrandPersonEvidence {
  readonly accountId: string;
  readonly identityCheckId: string;
  readonly personId: string;
  readonly identityState: 'verified';
  readonly personState: 'active';
}

export function verifiedErrandPerson(value: unknown, accountId: string): ErrandPersonEvidence | null {
  return row(value) && value.accountId === accountId && id(value.identityCheckId) && id(value.personId)
    && value.identityState === 'verified' && value.personState === 'active'
    ? { accountId, identityCheckId: value.identityCheckId, personId: value.personId, identityState: 'verified', personState: 'active' } : null;
}

type BindingPorts<T> = Pick<RepairPublicGatewayPorts<T>, 'readTrade' | 'readDemand' | 'readRound' | 'readTerms' |
  'readApplication' | 'readApplicationRevision' | 'sha256' | 'nowMilliseconds'> & {
  readonly readPrivate: (tx: T, id: string) => Promise<unknown>;
};

export interface ErrandAccountingPorts<T> extends BindingPorts<T>, AccountWriteControlStore<T> {
  readonly runAtomic: <R>(work: (tx: T) => Promise<R>) => Promise<R>;
  readonly readCommission: (tx: T, tradeId: string) => Promise<unknown>;
  readonly insertCommission: (tx: T, tradeId: string, value: Row) => Promise<void>;
  readonly readReview: (tx: T, reviewId: string) => Promise<unknown>;
  readonly insertReview: (tx: T, reviewId: string, value: Row) => Promise<void>;
}

export function errandReviewId(tradeId: string, direction: 'publisher' | 'applicant', sha256: BindingPorts<unknown>['sha256']) {
  const digest = sha256(JSON.stringify(['o2o.errand.review.v1', tradeId, direction]));
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('ERRAND_REVIEW_ID_INVALID');
  return digest;
}

function same(expected: Row, actual: unknown) {
  return row(actual) && Object.entries(expected).every(([k, v]) => JSON.stringify(actual[k]) === JSON.stringify(v));
}

/** Called in the normal-end transaction. Missing identity evidence only withholds review eligibility. */
export async function createErrandReviewEligibility<T>(p: ErrandAccountingPorts<T>, tx: T, trade: Row, at: number) {
  if (!id(trade._id) || !id(trade.publisherAccountId) || !id(trade.applicantAccountId) || !time(at)
    || trade.state !== 'ended' || trade.endedAt !== at || !time(trade.dueAt) || at <= trade.dueAt) throw new Error('ERRAND_END_UNCONFIRMED');
  if (!id(trade.publisherPersonId) || !id(trade.applicantPersonId) || !id(trade.publisherIdentityCheckId)
    || !id(trade.applicantIdentityCheckId) || trade.publisherPersonId === trade.applicantPersonId) return;
  const publisher = { accountId: trade.publisherAccountId, personId: trade.publisherPersonId };
  const applicant = { accountId: trade.applicantAccountId, personId: trade.applicantPersonId };
  if (!Number.isSafeInteger(at + errandReviewWindow)) throw new Error('ERRAND_REVIEW_TIME_INVALID');
  for (const direction of ['publisher', 'applicant'] as const) {
    const author = direction === 'publisher' ? publisher : applicant;
    const subject = direction === 'publisher' ? applicant : publisher;
    const reviewId = errandReviewId(trade._id, direction, p.sha256);
    const value = { _id: reviewId, createdAt: at, updatedAt: at, version: 1, source: { type: 'trade', id: trade._id },
      direction: direction === 'publisher' ? '发布方评对方' : '对方评发布方',
      authorId: author.accountId, subjectId: subject.accountId, authorPersonId: author.personId,
      subjectPersonId: subject.personId, kind: 'errand', subjectRole: direction === 'publisher' ? '服务方' : '客户',
      firstEligibleAt: at, expiresAt: at + errandReviewWindow, state: 'active', experienceKey: trade._id };
    const prior = await p.readReview(tx, reviewId);
    if (prior === null) await p.insertReview(tx, reviewId, value);
    else if (!same(value, prior)) throw new Error('ERRAND_REVIEW_CONFLICT');
    if (!same(value, await p.readReview(tx, reviewId))) throw new Error('ERRAND_REVIEW_UNCONFIRMED');
  }
}

/** Internal form-commission use case. The confirmed terms contain service fee only. */
export function createErrandCommissionService<T>(p: ErrandAccountingPorts<T>) {
  async function form(tradeId: string) {
    return p.runAtomic(async tx => {
      const raw = await p.readTrade(tx, tradeId);
      if (!row(raw) || raw._id !== tradeId || !id(raw.publisherAccountId) || !id(raw.applicantAccountId)
        || raw.publisherAccountId === raw.applicantAccountId || raw.state !== 'ended' || !time(raw.endedAt)
        || !time(raw.dueAt) || raw.endedAt <= raw.dueAt || raw.endedAt > p.nowMilliseconds()) return { status: 'deferred' } as const;
      const b = await readErrandTradeBinding(p, tx, tradeId, raw.publisherAccountId, true);
      if (!b || b.trade.state !== 'ended' || !isCnyFen(b.terms.serviceFeeFen) || !row(b.trade.commissionTerms)
        || !time(b.trade.commissionTerms.rateBasisPoints) || b.trade.commissionTerms.capFen !== null
        || !id(b.trade.policyId)) return { status: 'deferred' } as const;
      const prior = await p.readCommission(tx, tradeId);
      const at = prior === null ? p.nowMilliseconds() : row(prior) ? prior.formedAt : null;
      if (!time(at) || at < raw.endedAt || at > p.nowMilliseconds()) throw new Error('ERRAND_COMMISSION_TIME_INVALID');
      const terms = { rateBasisPoints: b.trade.commissionTerms.rateBasisPoints, capFen: null };
      const value = { _id: tradeId, createdAt: at, updatedAt: at, version: 1,
        tradeId, accountId: b.applicant, debtorId: b.applicant, policyId: b.trade.policyId,
        termsId: b.trade.termsId, commissionTerms: terms, basisFen: b.terms.serviceFeeFen,
        rateBps: terms.rateBasisPoints, capFen: terms.capFen,
        commissionFen: calculateCommissionFen(b.terms.serviceFeeFen, terms), formedAt: at,
        month: new Date(at + 8 * 60 * 60 * 1000).toISOString().slice(0, 7) };
      if (prior !== null) {
        if (!same(value, prior)) throw new Error('ERRAND_COMMISSION_CONFLICT');
        return { status: 'succeeded', value } as const;
      }
      if (raw.feeObjectionId != null || raw.openObjectionId != null || raw.pendingFeeId != null) return { status: 'deferred' } as const;
      for (const account of [b.publisher, b.applicant]) await claimAccountWriteControl(tx, account, p);
      await p.insertCommission(tx, tradeId, value);
      if (!same(value, await p.readCommission(tx, tradeId))) throw new Error('ERRAND_COMMISSION_UNCONFIRMED');
      return { status: 'succeeded', value } as const;
    });
  }
  return { form };
}

/** First submissions use the original server window, with an exclusive end. */
export function canSubmitErrandReview(value: unknown, authorId: string, personEvidence: unknown, at: number) {
  const person = verifiedErrandPerson(personEvidence, authorId);
  const start = row(value) && value.resumedAt !== undefined ? value.resumedAt : row(value) ? value.firstEligibleAt : null;
  return !!person && row(value) && value.authorId === authorId && value.authorPersonId === person.personId
    && value.subjectPersonId !== person.personId && value.state === 'active' && value.ratingId == null && time(value.firstEligibleAt)
    && time(start) && start >= value.firstEligibleAt && value.expiresAt === start + errandReviewWindow && time(at)
    && at >= start && at < start + errandReviewWindow;
}
