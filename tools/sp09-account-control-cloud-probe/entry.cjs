'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { runIsolatedAccountControlProbe } = require('./driver.cjs');

const TARGET_ENVIRONMENT = 'cloud1-d2gjahlq39bf141c7';
const SDK_VERSION = '3.18.7';

function readProbeRuntime(cloudbase, nodeVersion) {
  const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
  return { environmentId: TCB_ENV || SCF_NAMESPACE, sdkVersion: cloudbase.version, nodeVersion };
}

function createProbeEntry({ config, runtime, openDatabase, probeConflict, now = Date.now }) {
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
    const environmentMatches = runtime.environmentId === TARGET_ENVIRONMENT;
    const sdkVersionMatches = runtime.sdkVersion === SDK_VERSION;
    if (!environmentMatches || !sdkVersionMatches) {
      return { ok: false, code: 'SP09_PROBE_RUNTIME_MISMATCH', environmentMatches, sdkVersionMatches };
    }
    if (event.mode === 'inspect') return { ok: true, mode: 'inspect', ...runtime };

    try {
      const receipt = await runIsolatedAccountControlProbe({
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

module.exports = { createProbeEntry, readProbeRuntime };
