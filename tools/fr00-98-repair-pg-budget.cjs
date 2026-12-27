'use strict';

// Proposed local limits. The billing estimate requires the Shanghai micro PG and classic function assumptions.
const phases = [
  { name: '身份和权限', mutation: 0, read: 4 },
  { name: '及时受理与缺证', mutation: 8, read: 0 },
  { name: '扫描先行', mutation: 4, read: 0 },
  { name: '业务回执丢响应', mutation: 4, read: 4 },
  { name: '单笔并发', mutation: 3, read: 0 },
  { name: '租约接管', mutation: 3, read: 0 },
  { name: '分页与增量', mutation: 4, read: 0 },
  { name: '页内恢复', mutation: 2, read: 0 },
  { name: '回滚与延后', mutation: 2, read: 0 },
  { name: '独立核对', mutation: 0, read: 4 },
  { name: '受理丢响应', mutation: 2, read: 2 },
  { name: '未知查回预留', mutation: 0, read: 2 },
];
const limits = {
  mutationSdk: 128, readSdk: 16, windowMinutes: 30, memoryGiB: 0.25, timeoutSeconds: 10,
  storageBytes: 64 * 1024 ** 2, storageHours: 1, egressBytesPerMeter: 4 * 1024 ** 2,
  logBytes: 2 * 1024 ** 2, logDays: 7, reservePoints: 200, approvedCashYuan: 0,
};

function calculate() {
  const mutation = phases.reduce((sum, phase) => sum + phase.mutation, 0);
  const read = phases.reduce((sum, phase) => sum + phase.read, 0);
  const entries = mutation + read;
  const sdk = mutation * limits.mutationSdk + read * limits.readSdk;
  const api = entries + sdk;
  const buckets = Math.ceil(limits.windowMinutes / 5) + 1;
  const points = {
    execution: entries * limits.memoryGiB * limits.timeoutSeconds * 0.11108,
    invocation: entries * 13.3 / 10_000,
    postgres: buckets * 5 / 60 * 0.5 * 342,
    api: api * 100 / 10_000,
    storage: limits.storageBytes / 1e9 * limits.storageHours * 0.5,
    egress: 2 * limits.egressBytesPerMeter / 1e9 * 800,
    logs: limits.logBytes / 1e9 * (350 + 11.5 * limits.logDays),
  };
  const estimate = Math.ceil(Object.values(points).reduce((sum, amount) => sum + amount, 0));
  return { mutation, read, entries, sdk, api, buckets, points, estimate };
}

module.exports = { phases, limits, calculate };
if (require.main === module) console.log(JSON.stringify(calculate(), null, 2));
