const { query } = require('../config/database');
const { evaluateDayAttendance, summarizeBreaks } = require('./attendance_service');
const { getRulesForDate } = require('./rules_service');

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseSchedule(schedule) {
  if (!schedule) return {};
  if (typeof schedule === 'string') {
    try { return JSON.parse(schedule); } catch { return {}; }
  }
  return schedule;
}

function dayKey(dateStr) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return DAY_KEYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
}

function nextDate(dateStr) {
  const d = new Date(String(dateStr) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function validDate(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : null;
}

function derivePrimaryStatus(row, evaluatedStatus) {
  const hasPunchIn = Boolean(row.first_in);
  const hasPunchOut = Boolean(row.last_out);
  const approvedLeave = Boolean(row.approved_leave);

  if (approvedLeave && !hasPunchIn) return 'On Leave';
  if (hasPunchIn && !hasPunchOut) return 'Incomplete / Missing Punch';
  if (row.is_half_day || row.status === 'Half Day' || evaluatedStatus === 'Half Day') return 'Half Day';

  const raw = String(row.status || evaluatedStatus || '');
  if (!hasPunchIn) {
    if (raw === 'Holiday' || row.has_holiday) return raw === 'Unpaid Holiday' ? 'Unpaid Holiday' : 'Holiday';
    if (raw === 'Off' || row.is_weekly_off) return 'Off';
    if (raw === 'On Leave') return 'On Leave';
    return 'Absent';
  }

  if (hasPunchOut) return 'Present';
  return 'Incomplete / Missing Punch';
}

function deriveDisplayStatus(row, primaryStatus) {
  if (primaryStatus === 'Present') {
    const late = Number(row.late_minutes || 0) > 0;
    const early = Number(row.early_leave_minutes || 0) > 0;
    if (late && early) return 'Late + Early Leave';
    if (late) return 'Late';
    if (early) return 'Early Leave';
    return 'Present';
  }
  return primaryStatus;
}

function buildAttendanceRecord(row, fallbackEvaluation, activeBreakEmployeeIds) {
  const evaluation = fallbackEvaluation || {};
  const merged = {
    ...row,
    first_in: row.first_in ?? evaluation.firstIn ?? null,
    last_out: row.last_out ?? evaluation.lastOut ?? null,
    late_minutes: row.late_minutes ?? evaluation.lateMinutes ?? 0,
    early_leave_minutes: row.early_leave_minutes ?? evaluation.earlyLeaveMinutes ?? 0,
    is_half_day: row.is_half_day ?? evaluation.isHalfDay ?? false,
    is_weekly_off: row.is_weekly_off ?? evaluation.isWeeklyOff ?? false,
    is_holiday: row.is_holiday ?? evaluation.isHoliday ?? false,
    overtime_minutes: row.overtime_minutes ?? evaluation.overtimeMinutes ?? 0,
    effective_minutes: row.effective_minutes ?? evaluation.effectiveMinutes ?? 0,
    expected_minutes: row.expected_minutes ?? evaluation.expectedMinutes ?? 0,
    approved_leave: Boolean(row.approved_leave),
    has_holiday: Boolean(row.has_holiday),
  };

  const primaryStatus = derivePrimaryStatus(merged, evaluation.status);
  const isLate = Number(merged.late_minutes || 0) > 0 || ['Late', 'Late + Early Leave'].includes(String(merged.status || ''));
  const isEarlyLeaving = Number(merged.early_leave_minutes || 0) > 0 || ['Early Leave', 'Late + Early Leave'].includes(String(merged.status || ''));
  const isOnBreak = activeBreakEmployeeIds.has(String(merged.employee_id));
  const displayStatus = deriveDisplayStatus({ ...merged, late_minutes: isLate ? Math.max(1, Number(merged.late_minutes || 0)) : 0, early_leave_minutes: isEarlyLeaving ? Math.max(1, Number(merged.early_leave_minutes || 0)) : 0 }, primaryStatus);

  return {
    employee_id: merged.employee_id,
    employee_name: merged.name,
    emp_code: merged.emp_code,
    department: merged.department,
    branch_id: merged.branch_id,
    shift_id: merged.shift_id,
    work_date: merged.work_date || null,
    primary_status: primaryStatus,
    status: displayStatus,
    is_present: primaryStatus === 'Present',
    is_absent: primaryStatus === 'Absent',
    is_late: isLate,
    is_half_day: primaryStatus === 'Half Day',
    is_early_leaving: isEarlyLeaving,
    is_on_break: isOnBreak,
    is_on_leave: primaryStatus === 'On Leave',
    is_missing_punch: primaryStatus === 'Incomplete / Missing Punch',
    is_off: primaryStatus === 'Off',
    is_holiday: ['Holiday', 'Unpaid Holiday'].includes(primaryStatus),
    punch_in: merged.first_in,
    punch_out: merged.last_out,
    overtime_minutes: Number(merged.overtime_minutes || 0),
    effective_minutes: Number(merged.effective_minutes || 0),
    expected_minutes: Number(merged.expected_minutes || 0),
    late_minutes: Number(merged.late_minutes || 0),
    early_leave_minutes: Number(merged.early_leave_minutes || 0),
    open_break: isOnBreak || Boolean(evaluation.openBreak) || Boolean(merged.open_break),
    holiday_name: merged.holiday_name || null,
    holiday_paid: merged.holiday_paid !== false,
    approved_leave: Boolean(merged.approved_leave),
    source: row.id ? 'daily_attendance' : 'attendance_engine'
  };
}

function summarizeAttendanceRows(rows) {
  const summary = {
    total: rows.length,
    present: 0,
    absent: 0,
    lateComers: 0,
    halfDay: 0,
    earlyLeaving: 0,
    onBreak: 0,
    onLeave: 0,
    missPunch: 0,
    off: 0,
    holiday: 0,
    overtimeMinutes: 0
  };

  for (const row of rows) {
    if (row.is_present) summary.present += 1;
    if (row.is_absent) summary.absent += 1;
    if (row.is_late) summary.lateComers += 1;
    if (row.is_half_day) summary.halfDay += 1;
    if (row.is_early_leaving) summary.earlyLeaving += 1;
    if (row.is_on_break) summary.onBreak += 1;
    if (row.is_on_leave) summary.onLeave += 1;
    if (row.is_missing_punch) summary.missPunch += 1;
    if (row.is_off) summary.off += 1;
    if (row.is_holiday) summary.holiday += 1;
    summary.overtimeMinutes += Number(row.overtime_minutes || 0);
  }
  return summary;
}

async function getDashboardAttendance(tenantId, dateStr, options = {}) {
  const date = validDate(dateStr);
  if (!tenantId || !date) throw new Error('tenantId and a valid YYYY-MM-DD date are required.');
  const branchId = options.branchId ? String(options.branchId) : null;
  const next = nextDate(date);

  const [employeesRes, punchRes, breakRes, rules] = await Promise.all([
    query(
      `SELECT e.id AS employee_id,e.name,e.emp_code,e.department,e.branch_id,e.shift_id,
              s.schedule,s.grace_period_minutes,
              da.id AS attendance_id,da.work_date,da.status,da.first_in,da.last_out,
              da.effective_minutes,da.expected_minutes,da.overtime_minutes,
              da.late_minutes,da.early_leave_minutes,da.is_half_day,
              da.is_weekly_off,da.is_holiday,da.holiday_name,da.holiday_paid,
              da.open_break,da.updated_at AS attendance_updated_at,
              EXISTS (
                SELECT 1 FROM leave_requests lr
                WHERE lr.tenant_id=e.tenant_id AND lr.employee_id=e.id
                  AND lr.status='Approved'
                  AND lr.start_date <= $2::date AND lr.end_date >= $2::date
              ) AS approved_leave,
              EXISTS (
                SELECT 1 FROM company_holidays h
                WHERE h.tenant_id=e.tenant_id AND h.holiday_date=$2::date
                  AND (h.branch_id IS NULL OR h.branch_id=e.branch_id)
              ) AS has_holiday,
              (
                SELECT h.name FROM company_holidays h
                WHERE h.tenant_id=e.tenant_id AND h.holiday_date=$2::date
                  AND (h.branch_id IS NULL OR h.branch_id=e.branch_id)
                ORDER BY h.branch_id NULLS LAST LIMIT 1
              ) AS configured_holiday_name,
              (
                SELECT h.paid FROM company_holidays h
                WHERE h.tenant_id=e.tenant_id AND h.holiday_date=$2::date
                  AND (h.branch_id IS NULL OR h.branch_id=e.branch_id)
                ORDER BY h.branch_id NULLS LAST LIMIT 1
              ) AS configured_holiday_paid
       FROM employees e
       LEFT JOIN shifts s ON s.id=e.shift_id
       LEFT JOIN daily_attendance da
         ON da.tenant_id=e.tenant_id AND da.employee_id=e.id AND da.work_date=$2::date
       WHERE e.tenant_id=$1 AND e.status='Active'
         AND ($3::uuid IS NULL OR e.branch_id=$3::uuid)
       ORDER BY e.name ASC`,
      [tenantId, date, branchId]
    ),
    query(
      `SELECT employee_id,punch_time,punch_type
       FROM punch_logs
       WHERE tenant_id=$1
         AND punch_time >= $2::timestamptz
         AND punch_time < $3::timestamptz
       ORDER BY employee_id,punch_time ASC`,
      [tenantId, date + 'T00:00:00+05:30', next + 'T00:00:00+05:30']
    ),
    query(
      `SELECT employee_id,started_at,ended_at
       FROM attendance_breaks
       WHERE tenant_id=$1 AND work_date=$2::date
       ORDER BY employee_id,started_at ASC`,
      [tenantId, date]
    ),
    getRulesForDate(tenantId, ['attendance', 'break'], date)
  ]);

  const attendanceSettings = rules.attendance?.settings || {};
  const breakSettings = rules.break?.settings || {};
  const punchesByEmployee = new Map();
  for (const punch of punchRes.rows) {
    const key = String(punch.employee_id);
    if (!punchesByEmployee.has(key)) punchesByEmployee.set(key, []);
    punchesByEmployee.get(key).push(punch);
  }

  const breaksByEmployee = new Map();
  const activeBreakEmployeeIds = new Set();
  for (const br of breakRes.rows) {
    const key = String(br.employee_id);
    if (!breaksByEmployee.has(key)) breaksByEmployee.set(key, []);
    breaksByEmployee.get(key).push(br);
    if (!br.ended_at) activeBreakEmployeeIds.add(key);
  }

  const rows = employeesRes.rows.map(row => {
    const schedule = parseSchedule(row.schedule);
    const rule = schedule[dayKey(date)] || {};
    const weeklyOff = !rule.working || (Array.isArray(rule.offWeeks) && rule.offWeeks.map(Number).includes(Math.floor((Number(date.slice(8, 10)) - 1) / 7) + 1));
    const holiday = row.has_holiday ? {
      name: row.configured_holiday_name,
      paid: row.configured_holiday_paid !== false
    } : null;

    let fallbackEvaluation = null;
    if (!row.attendance_id) {
      const punches = punchesByEmployee.get(String(row.employee_id)) || [];
      const breakRows = breaksByEmployee.get(String(row.employee_id)) || [];
      const breakSummary = summarizeBreaks(breakRows, breakSettings);
      fallbackEvaluation = evaluateDayAttendance(
        {
          schedule,
          grace_period_minutes: row.grace_period_minutes || 10,
          early_leave_grace_minutes: Number(attendanceSettings.earlyLeaveGraceMinutes || 10)
        },
        punches,
        date,
        { holiday, breakSummary, breakRows },
        attendanceSettings,
        breakSettings
      );
      row.status = fallbackEvaluation.status;
      row.work_date = date;
      row.is_weekly_off = fallbackEvaluation.isWeeklyOff ?? weeklyOff;
      row.is_holiday = fallbackEvaluation.isHoliday ?? Boolean(holiday);
      row.holiday_name = fallbackEvaluation.holidayName || holiday?.name || null;
      row.holiday_paid = fallbackEvaluation.holidayPaid !== false;
      row.first_in = fallbackEvaluation.firstIn;
      row.last_out = fallbackEvaluation.lastOut;
      row.effective_minutes = fallbackEvaluation.effectiveMinutes;
      row.expected_minutes = fallbackEvaluation.expectedMinutes;
      row.overtime_minutes = fallbackEvaluation.overtimeMinutes;
      row.late_minutes = fallbackEvaluation.lateMinutes;
      row.early_leave_minutes = fallbackEvaluation.earlyLeaveMinutes;
      row.is_half_day = fallbackEvaluation.isHalfDay;
      row.open_break = fallbackEvaluation.openBreak;
    } else {
      row.holiday_name = row.holiday_name || holiday?.name || null;
      if (row.holiday_paid === null || row.holiday_paid === undefined) row.holiday_paid = holiday?.paid !== false;
      if (!row.work_date) row.work_date = date;
    }

    return buildAttendanceRecord(row, fallbackEvaluation, activeBreakEmployeeIds);
  });

  return { date, rows, summary: summarizeAttendanceRows(rows) };
}

module.exports = {
  getDashboardAttendance,
  summarizeAttendanceRows,
  buildAttendanceRecord,
  validDate
};
