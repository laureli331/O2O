'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const doc = read('docs/fr00-49-repair-checkpoint.md');

test('FR00-49 distinguishes repository mappings from observed environment structure', () => {
  const records = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-records.ts');
  const effects = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-effects.ts');
  const submit = read('apps/cloud-functions/src/adapters/request-selection-cloudbase-submit.ts');
  const identity = read('apps/cloud-functions/src/adapters/identity-withdrawal-cloudbase.ts');
  for (const [source, names] of [
    [records, ['sp08_tx02_local_demands', 'sp08_tx02_local_applications']],
    [effects, ['sp08_tx02_local_grants', 'sp08_tx02_local_outbox']],
    [submit, ['sp08_selection_trades', 'sp08_selection_receipts']],
    [identity, ['sp09_wechat_bindings', 'sp09_identity_qualifications', 'sp09_account_controls']],
  ]) {
    for (const name of names) {
      assert.ok(source.includes(name), name);
      assert.ok(doc.includes(name), name);
    }
  }
  assert.match(doc, /正式环境 `env-d9gvgjzzu8f34092e`/);
  assert.match(doc, /appId_openId_unique/);
  assert.match(doc, /CLI 不返回实时 ACL/);
  assert.match(doc, /不证明微信原生绑定、调用或运行成功/);
});

test('FR00-49 keeps live PG, permission and device acceptance pending', () => {
  const plan = read('docs/first-release-plan-20261123.md');
  assert.match(plan, /\[FR00-49 检查清单\]\(fr00-49-repair-checkpoint\.md\)/);
  assert.match(doc, /拟建 `\(objectId ASC, round ASC\)` 唯一索引/);
  assert.match(doc, /客户端直读写拒绝/);
  assert.match(doc, /未知终态停止写入/);
  assert.match(doc, /真机发布→申请→选择→查回/);
  assert.match(doc, /OPPO 验证挂起，A3-03 保持 HOLD/);
  assert.match(doc, /正式管理面只读观察/);
  assert.match(doc, /无云写入、业务云函数调用、部署或外发/);
  assert.match(doc, /条件授权仅限挂起的 OPPO B 来源探针，不覆盖维修真机/);
  assert.match(doc, /维修真实 PG 和真机验收须独立审批/);
  assert.equal(doc.includes('\\\\'), false, 'PowerShell paths use single separators');
});
