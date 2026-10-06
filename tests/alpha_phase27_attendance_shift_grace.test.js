const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { evaluateDayAttendance } = require('../server/services/attendance_service');

function punch(date, time, punch_type='in') {
  return { punch_time: `${date}T${time}:00+05:30`, punch_type };
}

const baseShift = {
  schedule: {
    mon: { working: true, start: '09:00', end: '18:00' },
    tue: { working: true, start: '09:00', end: '18:00' },
    wed: { working: true, start: '09:00', end: '18:00' },
    thu: { working: true, start: '09:00', end: '18:00' },
    fri: { working: true, start: '09:00', end: '18:00' },
    sat: { working: true, start: '09:00', end: '18:00' },
    sun: { working: false }
  },
  grace_period_minutes: 15
};

function evaluateSingleIn(time, rules={lateGraceMinutes:15, earlyLeaveGraceMinutes:15}) {
  return evaluateDayAttendance(baseShift, [punch('2026-10-05', time)], '2026-10-05', {}, rules, {});
}

assert.strictEqual(evaluateSingleIn('08:59').status, 'Incomplete / Missing Punch');
assert.strictEqual(evaluateSingleIn('09:00').status, 'Incomplete / Missing Punch');
assert.strictEqual(evaluateSingleIn('09:14').status, 'Incomplete / Missing Punch');
assert.strictEqual(evaluateSingleIn('09:15').status, 'Incomplete / Missing Punch');
const lateSinglePunch = evaluateSingleIn('09:16');
assert.strictEqual(lateSinglePunch.status, 'Incomplete / Missing Punch');
assert.strictEqual(lateSinglePunch.lateMinutes, 16);
assert.strictEqual(lateSinglePunch.lateGraceMinutes, 15);

const completedOnTime = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:14','in'), punch('2026-10-05','17:46','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(completedOnTime.status, 'Present');
assert.strictEqual(completedOnTime.lateMinutes, 0);
assert.strictEqual(completedOnTime.earlyLeaveMinutes, 0);

const completedLate = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:16','in'), punch('2026-10-05','18:00','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(completedLate.status, 'Late');
assert.strictEqual(completedLate.lateMinutes, 16);
assert.strictEqual(completedLate.lateGraceMinutes, 15);
assert.strictEqual(completedLate.lateThresholdMinutes, 555);

const completedEarly = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:00','in'), punch('2026-10-05','17:45','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(completedEarly.status, 'Present');
assert.strictEqual(completedEarly.earlyLeaveMinutes, 0);

const early = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:00','in'), punch('2026-10-05','17:44','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(early.status, 'Early Leave');
assert.strictEqual(early.earlyLeaveMinutes, 16);

const lateEarly = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:16','in'), punch('2026-10-05','17:44','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(lateEarly.status, 'Late + Early Leave');
assert(lateEarly.firstIn && lateEarly.lastOut);
assert.strictEqual(lateEarly.lateMinutes, 16);
assert.strictEqual(lateEarly.earlyLeaveMinutes, 16);

const tenMinuteRulesLate = evaluateSingleIn('09:09', {lateGraceMinutes:10, earlyLeaveGraceMinutes:10});
assert.strictEqual(tenMinuteRulesLate.status, 'Incomplete / Missing Punch');
const tenMinuteRulesCompleted = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:09','in'), punch('2026-10-05','17:51','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:10, earlyLeaveGraceMinutes:10},
  {}
);
assert.strictEqual(tenMinuteRulesCompleted.status, 'Present');

const elevenMinuteLate = evaluateDayAttendance(
  baseShift,
  [punch('2026-10-05','09:11','in'), punch('2026-10-05','18:00','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:10, earlyLeaveGraceMinutes:10},
  {}
);
assert.strictEqual(elevenMinuteLate.status, 'Late');

const shiftTenFallback = evaluateDayAttendance(
  {...baseShift, grace_period_minutes:10},
  [punch('2026-10-05','09:11','in'), punch('2026-10-05','18:00','out')],
  '2026-10-05',
  {},
  {},
  {}
);
assert.strictEqual(shiftTenFallback.status, 'Late');

const differentShift = {
  schedule: { mon: {working:true,start:'10:00',end:'19:00'} },
  grace_period_minutes: 15
};
const differentShiftOnTime = evaluateDayAttendance(
  differentShift,
  [punch('2026-10-05','10:14','in'), punch('2026-10-05','19:00','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(differentShiftOnTime.status, 'Present');

const differentShiftLate = evaluateDayAttendance(
  differentShift,
  [punch('2026-10-05','10:16','in'), punch('2026-10-05','19:00','out')],
  '2026-10-05',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(differentShiftLate.status, 'Late');

const sundayOff = evaluateDayAttendance(
  baseShift,
  [],
  '2026-10-04',
  {},
  {lateGraceMinutes:15, earlyLeaveGraceMinutes:15},
  {}
);
assert.strictEqual(sundayOff.status, 'Off');

const routeSource = fs.readFileSync(path.join(__dirname,'..','server','services','device_service.js'),'utf8');
assert(routeSource.includes("getRulesForDate(tenantId, ['attendance','break'], dateStr)"),
  'Biometric ingestion must use date-effective attendance rules.');
assert(!routeSource.includes("SELECT settings FROM company_rules WHERE tenant_id=$1 AND rule_key='attendance' LIMIT 1"),
  'Biometric ingestion must not bypass effective rule versions with a raw company_rules query.');

const materializerSource = fs.readFileSync(path.join(__dirname,'..','server','services','attendance_service.js'),'utf8');
assert(materializerSource.includes('const shift={schedule,grace_period_minutes:emp.grace_period_minutes ?? 10};'),
  'Attendance materialization must use the same shift-grace fallback as live biometric evaluation.');

console.log('Phase 27 attendance shift/grace boundary and configuration regression: PASS');
