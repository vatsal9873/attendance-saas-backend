const express = require('express');
const { query } = require('../config/database');
const { verifyToken } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

const RESULT_LIMIT = 3;
const MAX_QUERY_LENGTH = 80;

function makeResult(type, row) {
  switch (type) {
    case 'employee':
      return {
        id: row.id,
        type,
        title: row.name || 'Employee',
        subtitle: [row.emp_code, row.department, row.status].filter(Boolean).join(' · '),
        href: 'employees.html',
      };
    case 'attendance':
      return {
        id: row.id,
        type,
        title: row.employee_name || 'Attendance record',
        subtitle: [row.date, row.status, row.emp_code].filter(Boolean).join(' · '),
        date: row.date,
        href: 'attendance.html',
      };
    case 'device':
      return {
        id: row.id,
        type,
        title: row.name || 'Biometric device',
        subtitle: [row.serial_number, row.device_type, row.location, row.status].filter(Boolean).join(' · '),
        href: 'devices.html',
      };
    case 'branch':
      return {
        id: row.id,
        type,
        title: row.name || 'Branch',
        subtitle: [row.code, row.address, row.is_active === false ? 'Inactive' : 'Active'].filter(Boolean).join(' · '),
        href: 'branches.html',
      };
    case 'leave':
      return {
        id: row.id,
        type,
        title: row.employee_name || 'Leave request',
        subtitle: [row.leave_type, row.status, row.start_date, row.end_date].filter(Boolean).join(' · '),
        href: 'leave.html',
      };
    case 'shift':
      return {
        id: row.id,
        type,
        title: row.name || 'Shift',
        subtitle: 'Shift schedule',
        href: 'shifts.html',
      };
    default:
      return null;
  }
}

router.get('/', async (req, res) => {
  const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (term.length > MAX_QUERY_LENGTH) {
    return res.status(400).json({ error: 'Search query must be 80 characters or fewer.' });
  }
  if (term.length < 2) return res.json({ query: term, results: [] });

  const pattern = '%' + term + '%';
  const tenantId = req.tenantId;
  try {
    const [employees, attendance, devices, branches, leaves, shifts] = await Promise.all([
      query(
        `SELECT id, name, emp_code, department, status
         FROM employees
         WHERE tenant_id = $1
           AND (name ILIKE $2 OR emp_code ILIKE $2 OR COALESCE(department, '') ILIKE $2)
         ORDER BY name ASC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
      query(
        `SELECT a.id, a.work_date::text AS date, a.status,
                e.name AS employee_name, e.emp_code
         FROM daily_attendance a
         JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
         WHERE a.tenant_id = $1
           AND (e.name ILIKE $2 OR e.emp_code ILIKE $2 OR COALESCE(a.status, '') ILIKE $2 OR a.work_date::text ILIKE $2)
         ORDER BY a.work_date DESC, e.name ASC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
      query(
        `SELECT id, name, serial_number, device_type, location, status
         FROM devices
         WHERE tenant_id = $1
           AND (name ILIKE $2 OR serial_number ILIKE $2 OR COALESCE(device_type, '') ILIKE $2 OR COALESCE(location, '') ILIKE $2 OR COALESCE(status, '') ILIKE $2)
         ORDER BY name ASC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
      query(
        `SELECT id, name, code, address, is_active
         FROM branches
         WHERE tenant_id = $1
           AND (name ILIKE $2 OR code ILIKE $2 OR COALESCE(address, '') ILIKE $2)
         ORDER BY name ASC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
      query(
        `SELECT l.id, l.leave_type, l.status, l.start_date::text AS start_date,
                l.end_date::text AS end_date, e.name AS employee_name, e.emp_code
         FROM leave_requests l
         JOIN employees e ON e.id = l.employee_id AND e.tenant_id = l.tenant_id
         WHERE l.tenant_id = $1
           AND (e.name ILIKE $2 OR e.emp_code ILIKE $2 OR l.leave_type ILIKE $2 OR COALESCE(l.status, '') ILIKE $2 OR l.start_date::text ILIKE $2 OR l.end_date::text ILIKE $2)
         ORDER BY l.created_at DESC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
      query(
        `SELECT id, name
         FROM shifts
         WHERE tenant_id = $1 AND name ILIKE $2
         ORDER BY name ASC
         LIMIT ${RESULT_LIMIT}`,
        [tenantId, pattern]
      ),
    ]);

    const results = [
      ...employees.rows.map(row => makeResult('employee', row)),
      ...attendance.rows.map(row => makeResult('attendance', row)),
      ...devices.rows.map(row => makeResult('device', row)),
      ...branches.rows.map(row => makeResult('branch', row)),
      ...leaves.rows.map(row => makeResult('leave', row)),
      ...shifts.rows.map(row => makeResult('shift', row)),
    ].filter(Boolean);

    return res.json({ query: term, results: results.slice(0, 18) });
  } catch (err) {
    console.error('[Global Search Error]', err);
    return res.status(500).json({ error: 'Search is temporarily unavailable.' });
  }
});

module.exports = router;
