const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkEmployeeQuota } = require('../middleware/quota_guard');

const router = express.Router();

router.use(verifyToken, tenantContext);

// 1. List Employees for Tenant
router.get('/', async (req, res) => {
  try {
    const employeesRes = await query(
      `SELECT e.*, 
              s.name AS shift_name,
              d.name AS assigned_device_name
       FROM employees e
       LEFT JOIN shifts s ON e.shift_id = s.id
       LEFT JOIN devices d ON e.assigned_device_id = d.id
       WHERE e.tenant_id = $1
       ORDER BY e.created_at DESC`,
      [req.tenantId]
    );
    res.json(employeesRes.rows);
  } catch (err) {
    console.error('[Get Employees Error]', err);
    res.status(500).json({ error: 'Failed to fetch employees.' });
  }
});

// 2. Create Employee (Enforces Subscription Quota)
router.post('/', checkEmployeeQuota, async (req, res) => {
  const { empCode, name, email, phone, department, role, baseSalary = 0, shiftId, assignedDeviceId, biometricPin } = req.body;

  if (!empCode || !name) {
    return res.status(400).json({ error: 'Employee code and full name are required.' });
  }

  try {
    const insertRes = await query(
      `INSERT INTO employees (
         tenant_id, emp_code, name, email, phone, department, role, 
         base_salary, shift_id, assigned_device_id, biometric_pin, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Active')
       RETURNING *`,
      [
        req.tenantId,
        empCode.trim(),
        name.trim(),
        email ? email.trim() : null,
        phone || null,
        department || 'General',
        role || 'Staff',
        Number(baseSalary) || 0,
        shiftId || null,
        assignedDeviceId || null,
        biometricPin ? String(biometricPin).trim() : empCode.trim() // Default biometric PIN to empCode if not provided
      ]
    );

    res.status(201).json(insertRes.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'An employee with this Employee Code already exists in your organization.' });
    }
    console.error('[Create Employee Error]', err);
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

// 3. Update Employee
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, email, phone, department, role, baseSalary, shiftId, assignedDeviceId, biometricPin, status } = req.body;

  try {
    const updateRes = await query(
      `UPDATE employees
       SET name = COALESCE($1, name),
           email = COALESCE($2, email),
           phone = COALESCE($3, phone),
           department = COALESCE($4, department),
           role = COALESCE($5, role),
           base_salary = COALESCE($6, base_salary),
           shift_id = COALESCE($7, shift_id),
           assigned_device_id = COALESCE($8, assigned_device_id),
           biometric_pin = COALESCE($9, biometric_pin),
           status = COALESCE($10, status),
           updated_at = NOW()
       WHERE id = $11 AND tenant_id = $12
       RETURNING *`,
      [
        name,
        email,
        phone,
        department,
        role,
        baseSalary !== undefined ? Number(baseSalary) : null,
        shiftId,
        assignedDeviceId,
        biometricPin,
        status,
        id,
        req.tenantId
      ]
    );

    if (updateRes.rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    res.json(updateRes.rows[0]);
  } catch (err) {
    console.error('[Update Employee Error]', err);
    res.status(500).json({ error: 'Failed to update employee.' });
  }
});

// 4. Delete Employee
router.delete('/:id', async (req, res) => {
  try {
    const delRes = await query(
      'DELETE FROM employees WHERE id = $1 AND tenant_id = $2 RETURNING id',
      [req.params.id, req.tenantId]
    );

    if (delRes.rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found.' });
    }

    res.json({ message: 'Employee deleted successfully.' });
  } catch (err) {
    console.error('[Delete Employee Error]', err);
    res.status(500).json({ error: 'Failed to delete employee.' });
  }
});

module.exports = router;
