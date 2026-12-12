'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const { createProbe, environmentId } = require('./probe.cjs');
const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
const { version: sdkVersion } = require('@cloudbase/node-sdk/package.json');

exports.main = createProbe({
  environment: sdkVersion === '4.2.1' ? TCB_ENV || SCF_NAMESPACE : undefined,
  runId: process.env.E03_CLEANUP_RUN || '',
  tokenDigest: process.env.E03_CLEANUP_TOKEN_DIGEST || '',
  authorizationExpiresAt: Number(process.env.E03_CLEANUP_EXPIRES_AT),
  timerName: process.env.E03_CLEANUP_TIMER || '',
}, () => cloudbase.init({ env: environmentId, endPointMode: 'GATEWAY' }).database());
