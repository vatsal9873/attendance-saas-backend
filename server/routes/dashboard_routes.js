const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr, getISTDayKey, formatISTTime } = require('../utils/istTime');
const { getDashboardAttendance, summarizeAttendanceRows, validDate } = require('../services/dashboard_attendance_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/summary', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const today = getISTDateStr();

    const dashboardAttendance = await getDashboardAttendance(tenantId, today);
    const attendanceOverview = dashboardAttendance.summary;
    const presentToday = attendanceOverview.present;
    const absentToday = attendanceOverview.absent;
    const lateToday = attendanceOverview.lateComers;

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



    res.json({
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

router.get('/attendance', async (req, res) => {
  try {
    const date = validDate(req.query.date) || getISTDateStr();
    const data = await getDashboardAttendance(req.tenantId, date, { branchId: req.query.branchId || null });
    res.set('Cache-Control', 'no-store');
    res.json({
      date: data.date,
      summary: data.summary,
      employees: data.rows
    });
  } catch (err) {
    console.error('[Dashboard Attendance Error]', err);
    res.status(400).json({ error: err.message || 'Failed to load dashboard attendance.' });
  }
});

router.get('/live', async (req, res) => {
  try {
    const date = validDate(req.query.date) || getISTDateStr();
    const data = await getDashboardAttendance(req.tenantId, date, { branchId: req.query.branchId || null });
    res.set('Cache-Control', 'no-store');
    res.json({
      date: data.date,
      summary: data.summary,
      employees: data.rows
    });
  } catch (err) {
    console.error('[Dashboard Live Error]', err);
    res.status(400).json({ error: err.message || 'Failed to load live attendance.' });
  }
});

module.exports = router;
module.exports.calculateAttendanceOverview = summarizeAttendanceRows;
