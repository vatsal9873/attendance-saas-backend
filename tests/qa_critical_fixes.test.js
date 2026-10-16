const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const attendance = read('server/routes/attendance_routes.js');
const attendanceUi = read('public/attendance.html');
const devices = read('server/routes/device_routes.js');
const devicesUi = read('public/devices.html');
const branches = read('server/routes/branch_routes.js');
const branchesUi = read('public/branches.html');
const leave = read('server/routes/leave_routes.js');
const leaveSettingsUi = read('public/leave-settings.html');
const shell = read('public/js/shell.js');
const css = read('public/css/salary-sathi-modern.css');
const employeesUi = read('public/employees.html');

assert.match(attendance, /!hasFirstIn&&!hasLastOut/, 'empty manual corrections must be rejected');
assert.match(attendance, /cleanReason\.length>500/, 'correction reason length must be bounded');
assert.match(attendance, /normalize\('NFC'\)/, 'Unicode reasons should be normalized');
assert.match(attendance, /Punch Out must be after Punch In/, 'invalid punch order must be rejected');
assert.match(attendanceUi, /!firstIn\.trim\(\)&&!lastOut\.trim\(\)/, 'UI must reject empty corrections');
assert.match(attendanceUi, /\^\(\[01\]\\d\|2\[0-3\]\):\[0-5\]\\d\$/, 'UI HH:MM validation must use digit classes correctly');

assert.match(devices, /String\(serialNumber\|\|serial\|\|' '\)/, 'placeholder'); // replaced below
