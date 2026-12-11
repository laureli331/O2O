'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const { createProbe, environmentId, collectionName } = require('./probe.cjs');
const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();

exports.main = createProbe(TCB_ENV || SCF_NAMESPACE, process.env.E03_PROBE_TOKEN_DIGEST, () =>
  cloudbase.init({ env: environmentId, endPointMode: 'GATEWAY' }).database().collection(collectionName));
