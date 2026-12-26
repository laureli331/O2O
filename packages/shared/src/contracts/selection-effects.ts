export type SelectionAccessScope = 'trade-contact' | 'fulfillment-address';

interface SelectionParticipants {
  readonly publisherAccountId: string;
  readonly applicantAccountId: string;
}

export function selectionAccessGrants(kind: 'repair' | 'errand', parties: SelectionParticipants, hasServiceAddress = false) {
  const { publisherAccountId: publisher, applicantAccountId: provider } = parties;
  const grants: { viewerId: string; subjectId: string; scope: SelectionAccessScope }[] = [
    { viewerId: publisher, subjectId: provider, scope: 'trade-contact' },
    { viewerId: provider, subjectId: publisher, scope: 'trade-contact' },
  ];
  if (kind === 'errand' || hasServiceAddress) grants.push({ viewerId: provider, subjectId: publisher, scope: 'fulfillment-address' });
  return grants;
}

export function selectionNoticeRecipients(parties: SelectionParticipants, eligibleApplicantAccounts: readonly string[]) {
  const { publisherAccountId: publisher, applicantAccountId: provider } = parties;
  return [
    { recipientId: publisher, result: 'selection-confirmed' },
    { recipientId: provider, result: 'selected' },
    ...[...new Set(eligibleApplicantAccounts)].filter((id) => id !== publisher && id !== provider)
      .map((recipientId) => ({ recipientId, result: 'not-selected' as const })),
  ] as const;
}
