export interface VerifiedInvocationIdentity {
  readonly appId: string;
  readonly openId: string;
}

/** Snapshot only explicitly present, host-verified WeChat invocation facts. */
export function readVerifiedInvocationIdentity(facts: unknown, expectedAppId: string, expectedEnvironmentId: string): VerifiedInvocationIdentity | null {
  try {
    if (!isRecord(facts)) return null;
    const values: unknown[] = [];
    for (const key of ['source', 'appId', 'environmentId', 'openId']) {
      if (!Object.hasOwn(facts, key)) return null;
      values.push(facts[key]);
    }
    const [source, appId, environmentId, openId] = values;
    if (source !== 'wechat-mini-program' || appId !== expectedAppId
      || environmentId !== expectedEnvironmentId || !validId(openId)) return null;
    return Object.freeze({ appId: expectedAppId, openId });
  } catch {
    return null;
  }
}
function validId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.trim() === value; }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
