import { Buffer, constants } from 'node:buffer';
import type { Readable } from 'node:stream';
import type { ErrandAttachmentReadPorts } from '../../../../packages/shared/src/application/read-errand-attachment';

/** Adapt an internal binary stream to the shared private file read port. */
export function createBoundedPrivateFileReader(
  openReadStream: (storageReference: string) => Promise<Readable | null>,
): ErrandAttachmentReadPorts['readPrivateFile'] {
  return async (storageReference, maxBytes) => {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > constants.MAX_LENGTH) return null;
    const stream = await openReadStream(storageReference);
    if (!stream) return null;

    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of stream as AsyncIterable<unknown>) {
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > maxBytes - total) return null;
      if (chunk.byteLength === 0) continue;
      chunks.push(Buffer.from(chunk));
      total += chunk.byteLength;
    }
    return Buffer.concat(chunks, total);
  };
}
