'use strict';

const { EventEmitter } = require('node:events');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { issuer, receive } = require('../../tools/fr00-124-repair-launch.cjs');

// In-process transport for the existing full SDK and candidate fixtures.
const directory = () => mkdtempSync(join(tmpdir(), 'fr00-124-'));
function launch(ledger, scope, clock) {
  const channel = Object.assign(new EventEmitter(), { connected: true });
  const bound = { ...scope, directory: ledger.directory, gate: directory() };
  const launched = receive(channel, bound, clock, ledger);
  issuer(directory(), clock)(bound, message => channel.emit('message', message));
  return launched;
}

module.exports = { directory, launch };
