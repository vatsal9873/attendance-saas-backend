const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();

router.use(verifyToken, tenantContext);

// 1. List Leave Requests
router.get('/', async (req, res) => {
  try {
    const leavesRes = await query(
      `SELECT l.*, 
              e.name AS employee_name, e.emp_code, e.department,
              u.name AS reviewer_name
       FROM leave_requests l
       JOIN employees e ON l.employee_id = e.id
       LEFT JOIN users u ON l.reviewed_by = u.id
       WHERE l.tenant_id = $1
       ORDER BY l.applied_on DESC, l.created_at DESC`,
      [req.tenantId]
    );

    res.json(leavesRes.rows);
  } catch (err) {
    console.error('[Get Leaves Error]', err);
    res.status(500).json({ error: 'Failed to fetch leave requests.' });
  }
});

// 2. Submit Leave Request
router.post('/', async (req, res) => {
  const { employeeId, leaveType, startDate, endDate, daysCount, reason } = req.body;

  if (!employeeId || !leaveType || !startDate || !endDate) {
    return res.status(400).json({ error: 'employeeId, leaveType, startDate, and endDate are required.' });
  }

  try {
    const insertRes = await query(
      `INSERT INTO leave_requests (
         tenant_id, employee_id, leave_type, start_date, end_date, days_count, reason, status, applied_on
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Pending', CURRENT_DATE)
       RETURNING *`,
      [
        req.tenantId,
        employeeId,
        leaveType,
        startDate,
        endDate,
        Number(daysCount) || 1,
        reason || ''
      ]
    );

    res.status(201).json(insertRes.rows[0]);
  } catch (err) {
    console.error('[Create Leave Error]', err);
    res.status(500).json({ error: 'Failed to submit leave request.' });
  }
});

// 3. Approve or Reject Leave Request (Requires Manager, Admin, or Owner)
router.patch('/:id/status', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { id } = req.params;
  const { status } = req.body; // 'Approved' or 'Rejected'

  if (!['Approved', 'Rejected'].includes(status)) {
    return res.status(400).json({ error: 'Status must be either "Approved" or "Rejected".' });
  }

  try {
    const updateRes = await query(
      `UPDATE leave_requests
       SET status = $1, reviewed_by = $2, reviewed_at = NOW()
       WHERE id = $3 AND tenant_id = $4
       RETURNING *`,
      [status, req.user.id, id, req.tenantId]
    );

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Leave request not found.' });
    }

    const leave = updateRes.rows[0];

    // If approved, mark daily_attendance as 'On Leave' for the leave date range
    if (status === 'Approved') {
      const start = new Date(leave.start_date);
      const end = new Date(leave.end_date);

      for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
        const dateStr = d.toISOString().split('T')[0];
        await query(
          `INSERT INTO daily_attendance (tenant_id, employee_id, work_date, status, updated_at)
           VALUES ($1, $2, $3, 'On Leave', NOW())
           ON CONFLICT (tenant_id, employee_id, work_date)
           DO UPDATE SET status = 'On Leave', updated_at = NOW()`,
          [req.tenantId, leave.employee_id, dateStr]
        );
      }
    }

    res.json(leave);
  } catch (err) {
    console.error('[Update Leave Status Error]', err);
    res.status(500).json({ error: 'Failed to update leave request.' });
  }
});

module.exports = router;
