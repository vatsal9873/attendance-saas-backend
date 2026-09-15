const express = require('express');
const crypto = require('crypto');
const { query } = require('../config/database');
const { protectedDeviceAuth, hashApiKey } = require('../middleware/device_auth');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkDeviceQuota } = require('../middleware/quota_guard');
const { ingestPunch } = require('../services/device_service');
const { getISTDateStr } = require('../utils/istTime');
const realtime = require('../services/realtime_service');
const { audit } = require('../services/audit_service');

const router = express.Router();

// ============================================================================
// 1. HARDWARE INGESTION ENDPOINTS (Protected by Device Secret API Key)
// ============================================================================

// Biometric Punch Ingestion (Single or Batch)
router.post('/punch', ...protectedDeviceAuth, async (req, res) => {
  const { tenantId, device } = req;
  const body = req.body || {};
  const { biometricPin, punchTime, punchType, verifyMode, rawPayload, punches, externalEventId } = body;

  try {
    // Check if batch punches sent (offline hardware sync)
    if (Array.isArray(punches)) {
      if (punches.length === 0) return res.status(400).json({ error: 'punches must contain at least one event.' });
      if (punches.length > 500) return res.status(413).json({ error: 'A device may sync at most 500 punches per request.' });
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
            rawPayload: p,
            externalEventId: p.externalEventId || p.eventId || p.id || p.uid || null
          });
          results.push({ status: result.duplicate ? 'duplicate' : 'success', punchId: result.punch.id });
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
      rawPayload,
      externalEventId
    });

    res.status(result.duplicate ? 200 : 201).json({
      message: result.duplicate ? 'Duplicate punch ignored; original event returned.' : 'Punch recorded and attendance updated successfully.',
      device: device.name,
      ...result
    });
  } catch (err) {
    console.error('[Device Punch Error]', err);
    res.status(400).json({ error: err.message });
  }
});

// Device Heartbeat (Machine ping)
router.post('/heartbeat', ...protectedDeviceAuth, async (req, res) => {
  await query(`UPDATE devices SET status = 'online', last_heartbeat = NOW(), updated_at = NOW() WHERE id = $1 AND tenant_id = $2`, [req.device.id, req.tenantId]);
  realtime.emitDeviceStatus(req.tenantId, {
    deviceId: req.device.id,
    serial: req.device.serial,
    status: 'online',
    lastHeartbeat: new Date().toISOString()
  });

  res.json({
    status: 'ok',
    message: 'Heartbeat acknowledged',
    deviceTime: req.body?.deviceTime || null,
    serverTime: new Date().toISOString(),
    acceptedPunchWindow: 'past timestamps are accepted for offline sync; future timestamps over 5 minutes are rejected'
  });
});

// ============================================================================
// 2. WEB / ADMIN MANAGEMENT OF DEVICES (Protected by User Token & Tenant Context)
// ============================================================================

// List all devices in tenant — field-aliased to match the frontend's naming, plus
// today's check-in count per device (computed in JS to avoid correlated-subquery issues).
router.get('/', verifyToken, tenantContext, async (req, res) => {
  try {
    const devicesRes = await query(
      `SELECT d.id, d.name, d.serial_number AS serial, d.device_type AS type, d.location,
              CASE WHEN d.last_heartbeat IS NULL OR d.last_heartbeat < NOW() - INTERVAL '5 minutes' THEN 'offline' ELSE 'online' END AS status,
              d.last_heartbeat AS last_synced_at
       FROM devices d WHERE d.tenant_id = $1 ORDER BY d.created_at DESC`,
      [req.tenantId]
    );
    const todayAttendanceRes = await query(
      `SELECT da.employee_id FROM daily_attendance da
       WHERE da.tenant_id = $1 AND da.work_date = $2 AND da.first_in IS NOT NULL`,
      [req.tenantId, getISTDateStr()]
    );
    const employeesRes = await query('SELECT id, assigned_device_id FROM employees WHERE tenant_id = $1', [req.tenantId]);
    const checkedInEmployeeIds = new Set(todayAttendanceRes.rows.map(r => r.employee_id));
    const countsByDevice = {};
    employeesRes.rows.forEach(e => {
      if (e.assigned_device_id && checkedInEmployeeIds.has(e.id)) {
        countsByDevice[e.assigned_device_id] = (countsByDevice[e.assigned_device_id] || 0) + 1;
      }
    });
    const devices = devicesRes.rows.map(d => ({ ...d, todays_check_ins: countsByDevice[d.id] || 0 }));
    res.json({ devices });
  } catch (err) {
    console.error('[Get Devices Error]', err);
    res.status(500).json({ error: 'Failed to list devices.' });
  }
});

