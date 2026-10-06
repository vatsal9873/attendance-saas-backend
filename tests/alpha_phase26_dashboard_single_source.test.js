const assert = require('assert');
const fs = require('fs');

const { summarize } = require('../server/services/dashboard_attendance_service');

const rows = [
  { employeeId:'1', isPresent:true,  isAbsent:false, isLate:true,  isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:false, isMissingPunch:false, isOff:false },
  { employeeId:'2', isPresent:true,  isAbsent:false, isLate:false, isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:false, isMissingPunch:false, isOff:false },
  { employeeId:'3', isPresent:false, isAbsent:true,  isLate:false, isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:false, isMissingPunch:false, isOff:false },
  { employeeId:'4', isPresent:false, isAbsent:false, isLate:false, isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:true,  isMissingPunch:false, isOff:false },
  { employeeId:'5', isPresent:false, isAbsent:false, isLate:false, isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:false, isMissingPunch:false, isOff:true },
  { employeeId:'6', isPresent:false, isAbsent:false, isLate:false, isHalfDay:false, isEarlyLeaving:false, isOnBreak:false, isOnLeave:false, isMissingPunch:true,  isOff:false },
  { employeeId:'7', isPresent:false, isAbsent:false, isLate:false, isHalfDay:true,  isEarlyLeaving:true,  isOnBreak:true,  isOnLeave:false, isMissingPunch:false, isOff:false },
];

assert.deepStrictEqual(summarize(rows), {
  total:7, present:2, absent:1, lateComers:1, halfDay:1,
  earlyLeaving:1, onBreak:1, onLeave:1, missPunch:1, off:1
});

const dashboard = fs.readFileSync('server/routes/dashboard_routes.js','utf8');
const service = fs.readFileSync('server/services/dashboard_attendance_service.js','utf8');
const frontend = fs.readFileSync('public/dashboard.html','utf8');

assert(dashboard.includes("getDashboardAttendance(tenantId, requestedDate, branchId)"));
assert(dashboard.includes("getDashboardAttendanceCore(req.tenantId, date, branchId)"));
assert(!dashboard.includes("ensureDailyAttendanceForDate("), 'Dashboard must not materialize/write attendance during reads.');
assert(service.includes("WHERE e.tenant_id=$1 AND e.status='Active' AND e.date_joined <= $3::date"));
assert(service.includes("($2::uuid IS NULL OR e.branch_id=$2::uuid)"));
assert(service.includes("WHERE tenant_id=$1 AND work_date=$2::date"));
assert(service.includes("status='Approved'"));
assert(service.includes("ended_at"));
assert(frontend.includes("/api/v1/dashboard/summary?date="));
assert(!frontend.includes("/api/v1/calendar/day?date="), 'Dashboard detail table must not use a second attendance API.');
assert(frontend.includes("/api/v1/dashboard/live?date="));
assert(frontend.includes("dailySalaryDisplay"));
assert(frontend.includes("monthlySalaryDisplay"));

console.log('Phase 26 dashboard single-source tests passed.');
