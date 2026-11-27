import { isValidCalendarDate } from './civil-calendar-date';

export type IdentityQualification =
  | {
      readonly state: 'verified';
      /** Completed years derived by the server from verified birth-date information. */
      readonly completedYears: number | null;
      readonly minorEligibility?: 'confirmed' | 'restricted' | 'unknown';
    }
  | { readonly state: 'pending' | 'failed' | 'unknown' | 'expired' | 'change-pending' };

/** The server supplies the current verification facts for the authenticated account. */
export interface AccountQualificationFacts {
  readonly accountId: string;
  readonly phoneVerification: 'verified' | 'unverified' | 'failed' | 'unknown';
  readonly identity: IdentityQualification;
}

export type AccountQualificationDecision =
  | { readonly qualified: true }
  | {
      readonly qualified: false;
      readonly reason:
        | 'authentication-required'
        | 'qualification-unavailable'
        | 'identity-change-pending'
        | 'phone-verification-required'
        | 'identity-verification-required'
        | 'age-unverified'
        | 'under-minimum-age'
        | 'minor-eligibility-not-confirmed';
    };

/** Compute completed years from a verified date of birth and the server's Beijing calendar date. */
export function calculateCompletedYears(
  verifiedBirthDate: unknown,
  todayInBeijing: unknown,
): number | null {
  if (!isValidCalendarDate(verifiedBirthDate) || !isValidCalendarDate(todayInBeijing)
    || verifiedBirthDate > todayInBeijing) {
    return null;
  }

  const calendarYearDifference = Number(todayInBeijing.slice(0, 4)) - Number(verifiedBirthDate.slice(0, 4));
  // In a non-leap year, 02-28 is before the 02-29 anniversary and 03-01 is after it.
  const reachedAnniversary = todayInBeijing.slice(5) >= verifiedBirthDate.slice(5);
  return reachedAnniversary ? calendarYearDifference : calendarYearDifference - 1;
}

/** Shared identity and age requirement for publishing and accepting work. */
export function evaluateAccountQualification(
  authenticatedAccountId: string | null,
  facts: AccountQualificationFacts | null,
): AccountQualificationDecision {
  if (typeof authenticatedAccountId !== 'string' || authenticatedAccountId.trim().length === 0) {
    return { qualified: false, reason: 'authentication-required' };
  }
  if (facts === null || facts.accountId !== authenticatedAccountId) {
    return { qualified: false, reason: 'qualification-unavailable' };
  }
  if (facts.identity.state === 'change-pending') {
    return { qualified: false, reason: 'identity-change-pending' };
  }
  if (facts.phoneVerification !== 'verified') {
    return { qualified: false, reason: 'phone-verification-required' };
  }
  if (facts.identity.state !== 'verified') {
    return { qualified: false, reason: 'identity-verification-required' };
  }

  const age = facts.identity.completedYears;
  if (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0) {
    return { qualified: false, reason: 'age-unverified' };
  }
  if (age < 16) return { qualified: false, reason: 'under-minimum-age' };
  if (age < 18 && facts.identity.minorEligibility !== 'confirmed') {
    return { qualified: false, reason: 'minor-eligibility-not-confirmed' };
  }
  return { qualified: true };
}
