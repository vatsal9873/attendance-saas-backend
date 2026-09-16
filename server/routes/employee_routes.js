const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkEmployeeQuota } = require('../middleware/quota_guard');
const { audit } = require('../services/audit_service');
const { formatISTTime } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

async function validateForeignKeys({ tenantId, shiftId, assignedDeviceId, branchId }) {
  if (shiftId) {
    const r = await query('SELECT id FROM shifts WHERE id = $1 AND tenant_id = $2', [shiftId, tenantId]);
    if (!r.rows.length) return 'Selected shift does not belong to this organization.';
  }
  if (assignedDeviceId) {
    const r = await query('SELECT id FROM devices WHERE id = $1 AND tenant_id = $2', [assignedDeviceId, tenantId]);
    if (!r.rows.length) return 'Selected device does not belong to this organization.';
  }
  if (branchId) {
    const r = await query('SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE', [branchId, tenantId]);
    if (!r.rows.length) return 'Selected branch does not belong to this organization or is inactive.';
  }
  return null;
}

router.get('/', async (req, res) => {
  try {
    const employeesRes = await query(
      `SELECT e.*, s.name AS shift_name, d.name AS assigned_device_name, b.name AS branch_name, b.code AS branch_code
       FROM employees e
       LEFT JOIN shifts s ON e.shift_id = s.id
       LEFT JOIN devices d ON e.assigned_device_id = d.id
       LEFT JOIN branches b ON e.branch_id = b.id
       WHERE e.tenant_id = $1
       ORDER BY e.created_at DESC`,
      [req.tenantId]
    );
    const lastPunchRes = await query(
      `SELECT employee_id, work_date, first_in FROM daily_attendance
       WHERE tenant_id = $1 AND first_in IS NOT NULL ORDER BY work_date DESC`,
      [req.tenantId]
    );
    const lastCheckInByEmployee = {};
    for (const row of lastPunchRes.rows) {
      if (!lastCheckInByEmployee[row.employee_id]) {
        lastCheckInByEmployee[row.employee_id] = `${row.work_date.toISOString().slice(0, 10)} ${formatISTTime(row.first_in)}`;
      }
    }
    const employees = employeesRes.rows.map(e => ({ ...e, last_check_in: lastCheckInByEmployee[e.id] || null }));
    res.json({ employees, total: employees.length });
  } catch (err) {
    console.error('[Get Employees Error]', err);
    res.status(500).json({ error: 'Failed to fetch employees.' });
  }
});

router.post('/', requireRoles('owner', 'admin', 'manager'), checkEmployeeQuota, async (req, res) => {
  const { empCode, name, email, phone, department, role, baseSalary = 0, shiftId, assignedDeviceId, biometricPin, branchId } = req.body || {};
  if (!name || !department || !role || baseSalary === undefined || Number(baseSalary) < 0) {
    return res.status(400).json({ error: 'name, department, role, and a non-negative baseSalary are required' });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return res.status(400).json({ error: 'Please provide a valid email address.' });
  if (biometricPin !== undefined && biometricPin !== null && String(biometricPin).trim() === '') return res.status(400).json({ error: 'biometricPin cannot be empty.' });
  if (biometricPin && !/^\d{1,20}$/.test(String(biometricPin).trim())) return res.status(400).json({ error: 'Biometric PIN must contain digits only.' });

  try {
    const foreignKeyError = await validateForeignKeys({ tenantId: req.tenantId, shiftId, assignedDeviceId, branchId });
    if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

    let finalEmpCode = empCode ? empCode.trim() : null;
    if (!finalEmpCode) {
      const countRes = await query('SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1', [req.tenantId]);
      finalEmpCode = `EMP-${String(1000 + countRes.rows[0].count + 1)}`;
    }
    const insertRes = await query(
      `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, shift_id, assigned_device_id, biometric_pin, branch_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Active')
       RETURNING *`,
      [req.tenantId, finalEmpCode, name.trim(), email ? email.trim() : null, phone || null, department, role,
       Number(baseSalary) || 0, shiftId || null, assignedDeviceId || null, biometricPin ? String(biometricPin).trim() : finalEmpCode, branchId || null]
    );
    res.status(201).json({ employee: insertRes.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Employee code or biometric PIN already exists in this organization.' });
    console.error('[Create Employee Error]', err);
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

router.put('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const fieldMap = {
    name: 'name', email: 'email', phone: 'phone', department: 'department', role: 'role',
    baseSalary: 'base_salary', shiftId: 'shift_id', assignedDeviceId: 'assigned_device_id',
    biometricPin: 'biometric_pin', branchId: 'branch_id', status: 'status',
  };
  const sets = [];
  const params = [];
  for (const [bodyKey, column] of Object.entries(fieldMap)) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, bodyKey)) {
      if (bodyKey === 'baseSalary' && (!Number.isFinite(Number(req.body[bodyKey])) || Number(req.body[bodyKey]) < 0)) {
        return res.status(400).json({ error: 'Base salary must be a non-negative number.' });
      }
      if (bodyKey === 'biometricPin' && req.body[bodyKey] && !/^\d{1,20}$/.test(String(req.body[bodyKey]).trim())) {
        return res.status(400).json({ error: 'Biometric PIN must contain digits only.' });
      }
      params.push(bodyKey === 'baseSalary' ? Number(req.body[bodyKey]) : req.body[bodyKey]);
      sets.push(`${column} = $${params.length}`);
    }
  }
  if (sets.length === 0) return res.status(400).json({ error: 'No fields to update.' });

  const foreignKeyError = await validateForeignKeys({
    tenantId: req.tenantId,
    shiftId: Object.prototype.hasOwnProperty.call(req.body || {}, 'shiftId') ? req.body.shiftId : null,
    assignedDeviceId: Object.prototype.hasOwnProperty.call(req.body || {}, 'assignedDeviceId') ? req.body.assignedDeviceId : null,
    branchId: Object.prototype.hasOwnProperty.call(req.body || {}, 'branchId') ? req.body.branchId : null,
  });
  if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

  sets.push('updated_at = NOW()');
  params.push(req.params.id, req.tenantId);

  try {
    const updateRes = await query(
      `UPDATE employees SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND tenant_id = $${params.length} RETURNING *`,
      params
    );
    if (updateRes.rows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
    res.json({ employee: updateRes.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Employee code or biometric PIN already exists in this organization.' });
    console.error('[Update Employee Error]', err);
    res.status(500).json({ error: 'Failed to update employee.' });
  }
});

router.delete('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const archiveRes = await query(`UPDATE employees SET status = 'Inactive', updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING id, status`, [req.params.id, req.tenantId]);
    if (archiveRes.rows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.archived', entityType: 'employee', entityId: archiveRes.rows[0].id });
    res.json({ message: 'Employee archived successfully. Attendance history was preserved.', employee: archiveRes.rows[0] });
  } catch (err) {
    console.error('[Archive Employee Error]', err);
    res.status(500).json({ error: 'Failed to archive employee.' });
  }
});

module.exports = router;
