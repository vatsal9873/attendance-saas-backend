const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr, getISTDayKey, formatISTTime } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/summary', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const today = getISTDateStr();

    const employeesRes = await query('SELECT id, name FROM employees WHERE tenant_id = $1', [tenantId]);
    const todayRes = await query('SELECT * FROM daily_attendance WHERE tenant_id = $1 AND work_date = $2', [tenantId, today]);

    const presentToday = todayRes.rows.filter(a => ['Present', 'Late', 'Half Day'].includes(a.status)).length;
    const absentToday = todayRes.rows.filter(a => a.status === 'Absent').length;
    const lateToday = todayRes.rows.filter(a => a.status === 'Late').length;

    // 7-day trend (IST-anchored so it lines up with `today` above, not the DB's UTC date)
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
      presentToday, absentToday, lateToday, totalEmployees: employeesRes.rows.length,
      weeklyTrend,
      needsAttention: {
        pendingLeaveCount: pendingLeaveRes.rows[0].count,
        offlineDeviceCount: offlineDevices.length,
        offlineDevices: offlineDevices.map(d => d.name),
      },
      devices: devicesRes.rows,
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
