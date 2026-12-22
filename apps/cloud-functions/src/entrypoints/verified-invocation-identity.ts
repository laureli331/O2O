export interface VerifiedInvocationIdentity {
  readonly appId: string;
  readonly openId: string;
}

/** Snapshot only explicitly present, host-verified WeChat invocation facts. */
export function readVerifiedInvocationIdentity(facts: unknown, expectedAppId: string, expectedEnvironmentId: string): VerifiedInvocationIdentity | null {
  try {
    if (!isRecord(facts) || !['source', 'appId', 'environmentId', 'openId'].every((key) => Object.hasOwn(facts, key))
      || facts.source !== 'wechat-mini-program' || facts.appId !== expectedAppId
      || facts.environmentId !== expectedEnvironmentId || !validId(facts.openId)) return null;
    return Object.freeze({ appId: expectedAppId, openId: facts.openId });
  } catch {
    return null;
  }
}
function validId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.trim() === value; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
