const assert = require('assert');
const fs = require('fs');
const path = require('path');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');

assert.ok(page.includes("const data = await Api.get('/api/v1/attendance?' + params.toString());"));
assert.ok(page.includes("try {\n    const breakData = await Api.get('/api/v1/attendance/breaks/active?date=' + encodeURIComponent(targetDate));"));
assert.ok(page.includes("breakServiceAvailable = false;"));
assert.ok(page.includes("const showBreakControls = breakServiceAvailable && canManageBreaks()"));
console.log('Phase 17 attendance core/break failure isolation regression: PASS');
