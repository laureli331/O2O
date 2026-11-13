'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const nodeSdkPackage = require('@cloudbase/node-sdk/package.json');
const databasePackage = require('@cloudbase/database/package.json');
const { Db, Query } = require('@cloudbase/database');

test('F09 address-list query shape serializes with the locked CloudBase Node SDK', () => {
  assert.equal(nodeSdkPackage.version, '3.18.7');
  assert.equal(databasePackage.version, '1.4.3');

  const previousRequestClass = Db.reqClass;
  Db.reqClass = class LocalNoNetworkRequest {
    constructor(config) {
      this.config = config;
    }
  };

  try {
    const db = new Db({});
    const command = db.command;
    const accountId = 'synthetic-account';
    const defaultAddressId = '550e8400-e29b-41d4-a716-446655440000';
    const cursorCreatedAt = 1_790_000_000_000;
    const cursorAddressId = '550e8400-e29b-41d4-a716-446655440010';
    const pageSize = 20;

    const firstPage = db.collection('f09_address_entries')
      .where({ accountId, _id: command.neq(defaultAddressId) })
      .orderBy('createdAt', 'desc')
      .orderBy('_id', 'desc')
      .limit(pageSize + 1);

    assert.deepEqual(JSON.parse(firstPage._fieldFilters), {
      accountId: 'synthetic-account',
      _id: { $ne: defaultAddressId },
    });
    assert.deepEqual(firstPage._apiOptions, {
      order: { createdAt: -1, _id: -1 },
      limit: 21,
    });

    const continuationCondition = command.or([
      {
        accountId,
        _id: command.neq(defaultAddressId),
        createdAt: command.lt(cursorCreatedAt),
      },
      {
        accountId,
        _id: command.neq(defaultAddressId).and(command.lt(cursorAddressId)),
        createdAt: cursorCreatedAt,
      },
    ]);
    const continuation = db.collection('f09_address_entries')
      .where(continuationCondition)
      .orderBy('createdAt', 'desc')
      .orderBy('_id', 'desc')
      .limit(pageSize + 1);

    assert.deepEqual(JSON.parse(continuation._fieldFilters), {
      $or: [
        {
          accountId: 'synthetic-account',
          _id: { $ne: defaultAddressId },
          createdAt: { $lt: { $numberLong: String(cursorCreatedAt) } },
        },
        {
          accountId: 'synthetic-account',
          createdAt: { $numberLong: String(cursorCreatedAt) },
          $and: [
            { _id: { $ne: defaultAddressId } },
            { _id: { $lt: cursorAddressId } },
          ],
        },
      ],
    });
    assert.deepEqual(continuation._apiOptions, {
      order: { createdAt: -1, _id: -1 },
      limit: 21,
    });
  } finally {
    Db.reqClass = previousRequestClass;
  }
});
