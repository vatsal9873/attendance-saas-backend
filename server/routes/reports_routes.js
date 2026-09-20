const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

async function computeSummaryRows(tenantId, { start, end, department }) {
  const employeesRes = await query(
    department && department !== 'All'
      ? 'SELECT * FROM employees WHERE tenant_id = $1 AND department = $2'
      : 'SELECT * FROM employees WHERE tenant_id = $1',
    department && department !== 'All' ? [tenantId, department] : [tenantId]
  );

  const conditions = ['tenant_id = $1'];
  const params = [tenantId];
  if (start) { params.push(start); conditions.push(`work_date >= $${params.length}`); }
  if (end) { params.push(end); conditions.push(`work_date <= $${params.length}`); }
  const attendanceRes = await query(`SELECT * FROM daily_attendance WHERE ${conditions.join(' AND ')}`, params);

  return employeesRes.rows.map(emp => {
    const empAttendance = attendanceRes.rows.filter(a => a.employee_id === emp.id);
    const totalMinutes = empAttendance.reduce((s, a) => s + (a.effective_minutes || 0), 0);
    return {
      employeeName: emp.name, empCode: emp.emp_code, department: emp.department,
      daysPresent: empAttendance.filter(a => a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day').length,
      daysAbsent: empAttendance.filter(a => a.status === 'Absent').length,
      daysLate: empAttendance.filter(a => a.status === 'Late').length,
      daysLeave: empAttendance.filter(a => a.status === 'On Leave').length,
      totalHours: Math.round((totalMinutes / 60) * 10) / 10,
    };
  });
}

router.get('/summary', async (req, res) => {
  try {
    const rows = await computeSummaryRows(req.tenantId, req.query);
    res.json({ rows, total: rows.length });
  } catch (err) {
    console.error('[Reports Summary Error]', err);
    res.status(500).json({ error: 'Failed to generate report.' });
  }
});

function csvCell(value) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[=+\-@]/.test(text) ? "'" + text : text;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

router.get('/export.csv', async (req, res) => {
  try {
    const rows = await computeSummaryRows(req.tenantId, req.query);
    const header = 'Employee,Emp Code,Department,Days Present,Days Absent,Days Late,Total Hours\n';
    const lines = rows.map(r => [r.employeeName, r.empCode, r.department, r.daysPresent, r.daysAbsent, r.daysLate, r.totalHours].map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="attendance_report.csv"');
    res.send(header + lines.join('\n'));
  } catch (err) {
    console.error('[Reports CSV Error]', err);
    res.status(500).send('Failed to generate report.');
  }
});

module.exports = router;
