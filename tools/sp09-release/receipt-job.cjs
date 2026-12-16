'use strict';

const { createSp09IdentityReceiptJob, sp09IdentityReceiptTrigger } = require('../../apps/cloud-functions/src/entrypoints/sp09-identity-receipt-job');
const cloudbase = require('@cloudbase/node-sdk');

exports.trigger = sp09IdentityReceiptTrigger;

exports.main = async event => {
  const env = process.env.SP09_ENV_ID;
  if (!env || process.env.TRIGGER_SRC !== 'timer' || event?.Type !== 'Timer'
    || event.TriggerName !== sp09IdentityReceiptTrigger.name) return { status: 'rejected' };

  try {
    const runtime = cloudbase.getCloudbaseContext();
    if ((runtime.TCB_ENV || runtime.SCF_NAMESPACE) !== env) return { status: 'rejected' };

    const job = createSp09IdentityReceiptJob(cloudbase.init({ env }).database(), async metrics => {
      console.info(JSON.stringify({ event: 'SP09_RECEIPT_CADENCE', ...metrics }));
      if (metrics.alert) console.warn(JSON.stringify({ event: 'SP09_RECEIPT_BACKLOG_OVER_10M', backlogMs: metrics.backlogMs }));
    });
    return await job();
  } catch {
    throw new Error('SP09_RECEIPT_JOB_FAILED');
  }
};
