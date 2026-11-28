export type ErrandAttachmentActorRole = 'publisher' | 'selected-provider' | 'other';

/**
 * Facts must be resolved by the server from the authenticated actor and persisted task/dispute records.
 * Client-supplied roles, lifecycle flags, and dispute attachment links must not be used.
 */
export interface ErrandAttachmentAccessFacts {
  readonly actorRole: ErrandAttachmentActorRole;
  readonly isPublished: boolean;
  readonly isTaskEnded: boolean;
  readonly hasUnresolvedDispute: boolean;
  readonly attachmentId: string;
  readonly disputeAttachmentIds: readonly string[];
}

export type ErrandAttachmentAccessDecision =
  | { readonly allowed: true; readonly scope: 'publisher-management' | 'task-fulfillment' | 'dispute-handling' }
  | {
      readonly allowed: false;
      readonly reason:
        | 'invalid-facts'
        | 'not-participant'
        | 'not-selected-provider'
        | 'task-ended'
        | 'attachment-not-linked-to-dispute';
    };

/** Evaluates the confirmed F04 attachment visibility policy from trusted server-resolved facts only. */
export function evaluateErrandAttachmentAccess(
  facts: ErrandAttachmentAccessFacts,
): ErrandAttachmentAccessDecision {
  if (facts.actorRole !== 'publisher' && facts.actorRole !== 'selected-provider') {
    return { allowed: false, reason: 'not-participant' };
  }

  if (typeof facts.isPublished !== 'boolean' || typeof facts.isTaskEnded !== 'boolean'
    || typeof facts.hasUnresolvedDispute !== 'boolean'
    || typeof facts.attachmentId !== 'string' || facts.attachmentId.trim().length === 0
    || !Array.isArray(facts.disputeAttachmentIds)
    || facts.disputeAttachmentIds.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
    return { allowed: false, reason: 'invalid-facts' };
  }

  if (facts.actorRole === 'selected-provider' && !facts.isPublished) {
    return { allowed: false, reason: 'not-selected-provider' };
  }

  if (facts.hasUnresolvedDispute) {
    return facts.disputeAttachmentIds.includes(facts.attachmentId)
      ? { allowed: true, scope: 'dispute-handling' }
      : { allowed: false, reason: 'attachment-not-linked-to-dispute' };
  }

  if (facts.isTaskEnded) {
    return { allowed: false, reason: 'task-ended' };
  }

  if (facts.actorRole === 'publisher') {
    return { allowed: true, scope: 'publisher-management' };
  }

  return { allowed: true, scope: 'task-fulfillment' };
}
