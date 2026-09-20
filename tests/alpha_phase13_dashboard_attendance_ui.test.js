const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dashboard = fs.readFileSync(path.join(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
const attendance = fs.readFileSync(path.join(__dirname, '..', 'public', 'attendance.html'), 'utf8');
const api = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'api.js'), 'utf8');
const payroll = fs.readFileSync(path.join(__dirname, '..', 'public', 'payroll.html'), 'utf8');

function run() {
  assert.ok(dashboard.includes('attendanceOverviewHtml'), 'Dashboard must render the new attendance overview.');
  for (const legacyLabel of ['Present Today', 'Absent Today', 'Late Today', 'Total Employees']) {
    assert.ok(!dashboard.includes(legacyLabel), `Duplicate legacy dashboard card remains: ${legacyLabel}`);
  }
  for (const metric of ['Total', 'Present', 'Absent', 'Half Day', 'Late Comers', 'Early leaving', 'On Break', 'On leave']) {
    assert.ok(dashboard.includes(`metric('${metric}'`), `Missing dashboard metric: ${metric}`);
  }
  assert.ok(dashboard.includes('Miss Punch :'), 'Missing Miss Punch summary.');

  assert.ok(api.includes('const normalizedUser = data.user ? { ...data.user, role:'), 'Session refresh must normalize the user role for owner-only UI.');
  assert.ok(payroll.includes("${canApprove ? `<button id=\"run-payroll\""), 'Payroll run action must only render for Owner/Admin users.');
  assert.ok(payroll.includes("${data.locked ? 'disabled' : ''}"), 'Finalized payroll must disable the run action.');
  assert.ok(payroll.includes("${canApprove && !data.locked ? '' : 'disabled'}"), 'Finalized payroll must disable approval controls.');
  assert.ok(!payroll.includes("'Re-run & Lock'"), 'Payroll UI must not offer a re-run after finalization.');

  assert.ok(attendance.includes('const firstIn = a.firstIn || a.first_in ||'), 'Attendance UI must read first-in from API response.');
  assert.ok(attendance.includes('const lastOut = a.lastOut || a.last_out ||'), 'Attendance UI must read last-out from API response.');
  assert.ok(attendance.includes('const effectiveMinutes = Number(a.effectiveMinutes ?? a.effective_minutes ?? 0)'), 'Attendance UI must read effective minutes from API response.');
  assert.ok(attendance.includes('const correctionRequested = Boolean(a.correctionRequested ?? a.correction_requested)'), 'Attendance UI must read correction state from API response.');
  assert.ok(attendance.includes('a.employee_id || a.employee?.id'), 'Attendance UI must resolve the real employee ID.');
  assert.ok(attendance.includes("'Half Day': 'bg-orange-50 text-orange-700'"), 'Half Day status styling must exist.');
  assert.ok(attendance.includes("'Off': 'bg-slate-100 text-slate-500'"), 'Off status styling must exist.');

  console.log('Phase 13 dashboard cleanup + attendance record regression: PASS');
}

run();
