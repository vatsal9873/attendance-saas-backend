const assert = require('assert');
const fs = require('fs');
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase12-test-secret';

const {
  calculateAttendanceOverview,
  scheduledEndInstant,
} = require('../server/routes/dashboard_routes');

function run() {
  const now = new Date('2026-09-20T20:00:00+05:30');
  const records = [
    { status: 'Present', work_date: '2026-09-20', first_in: '2026-09-20T09:00:00+05:30', last_out: '2026-09-20T18:00:00+05:30', schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
    { status: 'Late', work_date: '2026-09-20', first_in: '2026-09-20T09:30:00+05:30', last_out: '2026-09-20T18:00:00+05:30', schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
    { status: 'Half Day', is_half_day: true, work_date: '2026-09-20', first_in: '2026-09-20T09:00:00+05:30', last_out: '2026-09-20T13:00:00+05:30', schedule: { sun: { working: true, start: '09:00', end: '13:00', isHalfDay: true } } },
    { status: 'Absent', work_date: '2026-09-20', schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
    { status: 'On Leave', work_date: '2026-09-20', schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
    { status: 'Present', work_date: '2026-09-20', first_in: '2026-09-20T09:00:00+05:30', last_out: '2026-09-20T17:00:00+05:30', schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
    { status: 'Present', work_date: '2026-09-20', first_in: '2026-09-20T09:00:00+05:30', last_out: null, schedule: { sun: { working: true, start: '09:00', end: '18:00' } } },
  ];

  const metrics = calculateAttendanceOverview(records, 2, now);
  assert.strictEqual(metrics.total, 7);
  assert.strictEqual(metrics.present, 3);
  assert.strictEqual(metrics.absent, 1);
  assert.strictEqual(metrics.halfDay, 1);
  assert.strictEqual(metrics.lateComers, 1);
  assert.strictEqual(metrics.earlyLeaving, 1, 'only a checkout before the scheduled end is early leaving');
  assert.strictEqual(metrics.onBreak, 2);
  assert.strictEqual(metrics.onLeave, 1);
  assert.strictEqual(metrics.missPunch, 1);

  const overnightEnd = scheduledEndInstant('2026-09-19', {
    sat: { working: true, start: '22:00', end: '06:00' }
  });
  assert.strictEqual(overnightEnd.toISOString(), '2026-09-20T00:30:00.000Z');
  const normalEnd = scheduledEndInstant('2026-09-20', { sun: { working: true, start: '09:00', end: '18:00' } });
  assert.strictEqual(normalEnd.toISOString(), '2026-09-20T12:30:00.000Z');

  const dashboard = fs.readFileSync(path.join(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
  for (const label of ['Total', 'Present', 'Absent', 'Half Day', 'Late Comers', 'Early leaving', 'On Break', 'On leave', 'Miss Punch', 'Detailed Attendance View']) {
    assert.ok(dashboard.includes(label), `Dashboard is missing metric label: ${label}`);
  }
  assert.ok(dashboard.includes('attendanceOverview'), 'Dashboard must consume backend attendanceOverview data.');
  assert.ok(dashboard.includes('attendance.html'), 'Detailed Attendance View must link to attendance records.');

  const attendance = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');
  assert.ok(attendance.includes('/api/v1/attendance/break/start'), 'Attendance UI must start breaks through the API.');
  assert.ok(attendance.includes('/api/v1/attendance/break/end'), 'Attendance UI must end breaks through the API.');

  const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8');
  assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS attendance_breaks'), 'Break table must be present in schema.');
  assert.ok(schema.includes('unique_active_employee_break'), 'Only one active break per employee must be enforced.');

  const dashboardRoutes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'dashboard_routes.js'), 'utf8');
  assert.ok(dashboardRoutes.includes('r.work_date instanceof Date ? r.work_date.toISOString().slice(0, 10) : String(r.work_date).slice(0, 10)'), 'Dashboard trend must handle PostgreSQL DATE strings and Date objects.');

  const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
  assert.ok(routes.includes("router.get('/breaks/active'"), 'Active-break endpoint must exist.');
  assert.ok(routes.includes("router.post('/break/start'"), 'Start-break endpoint must exist.');
  assert.ok(routes.includes("router.post('/break/end'"), 'End-break endpoint must exist.');

  console.log('Phase 12 dashboard attendance overview regression: PASS');
}

run();
