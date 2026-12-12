import { claimAccountWriteControl, type AccountWriteControlStore } from './claim-account-write-control';

export interface AuthorizedAccountIdentityCleanup {
  readonly accountId: string;
  /** Server-authorized operation, bound to the identity being withdrawn or closed. */
  readonly operationId: string;
  readonly kind: 'withdraw-identity-consent' | 'complete-account-closure';
}

export interface RunAccountIdentityCleanupPorts<TTransaction> extends AccountWriteControlStore<TTransaction> {
  /** Return the callback's result only after the primary database confirms commit. */
  readonly runAtomic: <T>(work: (transaction: TTransaction) => Promise<T>) => Promise<T>;
  /** Match the trusted account, operation and target identity. Claim and mutations share a commit. */
  readonly claimCleanup: (
    transaction: TTransaction,
    cleanup: AuthorizedAccountIdentityCleanup,
  ) => Promise<'claimed' | 'already-completed' | 'rejected'>;
  /** Revoke qualification and the public badge, and remove records eligible for cleanup. */
  readonly applyCleanup: (
    transaction: TTransaction,
    cleanup: AuthorizedAccountIdentityCleanup,
  ) => Promise<boolean>;
}

export type RunAccountIdentityCleanupResult = 'completed' | 'already-completed' | 'rejected';

/** Run a server-authorized cleanup through the same write control as publish and accept. */
export function runAccountIdentityCleanup<TTransaction>(
  cleanup: AuthorizedAccountIdentityCleanup,
  ports: RunAccountIdentityCleanupPorts<TTransaction>,
): Promise<RunAccountIdentityCleanupResult> {
  let callbackStarted = false;
  return ports.runAtomic(async (transaction) => {
    if (callbackStarted) throw new Error('ACCOUNT_IDENTITY_CLEANUP_TRANSACTION_REENTERED');
    callbackStarted = true;

    const claim = await ports.claimCleanup(transaction, cleanup);
    if (claim === 'already-completed' || claim === 'rejected') return claim;
    if (claim !== 'claimed') throw new Error('ACCOUNT_IDENTITY_CLEANUP_CLAIM_UNCONFIRMED');

    await claimAccountWriteControl(transaction, cleanup.accountId, ports);
    if (await ports.applyCleanup(transaction, cleanup) !== true) {
      throw new Error('ACCOUNT_IDENTITY_CLEANUP_UNCONFIRMED');
    }
    return 'completed';
  });
}
