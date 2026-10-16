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
  [{ punch_time: '2026-09-21T06:00:00.000Z', punch_type: 'auto' }],
  '2026-09-21'
);
assert.strictEqual(late.status, 'Incomplete / Missing Punch', 'An unmatched IN punch must remain incomplete until an OUT punch arrives.');
assert.strictEqual(late.lateMinutes, 150, 'Late minutes should be measured from scheduled start, not grace-adjusted start.');

const onTime = evaluateDayAttendance(
  shift,
  [{ punch_time: '2026-09-21T03:35:00.000Z', punch_type: 'auto' }],
  '2026-09-21'
);
assert.strictEqual(onTime.status, 'Incomplete / Missing Punch', 'An unmatched IN punch remains incomplete even when it arrives on time.');

const halfDay = evaluateDayAttendance(
  {
    schedule: { mon: { working: true, start: '09:00', end: '13:00', isHalfDay: true } },
    grace_period_minutes: 10
  },
  [{ punch_time: '2026-09-21T03:30:00.000Z', punch_type: 'auto' }],
  '2026-09-21'
);
assert.strictEqual(halfDay.status, 'Incomplete / Missing Punch', 'An explicitly half-day schedule still needs a matched OUT punch to finalize the day.');

console.log('Phase 19 attendance status calculation regression: PASS');
