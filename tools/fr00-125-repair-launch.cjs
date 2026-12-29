'use strict';

const { fork } = require('node:child_process');
const { randomBytes, sign, verify } = require('node:crypto');
const fs = require('node:fs');
const { isAbsolute, join } = require('node:path');
const { grant, allowance: issuanceAllowance } = require('./fr00-124-repair-launch.cjs');
const { supervisor } = require('./fr00-123-repair-entry.cjs');

// Provision, claim, check the approval and deliver the child's challenge.
const allowance = issuanceAllowance + 4;
const denied = () => new Error('REPAIR_TRIAL_AUTHORIZED_LAUNCH');
const challengePattern = /^[a-f0-9]{64}$/;
const signaturePattern = /^[a-f0-9]{128}$/;
const payload = (approval, challenge) => Buffer.from(JSON.stringify(['FR00-125', approval, challenge]));
const writeOnce = (path, value) => fs.writeFileSync(path, value, { flag: 'wx', flush: true });

// Called by the trusted approval authority for a new batch. There is no path
// that reloads an approval into a launch capability after a restart.
function approve(root, expected, clock, privateKey, workerPath) {
  const approval = grant(expected, clock, allowance);
  if (!isAbsolute(root) || root === approval.gate || root === approval.directory ||
      !isAbsolute(workerPath) || privateKey?.type !== 'private' ||
      privateKey.asymmetricKeyType !== 'ed25519') throw denied();

  const record = suffix => join(root, approval.window.batchId + suffix);
  const approved = JSON.stringify(approval);
  writeOnce(record('.approved'), approved);
  let claimed = false;
  return (args = []) => {
    if (claimed) throw denied();
    claimed = true;
    grant(approval, clock, allowance);
    writeOnce(record('.claimed'), approved);
    if (fs.readFileSync(record('.approved'), 'utf8') !== approved) throw denied();
    writeOnce(record('.issued'), approved);

    const child = fork(workerPath, args, { env: {}, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const disconnect = () => { if (child.connected) child.disconnect(); };
    child.on('error', disconnect);
    child.once('exit', disconnect);
    child.once('message', challenge => {
      if (typeof challenge !== 'string' || !challengePattern.test(challenge)) return disconnect();
      const signature = sign(null, payload(approval, challenge), privateKey).toString('hex');
      if (child.connected) child.send(signature, error => { if (error) disconnect(); });
    });
    return child;
  };
}

let listening = false;

// The key must come from protected deployment configuration at the worker's
// entry point. Bind to the inherited process channel without a transport input.
async function receive(expected, clock, ledger, trustedKey) {
  if (listening || !process.connected || !process.channel || typeof process.send !== 'function' ||
      trustedKey?.type !== 'public' || trustedKey.asymmetricKeyType !== 'ed25519') throw denied();
  listening = true;
  const approval = grant(expected, clock, allowance);
  if (ledger.directory !== approval.directory) throw denied();

  const challenge = randomBytes(32).toString('hex');
  const signature = await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      process.off('disconnect', lost);
      process.off('message', arrived);
    };
    const lost = () => { cleanup(); reject(denied()); };
    const arrived = message => { cleanup(); resolve(message); };
    const timeout = setTimeout(lost, 5_000);
    process.once('disconnect', lost);
    process.once('message', arrived);
    try {
      process.send(challenge, error => { if (error) lost(); });
    } catch {
      lost();
    }
  });
  if (!process.connected || typeof signature !== 'string' || !signaturePattern.test(signature) ||
      !verify(null, payload(approval, challenge), trustedKey, Buffer.from(signature, 'hex'))) throw denied();
  grant(approval, clock, allowance);
  return supervisor(approval.gate, approval)(ledger);
}

module.exports = { approve, receive, allowance };
