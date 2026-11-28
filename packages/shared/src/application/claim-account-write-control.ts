export interface AccountWriteControlStore<TTransaction> {
  readonly readAccountControl: (transaction: TTransaction, accountId: string) => Promise<unknown>;
  /** Update the existing matching record and return its affected row count. */
  readonly updateAccountControlIfCurrent: (
    transaction: TTransaction,
    accountId: string,
    expectedRevision: number,
    nextRevision: number,
  ) => Promise<unknown>;
}

/** Join the same transactional write set used by binding changes and qualification revocation. */
export async function claimAccountWriteControl<TTransaction>(
  transaction: TTransaction,
  accountId: string,
  store: AccountWriteControlStore<TTransaction>,
): Promise<void> {
  const control = await store.readAccountControl(transaction, accountId);
  if (typeof control !== 'object' || control === null || Array.isArray(control)
    || !('accountId' in control) || !Object.hasOwn(control, 'accountId') || control.accountId !== accountId
    || !('revision' in control) || !Object.hasOwn(control, 'revision')
    || typeof control.revision !== 'number' || !Number.isSafeInteger(control.revision)
    || control.revision < 0 || control.revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error('ACCOUNT_WRITE_CONTROL_UNAVAILABLE');
  }

  const revision = control.revision;
  const affectedRows = await store.updateAccountControlIfCurrent(transaction, accountId, revision, revision + 1);
  if (affectedRows !== 1) throw new Error('ACCOUNT_WRITE_CONTROL_UNCONFIRMED');
}
