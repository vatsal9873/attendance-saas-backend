const fs = require('fs');
const path = require('path');
const assert = require('assert');

const employee = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'employee_routes.js'), 'utf8');
const attendance = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const quota = fs.readFileSync(path.join(__dirname, '..', 'server', 'middleware', 'quota_guard.js'), 'utf8');
const auditDoc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PHASE9_AUDIT.md'), 'utf8');

assert(employee.includes("delete safe.base_salary"));
assert(employee.includes("delete safe.biometric_pin"));
assert(employee.includes("delete safe.leave_balances"));
assert(attendance.includes('p.id,p.tenant_id,p.device_id,p.employee_id,p.punch_time,p.punch_type,p.verify_mode,p.external_event_id,p.created_at'));
assert(!attendance.includes('SELECT p.*, e.name AS employee_name'));
assert(quota.includes("status = 'Active'"));
assert(auditDoc.includes('Phase 9 — Full Product Audit'));
assert(auditDoc.includes('Remaining production dependencies'));

console.log('Phase 9 audit and security regression checks passed.');
