/**
 * Attendance & Shift Calculation Engine
 * Pure business logic mapping raw punches to evaluated daily attendance.
 */
const { getISTDayKey, getISTMinutesOfDay } = require('../utils/istTime');

function timeStringToMinutes(timeStr) {
  if (!timeStr) return 0;
  const match = /^(\d{2}):(\d{2})$/.exec(String(timeStr));
  if (!match) return 0;
  const h = Number(match[1]); const m = Number(match[2]);
  if (h > 23 || m > 59) return 0;
  return h * 60 + m;
}

function getDayKey(dateObj) { return getISTDayKey(dateObj); }

function getDayKeyFromDateStr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
}

function minutesBetweenSchedule(start, end) {
  const startMin = timeStringToMinutes(start || '09:00');
  const endMin = timeStringToMinutes(end || '18:00');
  return endMin >= startMin ? endMin - startMin : (24 * 60 - startMin) + endMin;
}

function calculatePunchWindow(sorted) {
  if (!sorted.length) return { firstIn: null, lastOut: null, effectiveMinutes: 0 };

  const hasExplicitInOut = sorted.some(p => ['in', 'out'].includes(String(p.punch_type || '').toLowerCase()));
  if (!hasExplicitInOut) {
    const firstIn = sorted[0];
    const lastOut = sorted.length > 1 ? sorted[sorted.length - 1] : null;
    return {
      firstIn: firstIn.punch_time,
      lastOut: lastOut ? lastOut.punch_time : null,
      effectiveMinutes: lastOut ? Math.max(0, Math.round((new Date(lastOut.punch_time) - new Date(firstIn.punch_time)) / 60000)) : 0,
    };
  }

  let firstIn = null;
  let lastOut = null;
  let openIn = null;
  let effectiveMinutes = 0;

  for (const punch of sorted) {
    const type = String(punch.punch_type || 'auto').toLowerCase();
    const time = new Date(punch.punch_time);
    if (Number.isNaN(time.getTime())) continue;

    if (type === 'in') {
      if (!firstIn) firstIn = punch;
      if (!openIn) openIn = punch;
      continue;
    }

    if (type === 'out') {
      if (openIn) {
        const minutes = Math.round((time - new Date(openIn.punch_time)) / 60000);
        if (minutes >= 0) effectiveMinutes += minutes;
        lastOut = punch;
        openIn = null;
      }
      continue;
    }

    // A mixed stream can still contain vendor "auto" punches. Treat a pair of
    // auto punches as an interval only when explicit in/out events are present.
    if (!firstIn) firstIn = punch;
    if (openIn) {
      const minutes = Math.round((time - new Date(openIn.punch_time)) / 60000);
      if (minutes >= 0) effectiveMinutes += minutes;
      lastOut = punch;
      openIn = null;
    } else {
      openIn = punch;
    }
  }

  if (!firstIn && sorted[0]) firstIn = sorted[0];
  if (!lastOut && sorted.length > 1) {
    const candidate = sorted[sorted.length - 1];
    if (firstIn && new Date(candidate.punch_time) > new Date(firstIn.punch_time)) lastOut = candidate;
  }

  // If explicit in/out events were malformed and produced no interval, fall back
  // to the first-to-last window instead of incorrectly showing zero attendance.
  if (effectiveMinutes === 0 && firstIn && lastOut) {
    effectiveMinutes = Math.max(0, Math.round((new Date(lastOut.punch_time) - new Date(firstIn.punch_time)) / 60000));
  }

  return {
    firstIn: firstIn ? firstIn.punch_time : null,
    lastOut: lastOut ? lastOut.punch_time : null,
    effectiveMinutes,
  };
}

function evaluateDayAttendance(shift, punches, dateStr) {
  const schedule = shift?.schedule || {};
  const dayKey = getDayKeyFromDateStr(dateStr);
  const dayRule = schedule[dayKey] || { working: false };
  const graceMinutes = Number.isFinite(Number(shift?.grace_period_minutes)) ? Number(shift.grace_period_minutes) : 10;
  const expectedMinutes = dayRule.working
    ? (dayRule.start && dayRule.end ? minutesBetweenSchedule(dayRule.start, dayRule.end) : 480)
    : 0;

  if (!punches || punches.length === 0) {
    return {
      status: dayRule.working ? 'Absent' : 'Off',
      firstIn: null,
      lastOut: null,
      effectiveMinutes: 0,
      expectedMinutes,
      overtimeMinutes: 0,
      lateMinutes: 0,
      isHalfDay: Boolean(dayRule.working && dayRule.isHalfDay),
    };
  }

  const sorted = [...punches].sort((a, b) => new Date(a.punch_time) - new Date(b.punch_time));
  const window = calculatePunchWindow(sorted);
  const firstInDate = window.firstIn ? new Date(window.firstIn) : null;
  const punchInMinutes = firstInDate ? getISTMinutesOfDay(firstInDate) : 0;

  if (!dayRule.working) {
    return {
      status: 'Present',
      firstIn: window.firstIn,
      lastOut: window.lastOut,
      effectiveMinutes: window.effectiveMinutes,
      expectedMinutes: 0,
      overtimeMinutes: window.effectiveMinutes,
      lateMinutes: 0,
      isHalfDay: false,
    };
  }

  const expectedStart = timeStringToMinutes(dayRule.start || '09:00');
  let lateMinutes = 0;
  let status = 'Present';
  if (firstInDate && punchInMinutes > expectedStart + graceMinutes) {
    lateMinutes = punchInMinutes - expectedStart;
    status = 'Late';
  }
  if (dayRule.isHalfDay) status = 'Half Day';

  return {
    status,
    firstIn: window.firstIn,
    lastOut: window.lastOut,
    effectiveMinutes: window.effectiveMinutes,
    expectedMinutes,
    overtimeMinutes: Math.max(0, window.effectiveMinutes - expectedMinutes),
    lateMinutes,
    isHalfDay: Boolean(dayRule.isHalfDay),
  };
}

