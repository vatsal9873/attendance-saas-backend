const assert=require('assert');
const fs=require('fs');
const path=require('path');
const {calculateAttendanceOverview}=require('../server/routes/dashboard_routes');

const records=[
  {status:'Late',first_in:'2026-10-06T03:40:00.000Z',last_out:'2026-10-06T12:30:00.000Z',late_minutes:10,early_leave_minutes:0,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}},
  {status:'Absent',first_in:null,last_out:null,late_minutes:0,early_leave_minutes:0,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}},
  {status:'Half Day',first_in:'2026-10-06T05:00:00.000Z',last_out:'2026-10-06T09:00:00.000Z',is_half_day:true,late_minutes:0,early_leave_minutes:0,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}},
  {status:'Early Leave',first_in:'2026-10-06T03:30:00.000Z',last_out:'2026-10-06T10:00:00.000Z',late_minutes:0,early_leave_minutes:60,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}},
  {status:'On Leave',first_in:null,last_out:null,approved_leave:true,late_minutes:0,early_leave_minutes:0,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}},
  {status:'Late + Early Leave',first_in:'2026-10-06T04:00:00.000Z',last_out:'2026-10-06T10:00:00.000Z',late_minutes:10,early_leave_minutes:60,work_date:'2026-10-06',schedule:{tue:{working:true,start:'09:00',end:'18:00'}}}
];

const overview=calculateAttendanceOverview(records,2,new Date('2026-10-06T12:00:00Z'));
assert.strictEqual(overview.total,6);
assert.strictEqual(overview.present,4);
assert.strictEqual(overview.absent,1);
assert.strictEqual(overview.halfDay,1);
assert.strictEqual(overview.lateComers,2);
assert.strictEqual(overview.earlyLeaving,2);
assert.strictEqual(overview.onBreak,2);
assert.strictEqual(overview.onLeave,1);

const route=fs.readFileSync(path.join(__dirname,'..','server','routes','dashboard_routes.js'),'utf8');
const dashboard=fs.readFileSync(path.join(__dirname,'..','public','dashboard.html'),'utf8');
assert.ok(route.includes("router.get('/live'"),'Live dashboard endpoint must exist.');
assert.ok(!route.includes('ensureDailyAttendanceForDate'),'Dashboard summary must not materialize/update attendance rows.');
assert.ok(dashboard.includes("/api/v1/dashboard/live"),'Dashboard polling must use the lightweight live endpoint.');
assert.ok(dashboard.includes("window.setInterval(refreshDashboard, 2000)"),'Dashboard must refresh live attendance every 2 seconds.');
assert.ok(dashboard.includes('data-attendance-value="Late Comers"'),'Late Comers card must be live-updatable.');
assert.ok(dashboard.includes('data-attendance-value="Early leaving"'),'Early Leaving card must be live-updatable.');
assert.ok(dashboard.includes('data-attendance-value="On Break"'),'On Break card must be live-updatable.');
assert.ok(dashboard.includes('data-attendance-value="On leave"'),'On Leave card must be live-updatable.');
console.log('Phase 25 dashboard attendance metrics/live refresh regression: PASS');
