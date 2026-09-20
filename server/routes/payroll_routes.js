// Payroll calculation: schedule-aware, leave-aware and deterministic for a completed month.
const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { isUuid } = require('../middleware/security');
const { getISTMonthStr, getISTDateStr } = require('../utils/istTime');
const { audit } = require('../services/audit_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('Invalid payroll month.');
  const [y, m] = String(month).split('-').map(Number);
  if (m < 1 || m > 12) throw new Error('Invalid payroll month.');
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end };
}

function parseSchedule(raw) {
  try { return typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch { return {}; }
}

function dateOnly(value, label = 'date') {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`Invalid ${label}.`);
    return value.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(text);
  if (!match) throw new Error(`Invalid ${label}.`);
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d, 12));
  if (m < 1 || m > 12 || d < 1 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) throw new Error(`Invalid ${label}.`);
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dateRange(start, endExclusive) {
  const s = dateOnly(start, 'range start');
  const e = dateOnly(endExclusive, 'range end');
  const out = [];
  const d = new Date(`${s}T12:00:00Z`);
  const end = new Date(`${e}T12:00:00Z`);
  while (d < end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function dayKey(dateStr) {
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${dateOnly(dateStr)}T12:00:00Z`).getUTCDay()];
}

function minutes(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function expectedFor(schedule, dateStr) {
  const row = schedule[dayKey(dateStr)] || {};
  if (!row.working) return 0;
  const start = minutes(row.start || '09:00');
  const end = minutes(row.end || '18:00');
  return end >= start ? end - start : 1440 - start + end;
}

function workDays(schedule, dates) {
  return dates.filter(d => expectedFor(schedule, d) > 0);
}

function computeRow(emp, attendance, leaves, effectiveDates) {
  const schedule = parseSchedule(emp.schedule);
  const scheduledDays = workDays(schedule, effectiveDates);
  const paidLeaveDates = new Set();
  const unpaidLeaveDates = new Set();

  leaves.filter(l => l.status === 'Approved').forEach(l => {
    dateRange(l.start_date, nextDate(l.end_date)).forEach(d => {
      if (!scheduledDays.includes(d)) return;
      if (l.leave_type === 'Unpaid Leave') unpaidLeaveDates.add(d);
      else paidLeaveDates.add(d);
    });
  });

  const attendanceByDate = new Map(attendance.map(a => [dateOnly(a.work_date, 'attendance work date'), a]));
  let present = 0;
  let half = 0;
  let absent = 0;
  let incomplete = 0;
  let leave = 0;
  let overtimeMinutes = 0;
  let deductionUnits = 0;

  for (const d of scheduledDays) {
    const a = attendanceByDate.get(d);
    if (paidLeaveDates.has(d)) {
      leave++;
      continue;
    }
    if (unpaidLeaveDates.has(d)) {
      leave++;
      deductionUnits += 1;
      continue;
    }
    if (!a) {
      absent++;
      deductionUnits += 1;
      continue;
    }
    if (a.status === 'On Leave') {
      leave++;
      continue;
    }
    if (['Present', 'Late'].includes(a.status)) {
      if (a.last_out) present++;
      else {
        incomplete++;
        deductionUnits += 1;
      }
    } else if (a.status === 'Half Day') {
      if (a.last_out) {
        half++;
        deductionUnits += 0.5;
      } else {
        incomplete++;
        deductionUnits += 1;
      }
    } else if (a.status === 'Absent') {
      absent++;
      deductionUnits += 1;
    }
    overtimeMinutes += Number(a.overtime_minutes || 0);
  }

  const workingDayCount = Math.max(1, scheduledDays.length);
  const perDay = Number(emp.base_salary) / workingDayCount;
  const hourly = perDay / 8;
  const overtimeHours = overtimeMinutes / 60;
  const overtimePay = Math.round(overtimeHours * hourly * 1.5);
  const deductions = Math.round(deductionUnits * perDay);
  const finalSalary = Math.max(0, Math.round(Number(emp.base_salary) - deductions + overtimePay));

  return {
    employeeId: emp.id,
    employeeName: emp.name,
    empCode: emp.emp_code,
    department: emp.department,
    baseSalary: Number(emp.base_salary),
    scheduledDays: scheduledDays.length,
    daysPresent: present,
    daysHalf: half,
    daysAbsent: absent,
    daysLeave: leave,
    daysIncomplete: incomplete,
    deductionUnits: Math.round(deductionUnits * 10) / 10,
    deductions,
    overtimePay,
    overtimeHours: Math.round(overtimeHours * 10) / 10,
    finalSalary,
    flagged: absent > 2 || incomplete > 0 || overtimeHours > 10,
  };
}

function nextDate(dateStr) {
  const d = new Date(`${dateOnly(dateStr)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function computeAllRows(tenantId, month) {
  const { start, end } = monthRange(month);
  const today = getISTDateStr();
  const effectiveEnd = end > today ? today : end;
  const effectiveDates = dateRange(start, effectiveEnd);

  const employeesRes = await query(
    `SELECT e.*,s.schedule FROM employees e
     LEFT JOIN shifts s ON e.shift_id=s.id
     WHERE e.tenant_id=$1 AND e.status='Active'`,
    [tenantId]
  );
  const attendanceRes = await query(
    `SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3`,
    [tenantId, start, end]
  );
  const leaveRes = await query(
    `SELECT employee_id,start_date,end_date,days_count,status,leave_type FROM leave_requests
     WHERE tenant_id=$1 AND status='Approved' AND start_date < $3 AND end_date >= $2`,
    [tenantId, start, end]
  );
  const approvalsRes = await query(
    'SELECT employee_id,status FROM payroll_approvals WHERE tenant_id=$1 AND period_month=$2',
    [tenantId, month]
  );
  const approvalByEmployee = {};
  approvalsRes.rows.forEach(r => { approvalByEmployee[r.employee_id] = r.status; });

  return employeesRes.rows.map(emp => ({
    ...computeRow(
      emp,
      attendanceRes.rows.filter(a => a.employee_id === emp.id),
      leaveRes.rows.filter(l => l.employee_id === emp.id),
      effectiveDates
    ),
    approvalStatus: approvalByEmployee[emp.id] || 'Pending',
  }));
}

router.get('/', async (req, res) => {
  const month = req.query.month || getISTMonthStr();
  if (!/^\d{4}-\d{2}$/.test(String(month)) || String(month) > getISTMonthStr()) return res.status(400).json({ error: 'Payroll month must be the current month or a completed past month.' });
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const ready = rows.filter(r => r.approvalStatus === 'Ready');
    const locked = await query('SELECT id FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2', [req.tenantId, month]);
    res.json({
      month,
      locked: locked.rows.length > 0,
      totalPayroll: ready.reduce((s, r) => s + r.finalSalary, 0),
      readyCount: ready.length,
      pendingCount: rows.length - ready.length,
      flaggedCount: rows.filter(r => r.flagged).length,
      rows,
    });
  } catch (err) {
    console.error('[Payroll Preview Error]', err);
    res.status(400).json({ error: err.message || 'Failed to compute payroll.' });
  }
});

router.put('/approve', requireRoles('owner', 'admin'), async (req, res) => {
  const { month, employeeIds, status } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(String(month || '')) || !Array.isArray(employeeIds) || !employeeIds.length) {
    return res.status(400).json({ error: 'month and a non-empty employeeIds array are required' });
  }
  if (!['Ready', 'Pending'].includes(status)) return res.status(400).json({ error: 'status must be "Ready" or "Pending"' });
  if (employeeIds.some(id => !isUuid(id))) return res.status(400).json({ error: 'employeeIds must contain valid UUIDs.' });
  if (new Set(employeeIds).size !== employeeIds.length) return res.status(400).json({ error: 'employeeIds must not contain duplicates.' });

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [req.tenantId]);

    const locked = await client.query(
      "SELECT id FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 AND status='Finalized' FOR UPDATE",
      [req.tenantId, month]
    );
    if (locked.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Payroll for this month is already finalized and locked.' });
    }

    const validIds = [];
    for (const id of employeeIds) {
      const valid = await client.query(
        `SELECT id FROM employees
         WHERE tenant_id=$1 AND status='Active' AND id=$2
         FOR UPDATE`,
        [req.tenantId, id]
      );
      if (!valid.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'One or more employees are invalid for this organization.' });
      }
      validIds.push(valid.rows[0].id);
    }

    for (const id of validIds) {
      await client.query(
        `INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,updated_at)
         VALUES($1,$2,$3,$4,NOW())
         ON CONFLICT(tenant_id,employee_id,period_month)
         DO UPDATE SET status=$4,updated_at=NOW()`,
        [req.tenantId, id, month, status]
      );
    }

    await client.query('COMMIT');
    await audit({
      tenantId: req.tenantId,
      userId: req.user.id,
      action: 'payroll.approval.updated',
      entityType: 'payroll',
      metadata: { month, employeeIds, status },
      ipAddress: req.ip,
    });
    return res.json({ updated: employeeIds.length, status });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    console.error('[Payroll Approve Error]', err);
    return res.status(500).json({ error: 'Failed to update payroll approval status.' });
  } finally {
    if (client) client.release();
  }
});

