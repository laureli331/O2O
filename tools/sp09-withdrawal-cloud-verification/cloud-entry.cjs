'use strict';

const cloudbase = require('@cloudbase/node-sdk');
const { createVerification, environmentId } = require('./probe.cjs');
const { TCB_ENV, SCF_NAMESPACE } = cloudbase.getCloudbaseContext();
const { version } = require('@cloudbase/node-sdk/package.json');

exports.main = async event => {
  const runtime = TCB_ENV || SCF_NAMESPACE;
  if (runtime !== environmentId || version !== '4.2.1') return { ok: false, stage: 'runtime' };
  const db = cloudbase.init({ env: environmentId, endPointMode: 'GATEWAY' }).database();
  return createVerification(db, runtime, { tokenDigest: process.env.SP09_VERIFY_DIGEST || '',
    expiresAt: Number(process.env.SP09_VERIFY_EXPIRES_AT) })(event);
};
