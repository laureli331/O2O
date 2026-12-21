import type { RequestSelectionQueryPorts } from '../../../../packages/shared/src/application/request-selection-service';
import { queryRequestSelection } from '../../../../packages/shared/src/application/request-selection-service';
import type { CloudBaseDocumentReadPort } from './private-address-book-cloudbase-transaction-document-reader';
import { readCloudBaseRequestSelectionReceipt } from './request-selection-cloudbase-receipt';

interface QueryDemand {
  readonly objectId: string;
  readonly ownerAccountId: string;
}

export type CloudBaseSelectionQueryPorts = Omit<RequestSelectionQueryPorts<CloudBaseDocumentReadPort>, 'readAuthorizedOriginal'> & {
  readonly readDemandForQuery: (view: CloudBaseDocumentReadPort, objectId: string) => Promise<unknown>;
};

/** Local query wiring. The caller supplies one consistent read-only view and verified binding ports. */
export function queryCloudBaseRequestSelection(input: unknown, ports: CloudBaseSelectionQueryPorts) {
  return queryRequestSelection(input, {
    ...ports,
    readAuthorizedOriginal: async (view, accountId, objectId, claimId) => {
      const demand: unknown = await ports.readDemandForQuery(view, objectId);
      if (!isOwnedDemand(demand, objectId, accountId)) return { kind: 'forbidden' } as const;
      return { kind: 'allowed', original: await readCloudBaseRequestSelectionReceipt(view, claimId) } as const;
    },
  });
}

function isOwnedDemand(value: unknown, objectId: string, accountId: string): value is QueryDemand {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'objectId' in value && value.objectId === objectId
    && 'ownerAccountId' in value && value.ownerAccountId === accountId;
}
