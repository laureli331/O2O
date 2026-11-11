import {
  createIdempotencyDocumentId,
  resolveIdempotencyReuse,
} from '../contracts/idempotency';
import {
  createPrivateAddressBookCommandPayloadDigest,
  parsePrivateAddressBookCommand,
} from '../contracts/private-address-book-command-digest';
import { parseCommandResult } from '../contracts/result';
import type {
  PrivateAddressBookAtomicCommandInput,
  PrivateAddressBookAtomicCommandOutcome,
  PrivateAddressBookAtomicCommandPorts,
  PrivateAddressBookCommandMutationInput,
} from '../contracts/private-address-book-atomic-command';

/**
 * Runs the F09 idempotency decision and mutation through one injected atomic callback.
 * This is an application contract only: an adapter must still prove its transaction,
 * ownership, uniqueness, retry, and unknown-result semantics in the target environment.
 */
export async function executePrivateAddressBookAtomicCommand<TTransaction>(
  input: PrivateAddressBookAtomicCommandInput,
  ports: PrivateAddressBookAtomicCommandPorts<TTransaction>,
): Promise<PrivateAddressBookAtomicCommandOutcome> {
  if (typeof input.trustedOwnerScope !== 'string' || input.trustedOwnerScope.trim().length === 0) {
    return { kind: 'invalid', reason: 'invalid-trusted-owner-scope' };
  }
  if (typeof input.requestId !== 'string' || input.requestId.trim().length === 0) {
    return { kind: 'invalid', reason: 'invalid-request-id' };
  }
  if (typeof input.operationKey !== 'string' || input.operationKey.trim().length === 0) {
    return { kind: 'invalid', reason: 'invalid-claim-input' };
  }

  const parsedCommand = parsePrivateAddressBookCommand(input.command);
  if (!parsedCommand.ok) {
    return { kind: 'invalid', reason: 'invalid-command' };
  }

  const idResult = createIdempotencyDocumentId({
    trustedScope: input.trustedOwnerScope,
    operation: parsedCommand.value.operation,
    operationKey: input.operationKey,
  }, ports.sha256Utf8Hex);
  if (!idResult.ok) {
    return { kind: 'invalid', reason: 'invalid-claim-input' };
  }

  const digestResult = createPrivateAddressBookCommandPayloadDigest(
    parsedCommand.value,
    ports.sha256Utf8Hex,
  );
  if (!digestResult.ok) {
    return { kind: 'invalid', reason: 'invalid-command-digest' };
  }

  return ports.runAtomic(async (transaction) => {
    const claim = await ports.claimIdempotency(transaction, {
      documentId: idResult.documentId,
      payloadDigest: digestResult.digest,
    });

    if (claim.kind === 'existing') {
      if (
        typeof claim.outcome.payloadDigest !== 'string'
        || !/^[a-f0-9]{64}$/.test(claim.outcome.payloadDigest)
      ) {
        return { kind: 'invalid', reason: 'invalid-existing-outcome' };
      }
      const parsedOriginalResult = parseCommandResult(claim.outcome.originalResult);
      if (!parsedOriginalResult.ok) {
        return { kind: 'invalid', reason: 'invalid-existing-outcome' };
      }

      const reuse = resolveIdempotencyReuse(
        claim.outcome.payloadDigest === digestResult.digest ? 'same' : 'different',
        parsedOriginalResult.value,
      );
      return reuse.outcome === 'replay'
        ? { kind: 'replayed', result: reuse.originalResult }
        : { kind: 'rejected', reason: reuse.reason };
    }

    const mutationInput: PrivateAddressBookCommandMutationInput = {
      trustedOwnerScope: input.trustedOwnerScope,
      requestId: input.requestId,
      operationKey: input.operationKey,
      idempotencyDocumentId: idResult.documentId,
      payloadDigest: digestResult.digest,
      command: parsedCommand.value,
    };
    const mutationResult = await ports.applyCommand(transaction, mutationInput);
    const parsedMutationResult = parseCommandResult(mutationResult);
    if (!parsedMutationResult.ok || parsedMutationResult.value.requestId !== input.requestId) {
      // Rejecting the callback makes the transaction adapter roll back the claim and mutation.
      throw new Error('INVALID_PRIVATE_ADDRESS_BOOK_COMMAND_RESULT');
    }

    await ports.saveOriginalResult(transaction, {
      documentId: idResult.documentId,
      payloadDigest: digestResult.digest,
      result: parsedMutationResult.value,
    });
    return { kind: 'executed', result: parsedMutationResult.value };
  });
}
