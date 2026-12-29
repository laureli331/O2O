'use strict';

const fs = require('node:fs');
const { isAbsolute, join } = require('node:path');
const { billingWindow } = require('./fr00-99-repair-budget.cjs');
const { supervisor, allowance: entryAllowance } = require('./fr00-123-repair-entry.cjs');

// One durable issuance and one delivery, including lost acknowledgements.
const allowance = entryAllowance + 2;
const receivers = new WeakSet();
const denied = () => new Error('REPAIR_TRIAL_LAUNCH');

function grant(scope, clock, reserved = allowance) {
  const { directory, gate, tradeId, digest, validUntil } = scope;
  const window = billingWindow(scope.window);
  const now = clock();
  if (![directory, gate].every(path => typeof path === 'string' && isAbsolute(path)) ||
      directory === gate || typeof tradeId !== 'string' || !tradeId ||
      typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(validUntil) ||
      now < window.from || now >= validUntil || validUntil > window.through) throw denied();
  return { directory, gate, tradeId, digest, window, validUntil, allowance: reserved };
}

// The trusted issuer owns this directory and the private channel to a single child.
// The record is an audit trail. No worker can exchange it for a launch.
function issuer(root, clock) {
  let attempted = false;
  return (scope, deliver) => {
    if (attempted || !isAbsolute(root)) throw denied();
    attempted = true;
    const message = grant(scope, clock);
    if (root === message.gate || root === message.directory) throw denied();
    fs.writeFileSync(join(root, message.window.batchId + '.issued'), JSON.stringify(message),
      { flag: 'wx', flush: true });
    deliver(message);
  };
}

// A trusted child receives a single message from its parent. Never use public
// events, command-line arguments or a file as the authorization channel.
async function receive(channel, expected, clock, ledger) {
  if (channel?.connected !== true || receivers.has(channel)) throw denied();
  receivers.add(channel);
  const message = await new Promise((resolve, reject) => {
    const lost = () => {
      channel.off('message', arrived);
      reject(denied());
    };
    const arrived = value => {
      channel.off('disconnect', lost);
      resolve(value);
    };
    channel.once('disconnect', lost);
    channel.once('message', arrived);
  });
  const authorized = grant(expected, clock);
  if (channel.connected !== true || ledger.directory !== authorized.directory ||
      JSON.stringify(message) !== JSON.stringify(authorized)) throw denied();
  return supervisor(authorized.gate, authorized)(ledger);
}

module.exports = { issuer, receive, allowance, grant };
