#!/usr/bin/env node
process.env.NODE_ENV = 'test';
process.env.ALLOW_DESTRUCTIVE_SEED = 'true';
process.env.JWT_SECRET = 'prelaunch-device-payroll-test';

const assert = require('node:assert/strict');
const { migrate } = require('../server/db/migrate');
const { seed } = require('../server/db/seed_saas');
const { query } = require('../server/config/database');
const { ingestPunch } = require('../server/services/device_service');
const payrollRoutes = require('../server/routes/payroll_routes');

async function main() {
  await migrate();
  const seedData = await seed();

  const tenant = (await query("SELECT id FROM tenants WHERE slug='acme' LIMIT 1")).rows[0];
  const employee = (await query("SELECT * FROM employees WHERE tenant_id=$1 AND emp_code='EMP-1002' LIMIT 1", [tenant.id])).rows[0];
  const device = (await query("SELECT id FROM devices WHERE tenant_id=$1 AND serial_number=$2 LIMIT 1", [tenant.id, seedData.deviceSerial])).rows[0];
  assert(tenant?.id && employee?.id && device?.id);

  // Exercise the real device ingestion path on a weekly-off Sunday.
  await ingestPunch({
    tenantId: tenant.id,
    deviceId: device.id,
    biometricPin: '1002',
    punchTime: '2026-01-04T04:00:00Z',
    punchType: 'in',
    verifyMode: 'fingerprint'
  });
  await ingestPunch({
    tenantId: tenant.id,
    deviceId: device.id,
    biometricPin: '1002',
    punchTime: '2026-01-04T08:00:00Z',
    punchType: 'out',
    verifyMode: 'fingerprint'
  });

  const attendance = (await query(
    "SELECT * FROM daily_attendance WHERE tenant_id=$1 AND employee_id=$2 AND work_date='2026-01-04'::date",
    [tenant.id, employee.id]
  )).rows[0];

  assert(attendance, 'Sunday attendance row should exist');
  assert.equal(attendance.is_weekly_off, true, 'Sunday should be flagged as weekly off');
  assert.equal(Number(attendance.overtime_minutes), 240, 'Four-hour Sunday session should become 240 overtime minutes');
  assert(attendance.last_out, 'Sunday session should have a clock-out');

  const { start, end } = payrollRoutes.monthRange('2026-01');
  const attendanceRows = (await query(
    "SELECT * FROM daily_attendance WHERE tenant_id=$1 AND employee_id=$2 AND work_date >= $3 AND work_date < $4",
    [tenant.id, employee.id, start, end]
  )).rows;
  const leaves = (await query(
    "SELECT employee_id,start_date,end_date,days_count,status,leave_type,is_paid FROM leave_requests WHERE tenant_id=$1 AND employee_id=$2 AND status='Approved' AND start_date < $3 AND end_date >= $4",
    [tenant.id, employee.id, end, start]
  )).rows;
  const rules = {
    month: '2026-01',
    salary: { salaryBasis:'scheduled_days', fixedDays:26, hoursPerDay:0, halfDayDeductionUnits:0.5, unpaidLeaveDeduction:true, absenceDeduction:true, halfDayDeduction:true, missingPunchDeduction:false, finalRounding:'1' },
    overtime: { enabled:true, rateMultiplier:1.5, weeklyOffMultiplier:1.5, holidayMultiplier:2, minimumMinutes:15, roundingMinutes:15, maximumMinutesPerDay:240, normalDay:true, weeklyOff:true, holiday:true, requiresApproval:false, autoApprove:true },
    break: { breakMinutes:60, multipleBreaks:true, excessBreakAction:'deduct', openBreakAction:'exception' },
    compliance: { pfEnabled:false, pfEmployeeRate:0, pfEmployerRate:0, pfBasePercent:100, esiEnabled:false, esiEmployeeRate:0, esiEmployerRate:0, esiBasePercent:100, ptEnabled:false, ptFixedAmount:0, tdsEnabled:false, tdsMode:'percent', tdsRate:0, tdsFixedAmount:0 }
  };
  const denominatorDates = [];
  for (let d = new Date('2026-01-01T12:00:00Z'); d < new Date('2026-02-01T12:00:00Z'); d.setUTCDate(d.getUTCDate()+1)) {
    denominatorDates.push(d.toISOString().slice(0,10));
  }
  const row = payrollRoutes.computeRow(
    employee,
    attendanceRows,
    leaves,
    denominatorDates,
    denominatorDates,
    [],
    rules,
    [],
    new Map()
  );
  assert(row.overtimePay > 0, 'Weekly-off Sunday work must produce overtime pay');
  console.log('Pre-launch device/payroll integration: PASS');
}

main().catch(err => { console.error(err); process.exitCode = 1; });
