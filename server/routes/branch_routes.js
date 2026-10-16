const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { audit } = require('../services/audit_service');

const router = express.Router();
router.use(verifyToken, tenantContext);
const clean = (v) => typeof v === 'string' ? v.trim() : '';

router.get('/', async (req, res) => {
  try {
    const r = await query(`
      SELECT b.id,b.tenant_id,b.name,b.code,b.address,b.is_active AS "isActive",
             b.created_at AS "createdAt",b.updated_at AS "updatedAt",COUNT(e.id)::int AS "employeeCount"
      FROM branches b
      LEFT JOIN employees e ON e.branch_id=b.id AND e.status='Active' AND e.tenant_id=b.tenant_id
      WHERE b.tenant_id=$1
      GROUP BY b.id ORDER BY b.created_at DESC`, [req.tenantId]);
    res.json({ branches: r.rows, total: r.rows.length });
  } catch (e) {
    console.error('[List Branches Error]', e);
    res.status(500).json({ error: 'Failed to load branches.' });
  }
});

router.post('/', requireRoles('owner', 'admin'), async (req, res) => {
  const name = clean(req.body?.name);
  const code = clean(req.body?.code).toUpperCase();
  const address = typeof req.body?.address === 'string' ? req.body.address.trim() : null;
  if (!name || !code) return res.status(400).json({ error: 'Branch name and code are required.' });
  if (name.length > 255) return res.status(400).json({ error: 'Branch name must be 255 characters or fewer.' });
  if (!/^[A-Z0-9_-]{2,50}$/.test(code)) return res.status(400).json({ error: 'Branch code must be 2-50 characters using letters, numbers, hyphen, or underscore.' });
  try {
    const duplicate = await query('SELECT id FROM branches WHERE tenant_id=$1 AND LOWER(name)=LOWER($2)', [req.tenantId, name]);
    if (duplicate.rows.length) return res.status(409).json({ error: 'A branch with this name already exists in this organization.' });
    const r = await query(`INSERT INTO branches(tenant_id,name,code,address) VALUES($1,$2,$3,$4) RETURNING id,tenant_id,name,code,address,is_active AS "isActive",created_at AS "createdAt",updated_at AS "updatedAt"`, [req.tenantId, name, code, address || null]);
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'branch.created', entityType: 'branch', entityId: r.rows[0].id });
    res.status(201).json({ branch: r.rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Branch code already exists in this organization.' });
    console.error('[Create Branch Error]', e); res.status(500).json({ error: 'Failed to create branch.' });
  }
});

router.put('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  const has = (key) => Object.prototype.hasOwnProperty.call(req.body || {}, key);
  const name = has('name') ? clean(req.body.name) : null;
  const code = has('code') ? clean(req.body.code).toUpperCase() : null;
  const address = has('address') ? (typeof req.body.address === 'string' ? req.body.address.trim() : null) : null;
  const isActive = has('isActive') ? req.body.isActive : null;
  if (has('name') && !name) return res.status(400).json({ error: 'Branch name cannot be empty.' });
  if (has('code') && !/^[A-Z0-9_-]{2,50}$/.test(code)) return res.status(400).json({ error: 'Branch code must be 2-50 characters using letters, numbers, hyphen, or underscore.' });
  if (has('isActive') && typeof isActive !== 'boolean') return res.status(400).json({ error: 'isActive must be true or false.' });
  try {
    if (name) {
      const dup = await query('SELECT id FROM branches WHERE tenant_id=$1 AND LOWER(name)=LOWER($2) AND id<>$3', [req.tenantId, name, req.params.id]);
      if (dup.rows.length) return res.status(409).json({ error: 'A branch with this name already exists in this organization.' });
    }
    const r = await query(`UPDATE branches SET name=COALESCE($1,name), code=COALESCE($2,code), address=CASE WHEN $3::boolean THEN $4 ELSE address END, is_active=COALESCE($5,is_active), updated_at=NOW() WHERE id=$6 AND tenant_id=$7 RETURNING id,tenant_id,name,code,address,is_active AS "isActive",created_at AS "createdAt",updated_at AS "updatedAt"`, [name, code, has('address'), address, isActive, req.params.id, req.tenantId]);
    if (!r.rows.length) return res.status(404).json({ error: 'Branch not found.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: isActive === false ? 'branch.deactivated' : 'branch.updated', entityType: 'branch', entityId: r.rows[0].id });
    res.json({ branch: r.rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Branch code already exists in this organization.' });
    console.error('[Update Branch Error]', e); res.status(500).json({ error: 'Failed to update branch.' });
  }
});


router.delete('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const existing = await query(`
      SELECT b.id,b.name,
        (SELECT COUNT(*)::int FROM employees e WHERE e.tenant_id=b.tenant_id AND e.branch_id=b.id) AS employee_count,
        (SELECT COUNT(*)::int FROM devices d WHERE d.tenant_id=b.tenant_id AND d.branch_id=b.id) AS device_count,
        (SELECT COUNT(*)::int FROM company_holidays h WHERE h.tenant_id=b.tenant_id AND h.branch_id=b.id) AS holiday_count
      FROM branches b WHERE b.id=$1 AND b.tenant_id=$2
    `, [req.params.id, req.tenantId]);
    if (!existing.rows.length) return res.status(404).json({ error: 'Branch not found.' });
    const branch = existing.rows[0];
    const employeeCount = Number(branch.employee_count || 0);
    const deviceCount = Number(branch.device_count || 0);
    const holidayCount = Number(branch.holiday_count || 0);
    if (employeeCount || deviceCount || holidayCount) {
      return res.status(409).json({
        error: `This branch still has ${employeeCount} employee(s), ${deviceCount} device(s), and ${holidayCount} branch holiday(s). Reassign them or deactivate the branch before deleting it.`,
        employeeCount, deviceCount, holidayCount
      });
    }
    const deleted = await query('DELETE FROM branches WHERE id=$1 AND tenant_id=$2 RETURNING id,name', [req.params.id, req.tenantId]);
    if (!deleted.rows.length) return res.status(404).json({ error: 'Branch not found.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'branch.deleted', entityType: 'branch', entityId: deleted.rows[0].id, metadata: { name: deleted.rows[0].name }, ipAddress: req.ip });
    return res.json({ message: 'Branch deleted successfully.' });
  } catch (e) {
    if (e.code === '23503') return res.status(409).json({ error: 'This branch is still referenced by records. Reassign those records before deleting it.' });
    console.error('[Delete Branch Error]', e);
    return res.status(500).json({ error: 'Failed to delete branch.' });
  }
});
\nmodule.exports = router;
