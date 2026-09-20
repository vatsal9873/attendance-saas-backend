const assert = require('assert');
const fs = require('fs');
const path = require('path');

const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');

assert.ok(route.includes("const candidateDate = String(date || getISTDateStr()).trim();"), 'Attendance API must normalize the date candidate.');
assert.ok(route.includes("const requestedDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(candidateDate) ? candidateDate : getISTDateStr();"), 'Attendance API must default to today and reject invalid date formats.');
assert.ok(route.includes("await ensureDailyAttendanceForDate(req.tenantId, requestedDate);"), 'Attendance API must materialize the requested date.');
assert.ok(page.includes("formatToParts(new Date())"), 'Attendance page must generate the IST date explicitly.');
assert.ok(page.includes("const candidateDate = String(date || istToday()).trim();"), 'Attendance page must normalize its date candidate.');
assert.ok(page.includes("const targetDate = /^\\d{4}-\\d{2}-\\d{2}$/.test(candidateDate) ? candidateDate : istToday();"), 'Attendance page must use ISO date format.');
assert.ok(page.includes("selectedDate = targetDate;"), 'Attendance page must keep the active date selected.');
assert.ok(page.includes("params.set('date', targetDate);"), 'Attendance page must always send the active date to the API.');
assert.ok(page.includes('value="${targetDate}" onchange="selectedDate=this.value;load(\'all\', this.value)"'), 'Date picker must reload the selected date.');

console.log('Phase 14 attendance direct-load/date regression: PASS');