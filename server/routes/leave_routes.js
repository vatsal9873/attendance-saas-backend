const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/', async (req, res) => {
  const { status, employeeId } = req.query;
  const conditions = ['l.tenant_id = $1'];
  const params = [req.tenantId];
  if (status && status !== 'All') { params.push(status); conditions.push(`l.status = $${params.length}`); }
  if (employeeId) { params.push(employeeId); conditions.push(`l.employee_id = $${params.length}`); }

  try {
    const leavesRes = await query(
      `SELECT l.*, e.name AS employee_name, e.emp_code, e.department
       FROM leave_requests l JOIN employees e ON l.employee_id = e.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.applied_on DESC, l.created_at DESC`,
      params
    );
    const leaveRequests = leavesRes.rows.map(r => ({
      ...r, type: r.leave_type, days: Number(r.days_count),
      employee: { name: r.employee_name, empCode: r.emp_code, department: r.department },
    }));
    res.json({ leaveRequests, total: leaveRequests.length });
  } catch (err) {
    console.error('[Get Leaves Error]', err);
    res.status(500).json({ error: 'Failed to fetch leave requests.' });
  }
});

router.post('/', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { employeeId, leaveType, type, startDate, endDate, daysCount, days, reason } = req.body || {};
  const finalType = leaveType || type;
  const finalDays = daysCount !== undefined ? daysCount : days;
  if (!employeeId || !finalType || !startDate || !endDate || !finalDays) {
    return res.status(400).json({ error: 'employeeId, type, startDate, endDate and days are required' });
  }
  try {
    const insertRes = await query(
      `INSERT INTO leave_requests (tenant_id, employee_id, leave_type, start_date, end_date, days_count, reason, status, applied_on)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Pending', $8) RETURNING *`,
      [req.tenantId, employeeId, finalType, startDate, endDate, Number(finalDays) || 1, reason || '', getISTDateStr()]
    );
    res.status(201).json({ leaveRequest: insertRes.rows[0] });
  } catch (err) {
    console.error('[Create Leave Error]', err);
    res.status(500).json({ error: 'Failed to submit leave request.' });
  }
});

async function setStatus(req, res, status) {
  try {
    const updateRes = await query(
      `UPDATE leave_requests SET status = $1, reviewed_by = $2, reviewed_at = NOW() WHERE id = $3 AND tenant_id = $4 RETURNING *`,
      [status, req.user.id, req.params.id, req.tenantId]
    );
    if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Leave request not found.' });
    const leave = updateRes.rows[0];

    if (status === 'Approved') {
      const start = new Date(leave.start_date);
      const end = new Date(leave.end_date);
      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const dateStr = d.toISOString().split('T')[0];
        await query(
          `INSERT INTO daily_attendance (tenant_id, employee_id, work_date, status, updated_at)
           VALUES ($1, $2, $3, 'On Leave', NOW())
           ON CONFLICT (tenant_id, employee_id, work_date) DO UPDATE SET status = 'On Leave', updated_at = NOW()`,
          [req.tenantId, leave.employee_id, dateStr]
        );
      }
      // Reflect the approved days against the employee's leave balance, matching the type.
      // Computed in JS and written back as a full object rather than via jsonb_set, so this
      // works identically regardless of which Postgres-compatible engine is behind `query`.
      const key = /sick/i.test(leave.leave_type) ? 'sick' : /casual/i.test(leave.leave_type) ? 'casual' : /paid/i.test(leave.leave_type) ? 'paid' : null;
      if (key) {
        const empRes = await query('SELECT leave_balances FROM employees WHERE id = $1', [leave.employee_id]);
        if (empRes.rows.length > 0) {
          const balances = empRes.rows[0].leave_balances || {};
          if (balances[key]) balances[key].used = Number(balances[key].used || 0) + Number(leave.days_count);
          await query('UPDATE employees SET leave_balances = $1 WHERE id = $2', [JSON.stringify(balances), leave.employee_id]);
        }
      }
    }
    res.json({ leaveRequest: leave });
  } catch (err) {
    console.error('[Update Leave Status Error]', err);
    res.status(500).json({ error: 'Failed to update leave request.' });
  }
}

router.patch('/:id/status', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { status } = req.body || {};
  if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ error: 'Status must be either "Approved" or "Rejected".' });
  await setStatus(req, res, status);
});

router.post('/:id/approve', requireRoles('owner', 'admin', 'manager'), (req, res) => setStatus(req, res, 'Approved'));
router.post('/:id/reject', requireRoles('owner', 'admin', 'manager'), (req, res) => setStatus(req, res, 'Rejected'));

module.exports = router;
