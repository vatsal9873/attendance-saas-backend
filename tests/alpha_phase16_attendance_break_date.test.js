const assert = require('assert');
const fs = require('fs');
const path = require('path');

const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');

assert.ok(route.includes("if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(dateStr)) return res.status(400).json({ error: 'Invalid date.' });"), 'Active-break endpoint must validate ISO dates with digit classes, not literal backslashes.');
assert.ok(page.includes("params.set('date', targetDate);"), 'Attendance page must send an explicit date.');
assert.ok(page.includes("Api.get('/api/v1/attendance/breaks/active?date=' + encodeURIComponent(targetDate))"), 'Attendance page must load active breaks for the same date.');

console.log('Phase 16 attendance page break-date validation regression: PASS');
