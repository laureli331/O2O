'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { dependencies } = require('../../apps/cloud-functions/package.json');

const outputRoot = path.resolve(__dirname, '../../.local/sp09-release');
const sdk = '@cloudbase/node-sdk';
const wx = 'wx-server-sdk';
const targets = [
  { name: 'sp09IdentityWithdrawal', source: 'withdrawal.cjs', packages: { [sdk]: dependencies[sdk], [wx]: '4.0.2' } },
  { name: 'sp09IdentityReceiptJob', source: 'receipt-job.cjs', packages: { [sdk]: dependencies[sdk] } },
];

function buildRelease(output = outputRoot) {
  return targets.map(target => {
    const directory = path.join(output, target.name);
    fs.mkdirSync(directory, { recursive: true });
    const built = buildSync({
      entryPoints: [path.join(__dirname, target.source)], bundle: true, platform: 'node',
      format: 'cjs', target: 'node20', external: Object.keys(target.packages), write: false,
    }).outputFiles[0].text;
    fs.writeFileSync(path.join(directory, 'index.js'), built);
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({
      private: true, main: 'index.js', engines: { node: '>=20.19.0 <21' }, dependencies: target.packages,
    }, null, 2) + '\n');

    if (target.source === 'receipt-job.cjs') {
      const output = { exports: {} };
      new Function('require', 'module', 'exports', built)(() => ({}), output, output.exports);
      fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({ triggers: [output.exports.trigger] }, null, 2) + '\n');
    }
    return directory;
  });
}

if (require.main === module) buildRelease().forEach(directory => console.log(directory));
module.exports = { buildRelease };
