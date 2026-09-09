const express = require('express');
const crypto = require('crypto');
const { query } = require('../config/database');
const { deviceAuth, hashApiKey } = require('../middleware/device_auth');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkDeviceQuota } = require('../middleware/quota_guard');
const { ingestPunch } = require('../services/device_service');
const realtime = require('../services/realtime_service');

const router = express.Router();

// ============================================================================
// 1. HARDWARE INGESTION ENDPOINTS (Protected by Device Secret API Key)
// ============================================================================

// Biometric Punch Ingestion (Single or Batch)
router.post('/punch', deviceAuth, async (req, res) => {
  const { tenantId, device } = req;
  const { biometricPin, punchTime, punchType, verifyMode, rawPayload, punches } = req.body;

  try {
    // Check if batch punches sent (offline hardware sync)
    if (Array.isArray(punches)) {
      const results = [];
      for (const p of punches) {
        try {
          const result = await ingestPunch({
            tenantId,
            deviceId: device.id,
            biometricPin: p.biometricPin || p.pin || p.userId,
            punchTime: p.punchTime || p.time || p.timestamp,
            punchType: p.punchType || 'auto',
            verifyMode: p.verifyMode || verifyMode || 'fingerprint',
            rawPayload: p
          });
          results.push({ status: 'success', punchId: result.punch.id });
        } catch (itemErr) {
          results.push({ status: 'error', pin: p.biometricPin, message: itemErr.message });
        }
      }
      return res.json({
        message: `Processed ${results.length} punches from device ${device.serial}`,
        results
      });
    }

    // Single punch
    if (!biometricPin) {
      return res.status(400).json({ error: 'biometricPin is required.' });
    }

    const result = await ingestPunch({
      tenantId,
      deviceId: device.id,
      biometricPin,
      punchTime,
      punchType,
      verifyMode,
      rawPayload
    });

    res.status(201).json({
      message: 'Punch recorded and attendance updated successfully.',
      device: device.name,
      ...result
    });
  } catch (err) {
    console.error('[Device Punch Error]', err);
    res.status(400).json({ error: err.message });
  }
});

// Device Heartbeat (Machine ping)
router.post('/heartbeat', deviceAuth, async (req, res) => {
  realtime.emitDeviceStatus(req.tenantId, {
    deviceId: req.device.id,
    serial: req.device.serial,
    status: 'online',
    lastHeartbeat: new Date().toISOString()
  });

  res.json({
    status: 'ok',
    message: 'Heartbeat acknowledged',
    serverTime: new Date().toISOString()
  });
});

// ============================================================================
// 2. WEB / ADMIN MANAGEMENT OF DEVICES (Protected by User Token & Tenant Context)
// ============================================================================

// List all devices in tenant
router.get('/', verifyToken, tenantContext, async (req, res) => {
  try {
    const devicesRes = await query(
      `SELECT id, name, serial_number, device_type, location, status, ip_address, last_heartbeat, created_at
       FROM devices 
       WHERE tenant_id = $1 
       ORDER BY created_at DESC`,
      [req.tenantId]
    );
    res.json(devicesRes.rows);
  } catch (err) {
    console.error('[Get Devices Error]', err);
    res.status(500).json({ error: 'Failed to list devices.' });
  }
});

// Register a new physical device
router.post('/', verifyToken, tenantContext, checkDeviceQuota, async (req, res) => {
  const { name, serialNumber, deviceType = 'fingerprint', location } = req.body;

  if (!name || !serialNumber) {
    return res.status(400).json({ error: 'Device name and serial number are required.' });
  }

  try {
    // Generate secure device secret API key
    const rawApiKey = `dev_key_${crypto.randomBytes(18).toString('hex')}`;
    const keyHash = hashApiKey(rawApiKey);

    const deviceRes = await query(
      `INSERT INTO devices (tenant_id, name, serial_number, device_type, api_key_hash, location, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'offline')
       RETURNING id, name, serial_number, device_type, location, status, created_at`,
      [req.tenantId, name, serialNumber.trim(), deviceType, keyHash, location || '']
    );

    const newDevice = deviceRes.rows[0];

    // Return the generated rawApiKey ONCE so client can configure machine / sync agent
    res.status(201).json({
      message: 'Device registered successfully. Save the API key securely now — it will not be displayed again.',
      device: newDevice,
      apiKey: rawApiKey
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'A device with this serial number is already registered in your organization.' });
    }
    console.error('[Register Device Error]', err);
    res.status(500).json({ error: 'Failed to register device.' });
  }
});

// Delete device
router.delete('/:id', verifyToken, tenantContext, async (req, res) => {
  try {
    const delRes = await query('DELETE FROM devices WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.tenantId]);
    if (delRes.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found.' });
    }
    res.json({ message: 'Device deleted successfully.' });
  } catch (err) {
    console.error('[Delete Device Error]', err);
    res.status(500).json({ error: 'Failed to delete device.' });
  }
});

module.exports = router;
