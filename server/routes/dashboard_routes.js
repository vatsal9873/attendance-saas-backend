const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr, getISTDayKey, formatISTTime } = require('../utils/istTime');
const { ensureDailyAttendanceForDate } = require('../services/attendance_service');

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
  const overview = {
    total: records.length,
    present: 0,
    absent: 0,
    halfDay: 0,
    lateComers: 0,
    earlyLeaving: 0,
    onBreak: Number(activeBreakCount) || 0,
    onLeave: 0,
    missPunch: 0,
  };

  for (const record of records) {
    const status = String(record.status || '');
    // Present means the employee has punched in today. Keep specialized states
    // (Late, Half Day, Early Leave, Missing Punch) visible in their own metrics.
    if (record.first_in && !['Absent', 'On Leave', 'Off'].includes(status)) overview.present += 1;
    if (status === 'Absent') overview.absent += 1;
    if (status === 'Half Day' || record.is_half_day) overview.halfDay += 1;
    if (status === 'Late') overview.lateComers += 1;
    if (status === 'On Leave') overview.onLeave += 1;

    const workDate = workDateString(record.work_date);
    const endInstant = scheduledEndInstant(workDate, record.schedule);

    if (record.last_out && endInstant) {
      const lastOut = new Date(record.last_out);
      if (!Number.isNaN(lastOut.getTime()) && lastOut < endInstant && !['Absent', 'On Leave', 'Off'].includes(status)) {
        overview.earlyLeaving += 1;
      }
    }

    if (record.first_in && !record.last_out && endInstant) {
      const nowDate = now instanceof Date ? now : new Date(now);
      if (!Number.isNaN(nowDate.getTime()) && nowDate >= endInstant) {
        overview.missPunch += 1;
      }
    }
  }

  return overview;
}

router.get('/summary', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const today = getISTDateStr();

    const employeesRes = await query(
      "SELECT id, name FROM employees WHERE tenant_id = $1 AND status = 'Active'",
      [tenantId]
    );
    await ensureDailyAttendanceForDate(tenantId, today);
    const todayRes = await query(
      'SELECT * FROM daily_attendance WHERE tenant_id = $1 AND work_date = $2',
      [tenantId, today]
    );

    // A punched-in employee is present even when the attendance engine labels the
    // row Late, Early Leave, Half Day, or Incomplete / Missing Punch. The dashboard
    // Present card represents employees who have an attendance session today.
    const presentToday = todayRes.rows.filter(a => a.first_in && !['Absent', 'On Leave', 'Off'].includes(String(a.status || ''))).length;
    const absentToday = todayRes.rows.filter(a => a.status === 'Absent').length;
    const lateToday = todayRes.rows.filter(a => a.status === 'Late').length;

    const trendRes = await query(
      `SELECT work_date, status FROM daily_attendance WHERE tenant_id = $1 AND work_date >= ($2::date - INTERVAL '6 days')`,
      [tenantId, today]
    );
    const weeklyTrend = [];
    const todayAnchor = new Date(`${today}T12:00:00Z`);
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

    const monthStart = `${today.slice(0, 7)}-01`;
    const payrollBaseRes = await query("SELECT COALESCE(SUM(base_salary),0)::numeric AS total, COUNT(*)::int AS employees FROM employees WHERE tenant_id = $1 AND status = 'Active'", [tenantId]);
    const payrollAttendanceRes = await query(`SELECT COALESCE(SUM(overtime_minutes),0)::int AS overtime_minutes, COUNT(*) FILTER (WHERE status IN ('Absent','Late') OR (first_in IS NOT NULL AND last_out IS NULL))::int AS exceptions FROM daily_attendance WHERE tenant_id = $1 AND work_date >= $2::date AND work_date <= $3::date`, [tenantId, monthStart, today]);
    const payrollApprovalRes = await query(`SELECT COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'Ready')::int AS ready FROM payroll_approvals WHERE tenant_id = $1 AND period_month = $2`, [tenantId, today.slice(0, 7)]);

    const pendingLeaveRes = await query("SELECT COUNT(*)::int AS count FROM leave_requests WHERE tenant_id = $1 AND status = 'Pending'", [tenantId]);
    const devicesRes = await query('SELECT id, name, status, last_heartbeat AS last_synced_at FROM devices WHERE tenant_id = $1', [tenantId]);
    const offlineDevices = devicesRes.rows.filter(d => String(d.status).toLowerCase() === 'offline');

    const recentRes = await query(
      `SELECT da.status, da.first_in, e.name AS employee_name
       FROM daily_attendance da JOIN employees e ON e.id = da.employee_id
       WHERE da.tenant_id = $1 AND da.work_date = $2
       ORDER BY da.first_in DESC NULLS LAST LIMIT 8`,
      [tenantId, today]
    );

    const overviewRecordsRes = await query(
      `SELECT da.status, da.is_half_day, da.work_date, da.first_in, da.last_out, s.schedule
       FROM daily_attendance da
       JOIN employees e ON e.id = da.employee_id
       LEFT JOIN shifts s ON s.id = da.shift_id
       WHERE da.tenant_id = $1 AND da.work_date = $2`,
      [tenantId, today]
    );
    const activeBreaksRes = await query(
      `SELECT COUNT(*)::int AS count
       FROM attendance_breaks b
       JOIN employees e ON e.id = b.employee_id
       WHERE b.tenant_id = $1 AND b.work_date = $2 AND b.ended_at IS NULL AND e.status = 'Active'`,
      [tenantId, today]
    );
    const attendanceOverview = calculateAttendanceOverview(
      overviewRecordsRes.rows,
      activeBreaksRes.rows[0]?.count || 0,
      new Date()
    );

    res.json({
      presentToday, absentToday, lateToday, totalEmployees: employeesRes.rows.length,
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

module.exports = router;
module.exports.calculateAttendanceOverview = calculateAttendanceOverview;
module.exports.scheduledEndInstant = scheduledEndInstant;
module.exports.getDayKeyFromDateStr = getDayKeyFromDateStr;
