const { query } = require('../config/database');
const { getISTDateStr, formatISTTime } = require('../utils/istTime');
const { evaluateDayAttendance, summarizeBreaks } = require('./attendance_service');
const { getRulesForDate } = require('./rules_service');
const { computeAllRows } = require('../routes/payroll_routes');

const DAY_KEYS = ['sun','mon','tue','wed','thu','fri','sat'];

function parseSchedule(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return raw;
}

function dayKey(dateStr) {
  const [y,m,d] = String(dateStr).slice(0,10).split('-').map(Number);
  return DAY_KEYS[new Date(Date.UTC(y,m-1,d,12)).getUTCDay()];
}

function isWeeklyOff(rule, dateStr) {
  const week = Math.floor((Number(String(dateStr).slice(8,10))-1)/7)+1;
  return Array.isArray(rule?.offWeeks) && rule.offWeeks.map(Number).includes(week);
}

function normalizeDate(value) {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const d = new Date(date + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0,10) !== date ? null : date;
}

function nextDate(dateStr) {
  const d = new Date(String(dateStr) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0,10);
}

function buildRow(employee, attendance, punches, breaks, leave, holiday, rules, date) {
  const schedule = parseSchedule(employee.schedule);
  const rule = schedule[dayKey(date)] || { working:false };
  const attendanceSettings = rules.attendance?.settings || {};
  const breakSettings = rules.break?.settings || {};
  const breakSummary = summarizeBreaks(breaks, breakSettings);

  let evaluated = attendance;
  if (!evaluated) {
    evaluated = evaluateDayAttendance(
      {
        schedule,
        grace_period_minutes: Number(employee.grace_period_minutes || 10),
      },
      punches,
      date,
      { holiday, breakSummary, breakRows: breaks },
      attendanceSettings,
      breakSettings
    );
  }

  const firstIn = evaluated.first_in ?? evaluated.firstIn ?? null;
  const lastOut = evaluated.last_out ?? evaluated.lastOut ?? null;
  const hasIn = Boolean(firstIn);
  const hasOut = Boolean(lastOut);
  let primaryStatus = String(evaluated.status || 'Absent');

  if (leave && !hasIn) primaryStatus = 'On Leave';
  if (hasIn && !hasOut) primaryStatus = 'Incomplete / Missing Punch';

  // Late/Early Leave are secondary flags when the shift was completed.
  if (hasIn && hasOut && ['Late','Early Leave','Late + Early Leave'].includes(primaryStatus)) {
    primaryStatus = 'Present';
  }

  const isOnBreak = breaks.some(b => !b.ended_at);
  const lateMinutes = Math.max(0, Number(evaluated.late_minutes ?? evaluated.lateMinutes ?? 0));
  const earlyLeaveMinutes = Math.max(0, Number(evaluated.early_leave_minutes ?? evaluated.earlyLeaveMinutes ?? 0));
  const isHalfDay = Boolean(evaluated.is_half_day ?? evaluated.isHalfDay) || primaryStatus === 'Half Day';
  const isMissingPunch = primaryStatus === 'Incomplete / Missing Punch';
  const isPresent = primaryStatus === 'Present' && hasIn && hasOut;
  const isAbsent = primaryStatus === 'Absent';
  const isOnLeave = primaryStatus === 'On Leave';
  const isOff = ['Off','Holiday','Unpaid Holiday'].includes(primaryStatus);

  return {
    employeeId: employee.id,
    employeeName: employee.name,
    empCode: employee.emp_code,
    department: employee.department,
    branchId: employee.branch_id,
    date,
    primaryStatus,
    status: primaryStatus,
    punchIn: firstIn ? formatISTTime(firstIn) : null,
    punchOut: lastOut ? formatISTTime(lastOut) : null,
    effectiveMinutes: Number(evaluated.effective_minutes ?? evaluated.effectiveMinutes ?? 0),
    expectedMinutes: Number(evaluated.expected_minutes ?? evaluated.expectedMinutes ?? 0),
    overtimeMinutes: Math.max(0, Number(evaluated.overtime_minutes ?? evaluated.overtimeMinutes ?? 0)),
    lateMinutes,
    earlyLeaveMinutes,
    isPresent,
    isAbsent,
    isLate: lateMinutes > 0 || ['Late','Late + Early Leave'].includes(String(evaluated.status || '')),
    isHalfDay,
    isEarlyLeaving: earlyLeaveMinutes > 0 || ['Early Leave','Late + Early Leave'].includes(String(evaluated.status || '')),
    isOnBreak,
    isOnLeave,
    isMissingPunch,
    isOff,
    isWeeklyOff: Boolean(evaluated.is_weekly_off ?? evaluated.isWeeklyOff ?? (!rule.working || isWeeklyOff(rule,date))),
    isHoliday: Boolean(evaluated.is_holiday ?? evaluated.isHoliday ?? holiday),
    holidayName: evaluated.holiday_name ?? evaluated.holidayName ?? holiday?.name ?? null,
    leaveId: leave?.id || null,
    leaveType: leave?.leave_type || null,
    approvedLeave: Boolean(leave),
    baseSalary: Number(employee.base_salary || 0),
    salaryConfigured: Number(employee.base_salary || 0) > 0,
  };
}

