const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validateDays(days) {
  if (!days || typeof days !== 'object' || Array.isArray(days)) return 'days must be an object.';
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  let workingDays = 0;

  for (const key of keys) {
    const cfg = days[key];
    if (!cfg || cfg.working !== true) continue;
    if (cfg.offWeeks !== undefined && (!Array.isArray(cfg.offWeeks) || cfg.offWeeks.some(v => ![1,2,3,4].includes(Number(v))))) return `${key} offWeeks must contain only 1, 2, 3 or 4.`;
    workingDays += 1;
    if (!TIME_RE.test(String(cfg.start || '')) || !TIME_RE.test(String(cfg.end || ''))) {
      return `${key} must have valid 24-hour start and end times (HH:MM).`;
    }
    if (cfg.start === cfg.end) return `${key} start and end times cannot be the same.`;
    if (cfg.isHalfDay && cfg.end < cfg.start) return `${key} half-day cannot cross midnight.`;
  }

  if (workingDays === 0) return 'At least one working day is required.';
  return null;
}

async function duplicateName(name, tenantId, excludeId = null) {
  if (excludeId) {
    const result = await query(
      `SELECT id FROM shifts
       WHERE tenant_id = $1 AND LOWER(name) = LOWER($2)
         AND id <> $3
       LIMIT 1`,
      [tenantId, name, excludeId]
    );
    return result.rows.length > 0;
  }
  const result = await query(
    `SELECT id FROM shifts
     WHERE tenant_id = $1 AND LOWER(name) = LOWER($2)
     LIMIT 1`,
    [tenantId, name]
  );
  return result.rows.length > 0;
}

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

router.post('/', requireRoles('owner'), async (req, res) => {
  const { name, days, gracePeriodMinutes = 10 } = req.body || {};
  const cleanName = String(name || '').trim();
  if (!cleanName || !days) return res.status(400).json({ error: 'Shift name and schedule are required.' });
  if (cleanName.length > 100) return res.status(400).json({ error: 'Shift name must be 100 characters or fewer.' });
  const daysError = validateDays(days);
  if (daysError) return res.status(400).json({ error: daysError });
  const grace = Number(gracePeriodMinutes);
  if (!Number.isInteger(grace) || grace < 0 || grace > 240) return res.status(400).json({ error: 'Grace period must be between 0 and 240 minutes.' });

  try {
    if (await duplicateName(cleanName, req.tenantId, null)) return res.status(409).json({ error: 'A shift with this name already exists.' });
    const insertRes = await query(
      `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule) VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [req.tenantId, cleanName, grace, JSON.stringify(days)]
    );
    const createdRes = await query(
      `SELECT id, tenant_id, name, schedule AS days, grace_period_minutes
       FROM shifts WHERE id = $1 AND tenant_id = $2`,
      [insertRes.rows[0].id, req.tenantId]
    );
    res.status(201).json({ shift: createdRes.rows[0] });
  } catch (err) {
    console.error('[Create Shift Error]', err);
    if (err.code === '23505') return res.status(409).json({ error: 'A shift with this name already exists.' });
    res.status(500).json({
      error: 'Failed to create shift.',
      ...(process.env.NODE_ENV === 'test' ? { detail: err.message } : {}),
    });
  }
});

router.put('/:id', requireRoles('owner'), async (req, res) => {
  const { name, days, gracePeriodMinutes } = req.body || {};
  const cleanName = name === undefined ? undefined : String(name).trim();
  if (cleanName !== undefined && !cleanName) return res.status(400).json({ error: 'Shift name cannot be empty.' });
  if (cleanName && cleanName.length > 100) return res.status(400).json({ error: 'Shift name must be 100 characters or fewer.' });
  if (days !== undefined) {
    const daysError = validateDays(days);
    if (daysError) return res.status(400).json({ error: daysError });
  }
  let grace = null;
  if (gracePeriodMinutes !== undefined) {
    grace = Number(gracePeriodMinutes);
    if (!Number.isInteger(grace) || grace < 0 || grace > 240) return res.status(400).json({ error: 'Grace period must be between 0 and 240 minutes.' });
  }

  try {
    if (cleanName && await duplicateName(cleanName, req.tenantId, req.params.id)) return res.status(409).json({ error: 'A shift with this name already exists.' });
    const updateRes = await query(
      `UPDATE shifts SET name = COALESCE($1, name), grace_period_minutes = COALESCE($2, grace_period_minutes),
              schedule = COALESCE($3, schedule), updated_at = NOW()
       WHERE id = $4 AND tenant_id = $5
       RETURNING id`,
      [cleanName, grace, days ? JSON.stringify(days) : null, req.params.id, req.tenantId]
    );
    if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Shift not found.' });
    const updatedRes = await query(
      `SELECT id, tenant_id, name, schedule AS days, grace_period_minutes
       FROM shifts WHERE id = $1 AND tenant_id = $2`,
      [req.params.id, req.tenantId]
    );
    res.json({ shift: updatedRes.rows[0] });
  } catch (err) {
    console.error('[Update Shift Error]', err);
    if (err.code === '23505') return res.status(409).json({ error: 'A shift with this name already exists.' });
    res.status(500).json({ error: 'Failed to update shift.' });
  }
});

router.delete('/:id', requireRoles('owner'), async (req, res) => {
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
