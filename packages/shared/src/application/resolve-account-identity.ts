export interface VerifiedWechatIdentity {
  readonly appId: string;
  readonly openId: string;
}

export interface WechatAccountBinding extends VerifiedWechatIdentity {
  readonly accountId: string;
}

export interface ResolveAccountIdentityPorts {
  readonly expectedWechatAppId: string;
  /** Read the identity verified for this request by the server adapter. */
  readonly readVerifiedWechatIdentity: () => Promise<unknown>;
  /** Return matching binding rows, including duplicates, for the exact identity pair. */
  readonly findWechatAccountBindings: (identity: VerifiedWechatIdentity) => Promise<unknown>;
}

export type ResolveAccountIdentityResult =
  | { readonly kind: 'resolved'; readonly accountId: string }
  | { readonly kind: 'unverified-identity' | 'identity-unavailable' }
  | { readonly kind: 'binding-not-found' | 'binding-conflict' | 'binding-unavailable' };

/** Resolve an existing binding using request-scoped server ports. */
export async function resolveAccountIdentity(
  ports: ResolveAccountIdentityPorts,
): Promise<ResolveAccountIdentityResult> {
  let principal: unknown;
  try {
    principal = await ports.readVerifiedWechatIdentity();
  } catch {
    return { kind: 'identity-unavailable' };
  }

  if (!hasIdentity(principal) || principal.appId !== ports.expectedWechatAppId) {
    return { kind: 'unverified-identity' };
  }

  const { appId, openId } = principal;
  let bindings: unknown;
  try {
    bindings = await ports.findWechatAccountBindings({ appId, openId });
  } catch {
    return { kind: 'binding-unavailable' };
  }

  if (!Array.isArray(bindings)) return { kind: 'binding-unavailable' };
  if (bindings.length === 0) return { kind: 'binding-not-found' };
  if (bindings.length > 1) return { kind: 'binding-conflict' };

  const binding: unknown = bindings[0];
  if (!isAccountBinding(binding) || binding.appId !== appId || binding.openId !== openId) {
    return { kind: 'binding-unavailable' };
  }
  // An expected account can only narrow the platform-verified binding.
  if ('expectedAccountId' in principal && principal.expectedAccountId !== binding.accountId) return { kind: 'binding-conflict' };
  return { kind: 'resolved', accountId: binding.accountId };
}

function hasIdentity(value: unknown): value is VerifiedWechatIdentity {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.hasOwn(value, 'appId') && 'appId' in value && isIdentifier(value.appId)
    && Object.hasOwn(value, 'openId') && 'openId' in value && isIdentifier(value.openId);
}

function isAccountBinding(value: unknown): value is WechatAccountBinding {
  return hasIdentity(value) && Object.hasOwn(value, 'accountId') && 'accountId' in value && isIdentifier(value.accountId);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
