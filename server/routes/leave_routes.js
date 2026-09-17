const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

const LEAVE_TYPES = new Set(['Sick Leave', 'Casual Leave', 'Paid Leave', 'Unpaid Leave']);
const BALANCE_KEYS = { 'Sick Leave': 'sick', 'Casual Leave': 'casual', 'Paid Leave': 'paid' };

function parseDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
  const [y, m, d] = String(value).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== value ? null : dt;
}
function inclusiveDays(start, end) { return Math.round((end - start) / 86400000) + 1; }

function normalizeLeaveBalances(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

router.get('/', async (req, res) => {
  const { status, employeeId } = req.query;
  const conditions = ['l.tenant_id = $1'];
  const params = [req.tenantId];
  if (status && status !== 'All') { params.push(status); conditions.push(`l.status = $${params.length}`); }
  if (employeeId) { params.push(employeeId); conditions.push(`l.employee_id = $${params.length}`); }
  try {
    const leavesRes = await query(`SELECT l.*, e.name AS employee_name, e.emp_code, e.department
      FROM leave_requests l JOIN employees e ON l.employee_id = e.id
      WHERE ${conditions.join(' AND ')} ORDER BY l.applied_on DESC, l.created_at DESC`, params);
    const leaveRequests = leavesRes.rows.map(r => ({ ...r, type: r.leave_type, days: Number(r.days_count), employee: { name: r.employee_name, empCode: r.emp_code, department: r.department } }));
    res.json({ leaveRequests, total: leaveRequests.length });
  } catch (err) { console.error('[Get Leaves Error]', err); res.status(500).json({ error: 'Failed to fetch leave requests.' }); }
});

router.post('/', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { employeeId, leaveType, type, startDate, endDate, daysCount, days, reason } = req.body || {};
  const finalType = leaveType || type;
  const finalDays = Number(daysCount !== undefined ? daysCount : days);
  const start = parseDateOnly(startDate); const end = parseDateOnly(endDate);
  if (!employeeId || !LEAVE_TYPES.has(finalType) || !start || !end || end < start || !Number.isFinite(finalDays) || finalDays <= 0) {
    return res.status(400).json({ error: 'Provide a valid employee, leave type, start date, end date and positive number of days.' });
  }
  const calendarDays = inclusiveDays(start, end);
  if (!Number.isInteger(calendarDays) || finalDays !== calendarDays) return res.status(400).json({ error: `Leave days must exactly match the selected date range (${calendarDays} day(s)).` });
  try {
    const empRes = await query('SELECT id, status, leave_balances FROM employees WHERE id = $1 AND tenant_id = $2', [employeeId, req.tenantId]);
    if (!empRes.rows.length) return res.status(404).json({ error: 'Employee not found in this organization.' });
    if (empRes.rows[0].status !== 'Active') return res.status(400).json({ error: 'Leave can only be requested for an active employee.' });

    const overlapRes = await query(`SELECT id FROM leave_requests
      WHERE tenant_id = $1 AND employee_id = $2 AND status IN ('Pending','Approved')
      AND start_date <= $4::date AND end_date >= $3::date LIMIT 1`, [req.tenantId, employeeId, startDate, endDate]);
    if (overlapRes.rows.length) return res.status(409).json({ error: 'This employee already has a pending or approved leave overlapping these dates.' });

    const key = BALANCE_KEYS[finalType];
    if (key) {
      const balances = normalizeLeaveBalances(empRes.rows[0].leave_balances);
      const balance = balances[key];
      const available = Number(balance?.total || 0) - Number(balance?.used || 0);
      if (finalDays > available) return res.status(400).json({ error: `Insufficient ${finalType} balance. Available: ${available} day(s).` });
    }
    const insertRes = await query(`INSERT INTO leave_requests
      (tenant_id, employee_id, leave_type, start_date, end_date, days_count, reason, status, applied_on)
      VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,'Pending',$8::date) RETURNING *`,
      [req.tenantId, employeeId, finalType, startDate, endDate, finalDays, String(reason || '').trim(), getISTDateStr()]);
    res.status(201).json({ leaveRequest: insertRes.rows[0] });
  } catch (err) { console.error('[Create Leave Error]', err); res.status(500).json({ error: 'Failed to submit leave request.' }); }
});

async function setStatus(req, res, status) {
  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT * FROM leave_requests WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
      [req.params.id, req.tenantId]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Leave request not found.' });
    }
    const existing = existingRes.rows[0];
    if (existing.status === status) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Leave request is already ${status}.` });
    }
    if (existing.status !== 'Pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Only pending leave requests can be approved or rejected.' });
    }

    if (status === 'Approved') {
      const key = BALANCE_KEYS[existing.leave_type];
      if (key) {
        const empRes = await client.query(
          'SELECT leave_balances FROM employees WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
          [existing.employee_id, req.tenantId]
        );
        if (!empRes.rows.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Employee not found.' });
        }
        const balances = normalizeLeaveBalances(empRes.rows[0].leave_balances);
        const item = balances[key] || { total: 0, used: 0 };
        const available = Number(item.total || 0) - Number(item.used || 0);
        if (Number(existing.days_count) > available) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: `Insufficient ${existing.leave_type} balance. Available: ${available} day(s).` });
        }
        item.used = Number(item.used || 0) + Number(existing.days_count);
        balances[key] = item;
        await client.query(
          'UPDATE employees SET leave_balances = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3',
          [JSON.stringify(balances), existing.employee_id, req.tenantId]
        );
      }

      const startValue = existing.start_date instanceof Date ? existing.start_date.toISOString().slice(0, 10) : String(existing.start_date).slice(0, 10);
      const endValue = existing.end_date instanceof Date ? existing.end_date.toISOString().slice(0, 10) : String(existing.end_date).slice(0, 10);
      const start = parseDateOnly(startValue);
      const end = parseDateOnly(endValue);
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const dateStr = d.toISOString().slice(0, 10);
        await client.query(`INSERT INTO daily_attendance (tenant_id, employee_id, work_date, status, updated_at)
          VALUES ($1,$2,$3::date,'On Leave',NOW())
          ON CONFLICT (tenant_id,employee_id,work_date) DO UPDATE SET
            status = CASE WHEN daily_attendance.status IN ('Absent','Off','On Leave') THEN 'On Leave' ELSE daily_attendance.status END,
            updated_at = NOW()`, [req.tenantId, existing.employee_id, dateStr]);
      }
    }

    const updateRes = await client.query(`UPDATE leave_requests SET status=$1, reviewed_by=$2, reviewed_at=NOW()
      WHERE id=$3 AND tenant_id=$4 AND status='Pending' RETURNING *`, [status, req.user.id, req.params.id, req.tenantId]);
    if (!updateRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Leave request was changed by another user. Refresh and try again.' });
    }

    await client.query('COMMIT');
    return res.json({ leaveRequest: updateRes.rows[0] });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    console.error('[Update Leave Status Error]', err);
    return res.status(500).json({ error: 'Failed to update leave request.' });
  } finally {
    if (client) client.release();
  }
}

router.patch('/:id/status', requireRoles('owner','admin','manager'), async (req,res) => {
  const { status } = req.body || {};
  if (!['Approved','Rejected'].includes(status)) return res.status(400).json({ error: 'Status must be either "Approved" or "Rejected".' });
  await setStatus(req,res,status);
});
router.post('/:id/approve', requireRoles('owner','admin','manager'), (req,res) => setStatus(req,res,'Approved'));
router.post('/:id/reject', requireRoles('owner','admin','manager'), (req,res) => setStatus(req,res,'Rejected'));
module.exports = router;
