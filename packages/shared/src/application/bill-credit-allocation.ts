type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v;
const nat = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const sum = (a: number, b: number) => {
  const n = a + b;
  if (!Number.isSafeInteger(n)) throw Error('BILL_AMOUNT_INVALID');
  return n;
};
export interface CreditAllocationPlan {
  readonly creditId: string;
  readonly dueId: string;
  readonly amountFen: number;
}
/** Plan against a complete, verified account inventory. The caller verifies each credit's
 * approved source and each due's published bill before applying this plan atomically. */
export function planCreditAllocations(account: string, credits: readonly unknown[], dues: readonly unknown[]) {
  if (!id(account)) throw Error('BILL_CREDIT_INVALID');
  const creditIds = new Set<string>(), dueIds = new Set<string>();
  const available = credits.map(c => {
    if (!row(c) || !id(c._id) || creditIds.has(c._id) || c.ownerId !== account
      || !nat(c.amountFen) || !nat(c.usedFen) || c.usedFen > c.amountFen
      || !nat(c.approvedAt) || !['approved', 'used', 'closure-review'].includes(String(c.state))
      || (c.state === 'used' && c.usedFen !== c.amountFen)) throw Error('BILL_CREDIT_INVALID');
    creditIds.add(c._id);
    return { id: c._id, at: c.approvedAt, remaining: c.state === 'approved' ? c.amountFen - c.usedFen : 0 };
  }).sort((a,b) => a.at - b.at || a.id.localeCompare(b.id));
  const targets = dues.map(d => {
    if (!row(d) || !id(d._id) || dueIds.has(d._id) || d.debtorId !== account
      || !nat(d.originalFen) || !nat(d.appliedFen) || !nat(d.creditFen)
      || sum(d.appliedFen, d.creditFen) > d.originalFen || !nat(d.dueAt)
      || !['pending','paused','cleared','split'].includes(String(d.state))
      || (d.state === 'cleared' && sum(d.appliedFen, d.creditFen) !== d.originalFen))
      throw Error('BILL_DUE_INVALID');
    dueIds.add(d._id);
    return { id: d._id, at: d.dueAt, remaining: d.state === 'pending' ? d.originalFen - d.appliedFen - d.creditFen : 0 };
  }).sort((a,b) => a.at - b.at || a.id.localeCompare(b.id));
  const allocations: CreditAllocationPlan[] = [];
  let i = 0;
  for (const credit of available) {
    while (credit.remaining && i < targets.length) {
      const due = targets[i];
      if (!due.remaining) { i++; continue; }
      const amountFen = Math.min(credit.remaining, due.remaining);
      allocations.push({ creditId: credit.id, dueId: due.id, amountFen });
      credit.remaining -= amountFen;
      due.remaining -= amountFen;
    }
  }
  return allocations;
}
