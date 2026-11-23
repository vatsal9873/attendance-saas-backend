const crypto = require('crypto');
const { query } = require('../config/database');
const { rateLimit } = require('./security');

function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

function apiKeyMatches(storedHash, suppliedHash) {
  const stored = Buffer.from(String(storedHash || ''), 'hex');
  const supplied = Buffer.from(String(suppliedHash || ''), 'hex');
  return stored.length > 0 && stored.length === supplied.length && crypto.timingSafeEqual(stored, supplied);
}

async function deviceAuth(req, res, next) {
  const serial = String(req.headers['x-device-serial'] || '').trim();
  const rawKey = req.headers['x-device-key'];

  if (!serial || !rawKey) {
    return res.status(401).json({
      error: 'Biometric device authentication required. Provide "X-Device-Serial" and "X-Device-Key" headers.'
    });
  }
  if (serial.length > 100 || String(rawKey).length > 200) {
    return res.status(401).json({ error: 'Invalid device credentials.' });
  }

  const expectedHash = hashApiKey(String(rawKey));

  try {
    // Hardware serials are unique per tenant, not globally. A serial can
    // legitimately exist in more than one customer organization, so resolve
    // the device by verifying the supplied key against every serial candidate.
    const deviceRes = await query(
      `SELECT d.id, d.name, d.serial_number, d.api_key_hash, d.tenant_id, d.status,
              t.status AS tenant_status, t.name AS tenant_name
       FROM devices d
       JOIN tenants t ON d.tenant_id = t.id
       WHERE d.serial_number = $1`,
      [serial]
    );

    const device = deviceRes.rows.find(candidate => apiKeyMatches(candidate.api_key_hash, expectedHash));
    if (!device) {
      return res.status(401).json({ error: 'Device not registered or invalid device credentials.' });
    }

    if (device.tenant_status === 'suspended') {
      return res.status(403).json({ error: 'Device organization is suspended.' });
    }

    const clientIp = req.ip || req.socket?.remoteAddress || null;
    await query(
      `UPDATE devices
       SET status = 'online', last_heartbeat = NOW(), ip_address = $1, updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [String(clientIp || '').slice(0, 45) || null, device.id, device.tenant_id]
    );

    req.device = {
      id: device.id,
      serial: device.serial_number,
      name: device.name,
      tenantId: device.tenant_id
    };
    req.tenantId = device.tenant_id;

    next();
  } catch (err) {
    console.error('[DeviceAuth Error]', err);
    res.status(500).json({ error: 'Device authentication check failed.' });
  }
}

const protectedDeviceAuth = [rateLimit({ windowMs: 60 * 1000, max: 120, keyPrefix: 'device', keyFn: req => req.headers['x-device-serial'] || req.socket.remoteAddress || 'unknown' }), deviceAuth];
module.exports = { deviceAuth, protectedDeviceAuth, hashApiKey };
