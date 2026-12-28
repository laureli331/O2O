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

module.exports = { syntheticAnchor };
