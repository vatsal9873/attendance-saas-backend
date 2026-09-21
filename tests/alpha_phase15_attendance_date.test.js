const assert = require('assert');
const fs = require('fs');
const path = require('path');

const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');

assert.ok(route.includes("const candidateDate = String(date || getISTDateStr()).trim();"));
assert.ok(route.includes("const requestedDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(candidateDate) ? candidateDate : getISTDateStr();"));
assert.ok(route.includes("await ensureDailyAttendanceForDate(req.tenantId, requestedDate);"));
assert.ok(route.includes("params.push(requestedDate);"));
assert.ok(route.includes("a.work_date = $"));
assert.ok(page.includes("formatToParts(new Date())"), 'Browser date generation must use explicit IST parts.');
assert.ok(page.includes("const targetDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(candidateDate) ? candidateDate : istToday();"));
assert.ok(page.includes("params.set('date', targetDate);"));

console.log('Phase 15 attendance date hardening regression: PASS');
