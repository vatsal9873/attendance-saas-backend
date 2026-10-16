const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr, getISTDayKey, formatISTTime } = require('../utils/istTime');
const { getDashboardAttendanceCore, getDashboardAttendance, normalizeDate } = require('../services/dashboard_attendance_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseSchedule(schedule) {
  if (!schedule) return {};
  if (typeof schedule === 'string') {
    try { return JSON.parse(schedule); } catch { return {}; }
  }
  return schedule;
}

function scheduledEndInstant(workDate, schedule) {
  const rule = parseSchedule(schedule)[getDayKeyFromDateStr(workDate)];
  if (!rule?.working || !rule.end) return null;
  const startMinutes = timeStringToMinutes(rule.start || '09:00');
  const endMinutes = timeStringToMinutes(rule.end);
  const end = new Date(`${workDate}T${rule.end}:00+05:30`);
  if (Number.isNaN(end.getTime())) return null;
  if (endMinutes < startMinutes) end.setUTCDate(end.getUTCDate() + 1);
  return end;
}

function getDayKeyFromDateStr(dateStr) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return DAY_KEYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
}

function isWeeklyOff(dayRule, dateStr) {
  const day = Number(String(dateStr).slice(8, 10));
  const week = Math.floor((day - 1) / 7) + 1;
  return Array.isArray(dayRule?.offWeeks) && dayRule.offWeeks.map(Number).includes(week);
}

function timeStringToMinutes(timeStr) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(timeStr || ''));
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

function workDateString(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value || '').slice(0, 10);
}

function calculateAttendanceOverview(records, activeBreakCount = 0, now = new Date()) {
  const overview = { total: records.length, present: 0, absent: 0, halfDay: 0, lateComers: 0, earlyLeaving: 0, onBreak: Number(activeBreakCount) || 0, onLeave: 0, missPunch: 0 };

  for (const record of records) {
    const status = String(record.status || '');
    const hasPunch = Boolean(record.first_in);
    const onLeave = status === 'On Leave' || (Boolean(record.approved_leave) && !hasPunch);
    const isAbsent = status === 'Absent' || (!hasPunch && !onLeave && !['Off', 'Holiday', 'Unpaid Holiday'].includes(status));

    if (hasPunch && Boolean(record.last_out) && status !== 'Half Day' && !['Absent', 'On Leave', 'Off', 'Holiday', 'Unpaid Holiday'].includes(status)) overview.present += 1;
    if (isAbsent) overview.absent += 1;
    if (status === 'Half Day' || record.is_half_day) overview.halfDay += 1;
    if (Number(record.late_minutes || 0) > 0 || status === 'Late' || status === 'Late + Early Leave') overview.lateComers += 1;
    const workDate = workDateString(record.work_date);
    const endInstant = scheduledEndInstant(workDate, record.schedule);
    let checkedOutEarly = false;
    if (record.last_out && endInstant && !record.is_weekly_off && !record.is_holiday) {
      const checkout = new Date(record.last_out);
      checkedOutEarly = !Number.isNaN(checkout.getTime()) && checkout < endInstant;
    }
    if (Number(record.early_leave_minutes || 0) > 0 || status === 'Early Leave' || status === 'Late + Early Leave' || checkedOutEarly) overview.earlyLeaving += 1;
    if (onLeave) overview.onLeave += 1;

    if (hasPunch && !record.last_out && endInstant) {
      const nowDate = now instanceof Date ? now : new Date(now);
      if (!Number.isNaN(nowDate.getTime()) && nowDate >= endInstant) overview.missPunch += 1;
    }
  }
  return overview;
}

async function getLiveAttendanceRows(tenantId, dateStr) {
  const result = await query(`SELECT e.id AS employee_id,e.name,e.emp_code,e.shift_id,e.branch_id,
            s.schedule,s.grace_period_minutes,
            da.status,da.first_in,da.last_out,da.late_minutes,da.early_leave_minutes,
            da.is_half_day,da.work_date,da.is_weekly_off,da.is_holiday,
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
            ) AS has_holiday
     FROM employees e
     LEFT JOIN shifts s ON s.id=e.shift_id
     LEFT JOIN daily_attendance da
       ON da.tenant_id=e.tenant_id AND da.employee_id=e.id AND da.work_date=$2::date
     WHERE e.tenant_id=$1 AND e.status='Active'
     ORDER BY e.name ASC`, [tenantId, dateStr]);
  return result.rows.map(row => {
    const schedule = parseSchedule(row.schedule);
    const rule = schedule[getDayKeyFromDateStr(dateStr)] || {};
    const weeklyOff = !rule.working || isWeeklyOff(rule, dateStr);
    const status = row.status || (row.approved_leave ? 'On Leave' : row.has_holiday ? 'Holiday' : weeklyOff ? 'Off' : 'Absent');
    return { ...row, schedule, status };
  });
}

async function getActiveBreakCount(tenantId, dateStr) {
  const result = await query(
    `SELECT COUNT(*)::int AS count
     FROM attendance_breaks b
     JOIN employees e ON e.id=b.employee_id
     WHERE b.tenant_id=$1 AND b.work_date=$2::date
       AND b.ended_at IS NULL AND e.status='Active'`,
    [tenantId, dateStr]
  );
  return Number(result.rows[0]?.count || 0);
}

