const assert = require('assert');
const fs = require('fs');
const path = require('path');

const route = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'),
  'utf8'
);

const correct = 'params.push(requestedDate); conditions.push(`a.work_date = $${params.length}`);';
const incorrect = 'params.push(requestedDate); conditions.push(`a.work_date = ${params.length}`);';

assert.ok(route.includes(correct), 'Attendance list must use a PostgreSQL parameter placeholder for requestedDate.');
assert.ok(!route.includes(incorrect), 'Attendance list must not interpolate the parameter index as a SQL integer literal.');

console.log('Phase 18 attendance SQL placeholder regression: PASS');
