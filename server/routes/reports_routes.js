const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

function escapeCsvCell(value) {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = typeof value === 'string' && /^\s*[\t=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function toCsv(headers, rows) {
  return [headers, ...rows].map(row => row.map(escapeCsvCell).join(',')).join('\r\n') + '\r\n';
}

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
    const totalMinutes = empAttendance.reduce((s, a) => s + Number(a.effective_minutes || 0), 0);
    const totalOvertimeMinutes = empAttendance.reduce((s,a)=>s+Number(a.overtime_minutes||0),0);
    const totalLateMinutes = empAttendance.reduce((s,a)=>s+Number(a.late_minutes||0),0);
    const totalEarlyLeaveMinutes = empAttendance.reduce((s,a)=>s+Number(a.early_leave_minutes||0),0);
    return {
      employeeName: emp.name, empCode: emp.emp_code, department: emp.department,
      daysPresent: empAttendance.filter(a => a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day').length,
      daysAbsent: empAttendance.filter(a => a.status === 'Absent').length,
      daysLate: empAttendance.filter(a => a.status === 'Late').length,
      lateMinutes: totalLateMinutes,
      earlyLeaveMinutes: totalEarlyLeaveMinutes,
      overtimeHours: Math.round((totalOvertimeMinutes / 60) * 100) / 100,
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

router.get('/export.csv', async (req, res) => {
  try {
    const rows = await computeSummaryRows(req.tenantId, req.query);
    const headers = ['Employee', 'Emp Code', 'Department', 'Days Present', 'Days Absent', 'Days Late', 'Late Minutes', 'Early Leave Minutes', 'Overtime Hours', 'Total Hours'];
    const dataRows = rows.map(r => [r.employeeName, r.empCode, r.department, r.daysPresent, r.daysAbsent, r.daysLate, r.lateMinutes, r.earlyLeaveMinutes, r.overtimeHours, r.totalHours]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="attendance_report.csv"');
    res.send('\uFEFF' + toCsv(headers, dataRows));
  } catch (err) {
    console.error('[Reports CSV Error]', err);
    res.status(500).send('Failed to generate report.');
  }
});

router.escapeCsvCell = escapeCsvCell;
router.toCsv = toCsv;
module.exports = router;
