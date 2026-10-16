const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const serverFiles = [
  'server/routes/attendance_routes.js',
  'server/routes/device_routes.js',
  'server/routes/leave_routes.js',
  'server/routes/payroll_routes.js',
  'server/routes/branch_routes.js',
  'server/routes/employee_routes.js',
  'server/routes/users_routes.js',
  'server/routes/leave_routes.js',
  'public/js/shell.js'
];
for (const file of serverFiles) {
  assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }), file + ' must parse');
}

const htmlFiles = [
  'public/attendance.html',
  'public/devices.html',
  'public/leave.html',
  'public/leave-settings.html',
  'public/branches.html',
  'public/employees.html',
  'public/settings.html',
  'public/login.html',
  'public/payroll.html'
];
for (const file of htmlFiles) {
  const html = read(file);
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  let inlineCount = 0;
  while ((match = scripts.exec(html)) !== null) {
    if (/\bsrc\s*=/.test(match[1]) || !match[2].trim()) continue;
    inlineCount++;
    assert.doesNotThrow(() => new vm.Script(match[2], { filename: file + ':inline-script-' + inlineCount }), file + ' inline script #' + inlineCount + ' must parse');
  }
  assert.ok(inlineCount > 0, file + ' should contain an inline page script');
}

const attendanceSource = read('server/routes/attendance_routes.js');
const attendanceUi = read('public/attendance.html');
const attendanceRoutes = require(path.join(root, 'server/routes/attendance_routes.js'));
assert.equal(attendanceRoutes.isValidManualCorrectionReason('Fix missed punch at 09:05'), true);
assert.equal(attendanceRoutes.isValidManualCorrectionReason('ગુજરાતી ભાષામાં કારણ'), true);
assert.equal(attendanceRoutes.isValidManualCorrectionReason('█'), false);
assert.equal(attendanceRoutes.isValidManualCorrectionReason(''), false);
assert.equal(attendanceRoutes.isValidManualCorrectionReason('***'), false);
assert.equal(attendanceRoutes.isValidManualCorrectionReason('   '), false);
assert.equal(attendanceRoutes.isValidManualCorrectionReason('Reason'.repeat(200)), false);
assert.ok(attendanceSource.includes('!hasFirstIn && !hasLastOut'), 'blank-in/blank-out correction must be rejected');
const manualUiLine = attendanceUi.split('\n').find(line => line.includes('async function editAttendance'));
assert.ok(manualUiLine, 'manual attendance editor must exist');
assert.ok(!manualUiLine.includes('\\\\d'), 'manual correction time regex must not be double-escaped');
assert.ok(attendanceUi.includes("a.status === 'Off' ? 'Weekly Off' : a.status"), 'weekly off must be labelled clearly');

const deviceRoutes = read('server/routes/device_routes.js');
const devicesUi = read('public/devices.html');
const schema = read('server/db/schema.sql');
assert.ok(deviceRoutes.includes('Device serial number is required'), 'device creation must require a real serial');
assert.ok(schema.includes('UNIQUE (tenant_id, serial_number)'), 'device serial must be unique per tenant');
assert.ok(deviceRoutes.includes("VALUES($1,$2,$3,$4,$5,$6,'offline')"), 'new devices must start offline');
assert.ok(deviceRoutes.includes("last_heartbeat=NOW()"), 'manual online action must refresh heartbeat');
assert.ok(devicesUi.includes('name="serialNumber"'), 'device form must ask for serial');
assert.ok(devicesUi.includes('showDeviceApiKey'), 'device key rotation must display the generated one-time key in a controlled dialog');
assert.ok(!devicesUi.includes('window.prompt'), 'device key workflow must not use ambiguous prompt dialogs');

const leaveSource = read('server/routes/leave_routes.js');
const leaveSettings = read('public/leave-settings.html');
const leaveUi = read('public/leave.html');
const leaveRoutes = require(path.join(root, 'server/routes/leave_routes.js'));
function policy(annualAllowance) {
  return leaveRoutes.validatePolicyInput({
    name: 'Annual Leave', paid: true, annualAllowance, maxConsecutiveDays: null,
    requiresApproval: true, deductsBalance: true, carryForward: false,
    carryForwardMax: 0, applicability: 'all', effectiveFrom: '2026-01-01', effectiveTo: null
  });
}
assert.ok(policy(365).value, '365 days is the maximum accepted annual allowance');
assert.ok(policy(400).error, '400 annual leave days must be rejected');
assert.ok(policy(1.5).error, 'fractional annual leave allowance must be rejected');
assert.ok(leaveSource.includes('calendarDays>365'), 'leave requests longer than 365 days must be rejected');
assert.ok(leaveSettings.includes('max="365" step="1"'), 'leave policy input must restrict the allowance to whole days');
assert.ok(leaveSettings.includes('max-h-[calc(100dvh-2rem)] overflow-y-auto'), 'policy edit dialog must fit small screens');
assert.ok(leaveUi.includes('max-h-[calc(100dvh-2rem)] overflow-y-auto'), 'leave application dialog must fit small screens');

