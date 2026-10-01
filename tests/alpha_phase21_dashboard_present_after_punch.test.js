const assert = require('assert');
const { calculateAttendanceOverview } = require('../server/routes/dashboard_routes');

const base = {
  status: 'Absent',
  is_half_day: false,
  work_date: '2026-10-01',
  first_in: null,
  last_out: null,
  schedule: null,
};

let result = calculateAttendanceOverview([base]);
assert.strictEqual(result.absent, 1);
assert.strictEqual(result.present, 0);

result = calculateAttendanceOverview([{ ...base, status: 'Present', first_in: '2026-10-01T03:30:00.000Z' }]);
assert.strictEqual(result.present, 1);
assert.strictEqual(result.absent, 0);

result = calculateAttendanceOverview([{ ...base, status: 'Late', first_in: '2026-10-01T04:15:00.000Z' }]);
assert.strictEqual(result.present, 1, 'Late punch-in must count as Present');
assert.strictEqual(result.lateComers, 1);
assert.strictEqual(result.absent, 0);

result = calculateAttendanceOverview([{ ...base, status: 'Incomplete / Missing Punch', first_in: '2026-10-01T04:15:00.000Z' }]);
assert.strictEqual(result.present, 1, 'Punched-in missing-punch row must count as Present');
assert.strictEqual(result.absent, 0);

result = calculateAttendanceOverview([{ ...base, status: 'On Leave', first_in: null }]);
assert.strictEqual(result.present, 0);
assert.strictEqual(result.onLeave, 1);

console.log('Phase 21 dashboard present-after-punch regression: PASS');
