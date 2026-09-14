const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkEmployeeQuota } = require('../middleware/quota_guard');
const { requireRoles } = require('../middleware/auth');
const { formatISTTime } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

// List employees — includes shift/device names, wrapped as { employees, total } to
// match the frontend's existing contract. Last check-in is computed in JS (not a
// correlated subquery) to keep this portable and simple.
router.get('/', async (req, res) => {
  try {
    const employeesRes = await query(
      `SELECT e.*, s.name AS shift_name, d.name AS assigned_device_name
       FROM employees e
       LEFT JOIN shifts s ON e.shift_id = s.id
       LEFT JOIN devices d ON e.assigned_device_id = d.id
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

// Create — empCode is auto-generated if the caller doesn't supply one (the existing
// Add Employee form doesn't ask for it).
router.post('/', requireRoles('owner', 'admin', 'manager'), checkEmployeeQuota, async (req, res) => {
  const { empCode, name, email, phone, department, role, baseSalary = 0, shiftId, assignedDeviceId, biometricPin } = req.body || {};
  if (!name || !department || !role || !baseSalary) {
    return res.status(400).json({ error: 'name, department, role, and baseSalary are required' });
  }

  try {
    let finalEmpCode = empCode ? empCode.trim() : null;
    if (!finalEmpCode) {
      const countRes = await query('SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1', [req.tenantId]);
      finalEmpCode = `EMP-${String(1000 + countRes.rows[0].count + 1)}`;
    }
    const insertRes = await query(
      `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, shift_id, assigned_device_id, biometric_pin, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Active')
       RETURNING *`,
      [req.tenantId, finalEmpCode, name.trim(), email ? email.trim() : null, phone || null, department, role,
       Number(baseSalary) || 0, shiftId || null, assignedDeviceId || null, biometricPin ? String(biometricPin).trim() : finalEmpCode]
    );
    res.status(201).json({ employee: insertRes.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(400).json({ error: 'An employee with this Employee Code already exists in your organization.' });
    console.error('[Create Employee Error]', err);
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

// Update — builds the SET clause dynamically from whatever keys were actually sent, so
// an explicit `{ shiftId: null }` (unassigning a shift) really sets it to NULL instead
// of being silently ignored by a COALESCE.
router.put('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const fieldMap = {
    name: 'name', email: 'email', phone: 'phone', department: 'department', role: 'role',
    baseSalary: 'base_salary', shiftId: 'shift_id', assignedDeviceId: 'assigned_device_id',
    biometricPin: 'biometric_pin', status: 'status',
  };
  const sets = [];
  const params = [];
  for (const [bodyKey, column] of Object.entries(fieldMap)) {
    if (Object.prototype.hasOwnProperty.call(req.body || {}, bodyKey)) {
      params.push(bodyKey === 'baseSalary' ? Number(req.body[bodyKey]) : req.body[bodyKey]);
      sets.push(`${column} = $${params.length}`);
    }
  }
  if (sets.length === 0) return res.status(400).json({ error: 'No fields to update.' });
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
    console.error('[Update Employee Error]', err);
    res.status(500).json({ error: 'Failed to update employee.' });
  }
});

router.delete('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const delRes = await query('DELETE FROM employees WHERE id = $1 AND tenant_id = $2 RETURNING id', [req.params.id, req.tenantId]);
    if (delRes.rows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
    res.status(204).end();
  } catch (err) {
    console.error('[Delete Employee Error]', err);
    res.status(500).json({ error: 'Failed to delete employee.' });
  }
});

module.exports = router;
