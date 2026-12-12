const receiptLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const sha256Hex = /^[0-9a-f]{64}$/;

export interface IdentityCleanupReceiptVerification {
  readonly sha256Hex: (credential: string) => string;
  readonly equalDigest: (left: string, right: string) => boolean;
}

/** The server supplies the result looked up by operation ID and a trusted current time. */
export function resolveIdentityCleanupReceipt(
  query: unknown,
  receipt: unknown,
  nowMs: number,
  verification: IdentityCleanupReceiptVerification,
): { readonly status: 'completed' | 'unavailable' } {
  if (!isRecord(query) || typeof query.operationId !== 'string' || query.operationId.trim().length === 0
    || typeof query.credential !== 'string' || !sha256Hex.test(query.credential)
    || !isRecord(receipt) || receipt.operationId !== query.operationId || receipt.status !== 'completed'
    || typeof receipt.credentialDigest !== 'string' || !sha256Hex.test(receipt.credentialDigest)
    || typeof receipt.completedAtMs !== 'number' || !Number.isSafeInteger(receipt.completedAtMs)
    || receipt.completedAtMs < 0 || !Number.isSafeInteger(nowMs)
    || nowMs < receipt.completedAtMs || nowMs - receipt.completedAtMs >= receiptLifetimeMs) {
    return { status: 'unavailable' };
  }

  const digest = verification.sha256Hex(query.credential);
  return sha256Hex.test(digest) && verification.equalDigest(digest, receipt.credentialDigest)
    ? { status: 'completed' }
    : { status: 'unavailable' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