router.post('/run', requireRoles('owner', 'admin'), async (req, res) => {
  const month = req.body?.month || getISTMonthStr();
  if (!/^\d{4}-\d{2}$/.test(String(month))) return res.status(400).json({ error: 'Invalid payroll month.' });
  if (String(month) > getISTMonthStr()) return res.status(400).json({ error: 'Payroll cannot be finalized for a future month.' });

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [req.tenantId]);

    const existing = await client.query(
      'SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',
      [req.tenantId, month]
    );
    if (existing.rows.length && existing.rows[0].status === 'Finalized') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Payroll for this month is already finalized and locked.' });
    }

    const rows = await computeAllRows(req.tenantId, month);
    const ready = rows.filter(r => r.approvalStatus === 'Ready');
    const pending = rows.filter(r => r.approvalStatus !== 'Ready');
    if (!ready.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No payroll rows are marked Ready. Review and approve at least one employee first.' });
    }

    const total = ready.reduce((s, r) => s + r.finalSalary, 0);
    const result = await client.query(
      `INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at)
       VALUES($1,$2,$3,'Finalized',$4,NOW())
       ON CONFLICT(tenant_id,period_month)
       DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW()
       RETURNING *`,
      [req.tenantId, month, total, JSON.stringify(ready)]
    );

    await client.query('COMMIT');
    await audit({
      tenantId: req.tenantId,
      userId: req.user.id,
      action: 'payroll.finalized',
      entityType: 'payroll_run',
      entityId: result.rows[0].id,
      metadata: { month, paidCount: ready.length, pendingCount: pending.length, totalPayout: total },
      ipAddress: req.ip,
    });

    return res.json({
      payrollRun: result.rows[0],
      paidCount: ready.length,
      pendingCount: pending.length,
      pendingEmployees: pending.map(r => r.employeeName),
    });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    console.error('[Payroll Run Error]', err);
    return res.status(400).json({ error: err.message || 'Failed to run payroll.' });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
