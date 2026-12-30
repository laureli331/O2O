'use strict';

const fs = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

// Test-only independent storage. The ledger's exclusive lock serializes callers.
function syntheticAnchor(directory = fs.mkdtempSync(join(tmpdir(), 'fr00-114-anchor-'))) {
  const path = join(directory, 'head');
  const counts = { reads: 0, writes: 0 };
  return {
    directory, counts,
    read() {
      counts.reads++;
      return fs.readFileSync(path, 'utf8');
    },
    advance(previous, hash) {
      counts.writes++;
      if (previous !== null && fs.readFileSync(path, 'utf8') !== previous) return false;
      fs.writeFileSync(path, hash, { flag: previous === null ? 'wx' : 'w', flush: true });
      return true;
    },
  };
}

// The synthetic authority owns a separate record. Publishing is a fixture operation,
// outside the candidate's read path. A guarded read loads the entire record once.
function controlledAnchor(directory = fs.mkdtempSync(join(tmpdir(), 'fr00-122-anchor-'))) {
  const path = join(directory, 'head');
  const counts = { reads: 0, guarded: 0, writes: 0, stops: 0, comparisons: 0 };
  const load = () => JSON.parse(fs.readFileSync(path, 'utf8'));
  // Readers do not hold the writer lock. Publish a complete snapshot in one rename.
  const save = record => {
    const pending = path + '.pending';
    fs.writeFileSync(pending, JSON.stringify(record), { flag: 'wx', flush: true });
    fs.renameSync(pending, path);
  };
  // Concurrent fixture writers fail closed. This lock is local to one filesystem.
  const mutate = update => {
    const lock = path + '.lock';
    const fd = fs.openSync(lock, 'wx');
    try {
      return update(load());
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    }
  };
  return {
    directory, counts,
    publish(head, evidence) {
      mutate(record => {
        if (record.head?.stopped) throw new Error('stopped authority');
        save({ hash: record.hash, head, evidence });
      });
    },
    read(window) {
      counts.reads++;
      if (window) counts.guarded++;
      const record = load();
      return window ? record : record.hash;
    },
    advance(previous, hash, reservation) {
      counts.writes++;
      if (previous === null) {
        fs.writeFileSync(path, JSON.stringify({ hash }), { flag: 'wx', flush: true });
        return true;
      }
      counts.comparisons++;
      return mutate(record => {
        if (record.hash !== previous) return false;
        if (reservation && (record.reservation || !record.head || record.head.stopped ||
            record.head.generation !== reservation.generation ||
            record.evidence.snapshot.version !== reservation.billingVersion)) return false;
        save({ ...record, hash, reservation: reservation ?? record.reservation });
        return true;
      });
    },
    stop(window, generation) {
      counts.stops++;
      counts.comparisons++;
      return mutate(record => {
        const { head } = record;
        if (head.stopped || head.generation !== generation || Object.keys(window).some(key => head.window[key] !== window[key])) return false;
        if (this.failStop) return false;
        save({ ...record, head: { ...head, generation: generation + 1, stopped: true } });
        if (this.loseStopAck) throw new Error('stop acknowledgement lost');
        return true;
      });
    },
    revoke(subject) {
      mutate(record => save({ ...record, revoked: [...(record.revoked ?? []), subject] }));
    },
    acceptSend(check) {
      return mutate(record => {
        const receipt = check(record);
        save({ ...record, receipts: [...(record.receipts ?? []), receipt] });
        return receipt;
      });
    },
  };
}

module.exports = { syntheticAnchor, controlledAnchor };
