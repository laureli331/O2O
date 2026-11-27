'use strict';

const { observeTransactionCommit } = require('./transaction-commit-observer.cjs');

const WRITE_CONFLICT = 'DATABASE_TRANSACTION_CONFLICT';

/**
 * Offline probe with an injected synthetic storage adapter. The change callback
 * must report confirmed only after the other transaction has committed.
 */
async function probeAccountControlConflict({ openWriter, commitAccountChange, readCommittedWitness }) {
  const initialWitness = await readWitness(readCommittedWitness);
  if (initialWitness !== 'absent') {
    return { outcome: 'inconclusive', stage: 'preflight-witness', witness: initialWitness };
  }
  let writer;
  try {
    writer = await openWriter();
  } catch {
    return { outcome: 'inconclusive', stage: 'open-writer', witness: initialWitness };
  }
  const observations = [];
  let stage = 'read-control';
  let changeConfirmed = false;
  let conflict = false;

  try {
    const revision = await writer.readControlRevision();
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Invalid synthetic control revision');
    }

    stage = 'commit-account-change';
    changeConfirmed = await commitAccountChange() === 'confirmed';
    if (!changeConfirmed) throw new Error('Synthetic account change unconfirmed');

    stage = 'write-control';
    if (await writer.writeControl(revision + 1) !== 1) throw new Error('Synthetic control update unconfirmed');
    stage = 'write-witness';
    await writer.writeBusinessWitness();
    observeTransactionCommit(writer, { wrapperOrdinal: 1, callbackOrdinal: 1 }, observations);
    stage = 'commit';
    await writer.commit();
  } catch (error) {
    if (stage === 'commit') {
      conflict = observations[0]?.errorCode === WRITE_CONFLICT;
    } else {
      conflict = stage === 'write-control' && error?.code === WRITE_CONFLICT;
      try {
        const receipt = await writer.rollback();
        if (writer.aborted !== true || receipt === null || typeof receipt !== 'object'
          || Array.isArray(receipt) || receipt.code) conflict = false;
      } catch {
        conflict = false;
      }
    }
  }

  const witness = await readWitness(readCommittedWitness);
  if (changeConfirmed && witness === 'present') return { outcome: 'stale-write-observed', stage, witness };
  if (changeConfirmed && conflict && witness === 'absent') {
    return { outcome: 'conflict-confirmed', stage, witness };
  }
  return { outcome: 'inconclusive', stage, witness };
}

async function readWitness(readCommittedWitness) {
  try {
    const receipt = await readCommittedWitness();
    if (receipt === 'present' || receipt === 'absent') return receipt;
  } catch { /* Readback remains unknown. */ }
  return 'unknown';
}

module.exports = { probeAccountControlConflict };
