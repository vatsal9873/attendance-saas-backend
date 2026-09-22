const express = require('express');
const { query } = require('../config/database');
const { ingestPunch } = require('../services/device_service');
const { buildAdmsOptions, parseAttlogRows, mapVerifyMode, parseDeviceTimestamp, buildExternalEventId } = require('../services/adms_service');

const router = express.Router();

function sendText(res, status, body) {
  res.status(status).type('text/plain').send(body);
}

async function resolveDeviceBySerial(serial) {
  const normalized = String(serial || '').trim();
  if (!normalized) return { device: null, error: 'SN (serial number) is required.' };

  const result = await query(
    'SELECT id, tenant_id, serial_number, name FROM devices WHERE serial_number=$1 ORDER BY created_at ASC',
    [normalized]
  );

  if (!result.rows.length) return { device: null, error: 'Unregistered device serial: ' + normalized };
  if (result.rows.length > 1) {
    return {
      device: null,
      error: 'Device serial "' + normalized + '" is registered in multiple organizations; serials must be unique for ADMS integration.',
    };
  }
  return { device: result.rows[0] };
}

async function markDeviceOnline(device) {
  await query(
    `UPDATE devices
     SET status='online', last_heartbeat=NOW(), updated_at=NOW()
     WHERE id=$1 AND tenant_id=$2`,
    [device.id, device.tenant_id]
  );
}

router.get('/iclock/cdata', async (req, res) => {
  try {
    const { device, error } = await resolveDeviceBySerial(req.query.SN);
    if (!device) return sendText(res, 404, error);

    await markDeviceOnline(device);
    return sendText(res, 200, buildAdmsOptions(device.serial_number));
  } catch (err) {
    console.error('[ADMS Handshake Error]', err);
    return sendText(res, 500, 'ERROR');
  }
});

router.post('/iclock/cdata', async (req, res) => {
  const serial = String(req.query.SN || '').trim();
  const table = String(req.query.table || '').trim().toUpperCase();
  const stamp = String(req.query.Stamp || req.query.stamp || '').trim();
  try {
    const { device, error } = await resolveDeviceBySerial(serial);
    if (!device) return sendText(res, 404, error);

    await markDeviceOnline(device);

    const body = typeof req.body === 'string' ? req.body : '';
    if (!body && table !== 'INFO') return sendText(res, 400, 'ERROR: empty body');

    if (table === 'ATTLOG') {
      const rows = parseAttlogRows(body);
      let accepted = 0;
      const errors = [];

      for (const row of rows) {
        if (!row.biometricPin || !row.deviceTime) {
          errors.push('line ' + row.lineNumber + ': missing PIN or timestamp');
          continue;
        }

        try {
          const punchTime = parseDeviceTimestamp(row.deviceTime);
          if (Number.isNaN(punchTime.getTime())) throw new Error('invalid device timestamp');

          await ingestPunch({
            tenantId: device.tenant_id,
            deviceId: device.id,
            biometricPin: row.biometricPin,
            punchTime: punchTime.toISOString(),
            punchType: 'auto',
            verifyMode: mapVerifyMode(row.verifyCode),
            externalEventId: buildExternalEventId(device.serial_number, stamp, row),
            rawPayload: {
              vendor: 'eSSL',
              protocol: 'iClock-ADMS',
              serial: device.serial_number,
              table,
              stamp: stamp || null,
              lineNumber: row.lineNumber,
              raw: row.raw,
              status: row.status,
              verifyCode: row.verifyCode,
              workCode: row.workCode,
            },
          });
          accepted += 1;
        } catch (err) {
          errors.push('line ' + row.lineNumber + ': ' + err.message);
        }
      }

      if (errors.length) {
        console.warn('[ADMS ATTLOG] serial=' + serial + ' accepted=' + accepted + ' errors=' + errors.join(' | '));
      }
      return sendText(res, 200, 'OK: ' + accepted);
    }

    return sendText(res, 200, 'OK');
  } catch (err) {
    console.error('[ADMS cdata Error]', err);
    return sendText(res, 500, 'ERROR');
  }
});

router.get('/iclock/getrequest', async (req, res) => {
  try {
    const { device, error } = await resolveDeviceBySerial(req.query.SN);
    if (!device) return sendText(res, 404, error);
    await markDeviceOnline(device);
    return sendText(res, 200, 'OK');
  } catch (err) {
    console.error('[ADMS getrequest Error]', err);
    return sendText(res, 500, 'ERROR');
  }
});

router.post('/iclock/devicecmd', async (req, res) => {
  try {
    const { device, error } = await resolveDeviceBySerial(req.query.SN);
    if (!device) return sendText(res, 404, error);
    await markDeviceOnline(device);
    return sendText(res, 200, 'OK');
  } catch (err) {
    console.error('[ADMS devicecmd Error]', err);
    return sendText(res, 500, 'ERROR');
  }
});

module.exports = router;