async function ensureDailyAttendanceForDate(tenantId, dateStr) {
  if (!tenantId || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) {
    throw new Error('tenantId and a valid YYYY-MM-DD date are required.');
  }

  const employeesRes = await require('../config/database').query(
    `SELECT e.id,e.shift_id,s.schedule,s.grace_period_minutes
     FROM employees e
     LEFT JOIN shifts s ON s.id=e.shift_id
     WHERE e.tenant_id=$1 AND e.status='Active'`,
    [tenantId]
  );
  if (!employeesRes.rows.length) return { created: 0 };

  const existingRes = await require('../config/database').query(
    'SELECT employee_id,status,correction_requested,correction_reviewed_at FROM daily_attendance WHERE tenant_id=$1 AND work_date=$2::date',
    [tenantId, dateStr]
  );
  const existingByEmployee = new Map(existingRes.rows.map(row => [String(row.employee_id), row]));

  const leaveRes = await require('../config/database').query(
    `SELECT employee_id FROM leave_requests
     WHERE tenant_id=$1 AND status='Approved' AND start_date <= $2::date AND end_date >= $2::date`,
    [tenantId, dateStr]
  );
  const onLeave = new Set(leaveRes.rows.map(row => String(row.employee_id)));

  const nextDateAnchor = new Date(`${dateStr}T12:00:00Z`);
  nextDateAnchor.setUTCDate(nextDateAnchor.getUTCDate() + 1);
  const nextDateStr = nextDateAnchor.toISOString().slice(0, 10);

  let created = 0;
  let reconciled = 0;
  for (const employee of employeesRes.rows) {
    const employeeKey = String(employee.id);
    const schedule = typeof employee.schedule === 'string' ? JSON.parse(employee.schedule) : (employee.schedule || {});
    const shift = { schedule, grace_period_minutes: employee.grace_period_minutes || 10 };
    const existing = existingByEmployee.get(employeeKey);

    // Always reconcile today's raw punches into the daily row. This matters when
    // the row was materialized as Present/Absent before a punch arrived, or when
    // the punch was recorded by a path that did not immediately rebuild the row.
    // Never overwrite a reviewed/requested correction.
    const punchRes = await require('../config/database').query(
      `SELECT punch_time,punch_type FROM punch_logs
       WHERE tenant_id=$1 AND employee_id=$2
         AND punch_time >= $3::timestamptz AND punch_time < $4::timestamptz
       ORDER BY punch_time ASC`,
      [tenantId, employee.id, `${dateStr}T00:00:00+05:30`, `${nextDateStr}T00:00:00+05:30`]
    );
    const evaluated = evaluateDayAttendance(shift, punchRes.rows, dateStr);
    const status = onLeave.has(employeeKey) ? 'On Leave' : evaluated.status;

    if (!existing) {
      await require('../config/database').query(
        `INSERT INTO daily_attendance(
          tenant_id,employee_id,work_date,shift_id,status,first_in,last_out,effective_minutes,expected_minutes,overtime_minutes,late_minutes,is_half_day,updated_at
         ) VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
         ON CONFLICT(tenant_id,employee_id,work_date) DO NOTHING`,
        [tenantId, employee.id, dateStr, employee.shift_id, status, evaluated.firstIn, evaluated.lastOut,
          evaluated.effectiveMinutes, evaluated.expectedMinutes, evaluated.overtimeMinutes, evaluated.lateMinutes, evaluated.isHalfDay]
      );
      created += 1;
      continue;
    }

    if (!existing.correction_requested && !existing.correction_reviewed_at) {
      await require('../config/database').query(
        `UPDATE daily_attendance SET
          shift_id=$1,status=$2,first_in=$3,last_out=$4,effective_minutes=$5,
          expected_minutes=$6,overtime_minutes=$7,late_minutes=$8,is_half_day=$9,updated_at=NOW()
         WHERE tenant_id=$10 AND employee_id=$11 AND work_date=$12::date`,
        [employee.shift_id, status, evaluated.firstIn, evaluated.lastOut, evaluated.effectiveMinutes,
          evaluated.expectedMinutes, evaluated.overtimeMinutes, evaluated.lateMinutes, evaluated.isHalfDay,
          tenantId, employee.id, dateStr]
      );
      reconciled += 1;
    }
  }

  return { created, reconciled };
}


module.exports = { timeStringToMinutes, getDayKey, evaluateDayAttendance, calculatePunchWindow, ensureDailyAttendanceForDate };
