import { parseRepairPublicCommand, parseRepairTradeQuery, type RepairPublicCommand } from '../contracts/repair-public-command';
import { parseCommandResult } from '../contracts/result';
import { projectRepairTrade } from './repair-trade-detail';
import { parsePrivateAddressBookEntryDraft, validatePrivateAddressBookPhone } from '../contracts/private-address-book';
import { createRepairCommandClient, type RepairCommandPorts } from './repair-command-client';
import { publicValue } from './repair-public-gateway';
import { parseRepairWithdrawalCommand, type RepairWithdrawalCommand } from './repair-application-withdrawal';

type Selection = Exclude<RepairPublicCommand, { operation: 'demand.publish' }>;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export type RepairSelectionRequest =
  | (Omit<Extract<Selection, { operation: 'application.submit' }>, 'operation'> & { operation: 'submit' })
  | (Omit<Extract<Selection, { operation: 'application.update' }>, 'operation'> & { operation: 'update' })
  | (Omit<Extract<Selection, { operation: 'application.ackPolicy' }>, 'operation'> & { operation: 'ackPolicy' })
  | (Omit<Extract<Selection, { operation: 'trade.selectApplicant' }>, 'operation'> & { operation: 'selectApplicant' })
  | (Omit<RepairWithdrawalCommand, 'operation'> & { operation: 'withdraw' });

function parseRequest(input: unknown): RepairSelectionRequest | null {
  const command = parseRepairPublicCommand(input);
  if (command?.operation === 'application.submit') return { ...command, operation: 'submit' };
  if (command?.operation === 'application.update') return { ...command, operation: 'update' };
  if (command?.operation === 'application.ackPolicy') return { ...command, operation: 'ackPolicy' };
  if (command?.operation === 'trade.selectApplicant') return { ...command, operation: 'selectApplicant' };
  if (!input || typeof input !== 'object' || !('operation' in input) || input.operation !== 'withdraw') return null;
  const withdrawal = parseRepairWithdrawalCommand({ ...input, operation: 'application.withdraw' });
  return withdrawal ? { ...withdrawal, operation: 'withdraw' } : null;
}

export interface RepairSelectionPorts extends RepairCommandPorts<RepairSelectionRequest> {
  readonly transport: RepairCommandPorts<RepairSelectionRequest>['transport'] & {
    readonly application: (request: Exclude<RepairSelectionRequest, { operation: 'selectApplicant' }>) => Promise<unknown>;
    readonly selectApplicant: (request: Extract<RepairSelectionRequest, { operation: 'selectApplicant' }>) => Promise<unknown>;
    readonly getTrade?: (request: { protocolVersion: 1; requestId: string; objectId: string; operation: 'get'; payload: object }) => Promise<unknown>;
    readonly getContact?: (request: { protocolVersion: 1; requestId: string; objectId: string; operation: 'getContact'; payload: { scope: '交易联系' | '履约地址' } }) => Promise<unknown>;
  };
}

export function createRepairSelectionClient(ports: RepairSelectionPorts) {
  const client = createRepairCommandClient(ports, parseRequest,
    request => request.operation === 'selectApplicant' ? ports.transport.selectApplicant(request) : ports.transport.application(request),
    request => request.operation === 'selectApplicant' ? 'trade' : 'application',
    (request, value) => {
      if (request.operation === 'ackPolicy') {
        const result = publicValue('application.ackPolicy', value);
        return result?.version === request.expectedVersion + 1 && result.policyId === request.payload.policyId ? result : null;
      }
      if (request.operation === 'update') {
        const result = publicValue('application.update', value);
        return result?.version === request.expectedVersion + 1 ? result : null;
      }
      if (request.operation !== 'withdraw') {
        return publicValue(request.operation === 'submit' ? 'application.submit' : 'trade.selectApplicant', value);
      }
      if (!value || typeof value !== 'object' || !('state' in value) || value.state !== 'withdrawn'
        || !('version' in value) || !request.expectedVersion || value.version !== request.expectedVersion + 1) return null;
      return { state: value.state, version: value.version };
    });

  function submit(operation: RepairSelectionRequest['operation'], objectId: string, version: number, payload: RepairSelectionRequest['payload']) {
    return client.submit(requestId => ({
      protocolVersion: 1, requestId, operationKey: requestId, objectId, expectedVersion: version, operation, payload,
    }));
  }

  async function getTrade(tradeId: string) {
    if (!ports.transport.getTrade) return null;
    const request = { protocolVersion: 1, requestId: await ports.createRequestId(), objectId: tradeId, operation: 'get', payload: {} } as const;
    if (!parseRepairTradeQuery(request)) return null;
    const result = parseCommandResult(await ports.transport.getTrade(request));
    if (!result.ok || result.value.requestId !== request.requestId || result.value.status !== 'succeeded') return null;
    return projectRepairTrade(result.value.value, tradeId);
  }

  async function getContact(tradeId: string, scope: '交易联系' | '履约地址') {
    if (!ports.transport.getContact) return null;
    const requestId = await ports.createRequestId();
    const result = parseCommandResult(await ports.transport.getContact({ protocolVersion: 1, requestId, objectId: tradeId,
      operation: 'getContact', payload: { scope } }));
    if (!result.ok || result.value.requestId !== requestId || result.value.status !== 'succeeded') return null;
    const value = result.value.value;
    if (!record(value)) return null;
    const fields = value;
    if (scope === '交易联系') {
      if (fields.phone !== undefined && !validatePrivateAddressBookPhone(fields.phone).ok) return null;
      if (fields.wechatHandle !== undefined && (typeof fields.wechatHandle !== 'string' || !fields.wechatHandle.trim()
        || Array.from(fields.wechatHandle).length > 50)) return null;
      return fields.phone !== undefined || fields.wechatHandle !== undefined
        ? { scope, phone: typeof fields.phone === 'string' ? fields.phone : undefined,
          wechatHandle: typeof fields.wechatHandle === 'string' ? fields.wechatHandle : undefined } as const : null;
    }
    const address = (input: unknown) => {
      const parsed = parsePrivateAddressBookEntryDraft(input);
      if (!parsed.ok) return null;
      const a = parsed.value;
      return { contact: a.contact, phone: a.phone, community: a.community, detailAddress: a.detailAddress };
    };
    const destination = address(fields.destination ?? fields.serviceAddress);
    const pickup = fields.pickup === undefined ? undefined : address(fields.pickup);
    return destination && pickup !== null ? { scope, destination, pickup } as const : null;
  }

  return {
    getTrade: ports.transport.getTrade ? getTrade : undefined,
    getContact: ports.transport.getContact ? getContact : undefined,
    readPending: client.readPending,
    getResult: client.getResult,
    withdraw: (applicationId: string, version: number, roundId: string) => submit('withdraw', applicationId, version, { roundId }),
    ackPolicy: (applicationId: string, version: number, applicationRevisionId: string, policyId: string) =>
      submit('ackPolicy', applicationId, version, { applicationRevisionId, policyId, confirmed: true }),
    updateApplication: (applicationId: string, version: number, payload: Extract<Selection, { operation: 'application.update' }>['payload']) =>
      submit('update', applicationId, version, payload),
    submitApplication: (roundId: string, version: number, payload: Extract<Selection, { operation: 'application.submit' }>['payload']) =>
      submit('submit', roundId, version, payload),
    selectApplicant: (roundId: string, version: number, payload: Extract<Selection, { operation: 'trade.selectApplicant' }>['payload']) =>
      submit('selectApplicant', roundId, version, payload),
  };
}

export type RepairSelectionClient = ReturnType<typeof createRepairSelectionClient>;
