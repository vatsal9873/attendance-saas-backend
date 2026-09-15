const crypto = require('crypto');
const { query } = require('../config/database');
const { rateLimit } = require('./security');

function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

async function deviceAuth(req, res, next) {
  // Device sends identification headers
  const serial = req.headers['x-device-serial'];
  const rawKey = req.headers['x-device-key'];

  if (!serial || !rawKey) {
    return res.status(401).json({
      error: 'Biometric device authentication required. Provide "X-Device-Serial" and "X-Device-Key" headers.'
    });
  }

  const expectedHash = hashApiKey(rawKey);

  try {
    const deviceRes = await query(
      `SELECT d.id, d.name, d.serial_number, d.api_key_hash, d.tenant_id, d.status,
              t.status AS tenant_status, t.name AS tenant_name
       FROM devices d
       JOIN tenants t ON d.tenant_id = t.id
       WHERE d.serial_number = $1`,
      [serial]
    );

    if (deviceRes.rows.length === 0) {
      return res.status(401).json({ error: 'Device not registered with this SaaS platform.' });
    }

    const device = deviceRes.rows[0];

    // Verify key hash using a constant-time comparison.
    const stored = Buffer.from(String(device.api_key_hash || ''), 'hex');
    const supplied = Buffer.from(expectedHash, 'hex');
    if (stored.length !== supplied.length || !crypto.timingSafeEqual(stored, supplied)) {
      return res.status(401).json({ error: 'Invalid device secret key.' });
    }

    // Verify tenant is active
    if (device.tenant_status === 'suspended') {
      return res.status(403).json({ error: 'Device organization is suspended.' });
    }

    // Update heartbeat and status
    const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || null;
    await query(
      `UPDATE devices 
       SET status = 'online', last_heartbeat = NOW(), ip_address = $1, updated_at = NOW() 
       WHERE id = $2`,
      [clientIp, device.id]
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
