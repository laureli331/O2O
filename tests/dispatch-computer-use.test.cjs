'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('dispatch instructions prioritize browser text and WeChat CLI with UI fallbacks', () => {
  const instructions = fs.readFileSync(path.resolve(__dirname, '../AGENTS.md'), 'utf8');
  const section = instructions.match(/^## 调度 Agent 的 Computer Use 使用规则\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1];
  assert.ok(section, '调度 Agent 的 Computer Use 使用规则缺失');
  assert.match(section, /腾讯云网页只读查询优先用内置浏览器/);
  assert.match(section, /优先通过页面文字和控件读取目标字段。文字不足.*再按需截图/);
  assert.match(section, /微信开发者工具优先复用项目现有 CLI/);
  assert.match(section, /需要观察或操作原生界面时，再使用桌面 Computer Use/);
  assert.match(section, /用请求 ID 和日志时间确认记录一致/);
  assert.match(section, /涉及写入、发布或费用变化时，沿用项目现有确认要求/);
});
