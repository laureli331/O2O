'use strict';

const cases = [
  { scenario: '来源、应用、环境、空身份的双业务负例', submit: 8, query: 8, notice: 0 },
  { scenario: '双业务、双胜出顺序的选人竞争及胜方败方查回', submit: 8, query: 8, notice: 0 },
  { scenario: '撤权或换绑与选人两种时序及当前归属查回', submit: 8, query: 4, notice: 0 },
  { scenario: '授权、通知意图或回执写入失败与独立查回', submit: 6, query: 6, notice: 0 },
  { scenario: '丢回复、原键查回、换载荷及需求重开', submit: 2, query: 6, notice: 0 },
  { scenario: '站内通知消费、提交前不可见、失败和重放', submit: 0, query: 0, notice: 20 },
];

const limits = {
  maxCashYuan: 0, resourcePointReserve: 200, memoryGiB: 0.25, timeoutSeconds: 10,
  windowMinutes: 30, postgresBillingBuckets: 8, environmentApiRequests: 1200,
  egressBytesPerMeter: 4 * 1024 * 1024, incrementalStorageBytes: 64 * 1024 * 1024,
};

const calls = { submit: 0, query: 0, notice: 0 };
for (const row of cases) {
  calls.submit += row.submit;
  calls.query += row.query;
  calls.notice += row.notice;
}
const totalCalls = calls.submit + calls.query + calls.notice;
const points = {
  functionExecution: totalCalls * limits.memoryGiB * limits.timeoutSeconds * 0.11108,
  functionCalls: totalCalls * 13.3 / 10_000,
  postgresCompute: limits.postgresBillingBuckets * 5 / 60 * 0.5 * 342,
  postgresStorage: limits.incrementalStorageBytes / 1_000_000_000 * 0.5,
  gatewayCalls: limits.environmentApiRequests * 100 / 10_000,
  functionAndGatewayEgress: 2 * limits.egressBytesPerMeter / 1_000_000_000 * 800,
};
const estimatedPointsRoundedUp = Math.ceil(Object.values(points).reduce((sum, amount) => sum + amount, 0));

module.exports = { cases, limits, calls, totalCalls, points, estimatedPointsRoundedUp };
