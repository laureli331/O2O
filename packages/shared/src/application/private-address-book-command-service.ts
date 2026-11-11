import {
  PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES,
  type PrivateAddressBookCommandServiceInput,
  type PrivateAddressBookCommandServicePorts,
  type PrivateAddressBookMutationSuccessValue,
} from '../contracts/private-address-book-command-service';
import type { CommandErrorCategory, CommandResult } from '../contracts/result';
import { executePrivateAddressBookAtomicCommand } from './private-address-book-atomic-command';
import { planPrivateAddressBookCommandMutation } from '../contracts/private-address-book-mutation-plan';

function rejectedResult(
  requestId: string,
  category: CommandErrorCategory,
  code: string,
): CommandResult<PrivateAddressBookMutationSuccessValue> {
  return {
    status: 'rejected',
    requestId,
    error: { category, code, requestId },
  };
}

function failedResult(
  requestId: string,
  code: string,
): CommandResult<PrivateAddressBookMutationSuccessValue> {
  return {
    status: 'failed',
    requestId,
    error: { category: 'internal-failure', code, requestId },
  };
}

/**
 * Executes F09 owner-scoped logical reads, pure transition planning and writes
 * inside the generic idempotency transaction. It supplies no CloudBase adapter
 * and does not itself prove transaction or owner-scope behavior.
 */
export async function executePrivateAddressBookCommand<TTransaction>(
  input: PrivateAddressBookCommandServiceInput,
  ports: PrivateAddressBookCommandServicePorts<TTransaction>,
) {
  let allocatedCreateAddressId: string | undefined;

  return executePrivateAddressBookAtomicCommand(input, {
    ...ports,
    applyCommand: async (transaction, mutationInput) => {
      const currentPointer = await ports.readOwnerDefaultPointer(
        transaction,
        mutationInput.trustedOwnerScope,
      );

      const plan = mutationInput.command.operation === 'create'
        ? planPrivateAddressBookCommandMutation({
          command: mutationInput.command,
          currentAddress: null,
          newAddressId: allocatedCreateAddressId ??= ports.createAddressId(),
          defaultPointer: currentPointer,
        })
        : planPrivateAddressBookCommandMutation({
          command: mutationInput.command,
          currentAddress: await ports.readOwnerAddress(
            transaction,
            mutationInput.trustedOwnerScope,
            mutationInput.command.payload.addressId,
          ),
          defaultPointer: currentPointer,
        });

      if (plan.kind === 'planned') {
        await ports.applyMutationPlan(transaction, mutationInput.trustedOwnerScope, plan);
        const value: PrivateAddressBookMutationSuccessValue = plan.address.kind === 'delete'
          ? {
            deletedAddressId: plan.address.addressId,
            defaultPointerId: plan.defaultPointer.defaultAddressId,
            defaultPointerRevision: plan.defaultPointer.revision,
          }
          : {
            addressId: plan.address.addressId,
            version: plan.address.version,
            defaultPointerId: plan.defaultPointer.defaultAddressId,
            defaultPointerRevision: plan.defaultPointer.revision,
          };
        return { status: 'succeeded', requestId: mutationInput.requestId, value };
      }

      if (plan.kind === 'conflict') {
        return rejectedResult(
          mutationInput.requestId,
          'version-conflict',
          plan.target === 'address-version'
            ? PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.addressVersionConflict
            : PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.defaultPointerRevisionConflict,
        );
      }
      if (plan.kind === 'not-found') {
        return rejectedResult(
          mutationInput.requestId,
          'business-rejected',
          PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.addressNotFound,
        );
      }
      if (plan.kind === 'revision-exhausted') {
        return rejectedResult(
          mutationInput.requestId,
          'business-rejected',
          plan.target === 'address-version'
            ? PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.addressVersionExhausted
            : PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.defaultPointerRevisionExhausted,
        );
      }
      return failedResult(
        mutationInput.requestId,
        PRIVATE_ADDRESS_BOOK_COMMAND_ERROR_CODES.invalidMutationState,
      );
    },
  });
}
