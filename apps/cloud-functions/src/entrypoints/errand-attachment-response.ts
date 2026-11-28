import {
  readErrandAttachment,
  type ErrandAttachmentReadPorts,
} from '../../../../packages/shared/src/application/read-errand-attachment';
import { createBoundedPrivateFileReader } from '../adapters/bounded-private-file-reader';

const failureStatus = { 'invalid-request': 400, denied: 404, unavailable: 503 } as const;

export type ErrandAttachmentResponse =
  | {
    readonly statusCode: 200;
    readonly headers: {
      readonly 'Cache-Control': 'no-store, private';
      readonly 'Content-Type': 'application/octet-stream';
      readonly 'X-Content-Type-Options': 'nosniff';
    };
    readonly body: Uint8Array;
  }
  | {
    readonly statusCode: 400 | 404 | 503;
    readonly headers: { readonly 'Cache-Control': 'no-store, private' };
    readonly body: null;
  };

/** Compose a local response candidate. The transport supplies fresh identity ports for each request. */
export function createErrandAttachmentResponseHandler(
  openReadStream: Parameters<typeof createBoundedPrivateFileReader>[0],
): (
  input: unknown,
  requestPorts: Omit<ErrandAttachmentReadPorts, 'readPrivateFile'>,
) => Promise<ErrandAttachmentResponse> {
  const readPrivateFile = createBoundedPrivateFileReader(openReadStream);

  return async (input, requestPorts) => {
    const outcome = await readErrandAttachment(input, { ...requestPorts, readPrivateFile });
    const headers = { 'Cache-Control': 'no-store, private' } as const;
    if (outcome.kind !== 'read') {
      return { statusCode: failureStatus[outcome.kind], headers, body: null };
    }

    return {
      statusCode: 200,
      headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' },
      body: outcome.bytes,
    };
  };
}
