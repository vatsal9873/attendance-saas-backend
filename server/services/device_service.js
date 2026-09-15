const { query } = require('../config/database');
const { evaluateDayAttendance } = require('./attendance_service');
const realtime = require('./realtime_service');
const { getISTDateStr, getISTMinutesOfDay } = require('../utils/istTime');

async function ingestPunch({ tenantId, deviceId, biometricPin, punchTime, punchType = 'auto', verifyMode = 'fingerprint', rawPayload = null, externalEventId = null }) {
  if (!tenantId || !biometricPin) {
    throw new Error('tenantId and biometricPin are required to ingest a biometric punch.');
  }

  const timestamp = punchTime ? new Date(punchTime) : new Date();
  if (Number.isNaN(timestamp.getTime())) throw new Error('Invalid punch timestamp.');
  if (timestamp.getTime() > Date.now() + 5 * 60 * 1000) throw new Error('Punch timestamp cannot be more than 5 minutes in the future.');
  const normalizedPunchType = ['in', 'out', 'auto'].includes(String(punchType).toLowerCase()) ? String(punchType).toLowerCase() : null;
  if (!normalizedPunchType) throw new Error('Invalid punchType. Use in, out, or auto.');
  const normalizedVerifyMode = String(verifyMode || 'fingerprint').trim().toLowerCase();
  if (!normalizedVerifyMode || normalizedVerifyMode.length > 50) throw new Error('Invalid verifyMode.');
  const normalizedEventId = externalEventId == null ? null : String(externalEventId).trim();
  if (normalizedEventId && normalizedEventId.length > 255) throw new Error('externalEventId is too long.');
  // Which calendar day this punch counts toward, in IST — not the server's UTC date,
  // which would misattribute any punch between 00:00-05:29 IST to the previous day.
  let dateStr = getISTDateStr(timestamp);

  // 1. Resolve employee by biometricPin or emp_code within this tenant
  const empRes = await query(
    `SELECT e.id, e.name, e.emp_code, e.shift_id, e.status,
            s.schedule, s.grace_period_minutes, s.name AS shift_name
     FROM employees e
     LEFT JOIN shifts s ON e.shift_id = s.id
     WHERE e.tenant_id = $1 AND (e.biometric_pin = $2 OR e.emp_code = $2)`,
    [tenantId, String(biometricPin)]
  );

  if (empRes.rows.length === 0) {
    throw new Error(`Employee with biometric PIN "${biometricPin}" not found in this organization.`);
  }

  const employee = empRes.rows[0];

  // If this is an overnight shift and the punch occurs after midnight before the
  // shift's end time, assign it to the previous IST work date.
  let employeeSchedule = null;
  try { employeeSchedule = typeof employee.schedule === 'string' ? JSON.parse(employee.schedule) : employee.schedule; } catch {}
  const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const currentDateAnchor = new Date(`${dateStr}T12:00:00Z`);
  const currentDayKey = dayNames[currentDateAnchor.getUTCDay()];
  const previousDateAnchor = new Date(currentDateAnchor);
  previousDateAnchor.setUTCDate(previousDateAnchor.getUTCDate() - 1);
  const previousDateStr = previousDateAnchor.toISOString().slice(0, 10);
  const previousDayKey = dayNames[previousDateAnchor.getUTCDay()];
  const currentRule = employeeSchedule?.[currentDayKey];
  const previousRule = employeeSchedule?.[previousDayKey];
  const punchMin = getISTMinutesOfDay(timestamp);
  const previousStartMin = previousRule?.start ? Number(previousRule.start.slice(0,2)) * 60 + Number(previousRule.start.slice(3,5)) : null;
  const previousEndMin = previousRule?.end ? Number(previousRule.end.slice(0,2)) * 60 + Number(previousRule.end.slice(3,5)) : null;
  const currentStartMin = currentRule?.start ? Number(currentRule.start.slice(0,2)) * 60 + Number(currentRule.start.slice(3,5)) : null;
  const currentEndMin = currentRule?.end ? Number(currentRule.end.slice(0,2)) * 60 + Number(currentRule.end.slice(3,5)) : null;
  const isCurrentOvernight = currentRule?.working && currentStartMin !== null && currentEndMin !== null && currentEndMin < currentStartMin;
  const isPreviousOvernightContinuation = previousRule?.working && previousStartMin !== null && previousEndMin !== null && previousEndMin < previousStartMin && punchMin < previousEndMin;
  if (isPreviousOvernightContinuation && !isCurrentOvernight) dateStr = previousDateStr;

  // 2. Insert into punch_logs. Hardware should send a stable externalEventId so
  // retries after an internet outage are idempotent. As a safety net, exact duplicate
  // events received within five seconds are also ignored.
  if (normalizedEventId) {
    const existing = await query(
      `SELECT * FROM punch_logs WHERE tenant_id = $1 AND device_id = $2 AND external_event_id = $3 LIMIT 1`,
      [tenantId, deviceId || null, normalizedEventId]
    );
    if (existing.rows.length) return { punch: existing.rows[0], attendance: null, duplicate: true };
  } else {
    const duplicate = await query(
      `SELECT * FROM punch_logs
       WHERE tenant_id = $1 AND device_id = $2 AND employee_id = $3
         AND punch_time BETWEEN $4::timestamptz - INTERVAL '5 seconds' AND $4::timestamptz + INTERVAL '5 seconds'
         AND punch_type = $5 AND verify_mode = $6
       ORDER BY punch_time ASC LIMIT 1`,
      [tenantId, deviceId || null, employee.id, timestamp.toISOString(), normalizedPunchType, normalizedVerifyMode]
    );
    if (duplicate.rows.length) return { punch: duplicate.rows[0], attendance: null, duplicate: true };
  }

  let punchRes;
  try {
    punchRes = await query(
      `INSERT INTO punch_logs (tenant_id, device_id, employee_id, punch_time, punch_type, verify_mode, raw_payload, external_event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [tenantId, deviceId || null, employee.id, timestamp.toISOString(), normalizedPunchType, normalizedVerifyMode, rawPayload ? JSON.stringify(rawPayload) : null, normalizedEventId || null]
    );
  } catch (err) {
    if (err.code === '23505' && normalizedEventId) {
      const existing = await query(`SELECT * FROM punch_logs WHERE tenant_id = $1 AND device_id = $2 AND external_event_id = $3 LIMIT 1`, [tenantId, deviceId || null, normalizedEventId]);
      if (existing.rows.length) return { punch: existing.rows[0], attendance: null, duplicate: true };
    }
    throw err;
  }
  const newPunch = punchRes.rows[0];

  // 3. Fetch all punches for this employee today to evaluate day attendance
  const dayAnchor = new Date(`${dateStr}T12:00:00Z`);
  const dayNamesForQuery = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const dayRuleForQuery = employeeSchedule?.[dayNamesForQuery[dayAnchor.getUTCDay()]];
  const overnightForQuery = dayRuleForQuery?.working && dayRuleForQuery.start && dayRuleForQuery.end
    && getISTMinutesOfDay(new Date(`1970-01-01T${dayRuleForQuery.end}:00+05:30`)) < getISTMinutesOfDay(new Date(`1970-01-01T${dayRuleForQuery.start}:00+05:30`));
  const startInstant = `${dateStr}T00:00:00+05:30`;
  const endAnchor = new Date(dayAnchor);
  endAnchor.setUTCDate(endAnchor.getUTCDate() + 1);
  const endDateStr = endAnchor.toISOString().slice(0, 10);
  // Overnight shifts need a wider window so the following morning's OUT punch is included.
  // Noon is intentionally used as a safe cutoff for overtime while excluding the next shift.
  const endInstant = overnightForQuery ? `${endDateStr}T12:00:00+05:30` : `${endDateStr}T00:00:00+05:30`;

  const dayPunchesRes = await query(
    `SELECT * FROM punch_logs
     WHERE tenant_id = $1 AND employee_id = $2
       AND punch_time >= $3::timestamptz AND punch_time < $4::timestamptz
     ORDER BY punch_time ASC`,
    [tenantId, employee.id, startInstant, endInstant]
  );

  const shift = {
    schedule: typeof employee.schedule === 'string' ? JSON.parse(employee.schedule) : employee.schedule,
    grace_period_minutes: employee.grace_period_minutes || 10
  };

  const evalResult = evaluateDayAttendance(shift, dayPunchesRes.rows, dateStr);

  // 4. Upsert into daily_attendance
  const attendanceUpsert = await query(
    `INSERT INTO daily_attendance (
       tenant_id, employee_id, work_date, shift_id, status, 
       first_in, last_out, effective_minutes, expected_minutes, 
       overtime_minutes, late_minutes, is_half_day, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
     ON CONFLICT (tenant_id, employee_id, work_date)
     DO UPDATE SET
       shift_id = EXCLUDED.shift_id,
       status = EXCLUDED.status,
       first_in = EXCLUDED.first_in,
       last_out = EXCLUDED.last_out,
       effective_minutes = EXCLUDED.effective_minutes,
       expected_minutes = EXCLUDED.expected_minutes,
       overtime_minutes = EXCLUDED.overtime_minutes,
       late_minutes = EXCLUDED.late_minutes,
       is_half_day = EXCLUDED.is_half_day,
       updated_at = NOW()
     RETURNING *`,
    [
      tenantId,
      employee.id,
      dateStr,
      employee.shift_id,
      evalResult.status,
      evalResult.firstIn,
      evalResult.lastOut,
      evalResult.effectiveMinutes,
      evalResult.expectedMinutes,
      evalResult.overtimeMinutes,
      evalResult.lateMinutes,
      evalResult.isHalfDay
    ]
  );
  const dailyRecord = attendanceUpsert.rows[0];

  // 5. Broadcast real-time notifications
  const enrichedPunch = {
    ...newPunch,
    employee_name: employee.name,
    emp_code: employee.emp_code
  };

  realtime.emitPunch(tenantId, enrichedPunch);
  realtime.emitAttendanceUpdate(tenantId, {
    ...dailyRecord,
    employee_name: employee.name,
    emp_code: employee.emp_code
  });

  return {
    punch: enrichedPunch,
    attendance: dailyRecord
  };
}

module.exports = {
  ingestPunch
};
