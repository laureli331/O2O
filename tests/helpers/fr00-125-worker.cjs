'use strict';

const assert = require('node:assert/strict');
const { createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const { receive, allowance } = require('../../tools/fr00-125-repair-launch.cjs');

const [mode, config] = process.argv.slice(2);
const { scope, publicKey } = JSON.parse(fs.readFileSync(config, 'utf8'));
const clock = () => 1;
const forbidden = () => assert.fail('unexpected ledger, anchor, control or SDK operation');
const ledger = { directory: scope.directory, anchor: { read: forbidden, advance: forbidden },
  control: { stop: forbidden } };

async function run() {
  if (mode === 'transcript') process.once('message', signature => console.log('signature=' + signature));
  const write = fs.writeFileSync;
  fs.writeFileSync = (path, ...args) => {
    assert.ok(path.endsWith('occupied'));
    console.log('occupied');
    if (mode === 'exit') process.exit(17);
    if (mode !== 'claim-failed') write(path, ...args);
    if (mode.startsWith('claim-')) throw new Error('claim error');
  };
  const key = createPublicKey(publicKey);
  try {
    const launched = receive(scope, clock, ledger, key);
    if (mode === 'disconnect') process.disconnect();
    const result = await launched;
    assert.equal(result.entry.allowance, allowance);
    console.log('launched');
  } catch (error) {
    assert.match(error.message, /REPAIR_TRIAL_AUTHORIZED_LAUNCH|claim error/);
    console.log('denied');
  }
  await assert.rejects(receive(scope, clock, ledger, key), /AUTHORIZED_LAUNCH/);
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (process.connected) process.disconnect();
});
