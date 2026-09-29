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
    { punch_time: '2026-09-21T06:00:00.000Z', punch_type: 'in' },
    { punch_time: '2026-09-21T12:30:00.000Z', punch_type: 'out' },
  ],
  '2026-09-21'
);
assert.strictEqual(late.status, 'Late', 'A punch after the shift grace period must be Late.');
assert.strictEqual(late.lateMinutes, 150, 'Late minutes should be measured from scheduled start, not grace-adjusted start.');

const onTime = evaluateDayAttendance(
  shift,
  [
    { punch_time: '2026-09-21T03:35:00.000Z', punch_type: 'in' },
    { punch_time: '2026-09-21T12:30:00.000Z', punch_type: 'out' },
  ],
  '2026-09-21'
);
assert.strictEqual(onTime.status, 'Present', 'A punch within the grace period must remain Present.');

const halfDay = evaluateDayAttendance(
  {
    schedule: { mon: { working: true, start: '09:00', end: '13:00', isHalfDay: true } },
    grace_period_minutes: 10
  },
  [
    { punch_time: '2026-09-21T03:30:00.000Z', punch_type: 'in' },
    { punch_time: '2026-09-21T07:30:00.000Z', punch_type: 'out' },
  ],
  '2026-09-21'
);
assert.strictEqual(halfDay.status, 'Half Day', 'A shift explicitly configured as half-day must be Half Day.');

console.log('Phase 19 attendance status calculation regression: PASS');
