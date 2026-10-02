const assert=require('assert');
const fs=require('fs');
const path=require('path');
const dashboard=fs.readFileSync(path.join(__dirname,'..','public','dashboard.html'),'utf8');
const shell=fs.readFileSync(path.join(__dirname,'..','public','js','shell.js'),'utf8');
const calendar=fs.readFileSync(path.join(__dirname,'..','public','calendar.html'),'utf8');
const route=fs.readFileSync(path.join(__dirname,'..','server','routes','calendar_routes.js'),'utf8');

assert.ok(dashboard.includes("id=" + "'dash-date-prev'"),'Dashboard must have a previous-day control.');
assert.ok(dashboard.includes("id=" + "'dash-date-next'"),'Dashboard must have a next-day control.');
assert.ok(dashboard.includes("id=" + "'dash-date-picker-btn'"),'Dashboard must have a date picker control.');
assert.ok(dashboard.includes('/api/v1/calendar/day?date='),'Dashboard must load selected-date data.');
assert.ok(dashboard.includes('Date-wise attendance') || dashboard.includes('Selected date attendance details'),'Dashboard must show selected-date attendance details.');
assert.ok(!shell.includes("key: 'calendar'"),'Calendar must be removed from the sidebar.');
assert.ok(calendar.includes('/api/v1/calendar/day?date='),'Legacy calendar page must retain its date API compatibility.');
assert.ok(route.includes("router.get('/day'"),'Calendar day API must exist.');
assert.ok(route.includes('computeAllRows'),'Calendar day API must include payroll context.');
console.log('Phase 20 dashboard date-picker calendar regression: PASS');
