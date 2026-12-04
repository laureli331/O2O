import { parseErrandRequestPublicationCommand, type ErrandRequestPublicationCommand } from '../contracts/errand-request-publication';
import type { ErrandPublicationEvent, ErrandPublicationEventResult } from '../contracts/errand-publication-event';

export interface ErrandPublicationTransport {
  readonly invoke: (event: ErrandPublicationEvent) => Promise<unknown>;
}

/** Creates one client-side attempt. Keep it while the original outcome is uncertain. */
export function prepareErrandPublicationAttempt(input: unknown, transport: ErrandPublicationTransport) {
  const parsed = parseErrandRequestPublicationCommand(input);
  if (!parsed.ok) return { ok: false, reason: parsed.reason } as const;
  if (parsed.value.privateProjection.attachmentAssetIds.length > 0) {
    return { ok: false, reason: 'errand-attachments-disabled' } as const;
  }

  const { command } = parsed.value;
  let submission: Promise<ErrandPublicationEventResult> | undefined;
  return {
    ok: true,
    submit() {
      submission ??= submit();
      return submission;
    },
    queryOriginal() {
      return invoke('query');
    },
  } as const;

  async function submit(): Promise<ErrandPublicationEventResult> {
    const published = await invoke('publish');
    if (published.status !== 'unknown') return published;
    const recovered = await invoke('query');
    return recovered.status === 'succeeded' ? recovered : published;
  }

  async function invoke(mode: ErrandPublicationEvent['mode']): Promise<ErrandPublicationEventResult> {
    try {
      return parseReply(await transport.invoke({ mode, command }), command);
    } catch {
      return { status: 'unknown', requestId: command.requestId };
    }
  }
}

function parseReply(input: unknown, command: ErrandRequestPublicationCommand): ErrandPublicationEventResult {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)
    && 'requestId' in input && input.requestId === command.requestId && 'status' in input) {
    if (input.status === 'succeeded' && 'objectId' in input && input.objectId === command.objectId) {
      return { status: 'succeeded', requestId: command.requestId, objectId: command.objectId };
    }
    if ((input.status === 'failed' || input.status === 'rejected') && 'code' in input
      && typeof input.code === 'string' && /^[a-z0-9-]{1,64}$/.test(input.code)) {
      return { status: input.status, requestId: command.requestId, code: input.code };
    }
  }
  return { status: 'unknown', requestId: command.requestId };
}
