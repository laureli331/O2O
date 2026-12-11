import { MAX_CNY_FEN, type CnyFen } from './money';

export interface CommissionTerms {
  readonly rateBasisPoints: number;
  readonly capFen: number | null;
}

export const CURRENT_COMMISSION_POLICY = {
  version: '2026-12-11',
  terms: {
    errand: { rateBasisPoints: 300, capFen: null },
    repair: { rateBasisPoints: 500, capFen: null },
    idle: { rateBasisPoints: 200, capFen: 1000 },
    other: { rateBasisPoints: 200, capFen: null },
  },
  firstReleaseTrial: {
    businesses: ['repair', 'errand'],
    durationDays: 30,
    startRequires: ['public-trading-open', 'commission-billing-ready'],
    review: 'manual-before-end',
    extension: 'manual-approval-and-notice',
    successor: 'separate-approval-and-notice',
  },
} as const;

/** Use the terms locked at confirmation, including for later corrections. */
export function calculateCommissionFen(basis: CnyFen, lockedTerms: CommissionTerms): number {
  const { rateBasisPoints, capFen } = lockedTerms;
  if (!Number.isSafeInteger(basis) || basis < 0 || basis > MAX_CNY_FEN
    || !Number.isSafeInteger(rateBasisPoints) || rateBasisPoints < 0 || rateBasisPoints > 10_000
    || (capFen !== null && (!Number.isSafeInteger(capFen) || capFen < 0))) {
    throw new RangeError('Invalid commission basis or locked terms');
  }

  const roundedFen = Math.floor((basis * rateBasisPoints + 5000) / 10_000);
  return capFen === null ? roundedFen : Math.min(roundedFen, capFen);
}
