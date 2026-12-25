'use strict';
// Acceptance-only guards. Never imported by the product or deployment bundle.
const MAX_RAW_APPLICATION_IDS = 2;
function requireRawRoster(ids, adding) {
  if (!Array.isArray(ids) || ids.length + (adding ? 1 : 0) > MAX_RAW_APPLICATION_IDS
    || ids.some((id) => typeof id !== 'string' || !id || id.trim() !== id) || new Set(ids).size !== ids.length) {
    throw Error('FR00_59_ISOLATED_ROSTER_LIMIT');
  }
}
function isolatedWritePorts(ports) {
  const demands = new WeakMap();
  const applications = ports.repairApplications;
  return { ...ports, ...(applications ? { repairApplications: { ...applications, async readApplication(tx, id) {
    const row = await applications.readApplication(tx, id);
    const demand = demands.get(tx);
    if (demand) requireRawRoster(demand.applicationIds, row === null);
    return row;
  } } } : {}), readDemand: async (tx, id) => {
    const demand = await ports.readDemand(tx, id);
    if (demand && demand.kind === 'repair') {
      requireRawRoster(demand.applicationIds, !applications);
      demands.set(tx, demand);
    }
    return demand;
  } };
}
function isolatedSelectionPorts(ports, readRawRoster) {
  return { ...ports, readDemandForWrite: async (tx, id) => {
    const demand = await ports.readDemandForWrite(tx, id);
    if (demand) requireRawRoster(await readRawRoster(tx, id), false);
    return demand;
  } };
}
module.exports = { MAX_RAW_APPLICATION_IDS, requireRawRoster, isolatedWritePorts, isolatedSelectionPorts };
