const { query } = require('../config/database');
const { evaluateDayAttendance } = require('./attendance_service');
const realtime = require('./realtime_service');
const { getISTDateStr } = require('../utils/istTime');

async function ingestPunch({ tenantId, deviceId, biometricPin, punchTime, punchType = 'auto', verifyMode = 'fingerprint', rawPayload = null }) {
  if (!tenantId || !biometricPin) {
    throw new Error('tenantId and biometricPin are required to ingest a biometric punch.');
  }

  const timestamp = punchTime ? new Date(punchTime) : new Date();
  // Which calendar day this punch counts toward, in IST — not the server's UTC date,
  // which would misattribute any punch between 00:00-05:29 IST to the previous day.
  const dateStr = getISTDateStr(timestamp);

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

  // 2. Insert into punch_logs
  const punchRes = await query(
    `INSERT INTO punch_logs (tenant_id, device_id, employee_id, punch_time, punch_type, verify_mode, raw_payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [tenantId, deviceId || null, employee.id, timestamp.toISOString(), punchType, verifyMode, rawPayload ? JSON.stringify(rawPayload) : null]
  );
  const newPunch = punchRes.rows[0];

  // 3. Fetch all punches for this employee today to evaluate day attendance
  const dayPunchesRes = await query(
    `SELECT * FROM punch_logs 
     WHERE tenant_id = $1 AND employee_id = $2 
       AND punch_time >= $3::timestamptz AND punch_time <= ($3::timestamptz + INTERVAL '1 day')
     ORDER BY punch_time ASC`,
    [tenantId, employee.id, dateStr + 'T00:00:00Z']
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
