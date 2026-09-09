const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();

router.use(verifyToken, tenantContext);

// List shifts
router.get('/', async (req, res) => {
  try {
    const shiftsRes = await query(
      `SELECT s.*, 
              (SELECT COUNT(*)::int FROM employees WHERE shift_id = s.id) AS assigned_employee_count
       FROM shifts s
       WHERE s.tenant_id = $1
       ORDER BY s.created_at ASC`,
      [req.tenantId]
    );
    res.json(shiftsRes.rows);
  } catch (err) {
    console.error('[Get Shifts Error]', err);
    res.status(500).json({ error: 'Failed to fetch shifts.' });
  }
});

// Create shift
router.post('/', async (req, res) => {
  const { name, gracePeriodMinutes = 10, schedule } = req.body;

  if (!name || !schedule) {
    return res.status(400).json({ error: 'Shift name and day schedule are required.' });
  }

  try {
    const insertRes = await query(
      `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [req.tenantId, name.trim(), Number(gracePeriodMinutes), typeof schedule === 'string' ? schedule : JSON.stringify(schedule)]
    );
    res.status(201).json(insertRes.rows[0]);
  } catch (err) {
    console.error('[Create Shift Error]', err);
    res.status(500).json({ error: 'Failed to create shift.' });
  }
});

// Update shift
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, gracePeriodMinutes, schedule } = req.body;

  try {
    const updateRes = await query(
      `UPDATE shifts
       SET name = COALESCE($1, name),
           grace_period_minutes = COALESCE($2, grace_period_minutes),
           schedule = COALESCE($3, schedule),
           updated_at = NOW()
       WHERE id = $4 AND tenant_id = $5
       RETURNING *`,
      [
        name,
        gracePeriodMinutes !== undefined ? Number(gracePeriodMinutes) : null,
        schedule ? (typeof schedule === 'string' ? schedule : JSON.stringify(schedule)) : null,
        id,
        req.tenantId
      ]
    );

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Shift not found.' });
    }

    res.json(updateRes.rows[0]);
  } catch (err) {
    console.error('[Update Shift Error]', err);
    res.status(500).json({ error: 'Failed to update shift.' });
  }
});

// Delete shift (blocks if employees are currently assigned)
router.delete('/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const assignedRes = await query(
      'SELECT COUNT(*)::int AS count FROM employees WHERE shift_id = $1 AND tenant_id = $2',
      [id, req.tenantId]
    );

    if (assignedRes.rows[0].count > 0) {
      return res.status(400).json({
        error: `Cannot delete shift. ${assignedRes.rows[0].count} employees are currently assigned to it. Reassign them first.`
      });
    }

    const delRes = await query('DELETE FROM shifts WHERE id = $1 AND tenant_id = $2 RETURNING id', [id, req.tenantId]);
    if (delRes.rows.length === 0) {
      return res.status(404).json({ error: 'Shift not found.' });
    }

    res.json({ message: 'Shift deleted successfully.' });
  } catch (err) {
    console.error('[Delete Shift Error]', err);
    res.status(500).json({ error: 'Failed to delete shift.' });
  }
});

module.exports = router;