function summarize(employees) {
  return {
    total: employees.length,
    present: employees.filter(e => e.isPresent).length,
    absent: employees.filter(e => e.isAbsent).length,
    lateComers: employees.filter(e => e.isLate).length,
    halfDay: employees.filter(e => e.isHalfDay).length,
    earlyLeaving: employees.filter(e => e.isEarlyLeaving).length,
    onBreak: employees.filter(e => e.isOnBreak).length,
    onLeave: employees.filter(e => e.isOnLeave).length,
    missPunch: employees.filter(e => e.isMissingPunch).length,
    off: employees.filter(e => e.isOff).length,
  };
}

async function getDashboardAttendanceCore(tenantId, dateInput, branchId = null) {
  const date = normalizeDate(dateInput) || getISTDateStr();

  if (branchId) {
    const branch = await query(
      'SELECT id,name FROM branches WHERE id=$1 AND tenant_id=$2 AND is_active=TRUE',
      [branchId, tenantId]
    );
    if (!branch.rows.length) throw new Error('Selected branch does not belong to this organization or is inactive.');
  }

  const rules = await getRulesForDate(tenantId, ['attendance','break'], date);
  const next = nextDate(date);
  const [employeesRes, attendanceRes, punchesRes, breaksRes, leavesRes, holidaysRes] = await Promise.all([
    query(`SELECT e.id,e.tenant_id,e.name,e.emp_code,e.department,e.branch_id,e.shift_id,e.base_salary,e.date_joined,
                  s.schedule,s.grace_period_minutes
           FROM employees e
           LEFT JOIN shifts s ON s.id=e.shift_id
           WHERE e.tenant_id=$1 AND e.status='Active' AND e.date_joined <= $3::date
             AND ($2::uuid IS NULL OR e.branch_id=$2::uuid)
           ORDER BY e.name ASC`, [tenantId, branchId || null, date]),
    query('SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date=$2::date', [tenantId, date]),
    query(`SELECT employee_id,punch_time,punch_type
           FROM punch_logs
           WHERE tenant_id=$1
             AND punch_time >= $2::timestamptz
             AND punch_time < $3::timestamptz
           ORDER BY employee_id,punch_time ASC`, [
      tenantId,
      date + 'T00:00:00+05:30',
      next + 'T00:00:00+05:30'
    ]),
    query(`SELECT employee_id,started_at,ended_at
           FROM attendance_breaks
           WHERE tenant_id=$1 AND work_date=$2::date
           ORDER BY employee_id,started_at ASC`, [tenantId, date]),
    query(`SELECT DISTINCT ON (employee_id) id,employee_id,leave_type,start_date,end_date,status,is_paid
           FROM leave_requests
           WHERE tenant_id=$1 AND status='Approved'
             AND start_date <= $2::date AND end_date >= $2::date
           ORDER BY employee_id,created_at DESC`, [tenantId, date]),
    query(`SELECT id,name,paid,overtime_enabled,branch_id
           FROM company_holidays
           WHERE tenant_id=$1 AND holiday_date=$2::date
             AND (branch_id IS NULL OR $3::uuid IS NULL OR branch_id=$3::uuid)
           ORDER BY branch_id NULLS LAST`, [tenantId, date, branchId || null]),
  ]);

  const attendanceBy = new Map(attendanceRes.rows.map(r => [String(r.employee_id), r]));
  const punchesBy = new Map();
  for (const row of punchesRes.rows) {
    const key = String(row.employee_id);
    if (!punchesBy.has(key)) punchesBy.set(key, []);
    punchesBy.get(key).push(row);
  }
  const breaksBy = new Map();
  for (const row of breaksRes.rows) {
    const key = String(row.employee_id);
    if (!breaksBy.has(key)) breaksBy.set(key, []);
    breaksBy.get(key).push(row);
  }
  const leavesBy = new Map(leavesRes.rows.map(r => [String(r.employee_id), r]));

  const employees = employeesRes.rows.map(employee => {
    const employeeId = String(employee.id);
    const storedAttendance = attendanceBy.get(employeeId);
    const holiday = holidaysRes.rows.find(h => !h.branch_id || String(h.branch_id) === String(employee.branch_id)) || null;

    // Raw punches + current effective rules are the authoritative attendance inputs.
    // Keep a reviewed/manual correction as the authoritative override so a dashboard
    // read never erases an intentional human correction.
    const hasReviewedCorrection = Boolean(
      storedAttendance?.correction_reviewed_at ||
      storedAttendance?.correction_requested
    );

    return buildRow(
      employee,
      hasReviewedCorrection ? storedAttendance : null,
      punchesBy.get(employeeId) || [],
      breaksBy.get(employeeId) || [],
      leavesBy.get(employeeId) || null,
      holiday,
      rules,
      date
    );
  });

  return {
    date,
    branchId: branchId || null,
    summary: summarize(employees),
    employees,
    leaves: leavesRes.rows,
    holidays: holidaysRes.rows,
    isToday: date === getISTDateStr(),
  };
}

