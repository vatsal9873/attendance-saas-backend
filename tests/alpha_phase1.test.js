const assert = require('assert');
const { evaluateDayAttendance } = require('../server/services/attendance_service');
const { getISTDateStr, getISTMinutesOfDay } = require('../server/utils/istTime');
const schedule = {
  mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
  tue: { working: true, start: '22:00', end: '06:00', isHalfDay: false },
  sun: { working: false }
};
const punch = punch_time => ({ punch_time });
assert.equal(getISTDateStr(new Date('2026-09-15T18:31:00Z')), '2026-09-16');
assert.equal(getISTMinutesOfDay(new Date('2026-09-15T18:31:00Z')), 1);
let r = evaluateDayAttendance({ schedule, grace_period_minutes: 10 }, [punch('2026-09-14T03:30:00Z'), punch('2026-09-14T12:30:00Z')], '2026-09-14');
assert.equal(r.status, 'Present'); assert.equal(r.expectedMinutes, 540); assert.equal(r.effectiveMinutes, 540);
r = evaluateDayAttendance({ schedule, grace_period_minutes: 10 }, [punch('2026-09-14T04:20:00Z'), punch('2026-09-14T12:30:00Z')], '2026-09-14');
assert.equal(r.status, 'Late'); assert.equal(r.lateMinutes, 50);
r = evaluateDayAttendance({ schedule, grace_period_minutes: 10 }, [punch('2026-09-15T16:30:00Z'), punch('2026-09-16T00:30:00Z')], '2026-09-15');
assert.equal(r.status, 'Present'); assert.equal(r.expectedMinutes, 480); assert.equal(r.effectiveMinutes, 480);
r = evaluateDayAttendance({ schedule, grace_period_minutes: 10 }, [], '2026-09-20');
assert.equal(r.status, 'Off');
console.log('Phase 1 attendance tests passed.');
