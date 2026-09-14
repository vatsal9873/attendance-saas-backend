// Payroll: computed live from real daily_attendance + leave_requests. Deductions cover
// unapproved absences AND forgotten punch-outs (an incomplete day isn't a paid day —
// see computeRow). Overtime pays 1.5x against each day's actual expected length, so
// half-days get a correctly shorter baseline, and work on an off-day (0 expected
// minutes) counts entirely as overtime.
//
// Approval workflow: every employee's payroll for a month defaults to Pending. An
// Owner/Admin must explicitly mark rows Ready (individually or via select-all) before
// they're included in that month's paid total or a finalized run.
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
  // A "Present/Late/Half Day" record with no last_out means the employee forgot to punch
  // out — it doesn't count as a completed, paid day. It's treated like an unpaid absence
  // for salary purposes (the Attendance Records correction workflow is the intended fix
  // for a genuine mistake, not automatic forgiveness here).
  const complete = monthAttendance.filter(a => (a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day') && a.last_out);
  const incomplete = monthAttendance.filter(a => (a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day') && !a.last_out);
  const absent = monthAttendance.filter(a => a.status === 'Absent');
  const totalLogged = monthAttendance.length || 26;
  const baseSalary = Number(emp.base_salary);
  const perDayRate = baseSalary / totalLogged;

  const overtimeMinutes = monthAttendance.reduce((sum, a) => sum + (a.overtime_minutes || 0), 0);
  const overtimeHours = overtimeMinutes / 60;
  const hourlyRate = baseSalary / totalLogged / 8;
  const overtimePay = Math.round(overtimeHours * hourlyRate * 1.5);

  const unpaidDays = Math.max(0, (absent.length + incomplete.length) - approvedLeaveDays);
  const deductions = Math.round(unpaidDays * perDayRate);
  const finalSalary = Math.round(baseSalary - deductions + overtimePay);
  const flagged = absent.length > 2 || incomplete.length > 0 || overtimeHours > 10;

  return {
    employeeId: emp.id, employeeName: emp.name, empCode: emp.emp_code, department: emp.department,
    baseSalary, daysPresent: complete.length, daysAbsent: absent.length, daysIncomplete: incomplete.length,
    deductions, overtimePay, overtimeHours: Math.round(overtimeHours * 10) / 10,
    finalSalary, flagged,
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
  const approvalsRes = await query(
    `SELECT employee_id, status FROM payroll_approvals WHERE tenant_id = $1 AND period_month = $2`,
    [tenantId, month]
  );
  const leaveByEmployee = {};
  leaveRes.rows.forEach(r => { leaveByEmployee[r.employee_id] = Number(r.days); });
  const approvalByEmployee = {};
  approvalsRes.rows.forEach(r => { approvalByEmployee[r.employee_id] = r.status; });

  return employeesRes.rows.map(emp => {
    const empAttendance = attendanceRes.rows.filter(a => a.employee_id === emp.id);
    const row = computeRow(emp, empAttendance, leaveByEmployee[emp.id] || 0);
    return { ...row, approvalStatus: approvalByEmployee[emp.id] || 'Pending' };
  });
}

router.get('/', async (req, res) => {
  const month = req.query.month || getISTMonthStr();
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const readyRows = rows.filter(r => r.approvalStatus === 'Ready');
    const lockedRes = await query('SELECT id FROM payroll_runs WHERE tenant_id = $1 AND period_month = $2', [req.tenantId, month]);
    res.json({
      month, locked: lockedRes.rows.length > 0,
      totalPayroll: readyRows.reduce((s, r) => s + r.finalSalary, 0),
      readyCount: readyRows.length,
      pendingCount: rows.length - readyRows.length,
      flaggedCount: rows.filter(r => r.flagged).length,
      rows,
    });
  } catch (err) {
    console.error('[Payroll Preview Error]', err);
    res.status(500).json({ error: 'Failed to compute payroll.' });
  }
});

// Mark one or more employees' payroll Ready or back to Pending for a given month.
// Supports the select-all / bulk-approve action on the Payroll page.
router.put('/approve', requireRoles('owner', 'admin'), async (req, res) => {
  const { month, employeeIds, status } = req.body || {};
  if (!month || !Array.isArray(employeeIds) || employeeIds.length === 0) {
    return res.status(400).json({ error: 'month and a non-empty employeeIds array are required' });
  }
  if (!['Ready', 'Pending'].includes(status)) return res.status(400).json({ error: 'status must be "Ready" or "Pending"' });

  try {
    for (const employeeId of employeeIds) {
      await query(
        `INSERT INTO payroll_approvals (tenant_id, employee_id, period_month, status, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (tenant_id, employee_id, period_month)
         DO UPDATE SET status = $4, updated_at = NOW()`,
        [req.tenantId, employeeId, month, status]
      );
    }
    res.json({ updated: employeeIds.length, status });
  } catch (err) {
    console.error('[Payroll Approve Error]', err);
    res.status(500).json({ error: 'Failed to update payroll approval status.' });
  }
});

router.post('/run', requireRoles('owner', 'admin'), async (req, res) => {
  const month = req.body.month || getISTMonthStr();
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const readyRows = rows.filter(r => r.approvalStatus === 'Ready');
    const pendingRows = rows.filter(r => r.approvalStatus !== 'Ready');
    const total = readyRows.reduce((s, r) => s + r.finalSalary, 0);

    const result = await query(
      `INSERT INTO payroll_runs (tenant_id, period_month, total_payout, status, summary, finalized_at)
       VALUES ($1, $2, $3, 'Finalized', $4, NOW())
       ON CONFLICT (tenant_id, period_month)
       DO UPDATE SET total_payout = $3, summary = $4, finalized_at = NOW()
       RETURNING *`,
      [req.tenantId, month, total, JSON.stringify(readyRows)]
    );
    res.json({
      payrollRun: result.rows[0],
      paidCount: readyRows.length,
      pendingCount: pendingRows.length,
      pendingEmployees: pendingRows.map(r => r.employeeName),
    });
  } catch (err) {
    console.error('[Payroll Run Error]', err);
    res.status(500).json({ error: 'Failed to run payroll.' });
  }
});

module.exports = router;
