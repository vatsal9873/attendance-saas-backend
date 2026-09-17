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
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const department = typeof body.department === 'string' ? body.department.trim() : '';
  const role = typeof body.role === 'string' ? body.role.trim() : '';
  const empCodeInput = typeof body.empCode === 'string' ? body.empCode.trim() : '';
  const biometricPinInput = body.biometricPin === undefined || body.biometricPin === null ? '' : String(body.biometricPin).trim();
  const baseSalary = body.baseSalary;
  const { shiftId, assignedDeviceId, branchId } = body;

  if (!name || !department || !role || baseSalary === undefined || baseSalary === null || baseSalary === '' || !Number.isFinite(Number(baseSalary)) || Number(baseSalary) < 0) {
    return res.status(400).json({ error: 'name, department, role, and a non-negative baseSalary are required' });
  }
  if (name.length > 255 || department.length > 100 || role.length > 100) {
    return res.status(400).json({ error: 'name, department, and role exceed the allowed length.' });
  }
  if (empCodeInput && empCodeInput.length > 50) return res.status(400).json({ error: 'Employee code must be 50 characters or fewer.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please provide a valid email address.' });
  if (biometricPinInput && !/^\d{1,20}$/.test(biometricPinInput)) return res.status(400).json({ error: 'Biometric PIN must contain digits only and be at most 20 digits.' });

  try {
    const foreignKeyError = await validateForeignKeys({ tenantId: req.tenantId, shiftId, assignedDeviceId, branchId });
    if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

    const latestCodeRes = await query(
      `SELECT emp_code FROM employees
       WHERE tenant_id = $1 AND emp_code ~ '^EMP-[0-9]+$'
       ORDER BY CAST(SUBSTRING(emp_code FROM 5) AS INTEGER) DESC
       LIMIT 1`,
      [req.tenantId]
    );
    const latestCode = latestCodeRes.rows[0]?.emp_code;
    const latestNumber = latestCode ? Number(String(latestCode).slice(4)) : 1000;
    let finalEmpCode = empCodeInput || `EMP-${Math.max(1001, latestNumber + 1)}`;
    const finalPin = biometricPinInput || finalEmpCode;

    const duplicate = await query(
      `SELECT emp_code, biometric_pin FROM employees
       WHERE tenant_id = $1 AND (emp_code = $2 OR biometric_pin = $3)
       LIMIT 1`,
      [req.tenantId, finalEmpCode, finalPin]
    );
    if (duplicate.rows.length) {
      const row = duplicate.rows[0];
      if (row.emp_code === finalEmpCode && row.biometric_pin === finalPin) {
        return res.status(409).json({ error: 'Employee code and biometric PIN already exist in this organization.' });
      }
      if (row.emp_code === finalEmpCode) return res.status(409).json({ error: 'Employee code already exists in this organization.' });
      return res.status(409).json({ error: 'Biometric PIN already exists in this organization.' });
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const insertRes = await query(
          `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, shift_id, assigned_device_id, biometric_pin, branch_id, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Active')
           RETURNING *`,
          [req.tenantId, finalEmpCode, name, email || null, phone || null, department, role,
           Number(baseSalary), shiftId || null, assignedDeviceId || null, finalPin, branchId || null]
        );
        await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.created', entityType: 'employee', entityId: insertRes.rows[0].id, ipAddress: req.ip });
        return res.status(201).json({ employee: insertRes.rows[0] });
      } catch (err) {
        if (err.code !== '23505' || empCodeInput || biometricPinInput) throw err;
        const current = Number(finalEmpCode.slice(4));
        finalEmpCode = `EMP-${current + 1}`;
      }
    }
    return res.status(409).json({ error: 'Could not allocate a unique employee code. Please provide an employee code manually and try again.' });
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
      if (['name', 'department', 'role'].includes(bodyKey)) {
        const text = typeof req.body[bodyKey] === 'string' ? req.body[bodyKey].trim() : '';
        if (!text) return res.status(400).json({ error: `${bodyKey} cannot be empty.` });
        params.push(text);
      } else if (bodyKey === 'baseSalary') {
        if (!Number.isFinite(Number(req.body[bodyKey])) || Number(req.body[bodyKey]) < 0) {
          return res.status(400).json({ error: 'Base salary must be a non-negative number.' });
        }
        params.push(Number(req.body[bodyKey]));
      } else if (bodyKey === 'biometricPin') {
        const pin = req.body[bodyKey] === null || req.body[bodyKey] === '' ? null : String(req.body[bodyKey]).trim();
        if (pin !== null && !/^\d{1,20}$/.test(pin)) return res.status(400).json({ error: 'Biometric PIN must contain digits only and be at most 20 digits.' });
        params.push(pin);
      } else if (['email', 'phone'].includes(bodyKey) && typeof req.body[bodyKey] === 'string') {
        const text = req.body[bodyKey].trim();
        if (bodyKey === 'email' && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return res.status(400).json({ error: 'Please provide a valid email address.' });
        params.push(text || null);
      } else {
        params.push(req.body[bodyKey]);
      }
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
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.archived', entityType: 'employee', entityId: archiveRes.rows[0].id, ipAddress: req.ip });
    res.json({ message: 'Employee archived successfully. Attendance history was preserved.', employee: archiveRes.rows[0] });
  } catch (err) {
    console.error('[Archive Employee Error]', err);
    res.status(500).json({ error: 'Failed to archive employee.' });
  }
});

module.exports = router;
