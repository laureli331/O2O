import { Buffer } from 'node:buffer';
import type { ErrandAttachmentReadPorts } from '../../../../packages/shared/src/application/read-errand-attachment';
import { createErrandAttachmentResponseHandler } from './errand-attachment-response';

export type ErrandAttachmentEventResult =
  | { readonly status: 200; readonly dataBase64: string }
  | { readonly status: 400 | 404 | 503 };

/** JSON transport candidate for a single, bounded attachment read. */
export function createErrandAttachmentEventHandler(
  openReadStream: Parameters<typeof createErrandAttachmentResponseHandler>[0],
): (
  input: unknown,
  requestPorts: Omit<ErrandAttachmentReadPorts, 'readPrivateFile'>,
) => Promise<ErrandAttachmentEventResult> {
  const read = createErrandAttachmentResponseHandler(openReadStream);
  return async (input, requestPorts) => {
    const result = await read(input, requestPorts);
    if (result.statusCode !== 200) return { status: result.statusCode };
    return { status: 200, dataBase64: Buffer.from(result.body).toString('base64') };
  };
}
