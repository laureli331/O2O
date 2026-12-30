const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('UI 设计规则保留布局优先说明和必要文字', () => {
  const instructions = fs.readFileSync(path.join(__dirname, '../AGENTS.md'), 'utf8');
  const section = instructions.match(/^## UI 与交互设计工作方式\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1];
  assert.ok(section);
  assert.match(section, /Avoid unnecessary secondary labels and descriptions\. Let the layout do the explaining\./);
  assert.match(section, /保留理解和操作所必需的说明/);
});