async function getDashboardAttendance(tenantId, dateInput, branchId = null) {
  const core = await getDashboardAttendanceCore(tenantId, dateInput, branchId);

  // Payroll is enrichment for the dashboard, not the source of attendance truth.
  // A payroll calculation problem must never make the attendance dashboard fail.
  let payrollBy = new Map();
  let payrollDataAvailable = false;

  try {
    const payroll = await computeAllRows(tenantId, core.date.slice(0,7));
    payrollBy = new Map((payroll.rows || []).map(r => [String(r.employeeId), r]));
    payrollDataAvailable = true;
  } catch (err) {
    console.error('[Dashboard Payroll Enrichment Error]', err);
  }

  const employees = core.employees.map(row => {
    const salary = payrollBy.get(String(row.employeeId));
    const dailySalaryRate = salary && Number(salary.scheduledDays) > 0
      ? Number(salary.baseSalary || 0) / Number(salary.scheduledDays)
      : null;
    return {
      ...row,
      salaryDataAvailable: Boolean(salary) && payrollDataAvailable,
      dailySalaryRate,
      monthlyFinalSalary: salary ? Number(salary.finalSalary || 0) : null,
      payrollApprovalStatus: salary?.approvalStatus || 'Pending',
    };
  });

  return { ...core, employees, payrollDataAvailable };
}

module.exports = { getDashboardAttendance, getDashboardAttendanceCore, normalizeDate, summarize };
