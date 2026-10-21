const fs = require('fs');
const path = require('path');
const assert = require('assert');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase11-test-secret';

const db = require('../server/config/database');
const attendanceService = require('../server/services/attendance_service');
const deviceService = require('../server/services/device_service');
const attendanceRoutes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'attendance_routes.js'), 'utf8');
const deviceServiceSource = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'device_service.js'), 'utf8');

(async () => {
  await db.migrate();

  const shift = { schedule: { sun:{working:true,start:'22:00',end:'06:00'},mon:{working:true,start:'22:00',end:'06:00'},tue:{working:true,start:'22:00',end:'06:00'},wed:{working:true,start:'22:00',end:'06:00'},thu:{working:true,start:'22:00',end:'06:00'},fri:{working:true,start:'22:00',end:'06:00'},sat:{working:true,start:'22:00',end:'06:00'} }, grace_period_minutes: 10 };
  const overnight = attendanceService.evaluateDayAttendance(shift, [
    { punch_time:'2026-09-16T22:30:00+05:30', punch_type:'in' },
    { punch_time:'2026-09-17T05:45:00+05:30', punch_type:'out' },
  ], '2026-09-17');
  // The employee is late at arrival and leaves 15 minutes before shift end, beyond the 10-minute grace.
  assert.strictEqual(overnight.status, 'Late + Early Leave');
  assert.strictEqual(overnight.effectiveMinutes, 435);
  assert.strictEqual(overnight.overtimeMinutes, 0);

  const multiSession = attendanceService.evaluateDayAttendance(
    { schedule: { thu:{working:true,start:'09:00',end:'18:00'} }, grace_period_minutes: 10 },
    [
      { punch_time:'2026-09-17T09:05:00+05:30', punch_type:'in' },
      { punch_time:'2026-09-17T13:00:00+05:30', punch_type:'out' },
      { punch_time:'2026-09-17T14:00:00+05:30', punch_type:'in' },
      { punch_time:'2026-09-17T18:00:00+05:30', punch_type:'out' },
    ],
    '2026-09-17'
  );
  assert.strictEqual(multiSession.effectiveMinutes, 475);

  const tenant = await db.query("INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING id", [`phase11-${Date.now()}`, 'Phase 11 Test']);
  const tenantId = tenant.rows[0].id;
  const shiftRow = await db.query('INSERT INTO shifts(tenant_id,name,grace_period_minutes,schedule) VALUES($1,$2,$3,$4) RETURNING id', [tenantId, 'Night Shift', 10, JSON.stringify(shift.schedule)]);
  const deviceRow = await db.query("INSERT INTO devices(tenant_id,name,serial_number,device_type,api_key_hash,location,status) VALUES($1,'Phase11 Device',$2,'fingerprint','hash','Test','online') RETURNING id", [tenantId, `P11-${Date.now()}`]);
  const employeeOne = await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,biometric_pin,shift_id,status,date_joined) VALUES($1,'P11-1','Night Worker','IT','Engineer',50000,'9001',$2,'Active','2026-01-01') RETURNING id", [tenantId, shiftRow.rows[0].id]);
  await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,biometric_pin,shift_id,status,date_joined) VALUES($1,'P11-2','Absent Worker','IT','Engineer',50000,'9002',$2,'Active','2026-01-01')", [tenantId, shiftRow.rows[0].id]);
  await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,biometric_pin,shift_id,status,date_joined) VALUES($1,'P11-3','Future Hire','IT','Engineer',50000,'9003',$2,'Active','2026-10-17')", [tenantId, shiftRow.rows[0].id]);

  await deviceService.ingestPunch({ tenantId, deviceId:deviceRow.rows[0].id, biometricPin:'9001', punchTime:'2026-09-16T22:30:00+05:30', punchType:'in', verifyMode:'fingerprint', externalEventId:'p11-in' });
  const second = await deviceService.ingestPunch({ tenantId, deviceId:deviceRow.rows[0].id, biometricPin:'9001', punchTime:'2026-09-17T05:45:00+05:30', punchType:'out', verifyMode:'fingerprint', externalEventId:'p11-out' });
  assert.strictEqual(second.attendance.work_date instanceof Date ? second.attendance.work_date.toISOString().slice(0,10) : String(second.attendance.work_date).slice(0,10), '2026-09-16');
  assert.strictEqual(Number(second.attendance.effective_minutes), 435);

  const materialized = await attendanceService.ensureDailyAttendanceForDate(tenantId, '2026-09-16');
  assert(materialized.created >= 1);
  const absent = await db.query("SELECT status FROM daily_attendance WHERE tenant_id=$1 AND work_date='2026-09-16' AND employee_id=(SELECT id FROM employees WHERE tenant_id=$1 AND emp_code='P11-2')", [tenantId]);
  assert.strictEqual(absent.rows[0].status, 'Absent');
  const futureHireAttendance = await db.query(
    "SELECT COUNT(*)::int AS total FROM daily_attendance WHERE tenant_id=$1 AND work_date='2026-09-16' AND employee_id=(SELECT id FROM employees WHERE tenant_id=$1 AND emp_code='P11-3')",
    [tenantId]
  );
  assert.strictEqual(Number(futureHireAttendance.rows[0].total), 0,
    'An employee whose joining date is after the work date must not receive historical attendance.');

  let tooLargeRejected = false;
  try {
    await deviceService.ingestPunch({ tenantId, deviceId:deviceRow.rows[0].id, biometricPin:'9001', punchTime:'2026-09-16T22:31:00+05:30', rawPayload:{data:'x'.repeat(40000)}, externalEventId:'p11-large' });
  } catch (err) { tooLargeRejected = /32 KB/.test(err.message); }
  assert.strictEqual(tooLargeRejected, true);

  assert(attendanceRoutes.includes('ensureDailyAttendanceForDate(req.tenantId, dateStr)'));
  assert(deviceServiceSource.includes("if (isPreviousOvernightContinuation) dateStr = previousDateStr"));
  assert(deviceServiceSource.includes("await client.query('BEGIN')"));

  console.log('Phase 11 attendance reconciliation, overnight handling, punch transactions, and payload-limit checks passed.');
})().catch(err => { console.error(err); process.exit(1); });
