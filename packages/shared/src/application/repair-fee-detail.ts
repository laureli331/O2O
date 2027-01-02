import { validateActualExpenseProofCount, validateFeeItemName, validateFeeItemNote, validateFeePlanItemCount,
  validateFeeStageName } from '../contracts/fee-stage-fields';
import { isCnyFen } from '../contracts/money';

interface StoredFeeItem {
  readonly lineNo: number;
  readonly name: string;
  readonly kind: '服务费' | '实际支出';
  readonly amountFen: number;
  readonly note?: string;
  readonly proofIds?: unknown;
}

export function hasValidStoredFeeName(name: unknown): name is string {
  const stage = validateFeeStageName(name);
  return stage.ok && stage.value === name;
}

export function hasValidStoredFeeItems(items: unknown): items is readonly StoredFeeItem[] {
  if (!Array.isArray(items) || !validateFeePlanItemCount(items.length).ok) return false;
  for (const [index, item] of items.entries()) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
    const { lineNo, name, kind, amountFen, note, proofIds }: Record<string, unknown> = item;
    const label = validateFeeItemName(name);
    if (lineNo !== index + 1 || !label.ok || label.value !== name || !isCnyFen(amountFen)
      || (kind !== '服务费' && kind !== '实际支出') || !validateFeeItemNote(note).ok) return false;
    if (Array.isArray(proofIds) && !validateActualExpenseProofCount(proofIds.length).ok) return false;
  }
  return true;
}

export function hasValidStoredFeeProofIds(proofIds: unknown): proofIds is readonly string[] {
  if (!Array.isArray(proofIds)) return false;
  for (const proofId of proofIds) {
    if (typeof proofId !== 'string' || !proofId || proofId.trim() !== proofId) return false;
  }
  return true;
}

export function hasValidStoredFeeProofs(items: readonly StoredFeeItem[]): items is readonly (StoredFeeItem & { readonly proofIds?: readonly string[] })[] {
  return items.every(({ kind, proofIds }) => proofIds === undefined || (kind === '实际支出' && hasValidStoredFeeProofIds(proofIds)));
}

/** Checks saved details without rewriting the snapshot used by receipts and decisions. */
export function hasValidStoredFeeDetail(fee: Record<string, unknown>): fee is Record<string, unknown> & {
  readonly name: string;
  readonly items: readonly StoredFeeItem[];
} {
  return hasValidStoredFeeName(fee.name) && hasValidStoredFeeItems(fee.items) && hasValidStoredFeeProofs(fee.items);
}
