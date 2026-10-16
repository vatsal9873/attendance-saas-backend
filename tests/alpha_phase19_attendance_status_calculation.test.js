const assert = require('assert');
const { evaluateDayAttendance } = require('../server/services/attendance_service');

const shift = {
  schedule: {
    mon: { working: true, start: '09:00', end: '18:00' }
  },
  grace_period_minutes: 10
};

const late = evaluateDayAttendance(
  shift,
  [
    { punch_time: '2026-09-21T06:00:00.000Z', punch_type: 'auto' },
    { punch_time: '2026-09-21T12:30:00.000Z', punch_type: 'auto' },
  ],
  '2026-09-21'
);
assert.strictEqual(late.status, 'Late', 'A completed attendance day with punch-in after the shift grace period must be Late.');
assert.strictEqual(late.lateMinutes, 150, 'Late minutes should be measured from scheduled start, not grace-adjusted start.');

const missingPunch = evaluateDayAttendance(
  shift,
  [{ punch_time: '2026-09-21T06:00:00.000Z', punch_type: 'auto' }],
  '2026-09-21'
);
assert.strictEqual(missingPunch.status, 'Incomplete / Missing Punch', 'A single punch-in remains an incomplete attendance state.');
assert.strictEqual(missingPunch.lateMinutes, 150, 'Late metadata is retained when punch-out is missing.');

const onTime = evaluateDayAttendance(
  shift,
  [
    { punch_time: '2026-09-21T03:35:00.000Z', punch_type: 'auto' },
    { punch_time: '2026-09-21T12:30:00.000Z', punch_type: 'auto' },
  ],
  '2026-09-21'
);
assert.strictEqual(onTime.status, 'Present', 'A completed punch within the grace period must remain Present.');

const halfDay = evaluateDayAttendance(
  {
    schedule: { mon: { working: true, start: '09:00', end: '13:00', isHalfDay: true } },
    grace_period_minutes: 10
  },
  [
    { punch_time: '2026-09-21T03:30:00.000Z', punch_type: 'auto' },
    { punch_time: '2026-09-21T07:30:00.000Z', punch_type: 'auto' },
  ],
  '2026-09-21'
);
assert.strictEqual(halfDay.status, 'Half Day', 'A completed attendance day on a shift explicitly configured as half-day must be Half Day.');

console.log('Phase 19 attendance status calculation regression: PASS');
