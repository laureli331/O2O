'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const {
  CLASSIC_ENVIRONMENT, PG_ENVIRONMENT, runIsolatedAccountControlProbe, runPgAccountControlProbe,
} = require('./driver.cjs');

function readProbeRuntime(cloudbase, nodeVersion) {
  const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
  return { environmentId: TCB_ENV || SCF_NAMESPACE, sdkVersion: cloudbase.version, nodeVersion };
}

function createProbeEntry({ config, runtime, openDatabase, probeConflict, now = Date.now }) {
  return createScopedProbeEntry({ config, runtime, openDatabase, probeConflict, now,
    environmentId: CLASSIC_ENVIRONMENT, sdkVersion: '3.18.7', runProbe: runIsolatedAccountControlProbe });
}

function createPgProbeEntry({ config, probeConflict, loadSdk = require, nodeVersion = process.version, now = Date.now }) {
  const cloudbase = loadSdk('@cloudbase/node-sdk');
  // The SDK's exported version can differ from the installed package version.
  const { version: sdkVersion } = loadSdk('@cloudbase/node-sdk/package.json');
  const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
  return createScopedProbeEntry({ config, probeConflict, now,
    environmentId: PG_ENVIRONMENT, sdkVersion: '4.2.1', runProbe: runPgAccountControlProbe,
    runtime: { environmentId: TCB_ENV || SCF_NAMESPACE, sdkVersion, nodeVersion },
    openDatabase: () => cloudbase.init({ env: PG_ENVIRONMENT, endPointMode: 'GATEWAY' }).database(),
  });
}

function createScopedProbeEntry({ config, runtime, openDatabase, probeConflict, now, environmentId, sdkVersion, runProbe }) {
  return async function main(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)
      || Object.keys(event).some(key => key !== 'token' && key !== 'mode' && key !== 'tcbContext')
      || !Object.hasOwn(event, 'token') || !Object.hasOwn(event, 'mode')
      || (event.mode !== 'inspect' && event.mode !== 'run')
      || !matchesToken(event.token, config.tokenDigest) || !Number.isSafeInteger(config.expiresAt)
      || now() >= config.expiresAt) {
      return { ok: false, code: 'SP09_PROBE_UNAUTHORIZED' };
    }
    // The console can attach context to the event. Authorization never reads it.
    const environmentMatches = runtime.environmentId === environmentId;
    const sdkVersionMatches = runtime.sdkVersion === sdkVersion;
    if (!environmentMatches || !sdkVersionMatches) {
      return { ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches, sdkVersionMatches };
    }
    if (event.mode === 'inspect') return { ok: true, mode: 'inspect', ...runtime };

    try {
      const receipt = await runProbe({
        environmentId: runtime.environmentId,
        runId: config.runId,
        openDatabase,
        probeConflict,
      });
      return { ok: true, mode: 'run', ...receipt };
    } catch (error) {
      const code = /^SP09_PROBE_[A-Z_]+$/.test(error?.message) ? error.message : 'SP09_PROBE_RESULT_UNKNOWN';
      return { ok: false, code, runId: config.runId, cleanupPending: true };
    }
  };
}

function matchesToken(token, expectedDigest) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)
    || typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)) return false;
  const digest = createHash('sha256').update(token).digest();
  return timingSafeEqual(digest, Buffer.from(expectedDigest, 'hex'));
}

module.exports = { createPgProbeEntry, createProbeEntry, readProbeRuntime };
