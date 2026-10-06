const { query, getClient } = require('../config/database');
const { evaluateDayAttendance, summarizeBreaks } = require('./attendance_service');
const { getRulesForDate } = require('./rules_service');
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
    `SELECT e.id, e.name, e.emp_code, e.shift_id, e.branch_id, e.status,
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

  // Attendance rules are date-effective. A punch must be evaluated with the
  // rule version that applies to the punch's IST work date, not merely the
  // current company_rules row.
  const ruleMap = await getRulesForDate(tenantId, ['attendance','break'], dateStr);
  const attendanceSettings = ruleMap.attendance?.settings || {};
  const breakSettings = ruleMap.break?.settings || {};
  const holidayRes = await query('SELECT id,name,paid,overtime_enabled FROM company_holidays WHERE tenant_id=$1 AND holiday_date=$2::date AND (branch_id IS NULL OR branch_id=$3) ORDER BY branch_id NULLS LAST LIMIT 1',[tenantId,dateStr,employee.branch_id||null]);
  const holiday = holidayRes.rows[0] || null;

  if (deviceId) {
    const deviceRes = await query('SELECT id FROM devices WHERE id=$1 AND tenant_id=$2', [deviceId, tenantId]);
    if (!deviceRes.rows.length) throw new Error('The selected biometric device does not belong to this organization.');
  }

  const rawPayloadJson = rawPayload == null ? null : JSON.stringify(rawPayload);
  if (rawPayloadJson && Buffer.byteLength(rawPayloadJson, 'utf8') > 32 * 1024) {
    throw new Error('Device punch payload is too large. Raw vendor payloads are limited to 32 KB.');
  }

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
  if (isPreviousOvernightContinuation) dateStr = previousDateStr;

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
  let newPunch;
  let dailyRecord;

  try {
    const client = await getClient();
    try {
      await client.query('BEGIN');

      punchRes = await client.query(
        `INSERT INTO punch_logs (tenant_id, device_id, employee_id, punch_time, punch_type, verify_mode, raw_payload, external_event_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [tenantId, deviceId || null, employee.id, timestamp.toISOString(), normalizedPunchType, normalizedVerifyMode, rawPayloadJson, normalizedEventId || null]
      );
      newPunch = punchRes.rows[0];

      // Fetch the complete work-day punch set inside the same transaction so the
      // attendance row cannot be left behind if an insert/upsert fails.
      const dayAnchor = new Date(`${dateStr}T12:00:00Z`);
      const dayNamesForQuery = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
      const dayRuleForQuery = employeeSchedule?.[dayNamesForQuery[dayAnchor.getUTCDay()]];
      const overnightForQuery = dayRuleForQuery?.working && dayRuleForQuery.start && dayRuleForQuery.end
        && Number(dayRuleForQuery.end.slice(0, 2)) * 60 + Number(dayRuleForQuery.end.slice(3, 5))
        < Number(dayRuleForQuery.start.slice(0, 2)) * 60 + Number(dayRuleForQuery.start.slice(3, 5));
      const startInstant = `${dateStr}T00:00:00+05:30`;
      const endAnchor = new Date(dayAnchor);
      endAnchor.setUTCDate(endAnchor.getUTCDate() + 1);
      const endDateStr = endAnchor.toISOString().slice(0, 10);
      let endInstant = `${endDateStr}T00:00:00+05:30`;
      if (overnightForQuery) {
        const scheduledEnd = new Date(`${endDateStr}T${dayRuleForQuery.end}:00+05:30`);
        const bufferMinutes = Math.max(120, Number(employee.grace_period_minutes || 10) + 60);
        endInstant = new Date(scheduledEnd.getTime() + bufferMinutes * 60000).toISOString();
      }

      const dayPunchesRes = await client.query(
        `SELECT * FROM punch_logs
         WHERE tenant_id = $1 AND employee_id = $2
           AND punch_time >= $3::timestamptz AND punch_time < $4::timestamptz
         ORDER BY punch_time ASC`,
        [tenantId, employee.id, startInstant, endInstant]
      );

      const shift = {
        schedule: typeof employee.schedule === 'string' ? JSON.parse(employee.schedule) : employee.schedule,
        grace_period_minutes: employee.grace_period_minutes ?? 10
      };

      // Breaks are part of the same attendance evaluation model. The device
      // ingestion path must not silently use different break/grace settings.
      const breakRowsRes = await client.query(
        'SELECT started_at,ended_at FROM attendance_breaks WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date ORDER BY started_at ASC',
        [tenantId, employee.id, dateStr]
      );
      const breakSummary = summarizeBreaks(breakRowsRes.rows, breakSettings);
      const evalResult = evaluateDayAttendance(
        shift,
        dayPunchesRes.rows,
        dateStr,
        { holiday, breakSummary, breakRows: breakRowsRes.rows },
        attendanceSettings,
        breakSettings
      );

      const attendanceUpsert = await client.query(
        `INSERT INTO daily_attendance (
           tenant_id, employee_id, work_date, shift_id, status,
           first_in, last_out, effective_minutes, expected_minutes,
           overtime_minutes, late_minutes, early_leave_minutes, is_half_day, is_weekly_off, is_holiday, holiday_name, holiday_paid, week_of_month, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW())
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
           is_weekly_off = EXCLUDED.is_weekly_off,
           is_holiday = EXCLUDED.is_holiday,
           holiday_name = EXCLUDED.holiday_name,
           holiday_paid = EXCLUDED.holiday_paid,
           week_of_month = EXCLUDED.week_of_month,
           early_leave_minutes = EXCLUDED.early_leave_minutes,
           updated_at = NOW()
         RETURNING *`,
        [tenantId, employee.id, dateStr, employee.shift_id, evalResult.status, evalResult.firstIn, evalResult.lastOut,
          evalResult.effectiveMinutes, evalResult.expectedMinutes, evalResult.overtimeMinutes, evalResult.lateMinutes, evalResult.earlyLeaveMinutes, evalResult.isHalfDay, evalResult.isWeeklyOff, evalResult.isHoliday, evalResult.holidayName, evalResult.holidayPaid, evalResult.weekOfMonth]
      );
      dailyRecord = attendanceUpsert.rows[0];

      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch {}
      if (err.code === '23505' && normalizedEventId) {
        const existing = await query(
          `SELECT * FROM punch_logs WHERE tenant_id = $1 AND device_id = $2 AND external_event_id = $3 LIMIT 1`,
          [tenantId, deviceId || null, normalizedEventId]
        );
        if (existing.rows.length) return { punch: existing.rows[0], attendance: null, duplicate: true };
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    throw err;
  }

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
