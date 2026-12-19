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
  assert.match(section, /先检查当前任务可用的浏览器/);
  assert.match(section, /内置浏览器与 Edge 扩展同时可用时，即使 Edge 已打开目标页面，也先使用内置浏览器/);
  assert.match(section, /内置浏览器不可用时，优先通过 Edge 扩展访问目标页面/);
  assert.match(section, /两种方式都先用页面文字和控件读取必要字段，只有这些信息不足以定位控件或核实结果时才截图/);
  assert.match(section, /微信开发者工具优先复用项目现有 CLI/);
  assert.match(section, /`wechatide\.cmd -c Codex project_list` 可读取已登记工程的名称、路径和 AppID/);
  assert.match(section, /`wechatide\.cmd -c Codex cloud_env_list --appid <AppID>` 可读取该 AppID 可见的云环境 ID/);
  assert.match(section, /O2O 实测使用的 AppID 为 `wx2414399d423dfb65`/);
  assert.match(section, /只有需要确认当前桌面实际打开的工程，或当前云开发控制台显示的环境，才用桌面 Computer Use/);
  assert.match(section, /CLI 的登记列表和可见环境列表不能证明当前窗口状态/);
  assert.match(section, /均未验证小程序运行时实际连接的环境/);
  assert.match(section, /用请求 ID 和日志时间确认记录一致/);
  assert.match(section, /涉及写入、发布或费用变化时，沿用项目现有确认要求/);
});
