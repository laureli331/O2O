import {
  calculateCompletedYears,
  type IdentityQualification,
} from '../../../../packages/shared/src/contracts/account-qualification';

/** Interpret the Tencent Node SDK response before creating internal qualification facts. */
export async function resolveTencentIdentityVerification(
  requestVerification: () => Promise<unknown>,
  readBirthDate: () => unknown,
  todayInBeijing: unknown,
): Promise<IdentityQualification> {
  try {
    const response = await requestVerification();
    if (typeof response !== 'object' || response === null || Array.isArray(response)
      || !Object.hasOwn(response, 'Result')) return { state: 'unknown' };

    const { Result } = response as Record<string, unknown>;
    if (Result === '-1') return { state: 'failed' };
    if (Result !== '0') return { state: 'unknown' };

    return { state: 'verified', completedYears: calculateCompletedYears(readBirthDate(), todayInBeijing) };
  } catch {
    return { state: 'unknown' };
  }
}
