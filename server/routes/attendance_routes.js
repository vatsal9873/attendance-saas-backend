const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { ingestPunch } = require('../services/device_service');
const { getISTDateStr, formatISTTime } = require('../utils/istTime');

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end };
}

const router = express.Router();

router.use(verifyToken, tenantContext);

// Flat, filterable attendance list across any date range — what the Attendance Records
// page actually uses (the existing /daily, /stats, /punches below serve other views).
router.get('/', async (req, res) => {
  const { date, employeeId, month, filter } = req.query;
  const conditions = ['a.tenant_id = $1'];
  const params = [req.tenantId];
  if (date) { params.push(date); conditions.push(`a.work_date = $${params.length}`); }
  if (month) { const { start, end } = monthRange(month); params.push(start, end); conditions.push(`a.work_date >= $${params.length - 1} AND a.work_date < $${params.length}`); }
  if (employeeId) { params.push(employeeId); conditions.push(`a.employee_id = $${params.length}`); }
  if (filter === 'needs-approval') conditions.push('a.correction_requested = TRUE');
  if (filter === 'issues') { params.push(getISTDateStr()); conditions.push(`(a.status = 'Absent' OR (a.status = 'Present' AND a.last_out IS NULL AND a.work_date < $${params.length}))`); }

  try {
    const result = await query(
      `SELECT a.*, e.name AS employee_name, e.emp_code, e.department
       FROM daily_attendance a JOIN employees e ON e.id = a.employee_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY a.work_date DESC LIMIT 500`,
      params
    );
    const attendance = result.rows.map(r => ({
      ...r,
      first_in: formatISTTime(r.first_in),
      last_out: formatISTTime(r.last_out),
      date: r.work_date.toISOString().slice(0, 10),
      employee: { name: r.employee_name, empCode: r.emp_code, department: r.department },
    }));
    res.json({ attendance, total: attendance.length });
  } catch (err) {
    console.error('[List Attendance Error]', err);
    res.status(500).json({ error: 'Failed to fetch attendance.' });
  }
});

router.post('/:id/correction', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { reason, proposedOut } = req.body || {};
  if (!/^\d{2}:\d{2}$/.test(String(proposedOut || ''))) return res.status(400).json({ error: 'proposedOut must be in HH:MM format.' });
  try {
    const existing = await query('SELECT work_date FROM daily_attendance WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (!existing.rows.length) return res.status(404).json({ error: 'Record not found' });
    const workDate = existing.rows[0].work_date.toISOString().slice(0, 10);
    const result = await query(
      `UPDATE daily_attendance SET correction_requested = TRUE, correction_reason = $1, proposed_out = $2
       WHERE id = $3 AND tenant_id = $4 RETURNING *`,
      [String(reason || '').trim() || null, new Date(`${workDate}T${proposedOut}:00+05:30`), req.params.id, req.tenantId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Record not found' });
    res.json({ attendance: result.rows[0] });
  } catch (err) {
    console.error('[Request Correction Error]', err);
    res.status(500).json({ error: 'Failed to request correction.' });
  }
});

router.post('/:id/approve-correction', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const existing = await query('SELECT * FROM daily_attendance WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Record not found' });
    const record = existing.rows[0];
    if (!record.proposed_out) return res.status(400).json({ error: 'No proposed out time is available.' });
    const effectiveMinutes = record.first_in ? Math.max(0, Math.round((new Date(record.proposed_out) - new Date(record.first_in)) / 60000)) : 0;
    const overtimeMinutes = Math.max(0, effectiveMinutes - Number(record.expected_minutes || 0));
    const result = await query(
      `UPDATE daily_attendance SET last_out = $1, effective_minutes = $2, overtime_minutes = $3,
       correction_requested = FALSE, status = CASE WHEN is_half_day THEN 'Half Day' ELSE status END
       WHERE id = $4 AND tenant_id = $5 RETURNING *`,
      [record.proposed_out, effectiveMinutes, overtimeMinutes, req.params.id, req.tenantId]
    );
    res.json({ attendance: result.rows[0] });
  } catch (err) {
    console.error('[Approve Correction Error]', err);
    res.status(500).json({ error: 'Failed to approve correction.' });
  }
});

// 1. Daily Attendance Overview
router.get('/daily', async (req, res) => {
  const dateStr = req.query.date || getISTDateStr();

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
  const dateStr = req.query.date || getISTDateStr();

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
router.post('/manual-punch', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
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
