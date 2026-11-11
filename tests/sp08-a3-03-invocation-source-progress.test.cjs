const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

test('A3-03 source note separates locked SDK fields from unproven runtime and page-source claims', () => {
  const report = fs.readFileSync(path.join(root, 'docs', 'sp08-a3-03-invocation-source-progress-20261110.md'), 'utf8');
  const lock = JSON.parse(fs.readFileSync(path.join(
    root,
    'tools',
    'sp01-storage-probe',
    'cloudfunctions',
    'sp01IdentityProbe',
    'package-lock.json',
  ), 'utf8'));

  assert.equal(lock.packages['node_modules/wx-server-sdk'].version, '4.0.2');
  assert.match(report, /local-static-source-confirmed/);
  assert.match(report, /WX_CONTEXT_KEYS` 不存在，会先返回空对象/);
  assert.match(report, /TCB_ENV \|\| SCF_NAMESPACE/);
  assert.match(report, /仅在 `TCB_SOURCE` 存在时设置 `SOURCE`/);
  assert.match(report, /node_modules.*被忽略/);
  assert.match(report, /没有证明目标运行时每次请求都提供正确、当前、可信的值/);
  assert.match(report, /没有证明来源值能识别具体页面/);
  assert.match(report, /A3-03：`HOLD`/);
  assert.match(report, /productAcceptancePassed`：`false`/);
});
