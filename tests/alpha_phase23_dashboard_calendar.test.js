const assert=require('assert');
const fs=require('fs');
const path=require('path');
const dashboard=fs.readFileSync(path.join(__dirname,'..','public','dashboard.html'),'utf8');
const shell=fs.readFileSync(path.join(__dirname,'..','public','js','shell.js'),'utf8');

assert.ok(dashboard.includes('selectedDashboardDate'),'Dashboard must keep a selected attendance date.');
assert.ok(dashboard.includes('formatDashboardDate'),'Dashboard must format the selected date for display.');
assert.ok(dashboard.includes("Api.get('/api/v1/calendar/day?date='+encodeURIComponent(selectedDashboardDate))"),'Dashboard must fetch attendance data for the selected date.');
assert.ok(dashboard.includes('Daily salary') && dashboard.includes('Monthly final salary'),'Dashboard date view must retain salary context.');
assert.ok(dashboard.includes('showPicker'),'Dashboard date control must open the native date picker when supported.');
assert.ok(dashboard.includes("shiftDashboardDate(-1)") && dashboard.includes("shiftDashboardDate(1)"),'Dashboard must support previous/next day navigation.');
assert.ok(!dashboard.includes('dash-today') && !dashboard.includes('dash-date-menu'),'Old Today dropdown controls must not remain.');
assert.ok(!shell.includes("href: 'calendar.html'"),'Calendar page must not remain in sidebar navigation.');
console.log('Phase 23 dashboard embedded calendar regression: PASS');
