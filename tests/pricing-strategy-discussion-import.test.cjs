const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('pricing discussion import preserves the GitHub source bytes', () => {
  // Source: laureli331/O2O, codex/miniapp-planning, docs/pricing-strategy-discussion-20261123.md.
  const file = path.resolve(__dirname, '../docs/pricing-strategy-discussion-20261123.md');
  const bytes = fs.readFileSync(file);
  const header = Buffer.from(`blob ${bytes.length}\0`);
  const blobId = crypto.createHash('sha1').update(header).update(bytes).digest('hex');
  assert.equal(blobId, '71baeefd4fde56f528c0f5c971a963420b52285c');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  assert.ok(text.startsWith('# 湘邻湘友'));
});
