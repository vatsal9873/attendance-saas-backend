require('dotenv').config();

if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
  throw new Error('This regression must use pg-mem and must never run against a configured PostgreSQL/Neon database.');
}

process.env.NODE_ENV = 'test';
process.env.ALLOW_DESTRUCTIVE_SEED = 'true';

const assert = require('assert');
const crypto = require('crypto');
const { migrate, query } = require('../server/config/database');
const { seed } = require('../server/db/seed_saas');
const { deviceAuth } = require('../server/middleware/device_auth');

async function run() {
  await migrate();
  const fixtures = await seed();
  const secondTenantKey = 'globex-device-key-2026';
  const secondDevice = await query(
    `INSERT INTO devices (tenant_id, name, serial_number, device_type, api_key_hash, location, status)
     VALUES ($1, 'Globex Main Gate', 'BIO-ACME-01', 'fingerprint', $2, 'Globex HQ', 'offline')
     RETURNING id`,
    [fixtures.globex.id, crypto.createHash('sha256').update(secondTenantKey).digest('hex')]
  );

  assert.strictEqual(secondDevice.rows.length, 1, 'same hardware serial can be registered by a second tenant');

  const req = {
    headers: { 'x-device-serial': 'BIO-ACME-01', 'x-device-key': secondTenantKey },
    socket: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1'
  };
  let statusCode = 200;
  let responseBody = null;
  let nextCalled = false;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { responseBody = body; return this; }
  };

  await deviceAuth(req, res, () => { nextCalled = true; });
  assert.strictEqual(nextCalled, true, 'valid API key authenticates the correct tenant when serials collide');
  assert.strictEqual(req.tenantId, fixtures.globex.id, 'authentication selects the tenant owning the matching key');
  assert.strictEqual(req.device.id, secondDevice.rows[0].id, 'authentication selects the exact matching device');
  assert.strictEqual(statusCode, 200);
  assert.strictEqual(responseBody, null);

  const invalidReq = {
    headers: { 'x-device-serial': 'BIO-ACME-01', 'x-device-key': 'wrong-key' },
    socket: { remoteAddress: '127.0.0.1' },
    ip: '127.0.0.1'
  };
  let invalidStatus = 200;
  let invalidNext = false;
  await deviceAuth(invalidReq, {
    status(code) { invalidStatus = code; return this; },
    json() { return this; }
  }, () => { invalidNext = true; });
  assert.strictEqual(invalidStatus, 401, 'invalid key is rejected even when multiple serial candidates exist');
  assert.strictEqual(invalidNext, false, 'invalid key never reaches the protected route');

  console.log('Tenant-local duplicate device serial authentication regression passed.');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