router.get('/summary', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const requestedDate = normalizeDate(req.query.date) || getISTDateStr();
    const branchId = req.query.branchId || null;
    const dashboardAttendance = await getDashboardAttendance(tenantId, requestedDate, branchId);
    const attendanceOverview = dashboardAttendance.summary;
    const presentToday = attendanceOverview.present;
    const absentToday = attendanceOverview.absent;
    const lateToday = attendanceOverview.lateComers;
    const selectedDate = dashboardAttendance.date;

    const trendRes = await query(
      `SELECT work_date, status FROM daily_attendance WHERE tenant_id = $1 AND work_date >= ($2::date - INTERVAL '6 days')`,
      [tenantId, selectedDate]
    );
    const weeklyTrend = [];
    const todayAnchor = new Date(`${selectedDate}T12:00:00Z`);
    const dayLabels = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
    for (let i = 6; i >= 0; i--) {
      const d = new Date(todayAnchor);
      d.setUTCDate(d.getUTCDate() - i);
      const ds = d.toISOString().slice(0, 10);
      const dayRows = trendRes.rows.filter(r => r.work_date.toISOString().slice(0, 10) === ds);
      weeklyTrend.push({
        date: ds, label: dayLabels[getISTDayKey(d)],
        present: dayRows.filter(r => ['Present', 'Late', 'Half Day'].includes(r.status)).length,
        absent: dayRows.filter(r => r.status === 'Absent').length,
        late: dayRows.filter(r => r.status === 'Late').length,
      });
    }

    const monthStart = `${selectedDate.slice(0, 7)}-01`;
    const payrollBaseRes = await query("SELECT COALESCE(SUM(base_salary),0)::numeric AS total, COUNT(*)::int AS employees FROM employees WHERE tenant_id = $1 AND status = 'Active'", [tenantId]);
    const payrollAttendanceRes = await query(`SELECT COALESCE(SUM(overtime_minutes),0)::int AS overtime_minutes, COUNT(*) FILTER (WHERE status IN ('Absent','Late') OR (first_in IS NOT NULL AND last_out IS NULL))::int AS exceptions FROM daily_attendance WHERE tenant_id = $1 AND work_date >= $2::date AND work_date <= $3::date`, [tenantId, monthStart, selectedDate]);
    const payrollApprovalRes = await query(`SELECT COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'Ready')::int AS ready FROM payroll_approvals WHERE tenant_id = $1 AND period_month = $2`, [tenantId, selectedDate.slice(0, 7)]);

    const pendingLeaveRes = await query("SELECT COUNT(*)::int AS count FROM leave_requests WHERE tenant_id = $1 AND status = 'Pending'", [tenantId]);
    const devicesRes = await query('SELECT id, name, status, last_heartbeat AS last_synced_at FROM devices WHERE tenant_id = $1', [tenantId]);
    const offlineDevices = devicesRes.rows.filter(d => String(d.status).toLowerCase() === 'offline');

    const recentRes = await query(
      `SELECT da.status, da.first_in, e.name AS employee_name
       FROM daily_attendance da JOIN employees e ON e.id = da.employee_id
       WHERE da.tenant_id = $1 AND da.work_date = $2
       ORDER BY da.first_in DESC NULLS LAST LIMIT 8`,
      [tenantId, selectedDate]
    );



    res.json({
      date: selectedDate,
      isToday: dashboardAttendance.isToday,
      attendance: dashboardAttendance.employees,
      leaves: dashboardAttendance.leaves || [],
      holidays: dashboardAttendance.holidays || [],
      presentToday, absentToday, lateToday, totalEmployees: attendanceOverview.total,
      attendanceOverview,
      weeklyTrend,
      needsAttention: {
        pendingLeaveCount: pendingLeaveRes.rows[0].count,
        offlineDeviceCount: offlineDevices.length,
        offlineDevices: offlineDevices.map(d => d.name),
      },
      devices: devicesRes.rows,
      workforceSnapshot: {
        payrollBase: Number(payrollBaseRes.rows[0]?.total || 0),
        payrollEmployees: Number(payrollBaseRes.rows[0]?.employees || 0),
        overtimeHours: Math.round((Number(payrollAttendanceRes.rows[0]?.overtime_minutes || 0) / 60) * 10) / 10,
        attendanceExceptions: Number(payrollAttendanceRes.rows[0]?.exceptions || 0),
        pendingPayroll: Number(payrollApprovalRes.rows[0]?.pending || 0),
        readyPayroll: Number(payrollApprovalRes.rows[0]?.ready || 0)
      },
      recentActivity: recentRes.rows.map(r => ({
        employee: r.employee_name, status: r.status,
        firstIn: formatISTTime(r.first_in),
      })),
    });
  } catch (err) {
    console.error('[Dashboard Summary Error]', err);
    res.status(500).json({ error: 'Failed to load dashboard.' });
  }
});

router.get('/live', async (req, res) => {
  try {
    const date = normalizeDate(req.query.date) || getISTDateStr();
    const branchId = req.query.branchId || null;
    const dashboardAttendance = await getDashboardAttendanceCore(req.tenantId, date, branchId);
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      date: dashboardAttendance.date,
      totalEmployees: dashboardAttendance.summary.total,
      presentToday: dashboardAttendance.summary.present,
      absentToday: dashboardAttendance.summary.absent,
      lateToday: dashboardAttendance.summary.lateComers,
      attendanceOverview: dashboardAttendance.summary,
      employees: dashboardAttendance.employees
    });
  } catch (err) {
    console.error('[Dashboard Live Error]', err);
    res.status(500).json({ error: 'Failed to load live attendance.' });
  }
});

module.exports = router;
module.exports.calculateAttendanceOverview = calculateAttendanceOverview;
module.exports.scheduledEndInstant = scheduledEndInstant;
module.exports.getDayKeyFromDateStr = getDayKeyFromDateStr;
