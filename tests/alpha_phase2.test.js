const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const htmlPages = ['dashboard','employees','attendance','devices','leave','reports','payroll','settings','shifts'];
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

for (const page of htmlPages) {
  const html = read(`public/${page}.html`);
  assert(html.includes('js/ui.js'), `${page}: missing shared UI helper`);
  assert(html.includes('UI.run'), `${page}: initial load is not protected by UI.run`);
  assert(!html.includes("status === 'Online'"), `${page}: stale Online status check remains`);
  assert(!html.includes("status === 'Offline'"), `${page}: stale Offline status check remains`);
}

const api = read('public/js/api.js');
assert(api.includes('if (!res.ok)'), 'API helper should handle failed downloads');
assert(api.includes('res.status === 401'), 'API helper should handle expired sessions');

const dashboard = read('server/routes/dashboard_routes.js');
assert(dashboard.includes("toLowerCase() === 'offline'"), 'Dashboard should use normalized device status');
assert(dashboard.includes('getISTDayKey'), 'Dashboard weekly trend should use IST weekday calculation');

const employees = read('public/employees.html');
assert(employees.includes('Archive</button>'), 'Employee action should say Archive, not Delete');
assert(employees.includes('attendance history will be preserved'), 'Archive confirmation should explain history preservation');
assert(employees.includes('biometricPin'), 'Employee form should expose biometric PIN');

const devices = read('public/devices.html');
assert(devices.includes('Save this API key now'), 'Device creation must expose one-time API key');
assert(devices.includes('removeDevice'), 'Device removal action should be wired');

const attendance = read('public/attendance.html');
assert(attendance.includes('attendance-date'), 'Attendance page should expose date filtering');
assert(attendance.includes('HH:MM'), 'Attendance correction should validate time format');
assert(attendance.includes('Approve Correction'), 'Attendance correction approval must be visible');
assert(attendance.includes('Needs Approval'), 'Attendance correction approval filter must be visible');

const leave = read('public/leave.html');
assert(leave.includes('step="1"'), 'Leave UI must request whole days while backend rejects fractional leave');
assert(leave.includes('Days should match the selected date range'), 'Leave UI must validate exact date-range days');

const leaveRoutes = read('server/routes/leave_routes.js');
assert(leaveRoutes.includes("getClient"), 'Leave approval must use a database client for transactions');
assert(leaveRoutes.includes("BEGIN"), 'Leave approval must start a transaction');
assert(leaveRoutes.includes("FOR UPDATE"), 'Leave approval must lock the leave/balance rows');
assert(leaveRoutes.includes("COMMIT"), 'Leave approval must commit atomically');
assert(leaveRoutes.includes("ROLLBACK"), 'Leave approval must rollback on failure');

const schema = read('server/db/schema.sql');
assert(schema.includes('correction_requested_by'), 'Attendance correction requester must be persisted');
assert(schema.includes('correction_reviewed_by'), 'Attendance correction reviewer must be persisted');
assert(schema.includes('correction_reviewed_at'), 'Attendance correction review time must be persisted');

const attendanceRoutes = read('server/routes/attendance_routes.js');
assert(attendanceRoutes.includes('correction_requested_by = $3'), 'Correction request must record requester');
assert(attendanceRoutes.includes('cannot approve the same correction'), 'Correction requester must not approve own request');
assert(attendanceRoutes.includes('correction_reviewed_by = $4'), 'Correction approval must record reviewer');
assert(attendanceRoutes.includes("attendance.correction_requested"), 'Correction request must be audited');
assert(attendanceRoutes.includes("attendance.correction_approved"), 'Correction approval must be audited');

const subscription = read('server/routes/subscription_routes.js');
assert(subscription.includes('getClient'), 'Subscription plan change must use a transaction client');
assert(subscription.includes('FOR UPDATE'), 'Subscription plan change must lock tenant row');
assert(subscription.includes('BEGIN'), 'Subscription plan change must start a transaction');
assert(subscription.includes('COMMIT'), 'Subscription plan change must commit atomically');
assert(subscription.includes('ROLLBACK'), 'Subscription plan change must rollback on failure');

const payroll = read('server/routes/payroll_routes.js');
assert(payroll.includes('Invalid payroll month'), 'Payroll must reject malformed months');
assert(payroll.includes('already finalized and locked'), 'Finalized payroll must not be silently overwritten');
assert(payroll.includes("status='Finalized'"), 'Payroll run must persist finalization state');
assert(payroll.includes('ANY($2::uuid[])'), 'Payroll approval must tenant-validate all employee IDs');

const auth = read('server/routes/auth_routes.js');
assert(auth.includes('MAX_PASSWORD_LENGTH'), 'Auth must cap password input length');
assert(auth.includes('ipAddress:req.ip'), 'Auth audit events must capture client IP');

console.log('Phase 2 integrity regression checks passed.');
