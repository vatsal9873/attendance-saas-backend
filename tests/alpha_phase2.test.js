const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const htmlPages = ['dashboard','employees','attendance','devices','leave','reports','payroll','settings','shifts'];

for (const page of htmlPages) {
  const file = path.join(root, 'public', `${page}.html`);
  const html = fs.readFileSync(file, 'utf8');
  assert(html.includes('js/ui.js'), `${page}: missing shared UI helper`);
  assert(html.includes('UI.run'), `${page}: initial load is not protected by UI.run`);
  assert(!html.includes("status === 'Online'"), `${page}: stale Online status check remains`);
  assert(!html.includes("status === 'Offline'"), `${page}: stale Offline status check remains`);
}

const api = fs.readFileSync(path.join(root, 'public/js/api.js'), 'utf8');
assert(api.includes("if (!res.ok)"), 'API helper should handle failed downloads');
assert(api.includes("res.status === 401"), 'API helper should handle expired sessions');

const dashboard = fs.readFileSync(path.join(root, 'server/routes/dashboard_routes.js'), 'utf8');
assert(dashboard.includes("toLowerCase() === 'offline'"), 'Dashboard should use normalized device status');
assert(dashboard.includes('getISTDayKey'), 'Dashboard weekly trend should use IST weekday calculation');

const employees = fs.readFileSync(path.join(root, 'public/employees.html'), 'utf8');
assert(employees.includes('Archive</button>'), 'Employee action should say Archive, not Delete');
assert(employees.includes('attendance history will be preserved'), 'Archive confirmation should explain history preservation');
assert(employees.includes('biometricPin'), 'Employee form should expose biometric PIN');

const devices = fs.readFileSync(path.join(root, 'public/devices.html'), 'utf8');
assert(devices.includes('Save this API key now'), 'Device creation must expose one-time API key');
assert(devices.includes('removeDevice'), 'Device removal action should be wired');

const attendance = fs.readFileSync(path.join(root, 'public/attendance.html'), 'utf8');
assert(attendance.includes('attendance-date'), 'Attendance page should expose date filtering');
assert(attendance.includes("HH:MM"), 'Attendance correction should validate time format');

console.log('Phase 2 frontend regression checks passed.');
