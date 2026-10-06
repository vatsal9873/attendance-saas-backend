const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr } = require('../utils/istTime');
const { computeAllRows } = require('./payroll_routes');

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
    const attendance = await query(
      `SELECT a.id,a.employee_id,a.work_date,a.status,a.first_in,a.last_out,
              a.effective_minutes,a.expected_minutes,a.overtime_minutes,
              a.late_minutes,a.early_leave_minutes,a.is_half_day,
              a.is_weekly_off,a.is_holiday,a.holiday_name,a.holiday_paid,
              e.name AS employee_name,e.emp_code,e.department,
              p.basic_salary,p.hra,p.special_allowance,p.variable_pay
       FROM daily_attendance a
       JOIN employees e ON e.id=a.employee_id
       LEFT JOIN employee_profiles p ON p.employee_id=e.id
       WHERE a.tenant_id=$1 AND a.work_date=$2
       ORDER BY e.name ASC`,
      [req.tenantId, date]
    );
    const leaves = await query(
      `SELECT l.id,l.employee_id,l.start_date,l.end_date,l.leave_type,l.status,l.is_paid,
              e.name AS employee_name,e.emp_code
       FROM leave_requests l
       JOIN employees e ON e.id=l.employee_id
       WHERE l.tenant_id=$1 AND l.start_date <= $2::date AND l.end_date >= $2::date
       ORDER BY e.name ASC`,
      [req.tenantId, date]
    );
    const holidays = await query(
      `SELECT id,name,paid,overtime_enabled,branch_id FROM company_holidays
       WHERE tenant_id=$1 AND holiday_date=$2 ORDER BY branch_id NULLS LAST`,
      [req.tenantId, date]
    );
    const month = date.slice(0, 7);
    const payroll = await computeAllRows(req.tenantId, month);
    const payrollByEmployee = new Map(payroll.rows.map(row => [String(row.employeeId), row]));
    const rows = attendance.rows.map(row => {
      const salary = payrollByEmployee.get(String(row.employee_id));
      const dailyBase = salary && Number(salary.scheduledDays) > 0
        ? Number(salary.baseSalary || 0) / Number(salary.scheduledDays) : 0;
      return {
        ...row,
        dailySalaryRate: Math.round(dailyBase),
        overtimeMinutes: Math.max(0, Number(row.overtime_minutes || 0)),
        monthlyFinalSalary: salary ? Number(salary.finalSalary || 0) : 0,
        payrollApprovalStatus: salary?.approvalStatus || 'Pending'
      };
    });
    res.json({
      date, month, isToday: date === getISTDateStr(),
      attendance: rows, leaves: leaves.rows, holidays: holidays.rows,
      summary: {
        total: rows.length,
        present: rows.filter(r => Boolean(r.first_in)).length,
        absent: rows.filter(r => r.status === 'Absent' && !r.first_in).length,
        halfDay: rows.filter(r => r.status === 'Half Day' || r.is_half_day).length,
        lateComers: rows.filter(r => Number(r.late_minutes || 0) > 0 || ['Late','Late + Early Leave'].includes(r.status)).length,
        earlyLeaving: rows.filter(r => Number(r.early_leave_minutes || 0) > 0 || ['Early Leave','Late + Early Leave'].includes(r.status)).length,
        onLeave: rows.filter(r => r.status === 'On Leave').length,
        overtimeMinutes: rows.reduce((sum, r) => sum + Number(r.overtimeMinutes || 0), 0),
        payrollTotal: payroll.rows.reduce((sum, r) => sum + Number(r.finalSalary || 0), 0)
      }
    });
  } catch (err) {
    console.error('[Calendar Day Error]', err);
    res.status(400).json({ error: err.message || 'Failed to load calendar date.' });
  }
});

module.exports = router;