import {
  createIdempotencyDocumentId,
  resolveIdempotencyReuse,
} from '../contracts/idempotency';
import { createPrivateAddressBookCommandPayloadDigest, parsePrivateAddressBookCommand } from '../contracts/private-address-book-command-digest';
import { parseCommandResult } from '../contracts/result';
import type {
  PrivateAddressBookOriginalCommandQueryInput,
  PrivateAddressBookOriginalCommandQueryOutcome,
  PrivateAddressBookOriginalCommandQueryPorts,
} from '../contracts/private-address-book-command-query';

/**
 * Reads the outcome for an already submitted F09 command without resubmitting it.
 * The deterministic lookup key binds the trusted owner, operation, and operation key;
 * the normalized command digest prevents a different payload from reusing that key.
 * A missing record remains unknown and is never permission to execute the mutation again.
 */
export async function queryPrivateAddressBookOriginalCommand(
  input: PrivateAddressBookOriginalCommandQueryInput,
  ports: PrivateAddressBookOriginalCommandQueryPorts,
): Promise<PrivateAddressBookOriginalCommandQueryOutcome> {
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

  const existingOutcome = await ports.readIdempotencyOutcome(
    input.trustedOwnerScope,
    idResult.documentId,
  );
  if (existingOutcome === null) {
    return {
      kind: 'unknown',
      result: { status: 'unknown', requestId: input.requestId },
    };
  }

  if (
    typeof existingOutcome.payloadDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(existingOutcome.payloadDigest)
  ) {
    return { kind: 'invalid', reason: 'invalid-existing-outcome' };
  }
  const parsedOriginalResult = parseCommandResult(existingOutcome.originalResult);
  if (!parsedOriginalResult.ok) {
    return { kind: 'invalid', reason: 'invalid-existing-outcome' };
  }

  const reuse = resolveIdempotencyReuse(
    existingOutcome.payloadDigest === digestResult.digest ? 'same' : 'different',
    parsedOriginalResult.value,
  );
  return reuse.outcome === 'replay'
    ? { kind: 'found', result: reuse.originalResult }
    : { kind: 'rejected', reason: reuse.reason };
}