const branchRoutes = read('server/routes/branch_routes.js');
const branchUi = read('public/branches.html');
assert.ok(branchRoutes.includes("router.delete('/:id'"), 'branch deletion endpoint must exist');
assert.ok(branchRoutes.includes('employee_count') && branchRoutes.includes('device_count') && branchRoutes.includes('holiday_count'), 'branch deletion must protect assigned records');
assert.ok(branchUi.includes('deleteBranch'), 'branch deletion must be discoverable in the UI');

const employeeRoutes = read('server/routes/employee_routes.js');
const employeesUi = read('public/employees.html');
assert.ok(employeeRoutes.includes("router.put('/bulk-status'"), 'bulk status route must exist');
assert.ok(employeeRoutes.includes('employeeIds') && employeeRoutes.includes("await client.query('BEGIN')"), 'bulk status changes must be transactional and validated');
assert.ok(employeesUi.includes('bulk-status-choice') && employeesUi.includes('/api/v1/employees/bulk-status'), 'bulk employee status must use a dropdown and atomic endpoint');
assert.ok(!employeesUi.includes("prompt('Set status to Active"), 'bulk status must not rely on typed prompt input');

const payrollRoutes = read('server/routes/payroll_routes.js');
const payrollUi = read('public/payroll.html');
assert.ok(payrollRoutes.includes('const placeholders = employeeIds.map((_, i) => "$" + (i + 2)).join(",");'), 'payroll bulk SQL placeholders must be numbered correctly');
assert.ok(payrollUi.includes('md:hidden') && payrollUi.includes('md:block'), 'payroll must provide mobile and desktop layouts');
assert.ok(payrollUi.includes("data.status==='Finalized'") || payrollUi.includes("data.status === 'Finalized'") || payrollUi.includes("data.locked||data.status==='Finalized'"), 'finalized payroll must be locked in the UI');
assert.ok(payrollUi.includes('data-payslip'), 'payroll detail/payslip action must remain available');

const shell = read('public/js/shell.js');
const css = read('public/css/salary-sathi-modern.css');
assert.ok(shell.includes('id="theme-toggle"') && shell.includes("salarysathi-theme"), 'theme toggle must exist and persist preference');
assert.ok(css.includes('html.sf-dark body') && css.includes('.sf-theme-toggle:active'), 'dark theme and toggle animation must be styled');
assert.ok(css.includes('flex:1 1 390px') && css.includes('min-width:140px'), 'search field must shrink before overlapping header actions');

const settings = read('public/settings.html');
assert.ok(settings.includes('id="password-form"') && settings.includes('/api/v1/auth/change-password'), 'settings must provide a secure password-change flow');
assert.ok(settings.includes('resetUserPassword') && settings.includes('/reset-password'), 'settings must allow authorized password resets for other users');
const userRoutes = read('server/routes/users_routes.js');
assert.ok(userRoutes.includes("router.post('/:id/reset-password'") && userRoutes.includes("req.user.role !== 'owner'"), 'only an owner may reset another owner password');
assert.ok(userRoutes.includes('auth_version=auth_version+1'), 'password reset must revoke existing sessions');
const login = read('public/login.html');
assert.ok(login.includes('no email-based recovery configured'), 'forgot-password guidance must be honest about recovery limitations');
assert.ok(leaveSettings.includes('Adjust Balance') && leaveSettings.includes('Reset / Initialize Year'), 'leave balance controls must be available in Settings');
assert.ok(leaveSettings.includes('/api/v1/leave/settings/balances/adjust') && leaveSettings.includes('/api/v1/leave/settings/balances/reset'), 'leave balance controls must call the existing endpoints');
assert.ok(leaveSource.includes('Number.isInteger(delta)') && leaveSource.includes('FOR UPDATE'), 'leave balance adjustments must be whole-day and serialized');

console.log('SalarySathi focused QA regressions: PASS');
