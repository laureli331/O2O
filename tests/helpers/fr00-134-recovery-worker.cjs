'use strict';

const { fixture, applicant, command, executor } = require('./fr00-134-admission.cjs');

const model = fixture();
const accepted = model.admit(applicant, command);
const snapshot = model.snapshotBusiness();
const permit = model.issue(applicant, accepted);
const queued = process.argv[2] === 'queued';
if (queued) model.send(permit);

process.once('message', () => {
  let rejection;
  try {
    if (queued) model.deliver(permit);
    else model.send(permit, { caller: executor });
  } catch (error) {
    rejection = error.message;
  }
  process.send({ rejection, counts: model.counts }, () => process.disconnect());
});
process.send({ directory: model.independent.directory, snapshot, permit, counts: model.counts });
