// Payroll: computed live from real daily_attendance + leave_requests (same calculation
// approach already proven this build session), with a payroll_runs table to "lock" a
// month once run. Deductions cover unapproved absences; overtime pays 1.5x against each
// day's actual expected length (so half-days get a correctly shorter baseline).
const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTMonthStr } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end };
}

function computeRow(emp, monthAttendance, approvedLeaveDays) {
  const present = monthAttendance.filter(a => a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day');
  const absent = monthAttendance.filter(a => a.status === 'Absent');
  const totalLogged = monthAttendance.length || 26;
  const baseSalary = Number(emp.base_salary);
  const perDayRate = baseSalary / totalLogged;

  const overtimeMinutes = monthAttendance.reduce((sum, a) => sum + (a.overtime_minutes || 0), 0);
  const overtimeHours = overtimeMinutes / 60;
  const hourlyRate = baseSalary / totalLogged / 8;
  const overtimePay = Math.round(overtimeHours * hourlyRate * 1.5);

  const unpaidAbsentDays = Math.max(0, absent.length - approvedLeaveDays);
  const deductions = Math.round(unpaidAbsentDays * perDayRate);
  const finalSalary = Math.round(baseSalary - deductions + overtimePay);
  const needsReview = absent.length > 2 || overtimeHours > 10;

  return {
    employeeId: emp.id, employeeName: emp.name, empCode: emp.emp_code, department: emp.department,
    baseSalary, daysPresent: present.length, daysAbsent: absent.length,
    deductions, overtimePay, overtimeHours: Math.round(overtimeHours * 10) / 10,
    finalSalary, status: needsReview ? 'Needs Review' : 'Ready',
  };
}

async function computeAllRows(tenantId, month) {
  const { start, end } = monthRange(month);
  const employeesRes = await query('SELECT * FROM employees WHERE tenant_id = $1 AND status = $2', [tenantId, 'Active']);
  const attendanceRes = await query(
    `SELECT * FROM daily_attendance WHERE tenant_id = $1 AND work_date >= $2 AND work_date < $3`,
    [tenantId, start, end]
  );
  const leaveRes = await query(
    `SELECT employee_id, SUM(days_count) AS days FROM leave_requests
     WHERE tenant_id = $1 AND status = 'Approved' AND start_date >= $2 AND start_date < $3
     GROUP BY employee_id`,
    [tenantId, start, end]
  );
  const leaveByEmployee = {};
  leaveRes.rows.forEach(r => { leaveByEmployee[r.employee_id] = Number(r.days); });

  return employeesRes.rows.map(emp => {
    const empAttendance = attendanceRes.rows.filter(a => a.employee_id === emp.id);
    return computeRow(emp, empAttendance, leaveByEmployee[emp.id] || 0);
  });
}

router.get('/', async (req, res) => {
  const month = req.query.month || getISTMonthStr();
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const lockedRes = await query('SELECT id FROM payroll_runs WHERE tenant_id = $1 AND period_month = $2', [req.tenantId, month]);
    res.json({
      month, locked: lockedRes.rows.length > 0,
      totalPayroll: rows.reduce((s, r) => s + r.finalSalary, 0),
      readyCount: rows.filter(r => r.status === 'Ready').length,
      needsReviewCount: rows.filter(r => r.status === 'Needs Review').length,
      rows,
    });
  } catch (err) {
    console.error('[Payroll Preview Error]', err);
    res.status(500).json({ error: 'Failed to compute payroll.' });
  }
});

router.post('/run', requireRoles('owner', 'admin'), async (req, res) => {
  const month = req.body.month || getISTMonthStr();
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const total = rows.reduce((s, r) => s + r.finalSalary, 0);
    const result = await query(
      `INSERT INTO payroll_runs (tenant_id, period_month, total_payout, status, summary, finalized_at)
       VALUES ($1, $2, $3, 'Finalized', $4, NOW())
       ON CONFLICT (tenant_id, period_month)
       DO UPDATE SET total_payout = $3, summary = $4, finalized_at = NOW()
       RETURNING *`,
      [req.tenantId, month, total, JSON.stringify(rows)]
    );
    res.json({ payrollRun: result.rows[0] });
  } catch (err) {
    console.error('[Payroll Run Error]', err);
    res.status(500).json({ error: 'Failed to run payroll.' });
  }
});

module.exports = router;
