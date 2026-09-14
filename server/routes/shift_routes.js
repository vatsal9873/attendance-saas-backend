const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/', async (req, res) => {
  try {
    const shiftsRes = await query(
      `SELECT s.id, s.tenant_id, s.name, s.schedule AS days, s.grace_period_minutes
       FROM shifts s WHERE s.tenant_id = $1 ORDER BY s.created_at ASC`,
      [req.tenantId]
    );
    const employeesRes = await query('SELECT shift_id FROM employees WHERE tenant_id = $1', [req.tenantId]);
    const countsByShift = {};
    employeesRes.rows.forEach(e => { if (e.shift_id) countsByShift[e.shift_id] = (countsByShift[e.shift_id] || 0) + 1; });
    const shifts = shiftsRes.rows.map(s => ({ ...s, assigned_employee_count: countsByShift[s.id] || 0 }));
    res.json({ shifts, total: shifts.length });
  } catch (err) {
    console.error('[Get Shifts Error]', err);
    res.status(500).json({ error: 'Failed to fetch shifts.' });
  }
});

router.post('/', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { name, days, gracePeriodMinutes = 10 } = req.body || {};
  if (!name || !days) return res.status(400).json({ error: 'name and days are required' });
  try {
    const insertRes = await query(
      `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule) VALUES ($1, $2, $3, $4)
       RETURNING id, tenant_id, name, schedule AS days, grace_period_minutes`,
      [req.tenantId, name.trim(), Number(gracePeriodMinutes), JSON.stringify(days)]
    );
    res.status(201).json({ shift: insertRes.rows[0] });
  } catch (err) {
    console.error('[Create Shift Error]', err);
    res.status(500).json({ error: 'Failed to create shift.' });
  }
});

router.put('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { name, days, gracePeriodMinutes } = req.body || {};
  try {
    const updateRes = await query(
      `UPDATE shifts SET name = COALESCE($1, name), grace_period_minutes = COALESCE($2, grace_period_minutes),
              schedule = COALESCE($3, schedule), updated_at = NOW()
       WHERE id = $4 AND tenant_id = $5
       RETURNING id, tenant_id, name, schedule AS days, grace_period_minutes`,
      [name, gracePeriodMinutes !== undefined ? Number(gracePeriodMinutes) : null, days ? JSON.stringify(days) : null, req.params.id, req.tenantId]
    );
    if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Shift not found.' });
    res.json({ shift: updateRes.rows[0] });
  } catch (err) {
    console.error('[Update Shift Error]', err);
    res.status(500).json({ error: 'Failed to update shift.' });
  }
});

router.delete('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const assignedRes = await query('SELECT COUNT(*)::int AS count FROM employees WHERE shift_id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (assignedRes.rows[0].count > 0) {
      return res.status(400).json({ error: `Cannot delete: ${assignedRes.rows[0].count} employee(s) are still assigned to this shift. Reassign them first.` });
    }
    const delRes = await query('DELETE FROM shifts WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.tenantId]);
    if (delRes.rows.length === 0) return res.status(404).json({ error: 'Shift not found.' });
    res.status(204).end();
  } catch (err) {
    console.error('[Delete Shift Error]', err);
    res.status(500).json({ error: 'Failed to delete shift.' });
  }
});

module.exports = router;
