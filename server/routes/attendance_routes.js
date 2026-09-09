const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { ingestPunch } = require('../services/device_service');

const router = express.Router();

router.use(verifyToken, tenantContext);

// 1. Daily Attendance Overview
router.get('/daily', async (req, res) => {
  const dateStr = req.query.date || new Date().toISOString().split('T')[0];

  try {
    const recordsRes = await query(
      `SELECT a.*, 
              e.name AS employee_name, e.emp_code, e.department, e.role,
              s.name AS shift_name
       FROM daily_attendance a
       JOIN employees e ON a.employee_id = e.id
       LEFT JOIN shifts s ON a.shift_id = s.id
       WHERE a.tenant_id = $1 AND a.work_date = $2
       ORDER BY a.first_in ASC NULLS LAST, e.name ASC`,
      [req.tenantId, dateStr]
    );

    res.json({
      date: dateStr,
      attendance: recordsRes.rows
    });
  } catch (err) {
    console.error('[Get Daily Attendance Error]', err);
    res.status(500).json({ error: 'Failed to fetch daily attendance.' });
  }
});

// 2. Today's Dashboard Metrics Summary
router.get('/stats', async (req, res) => {
  const dateStr = req.query.date || new Date().toISOString().split('T')[0];

  try {
    const totalEmpRes = await query(
      "SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1 AND status = 'Active'",
      [req.tenantId]
    );
    const totalEmployees = totalEmpRes.rows[0].count;

    const statsRes = await query(
      `SELECT 
         COUNT(*) FILTER (WHERE status = 'Present')::int AS present_count,
         COUNT(*) FILTER (WHERE status = 'Late')::int AS late_count,
         COUNT(*) FILTER (WHERE status = 'Half Day')::int AS half_day_count,
         COUNT(*) FILTER (WHERE status = 'Absent')::int AS absent_count,
         COUNT(*) FILTER (WHERE status = 'On Leave')::int AS on_leave_count,
         COALESCE(SUM(overtime_minutes), 0)::int AS total_overtime_minutes
       FROM daily_attendance
       WHERE tenant_id = $1 AND work_date = $2`,
      [req.tenantId, dateStr]
    );

    const stats = statsRes.rows[0];

    res.json({
      date: dateStr,
      totalEmployees,
      present: stats.present_count,
      late: stats.late_count,
      halfDay: stats.half_day_count,
      absent: stats.absent_count,
      onLeave: stats.on_leave_count,
      totalOvertimeMinutes: stats.total_overtime_minutes
    });
  } catch (err) {
    console.error('[Attendance Stats Error]', err);
    res.status(500).json({ error: 'Failed to fetch attendance stats.' });
  }
});

// 3. Raw Punch Stream / Logs
router.get('/punches', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  try {
    const punchesRes = await query(
      `SELECT p.*, 
              e.name AS employee_name, e.emp_code, e.department,
              d.name AS device_name, d.serial_number AS device_serial
       FROM punch_logs p
       JOIN employees e ON p.employee_id = e.id
       LEFT JOIN devices d ON p.device_id = d.id
       WHERE p.tenant_id = $1
       ORDER BY p.punch_time DESC
       LIMIT $2`,
      [req.tenantId, limit]
    );

    res.json(punchesRes.rows);
  } catch (err) {
    console.error('[Get Punches Error]', err);
    res.status(500).json({ error: 'Failed to fetch punch logs.' });
  }
});

// 4. Web Manual Punch / Simulation (Admin or HR test)
router.post('/manual-punch', async (req, res) => {
  const { employeeId, biometricPin, punchTime, punchType = 'auto', deviceId } = req.body;

  try {
    // If employeeId provided instead of pin, look up biometric_pin
    let pin = biometricPin;
    if (!pin && employeeId) {
      const empRes = await query('SELECT biometric_pin, emp_code FROM employees WHERE id = $1 AND tenant_id = $2', [employeeId, req.tenantId]);
      if (empRes.rows.length > 0) {
        pin = empRes.rows[0].biometric_pin || empRes.rows[0].emp_code;
      }
    }

    if (!pin) {
      return res.status(400).json({ error: 'employeeId or biometricPin is required.' });
    }

    const result = await ingestPunch({
      tenantId: req.tenantId,
      deviceId: deviceId || null,
      biometricPin: pin,
      punchTime: punchTime || new Date().toISOString(),
      punchType,
      verifyMode: 'manual_web'
    });

    res.status(201).json({
      message: 'Manual punch recorded successfully.',
      ...result
    });
  } catch (err) {
    console.error('[Manual Punch Error]', err);
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
