'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const doc = read('docs/fr00-51-repair-approval-sheet.md');

test('FR00-51 separates existing resources, candidates and permissions', () => {
  const plan = read('docs/first-release-plan-20261123.md');
  const prior = read('docs/fr00-29-repair-isolation-approval.md');
  assert.match(plan, /\[FR00-51 审批单\]\(fr00-51-repair-approval-sheet\.md\)/);
  for (const name of ['sp08_tx02_local_demands', 'sp08_tx02_local_applications',
    'sp08_fr00_26_demand_private_candidate', 'sp08_fr00_26_application_private_candidate',
    'sp08_fr00_26_idempotency_candidate', 'sp08_selection_trades', 'sp08_selection_receipts',
    'sp08_tx02_local_grants', 'sp08_tx02_local_outbox', 'fr00Tx02Write29', 'fr00Tx02Submit25', 'fr00Tx02Query25']) {
    assert.ok(doc.includes(name) && prior.includes(name), name);
  }
  assert.match(doc, /Total=10|返回 10 个集合/);
  assert.match(doc, /函数清单 8 个/);
  assert.match(doc, /列表未见下列业务候选/);
  assert.match(doc, /ACL 仅挡客户端直连/);
  assert.match(doc, /函数 IAM、逐请求来源/);
  assert.match(doc, /现有 SP09 控制记录不得改动/);
});

test('FR00-51 proposed call totals and approval boundaries remain explicit', () => {
  const rows = doc.split(/\r?\n/).filter((line) => /^\| .* \| \d+ \| \d+ \| 0 \|$/.test(line));
  assert.equal(rows.length, 6);
  const counts = rows.map((line) => line.split('|').slice(2, 5).map((value) => Number(value.trim())));
  const sum = counts.slice(0, -1).reduce((total, row) => total.map((n, i) => n + row[i]), [0, 0, 0]);
  assert.deepEqual(sum, [17, 13, 0]);
  assert.deepEqual(counts.at(-1), sum);
  assert.match(doc, /17 次写入\/提交加 13 次只读查回，共 30 次/);
  assert.match(doc, /须单列准确对象、请求数、预算及清理次数/);
  assert.match(doc, /当前整单可审阅，尚不可批准启动/);
  assert.match(doc, /现金上限 ¥0/);
  assert.match(doc, /未知终态先隔离复核，不删除/);
  assert.match(doc, /OPPO B 来源探针挂起/);
  assert.match(doc, /A3-03 保持 HOLD/);
});
