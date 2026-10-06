const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {summarizeAttendanceRows}=require('../server/services/dashboard_attendance_service');

const rows=[
  {is_present:true,is_absent:false,is_late:false,is_half_day:false,is_early_leaving:false,is_on_break:false,is_on_leave:false,is_missing_punch:false,is_off:false,overtime_minutes:0},
  {is_present:true,is_absent:false,is_late:true,is_half_day:false,is_early_leaving:false,is_on_break:true,is_on_leave:false,is_missing_punch:false,is_off:false,overtime_minutes:30},
  {is_present:false,is_absent:true,is_late:false,is_half_day:false,is_early_leaving:false,is_on_break:false,is_on_leave:false,is_missing_punch:false,is_off:false,overtime_minutes:0},
  {is_present:false,is_absent:false,is_late:false,is_half_day:true,is_early_leaving:true,is_on_break:true,is_on_leave:false,is_missing_punch:false,is_off:false,overtime_minutes:0},
  {is_present:false,is_absent:false,is_late:false,is_half_day:false,is_early_leaving:false,is_on_break:false,is_on_leave:true,is_missing_punch:false,is_off:false,overtime_minutes:0},
  {is_present:true,is_absent:false,is_late:true,is_half_day:false,is_early_leaving:true,is_on_break:false,is_on_leave:false,is_missing_punch:false,is_off:false,overtime_minutes:60},
  {is_present:false,is_absent:false,is_late:false,is_half_day:false,is_early_leaving:false,is_on_break:false,is_on_leave:false,is_missing_punch:true,is_off:false,overtime_minutes:0},
  {is_present:false,is_absent:false,is_late:false,is_half_day:false,is_early_leaving:false,is_on_break:false,is_on_leave:false,is_missing_punch:false,is_off:true,overtime_minutes:0}
];

const summary=summarizeAttendanceRows(rows);
assert.deepStrictEqual(summary,{
  total:8,present:3,absent:1,lateComers:2,halfDay:1,earlyLeaving:2,
  onBreak:2,onLeave:1,missPunch:1,off:1,holiday:0,overtimeMinutes:90
});

const route=fs.readFileSync(path.join(__dirname,'..','server','routes','dashboard_routes.js'),'utf8');
const service=fs.readFileSync(path.join(__dirname,'..','server','services','dashboard_attendance_service.js'),'utf8');
const calendar=fs.readFileSync(path.join(__dirname,'..','server','routes','calendar_routes.js'),'utf8');
const dashboard=fs.readFileSync(path.join(__dirname,'..','public','dashboard.html'),'utf8');

assert.ok(route.includes("router.get('/attendance'"),'Dashboard attendance endpoint must exist.');
assert.ok(route.includes("router.get('/live'"),'Live dashboard endpoint must exist.');
assert.ok(!route.includes('ensureDailyAttendanceForDate'),'Dashboard route must not materialize/update attendance rows.');
assert.ok(service.includes('WHERE e.tenant_id=$1 AND e.status=\'Active\''),'Attendance source must be tenant-scoped and active-employee based.');
assert.ok(service.includes('punch_logs'),'Attendance source must be able to recover from a missing daily row without writing fake data.');
assert.ok(service.includes('attendance_breaks'),'On Break must come from actual open break records.');
assert.ok(service.includes("lr.status='Approved'"),'Leave must use approved leave only.');
assert.ok(service.includes('branchId'),'Attendance source must support the existing branch dimension.');
assert.ok(calendar.includes('getDashboardAttendance'),'Calendar and dashboard must share the same attendance calculation.');
assert.ok(dashboard.includes("daySummary.present"),'Dashboard cards must read the selected-date summary.');
assert.ok(dashboard.includes('renderDashboardAttendanceRows(dayRows)'),'Dashboard table must render the same selected-date employee result.');
assert.ok(dashboard.includes('data.employees || []'),'Live refresh must update the employee table from the same attendance result.');
assert.ok(dashboard.includes('/api/v1/dashboard/live?date='),'Live refresh must send the selected date.');
assert.ok(dashboard.includes('window.setInterval(refreshDashboard, 2000)'),'Dashboard must keep lightweight live refresh.');

console.log('Phase 25 dashboard single-source attendance regression: PASS');
