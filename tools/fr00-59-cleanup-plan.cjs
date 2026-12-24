'use strict';
// Produces a review plan only. No delete API or cloud access.
function planSyntheticCleanup({ runId, terminal, baseline, allowedCollections, receipts, maxDocuments, verifyCurrent }) {
  const eligible = [];
  const retained = [];
  const seen = new Set();
  const frozen = terminal !== 'confirmed' || !Number.isSafeInteger(maxDocuments) || maxDocuments < 0 || receipts.length > maxDocuments;
  for (const receipt of receipts) {
    const key = `${receipt.collection}/${receipt.id}`;
    let reason;
    if (frozen) reason = 'terminal-or-budget-unverified';
    else if (!runId || typeof receipt.id !== 'string' || !receipt.id || receipt.id.trim() !== receipt.id
      || typeof receipt.collection !== 'string' || !receipt.collection || receipt.collection.trim() !== receipt.collection
      || receipt.runId !== runId || receipt.confirmed !== true) reason = 'receipt-unverified';
    else if (!allowedCollections.has(receipt.collection)) reason = 'outside-scope';
    else if (baseline.has(key)) reason = 'existing-resource';
    else if (seen.has(key)) reason = 'duplicate-receipt';
    else {
      try { if (verifyCurrent(key, receipt) !== 'owned') reason = 'ownership-unverified'; }
      catch { reason = 'ownership-unverified'; }
    }
    seen.add(key);
    if (reason) retained.push({ key, reason });
    else eligible.push(key);
  }
  // Ambiguous or unexpected records freeze the whole cleanup proposal.
  return frozen || retained.length ? { eligible: [], retained: receipts.map((r) => `${r.collection}/${r.id}`), frozen: true }
    : { eligible, retained: [], frozen: false };
}
module.exports = { planSyntheticCleanup };
