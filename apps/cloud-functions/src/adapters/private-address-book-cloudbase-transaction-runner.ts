/** Minimal lifecycle surface implemented by the locked CloudBase Node SDK. */
export interface CloudBaseF09Transaction {
  getTransactionId(): string;
  commit(): Promise<unknown>;
  rollback(): Promise<unknown>;
  readonly commited: boolean;
  readonly aborted: boolean;
}

export interface CloudBaseF09TransactionDatabase<TTransaction extends CloudBaseF09Transaction> {
  startTransaction(): Promise<TTransaction>;
}

export const CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN = 'CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN';

class CloudBaseF09TransactionOutcomeUnknownError extends Error {
  readonly code = CLOUDBASE_F09_TRANSACTION_OUTCOME_UNKNOWN;
  readonly causeValue: unknown;

  constructor(operation: 'start' | 'commit' | 'rollback', causeValue?: unknown) {
    super(`CloudBase F09 transaction ${operation} outcome is unknown`);
    this.name = 'CloudBaseF09TransactionOutcomeUnknownError';
    this.causeValue = causeValue;
  }
}

/**
 * Runs one callback exactly once in one manually controlled transaction.
 * A successful SDK terminal promise and its transaction state flag are both required.
 * Unknown start/commit/rollback outcomes are never retried or followed by readback.
 */
export function createCloudBasePrivateAddressBookTransactionRunner<
  TTransaction extends CloudBaseF09Transaction,
>(database: CloudBaseF09TransactionDatabase<TTransaction>) {
  return async function runAtomic<TValue>(
    work: (transaction: TTransaction) => Promise<TValue>,
  ): Promise<TValue> {
    let transaction: TTransaction;
    try {
      transaction = await database.startTransaction();
    } catch (error) {
      throw new CloudBaseF09TransactionOutcomeUnknownError('start', error);
    }

    if (!isUsableTransaction(transaction)) {
      throw new CloudBaseF09TransactionOutcomeUnknownError('start');
    }

    let value: TValue;
    try {
      value = await work(transaction);
    } catch (workError) {
      try {
        const rollbackResult: unknown = await transaction.rollback();
        if (!isSuccessfulTerminalResult(rollbackResult) || transaction.aborted !== true) {
          throw new Error('rollback terminal state was not confirmed');
        }
      } catch (rollbackError) {
        throw new CloudBaseF09TransactionOutcomeUnknownError('rollback', rollbackError);
      }
      throw workError;
    }

    try {
      const commitResult: unknown = await transaction.commit();
      if (!isSuccessfulTerminalResult(commitResult) || transaction.commited !== true) {
        throw new Error('commit terminal state was not confirmed');
      }
    } catch (commitError) {
      // A rejected/ambiguous commit may already have committed remotely. Do not abort,
      // read back, clean up, or replay the command from this runner.
      throw new CloudBaseF09TransactionOutcomeUnknownError('commit', commitError);
    }

    return value;
  };
}

function isUsableTransaction(input: unknown): input is CloudBaseF09Transaction {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return false;
  const transaction = input as Partial<CloudBaseF09Transaction>;
  let transactionId: unknown;
  try {
    transactionId = transaction.getTransactionId?.();
  } catch {
    return false;
  }
  return typeof transactionId === 'string'
    && transactionId.trim().length > 0
    && typeof transaction.commit === 'function'
    && typeof transaction.rollback === 'function'
    && transaction.commited === false
    && transaction.aborted === false;
}

function isSuccessfulTerminalResult(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object'
    && input !== null
    && !Array.isArray(input)
    && !Boolean((input as Record<string, unknown>).code);
}
