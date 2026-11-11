'use strict';

function readErrorCode(error) {
  if (error === null || typeof error !== 'object') return undefined;

  try {
    if (typeof error.code === 'string') return error.code;
  } catch {
    return undefined;
  }

  return undefined;
}

function restoreCommitMethod(transaction, ownDescriptor) {
  if (ownDescriptor) {
    Object.defineProperty(transaction, 'commit', ownDescriptor);
    return;
  }

  delete transaction.commit;
}

function observeTransactionCommit(transaction, context, observations) {
  if (transaction === null || typeof transaction !== 'object') {
    throw new TypeError('transaction must be an object');
  }
  if (typeof transaction.commit !== 'function') {
    throw new TypeError('transaction.commit must be a function');
  }
  const wrapperOrdinal = context && context.wrapperOrdinal;
  const callbackOrdinal = context && context.callbackOrdinal;
  if (!Number.isSafeInteger(wrapperOrdinal) || wrapperOrdinal < 1) {
    throw new TypeError('context.wrapperOrdinal must be a positive safe integer');
  }
  if (!Number.isSafeInteger(callbackOrdinal) || callbackOrdinal < 1) {
    throw new TypeError('context.callbackOrdinal must be a positive safe integer');
  }
  if (!Array.isArray(observations) || !Object.isExtensible(observations)) {
    throw new TypeError('observations must be a mutable array');
  }

  const originalCommit = transaction.commit;
  const ownDescriptor = Object.getOwnPropertyDescriptor(transaction, 'commit');

  Object.defineProperty(transaction, 'commit', {
    configurable: true,
    enumerable: ownDescriptor ? ownDescriptor.enumerable : false,
    writable: true,
    value: function observedCommit(...args) {
      const appendObservation = (outcome, errorCode) => {
        const observation = {
          wrapperOrdinal,
          callbackOrdinal,
          outcome,
        };
        if (errorCode !== undefined) observation.errorCode = errorCode;
        observations.push(observation);
      };

      let commitPromise;
      try {
        commitPromise = Reflect.apply(originalCommit, this, args);
      } catch (error) {
        appendObservation('rejected', readErrorCode(error));
        restoreCommitMethod(transaction, ownDescriptor);
        throw error;
      }

      return Promise.resolve(commitPromise).then(
        (result) => {
          appendObservation('fulfilled');
          return result;
        },
        (error) => {
          appendObservation('rejected', readErrorCode(error));
          throw error;
        },
      ).finally(() => restoreCommitMethod(transaction, ownDescriptor));
    },
  });
}

module.exports = { observeTransactionCommit };
