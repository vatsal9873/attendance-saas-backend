const assert = require('assert');
const fs = require('fs');
const path = require('path');

const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');

assert.ok(route.includes("const requestedDate = String(date || getISTDateStr());"), 'Attendance API must default to today.');
assert.ok(route.includes("await ensureDailyAttendanceForDate(req.tenantId, requestedDate);"), 'Attendance API must materialize the requested date.');
assert.ok(page.includes("const targetDate = date || istToday();"), 'Attendance page must resolve a date on first load.');
assert.ok(page.includes("selectedDate = targetDate;"), 'Attendance page must keep the active date selected.');
assert.ok(page.includes("params.set('date', targetDate);"), 'Attendance page must always send the active date to the API.');
assert.ok(page.includes('value="${targetDate}" onchange="selectedDate=this.value;load(\'all\', this.value)"'), 'Date picker must reload the selected date.');

console.log('Phase 14 attendance direct-load/date regression: PASS');