// Register a new physical device — serial auto-generated if the caller doesn't supply
// one (the existing Add Device form only asks for name/location/type).
router.post('/', verifyToken, tenantContext, requireRoles('owner', 'admin', 'manager'), checkDeviceQuota, async (req, res) => {
  const { name, location, type, serial, serialNumber, deviceType } = req.body || {};
  const finalType = deviceType || type || 'Fingerprint';
  if (!name || !location) return res.status(400).json({ error: 'name and location are required' });

  try {
    const finalSerial = (serialNumber || serial || `SN-${Math.floor(Math.random() * 9000 + 1000)}`).trim();
    const rawApiKey = `dev_key_${crypto.randomBytes(18).toString('hex')}`;
    const keyHash = hashApiKey(rawApiKey);

    const deviceRes = await query(
      `INSERT INTO devices (tenant_id, name, serial_number, device_type, api_key_hash, location, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'online')
       RETURNING id, name, serial_number AS serial, device_type AS type, location, status, created_at`,
      [req.tenantId, name, finalSerial, finalType, keyHash, location]
    );
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'device.created', entityType: 'device', entityId: deviceRes.rows[0].id, metadata: { serial: finalSerial } });
    res.status(201).json({ device: deviceRes.rows[0], apiKey: rawApiKey });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A device with this serial number already exists' });
    console.error('[Create Device Error]', err);
    res.status(500).json({ error: 'Failed to register device.' });
  }
});

router.put('/:id', verifyToken, tenantContext, requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { status } = req.body || {};
  if (status !== undefined && !['online', 'offline'].includes(status)) {
    return res.status(400).json({ error: "status must be 'online' or 'offline'" });
  }
  try {
    const result = await query(
      `UPDATE devices SET status = COALESCE($1, status) WHERE id = $2 AND tenant_id = $3
       RETURNING id, name, serial_number AS serial, device_type AS type, location, status`,
      [status, req.params.id, req.tenantId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found.' });
    res.json({ device: result.rows[0] });
  } catch (err) {
    console.error('[Update Device Error]', err);
    res.status(500).json({ error: 'Failed to update device.' });
  }
});

// Rotate a device API key. The previous key becomes invalid immediately.
router.post('/:id/rotate-key', verifyToken, tenantContext, requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const deviceRes = await query('SELECT id, serial_number FROM devices WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (deviceRes.rows.length === 0) return res.status(404).json({ error: 'Device not found.' });
    const rawApiKey = `dev_key_${crypto.randomBytes(18).toString('hex')}`;
    await query('UPDATE devices SET api_key_hash = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3', [hashApiKey(rawApiKey), req.params.id, req.tenantId]);
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'device.key_rotated', entityType: 'device', entityId: req.params.id, metadata: { serial: deviceRes.rows[0].serial_number } });
    res.json({ message: 'Device API key rotated. The previous key is no longer valid.', apiKey: rawApiKey });
  } catch (err) {
    console.error('[Rotate Device Key Error]', err);
    res.status(500).json({ error: 'Failed to rotate device key.' });
  }
});

// Simulate Punch (dashboard demo button) — authenticated as a normal admin user, unlike
// the real hardware /punch endpoint above which requires a device API key. Internally
// reuses the exact same ingestPunch logic a real device push would trigger.
router.post('/:id/punch', verifyToken, tenantContext, requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const deviceRes = await query('SELECT * FROM devices WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (deviceRes.rows.length === 0) return res.status(404).json({ error: 'Device not found.' });

    const empRes = await query('SELECT * FROM employees WHERE id = $1 AND tenant_id = $2', [req.body.employeeId, req.tenantId]);
    if (empRes.rows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
    const employee = empRes.rows[0];

    const result = await ingestPunch({
      tenantId: req.tenantId,
      deviceId: deviceRes.rows[0].id,
      biometricPin: employee.biometric_pin,
      punchTime: new Date().toISOString(),
      punchType: 'auto',
      verifyMode: 'manual',
      rawPayload: { simulated: true, by: req.user.id },
    });
    await query('UPDATE devices SET last_heartbeat = NOW() WHERE id = $1', [deviceRes.rows[0].id]);
    res.json({ attendance: result.dailyAttendance || result.attendance || result });
  } catch (err) {
    console.error('[Simulate Punch Error]', err);
    res.status(400).json({ error: err.message || 'Failed to record punch.' });
  }
});

router.delete('/:id', verifyToken, tenantContext, requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const delRes = await query('DELETE FROM devices WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.tenantId]);
    if (delRes.rows.length === 0) return res.status(404).json({ error: 'Device not found.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'device.deleted', entityType: 'device', entityId: delRes.rows[0].id });
    res.status(204).end();
  } catch (err) {
    console.error('[Delete Device Error]', err);
    res.status(500).json({ error: 'Failed to delete device.' });
  }
});

module.exports = router;
