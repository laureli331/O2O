'use strict';

// Fixed synthetic path. These ceilings include transaction termination.
const slots = Object.freeze({ A: 128, B1: 16, B2: 16, B3: 32, read: 16 });
const sdk = slots.A + slots.B1 + slots.B2 + slots.B3 + 6 * slots.read;

function limit({ id, kind }, confirmation) {
  if (kind === 'read') return slots.read;
  if (id === confirmation) return slots.A;
  if (['B1', 'B2', 'B3'].includes(id)) return slots[id];
  throw new Error('unlisted trial request');
}

module.exports = { slots, sdk, limit };
