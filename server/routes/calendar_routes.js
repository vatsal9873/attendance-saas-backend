const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr } = require('../utils/istTime');
const { computeAllRows } = require('./payroll_routes');
const { getDashboardAttendance } = require('../services/dashboard_attendance_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

function validDate(value) {
  const s = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T12:00:00Z');
  return Number.isNaN(d.getTime()) ? null : s;
}

router.get('/day', async (req, res) => {
  const date = validDate(req.query.date) || getISTDateStr();
  try {
    const attendanceData = await getDashboardAttendance(req.tenantId, date, { branchId: req.query.branchId || null });
    const leaves = await query(
      `SELECT l.id,l.employee_id,l.start_date,l.end_date,l.leave_type,l.status,l.is_paid,
              e.name AS employee_name,e.emp_code
       FROM leave_requests l
       JOIN employees e ON e.id=l.employee_id
       WHERE l.tenant_id=$1 AND l.status='Approved'
         AND l.start_date <= $2::date AND l.end_date >= $2::date
       ORDER BY e.name ASC`,
      [req.tenantId, date]
    );
    const holidays = await query(
      `SELECT id,name,paid,overtime_enabled,branch_id FROM company_holidays
       WHERE tenant_id=$1 AND holiday_date=$2
       ORDER BY branch_id NULLS LAST`,
      [req.tenantId, date]
    );

    const month = date.slice(0, 7);
    const payroll = await computeAllRows(req.tenantId, month);
    const payrollByEmployee = new Map(payroll.rows.map(row => [String(row.employeeId), row]));

    const rows = attendanceData.rows.map(row => {
      const salary = payrollByEmployee.get(String(row.employee_id));
      const dailyBase = salary && Number(salary.scheduledDays) > 0
        ? Number(salary.baseSalary || 0) / Number(salary.scheduledDays)
        : 0;
      return {
        ...row,
        daily_salary_rate: Math.round(dailyBase),
        monthly_final_salary: salary ? Number(salary.finalSalary || 0) : 0,
        payroll_approval_status: salary?.approvalStatus || 'Pending'
      };
    });

    res.json({
      date,
      month,
      isToday: date === getISTDateStr(),
      attendance: rows,
      leaves: leaves.rows,
      holidays: holidays.rows,
      summary: {
        ...attendanceData.summary,
        payrollTotal: payroll.rows.reduce((sum, row) => sum + Number(row.finalSalary || 0), 0)
      }
    });
  } catch (err) {
    console.error('[Calendar Day Error]', err);
    res.status(400).json({ error: err.message || 'Failed to load calendar date.' });
  }
});

module.exports = router;
