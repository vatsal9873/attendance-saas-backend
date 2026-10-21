require('dotenv').config();

// This suite calls seed(), which intentionally wipes and recreates the test database.
// Never allow it to run against Neon or another configured PostgreSQL database.
if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
  throw new Error('test_saas_backend.js uses a destructive seed and must run without DATABASE_URL/DATABASE_URL_UNPOOLED.');
}

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret';

const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { io: ClientIO } = require('socket.io-client');
const { migrate, query } = require('../server/config/database');
const { seed } = require('../server/db/seed_saas');
const realtime = require('../server/services/realtime_service');
const { securityHeaders } = require('../server/middleware/security');

const authRoutes = require('../server/routes/auth_routes');
const saasRoutes = require('../server/routes/saas_routes');
const deviceRoutes = require('../server/routes/device_routes');
const employeeRoutes = require('../server/routes/employee_routes');
const shiftRoutes = require('../server/routes/shift_routes');
const attendanceRoutes = require('../server/routes/attendance_routes');
const leaveRoutes = require('../server/routes/leave_routes');
const rulesRoutes = require('../server/routes/rules_routes');
const payrollRoutes = require('../server/routes/payroll_routes');
const branchRoutes = require('../server/routes/branch_routes');
const userRoutes = require('../server/routes/users_routes');

let server;
let baseUrl;
let socketClient;
const PORT = 3899;

async function api(endpoint, options = {}) {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => null);
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const setCookie = setCookies[0] || res.headers.get('set-cookie');
  return { status: res.status, data, setCookie, csp: res.headers.get('content-security-policy') };
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`  ✓ ${message}`);
}

async function login(email, password) {
  const result = await api('/api/v1/auth/login', { method: 'POST', body: { email, password } });
  assert(result.status === 200, `Login succeeded for ${email}`);
  assert(typeof result.setCookie === 'string' && result.setCookie.includes('wc_session='), `HttpOnly session cookie issued for ${email}`);
  return { ...result.data, _sessionCookie: result.setCookie.split(';')[0] };
}

async function runTests() {
  console.log('========================================================');
  console.log(' STARTING SAFE SAAS BACKEND VERIFICATION SUITE');
  console.log(' Database mode: pg-mem only (destructive seed is isolated)');
  console.log('========================================================\n');

  const cspHeaders = {};
  let cspNextCalled = false;
  securityHeaders({}, {
    setHeader(name, value) { cspHeaders[name.toLowerCase()] = value; }
  }, () => { cspNextCalled = true; });
  assert(cspNextCalled, 'Security header middleware calls next()');
  assert(String(cspHeaders['content-security-policy'] || '').includes("default-src 'self'"), 'CSP baseline is emitted by security middleware');
  assert(String(cspHeaders['content-security-policy'] || '').includes("frame-ancestors 'none'"), 'CSP blocks framing');

  const app = express();
  app.use(securityHeaders);
  app.use(express.json());
  server = http.createServer(app);
  realtime.init(server);

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/saas', saasRoutes);
  app.use('/api/v1/devices', deviceRoutes);
  app.use('/api/v1/employees', employeeRoutes);
  app.use('/api/v1/shifts', shiftRoutes);
  app.use('/api/v1/attendance', attendanceRoutes);
  app.use('/api/v1/leave', leaveRoutes);
  app.use('/api/v1/rules', rulesRoutes);
  app.use('/api/v1/payroll', payrollRoutes);
  app.use('/api/v1/branches', branchRoutes);
  app.use('/api/v1/users', userRoutes);

  await new Promise(resolve => server.listen(PORT, resolve));
  baseUrl = `http://localhost:${PORT}`;

  console.log('\n[Test Step 1] Database migration & seed');
  await migrate();
  const seedData = await seed();
  assert(seedData.superAdmin.role === 'superadmin', 'SuperAdmin seeded');
  assert(seedData.acme.slug === 'acme', 'Acme tenant seeded');
  assert(seedData.globex.slug === 'globex', 'Globex tenant seeded');

  console.log('\n[Test Step 2] Authentication & tenant isolation');
  const superAdmin = await login('superadmin@saasattendance.com', 'SuperAdmin123!');
  const acme = await login('elena@staffivo.demo', 'demo1234');
  const globex = await login('sarah@globex.demo', 'demo1234');

  const cookieMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: acme._sessionCookie } });
  assert(cookieMeRes.status === 200, 'HttpOnly session cookie authenticates the /me endpoint');
  const cookieMe = await cookieMeRes.json();
  assert(cookieMe.user?.email === 'elena@staffivo.demo', 'Cookie session resolves the correct tenant user');

  const acmeEmployees = await api('/api/v1/employees', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(acmeEmployees.status === 200, 'Acme employee list returned 200');
  assert(Array.isArray(acmeEmployees.data.employees), 'Employee API returns the current { employees, total } shape');
  assert(acmeEmployees.data.employees.length === 2, 'Acme starts with 2 employees');
  assert(acmeEmployees.data.employees.some(e => e.name === 'Tejas Patel'), 'Tejas belongs to Acme');

  const globexEmployees = await api('/api/v1/employees', {
    headers: { Authorization: `Bearer ${globex.token}` }
  });
  assert(globexEmployees.status === 200, 'Globex employee list returned 200');
  assert(globexEmployees.data.employees.length === 0, 'Globex cannot see Acme employees');

  const saasStats = await api('/api/v1/saas/stats', {
    headers: { Authorization: `Bearer ${superAdmin.token}` }
  });
  assert(saasStats.status === 200, 'SuperAdmin SaaS stats returned 200');
  assert(saasStats.data.totalTenants >= 2, 'SaaS stats include both seeded tenants');

  console.log('\n[Test Step 3] Employee quota enforcement');
  await query('UPDATE tenants SET max_employees = 1 WHERE id = $1', [globex.user.tenantId]);

  const emp1 = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${globex.token}` },
    body: {
      empCode: 'GLX-101', name: 'Alice Globex', department: 'QA', role: 'Tester',
      baseSalary: 30000, biometricPin: '2001'
    }
  });
  assert(emp1.status === 201, 'Employee can be created within quota');

  const emp2 = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${globex.token}` },
    body: {
      empCode: 'GLX-102', name: 'Bob Globex', department: 'QA', role: 'Tester',
      baseSalary: 30000, biometricPin: '2002'
    }
  });
  assert(emp2.status === 403, 'Second employee is rejected after quota is reached');
  assert(String(emp2.data?.error || '').includes('Employee quota exceeded'), 'Quota error explains the limit');

  console.log('\n[Test Step 4] Biometric authentication & attendance');
  const socketReceivedPunches = [];
  socketClient = ClientIO(`http://localhost:${PORT}`, {
    auth: { token: acme.token },
    transports: ['websocket']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connection timed out')), 3000);
    socketClient.once('connect', () => { clearTimeout(timer); resolve(); });
    socketClient.once('connect_error', reject);
  });
  socketClient.on('punch_event', event => socketReceivedPunches.push(event));
  assert(true, 'Socket.io dashboard connection authenticated');

  const badPunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': 'BIO-ACME-01', 'X-Device-Key': 'invalid_secret_key_hack' },
    body: { biometricPin: '1001' }
  });
  assert(badPunch.status === 401, 'Invalid device key is rejected');

  const validPunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': seedData.deviceKey },
    body: { biometricPin: '1001', punchTime: '2026-09-10T08:55:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(validPunch.status === 201, 'Valid biometric punch is accepted');
  assert(validPunch.data.attendance.status === 'Incomplete / Missing Punch', 'A punch-in without a punch-out stays incomplete until checkout is recorded');

  await new Promise(resolve => setTimeout(resolve, 150));
  assert(socketReceivedPunches.length >= 1, 'Punch event is broadcast through Socket.io');

  const clockOut = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': seedData.deviceKey },
    body: { biometricPin: '1001', punchTime: '2026-09-10T18:30:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(clockOut.status === 201, 'Clock-out punch is accepted');
  assert(clockOut.data.attendance.effective_minutes > 500, 'Effective minutes are calculated');


  const punchEmployee=await query('SELECT id FROM employees WHERE tenant_id=$1 AND biometric_pin=$2',[acme.user.tenantId,'1001']);
  assert(punchEmployee.rows.length===1,'Biometric fixture employee can be located for manual correction tests');
  const dailyRowResult=await query('SELECT id FROM daily_attendance WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3',[acme.user.tenantId,punchEmployee.rows[0].id,'2026-09-10']);
  assert(dailyRowResult.rows.length===1,'Manual correction test has a seeded attendance row');
  const manualId=dailyRowResult.rows[0].id;
  const emptyManual=await api('/api/v1/attendance/'+manualId+'/manual-correction',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{firstIn:'',lastOut:'',reason:'Empty correction █ '}});
  assert(emptyManual.status===400,'Manual correction rejects requests with both punch times empty');
  const invalidManual=await api('/api/v1/attendance/'+manualId+'/manual-correction',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{firstIn:'25:70',lastOut:'18:25',reason:'Invalid time'}});
  assert(invalidManual.status===400,'Manual correction rejects out-of-range HH:MM values');
  const validManual=await api('/api/v1/attendance/'+manualId+'/manual-correction',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{firstIn:'08:56',lastOut:'18:25',reason:'Corrected device record █ '}});
  assert(validManual.status===200,'Manual correction accepts valid times and Unicode symbols in reason');

  console.log('\n[Test Step 5] Leave workflow');
  const tejas = acmeEmployees.data.employees.find(e => e.name === 'Tejas Patel');
  const leaveReq = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: {
      employeeId: tejas.id,
      leaveType: 'Sick Leave',
      startDate: '2026-09-15',
      endDate: '2026-09-16',
      daysCount: 2,
      reason: 'QA test'
    }
  });
  assert(leaveReq.status === 201, `Leave request is created (status ${leaveReq.status}): ${JSON.stringify(leaveReq.data)}`);
  assert(leaveReq.data.leaveRequest?.status === 'Pending', 'New leave request starts Pending');

  const fractionalLeave = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: {
      employeeId: tejas.id,
      leaveType: 'Sick Leave',
      startDate: '2026-09-20',
      endDate: '2026-09-20',
      daysCount: 0.5,
      reason: 'Half-day must be represented through attendance, not leave calendar'
    }
  });
  assert(fractionalLeave.status === 400, 'Leave API rejects fractional calendar-day requests');
  const invalidAnnualPolicy=await api('/api/v1/leave/settings/policies',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA invalid 400 days',paid:true,annualAllowance:400,maxConsecutiveDays:null,requiresApproval:true,deductsBalance:true,carryForward:false,carryForwardMax:0,applicability:'all',effectiveFrom:'2026-01-01',effectiveTo:null}});
  assert(invalidAnnualPolicy.status===400,'Leave policy rejects 400 annual days');
  const fractionalAnnualPolicy=await api('/api/v1/leave/settings/policies',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA fractional days',paid:true,annualAllowance:1.5,maxConsecutiveDays:null,requiresApproval:true,deductsBalance:true,carryForward:false,carryForwardMax:0,applicability:'all',effectiveFrom:'2026-01-01',effectiveTo:null}});
  assert(fractionalAnnualPolicy.status===400,'Leave policy rejects fractional annual allowance');
  const maxAnnualPolicy=await api('/api/v1/leave/settings/policies',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA invalid 366 days',paid:true,annualAllowance:366,maxConsecutiveDays:null,requiresApproval:true,deductsBalance:true,carryForward:false,carryForwardMax:0,applicability:'all',effectiveFrom:'2026-01-01',effectiveTo:null}});
  assert(maxAnnualPolicy.status===400,'Leave policy rejects 366 annual days as exceeding the 365-day cap');
  const fractionalConsecutivePolicy=await api('/api/v1/leave/settings/policies',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA fractional consecutive days',paid:true,annualAllowance:12,maxConsecutiveDays:1.5,requiresApproval:true,deductsBalance:true,carryForward:false,carryForwardMax:0,applicability:'all',effectiveFrom:'2026-01-01',effectiveTo:null}});
  assert(fractionalConsecutivePolicy.status===400,'Leave policy rejects fractional maximum consecutive leave days');


  const approveRes = await api(`/api/v1/leave/${leaveReq.data.leaveRequest.id}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { status: 'Approved' }
  });
  assert(approveRes.status === 200, 'Pending leave can be approved');
  const balanceRes = await query('SELECT leave_balances FROM employees WHERE id = $1', [tejas.id]);
  const balanceRaw = balanceRes.rows[0].leave_balances;
  const balance = typeof balanceRaw === 'string' ? JSON.parse(balanceRaw) : balanceRaw;
  assert(Number(balance.sick.used) === 2, 'Approved paid sick leave consumes exactly two balance days');

  const attendanceOnLeave = await api('/api/v1/attendance/daily?date=2026-09-15', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  const tejasAttendance = attendanceOnLeave.data.attendance.find(a => a.employee_id === tejas.id);
  assert(tejasAttendance?.status === 'On Leave', 'Approved leave creates On Leave attendance');

  const chronologyPolicy=await api('/api/v1/leave/settings/policies',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA Chronology Policy',paid:true,annualAllowance:1,maxConsecutiveDays:null,requiresApproval:true,deductsBalance:true,carryForward:false,carryForwardMax:0,applicability:'all',effectiveFrom:'2026-01-01',effectiveTo:null}});
  assert(chronologyPolicy.status===201,'A one-day QA leave policy can be created for chronological allocation testing');
  const laterLeave=await api('/api/v1/leave',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{employeeId:tejas.id,leaveType:'QA Chronology Policy',startDate:'2026-09-05',endDate:'2026-09-06',daysCount:2,reason:'Chronology test: approve later dates first'}});
  assert(laterLeave.status===201,'Later-dated leave request is created');
  const approveLaterLeave=await api('/api/v1/leave/'+laterLeave.data.leaveRequest.id+'/status',{method:'PATCH',headers:{Authorization:'Bearer '+acme.token},body:{status:'Approved'}});
  assert(approveLaterLeave.status===200,'Later-dated leave can be approved first');
  const earlierLeave=await api('/api/v1/leave',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{employeeId:tejas.id,leaveType:'QA Chronology Policy',startDate:'2026-09-02',endDate:'2026-09-03',daysCount:2,reason:'Chronology test: older leave approved second'}});
  assert(earlierLeave.status===201,'Earlier-dated leave request is created without overlap');
  const approveEarlierLeave=await api('/api/v1/leave/'+earlierLeave.data.leaveRequest.id+'/status',{method:'PATCH',headers:{Authorization:'Bearer '+acme.token},body:{status:'Approved'}});
  assert(approveEarlierLeave.status===200,'Earlier-dated leave can be approved second');
  const allocations=await query('SELECT work_date,is_paid FROM leave_day_allocations WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND work_date >= $4::date AND work_date <= $5::date ORDER BY work_date',[acme.user.tenantId,tejas.id,chronologyPolicy.data.policy.id,'2026-09-02','2026-09-06']);
  const allocationMap=new Map(allocations.rows.map(row=>[row.work_date instanceof Date?row.work_date.toISOString().slice(0,10):String(row.work_date).slice(0,10),Boolean(row.is_paid)]));
  assert(allocationMap.get('2026-09-02')===true,'Oldest leave day receives the paid balance even when its request was approved later: '+JSON.stringify({rows:allocations.rows,map:[...allocationMap]}));
  assert(allocationMap.get('2026-09-03')===false&&allocationMap.get('2026-09-05')===false&&allocationMap.get('2026-09-06')===false,'Later leave days become unpaid after the one-day balance is allocated chronologically');
  const chronologyBalance=await query('SELECT used_days FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=2026',[acme.user.tenantId,tejas.id,chronologyPolicy.data.policy.id]);
  assert(Number(chronologyBalance.rows[0]?.used_days)===1,'Chronological reallocation preserves the one-day leave balance');
  const pendingLeaveLock=await api('/api/v1/leave',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{employeeId:tejas.id,leaveType:'Sick Leave',startDate:'2026-09-21',endDate:'2026-09-21',daysCount:1,reason:'QA lock regression'}});
  assert(pendingLeaveLock.status===201&&pendingLeaveLock.data.leaveRequest?.status==='Pending','A separate leave request remains pending for the finalized-period lock test');
  const qaPayrollHoliday=await api('/api/v1/rules/holidays',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{holidayDate:'2026-09-25',name:'QA payroll lock regression holiday',paid:true,overtimeEnabled:true}});
  assert(qaPayrollHoliday.status===201,'Owner can set up a holiday fixture before payroll finalization');

  console.log('\n[Test Step 6] Payroll workflow');
  const payrollPreview = await api('/api/v1/payroll?month=2026-09', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(payrollPreview.status === 200, `Payroll preview returns 200: ${JSON.stringify(payrollPreview.data)}`);
  assert(payrollPreview.data.rows.length === 2, 'Payroll preview contains both active Acme employees');
  const tejasPayroll = payrollPreview.data.rows.find(r => r.employeeId === tejas.id);
  assert(tejasPayroll && tejasPayroll.daysLeave >= 2, 'Payroll recognizes approved paid leave');
  assert(Number(tejasPayroll.totalDeductions) >= 0 && Number(tejasPayroll.finalSalary) >= 0, 'Payroll produces non-negative salary values');

  const payrollApprove = await api('/api/v1/payroll/approve', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-09', employeeIds: [tejas.id], status: 'Ready' }
  });
  assert(payrollApprove.status === 200, `Payroll employee can be marked Ready: ${JSON.stringify(payrollApprove.data)}`);

  const payrollChecks = await api('/api/v1/payroll/checks?month=2026-09', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(payrollChecks.status===200,'Owner can inspect payroll preflight checks');
  assert(Array.isArray(payrollChecks.data.hardBlocks)&&Array.isArray(payrollChecks.data.warnings),'Payroll checks separate hard blocks from warnings');
  assert(payrollChecks.data.hardBlocks.length===0,'Seeded payroll rows have no hard-blocking salary issue');
  const mutateApprovedRow=await query(
    "UPDATE daily_attendance SET overtime_minutes=COALESCE(overtime_minutes,0)+15,updated_at=NOW() WHERE tenant_id=$1 AND employee_id=$2 AND work_date='2026-09-10' RETURNING id",
    [acme.user.tenantId,tejas.id]
  );
  assert(mutateApprovedRow.rows.length===1,'Pay-relevant attendance can be changed in the test fixture after approval');
  const staleRun=await api('/api/v1/payroll/run',{
    method:'POST',
    headers:{Authorization:`Bearer ${acme.token}`},
    body:{month:'2026-09',acknowledgeWarnings:true}
  });
  assert(staleRun.status===409&&staleRun.data.changedSinceApproval?.some(row=>row.employeeId===tejas.id),'Finalization rejects a Ready row whose pay changed after approval');
  const staleApproval=await query('SELECT status,approved_net,approved_hash FROM payroll_approvals WHERE tenant_id=$1 AND employee_id=$2 AND period_month=$3',[acme.user.tenantId,tejas.id,'2026-09']);
  assert(staleApproval.rows[0]?.status==='Pending'&&staleApproval.rows[0]?.approved_net==null&&staleApproval.rows[0]?.approved_hash==null,'A stale Ready row is returned to Pending and its approval fingerprint is cleared');
  const refreshedApproval=await api('/api/v1/payroll/approve',{
    method:'PUT',
    headers:{Authorization:`Bearer ${acme.token}`},
    body:{month:'2026-09',employeeIds:[tejas.id],status:'Ready'}
  });
  assert(refreshedApproval.status===200,'Owner can approve the recalculated payroll row after reviewing the change');
  const payrollRun = await api('/api/v1/payroll/run', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-09', acknowledgeWarnings: true }
  });
  assert(payrollRun.status === 200, `Approved payroll can be finalized after refreshed approval: ${JSON.stringify(payrollRun.data)}`);
  assert(payrollRun.data.paidCount === 1, 'Only the Ready employee is finalized for payout');

  const lockedPreview = await api('/api/v1/payroll?month=2026-09', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(lockedPreview.status === 200 && lockedPreview.data.locked === true, 'Finalized payroll month is locked');
  assert(lockedPreview.data.rows.some(r=>r.employeeId===tejas.id),'Finalized payroll preview is served from the saved employee snapshot');
  const lockedCorrection=await api('/api/v1/attendance/'+manualId+'/manual-correction',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{firstIn:'08:57',lastOut:'18:26',reason:'Post-finalization correction must be blocked'}});
  assert(lockedCorrection.status===409,'Attendance correction is blocked after the pay period is finalized');
  const lockedLeaveApproval=await api('/api/v1/leave/'+pendingLeaveLock.data.leaveRequest.id+'/status',{method:'PATCH',headers:{Authorization:'Bearer '+acme.token},body:{status:'Approved'}});
  assert(lockedLeaveApproval.status===409,'Approving leave for a finalized payroll period is blocked');
  const lockedHolidayEdit=await api('/api/v1/rules/holidays/'+qaPayrollHoliday.data.holiday.id,{method:'PUT',headers:{Authorization:'Bearer '+acme.token},body:{name:'Must not change after payroll finalization'}});
  assert(lockedHolidayEdit.status===409,'A holiday affecting a finalized payroll period cannot be edited');
  const payrollHistory=await api('/api/v1/payroll/runs',{headers:{Authorization:'Bearer '+acme.token}});
  assert(payrollHistory.status===200&&payrollHistory.data.runs.some(r=>(r.periodMonth||r.period_month)==='2026-09'),'Payroll history exposes the finalized period');
  const monthParts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit'}).formatToParts(new Date());
  const currentMonth=monthParts.find(x=>x.type==='year').value+'-'+monthParts.find(x=>x.type==='month').value;
  const prematureRun=await api('/api/v1/payroll/run',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{month:currentMonth}});
  assert(prematureRun.status===400,'Payroll cannot be finalized before the selected month ends');


  console.log('\\n[Test Step 8] Device, branch and password reset regressions');
  const noSerial=await api('/api/v1/devices',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA terminal without serial',location:'QA lab',type:'Fingerprint'}});
  assert(noSerial.status===400,'Device registration requires an explicit hardware serial');
  const qaSerial='QA-'+Date.now().toString().slice(-8);
  const addedDevice=await api('/api/v1/devices',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'QA terminal',location:'QA lab',type:'Fingerprint',serialNumber:qaSerial}});
  assert(addedDevice.status===201&&addedDevice.data.device.status==='offline','New devices start offline until a heartbeat is observed');
  const duplicateDevice=await api('/api/v1/devices',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{name:'Duplicate QA terminal',location:'QA lab',type:'Fingerprint',serialNumber:qaSerial.toLowerCase()}});
  assert(duplicateDevice.status===409,'Device serial uniqueness is case-insensitive within an organization');
  const deviceId=addedDevice.data.device.id, originalApiKey=addedDevice.data.apiKey;
  const onlineDevice=await api('/api/v1/devices/'+deviceId,{method:'PUT',headers:{Authorization:'Bearer '+acme.token},body:{status:'online'}});
  assert(onlineDevice.status===200,'Device can be marked online');
  const devicesAfterOnline=await api('/api/v1/devices',{headers:{Authorization:'Bearer '+acme.token}});
  assert(devicesAfterOnline.status===200&&devicesAfterOnline.data.devices.some(d=>d.id===deviceId&&d.status==='online'),'Online state survives device-list status calculation');
  const rotated=await api('/api/v1/devices/'+deviceId+'/rotate-key',{method:'POST',headers:{Authorization:'Bearer '+acme.token},body:{apiKey:'client supplied value must be ignored'}});
  assert(rotated.status===200&&rotated.data.apiKey!==originalApiKey,'API key rotation generates a new server-owned key');
  const oldDeviceKey=await api('/api/v1/devices/punch',{method:'POST',headers:{'X-Device-Serial':qaSerial,'X-Device-Key':originalApiKey},body:{biometricPin:'1001'}});
  assert(oldDeviceKey.status===401,'Old device API key is invalidated after rotation');

  const branchCode='QA-'+Date.now().toString().slice(-8);
  const branchCreated=await api('/api/v1/branches',{method:'POST',headers:{Authorization:'Bearer '+globex.token},body:{name:'Temporary QA branch '+branchCode,code:branchCode}});
  assert(branchCreated.status===201,'Test branch can be created');
  const branchHoliday=await query("INSERT INTO company_holidays(tenant_id,holiday_date,name,paid,overtime_enabled,branch_id) VALUES($1,$2::date,$3,TRUE,TRUE,$4) RETURNING id",[globex.user.tenantId,'2026-12-25','QA branch reference '+branchCode,branchCreated.data.branch.id]);
  const blockedBranchDelete=await api('/api/v1/branches/'+branchCreated.data.branch.id,{method:'DELETE',headers:{Authorization:'Bearer '+globex.token}});
  assert(blockedBranchDelete.status===409,'Branch deletion is blocked while a branch-specific holiday references it');
  await query('DELETE FROM company_holidays WHERE tenant_id=$1 AND id=$2',[globex.user.tenantId,branchHoliday.rows[0].id]);
  const branchDeleted=await api('/api/v1/branches/'+branchCreated.data.branch.id,{method:'DELETE',headers:{Authorization:'Bearer '+globex.token}});
  assert(branchDeleted.status===204,'Unreferenced branch can be deleted');

  const initialQaPassword=crypto.randomBytes(24).toString('base64url');
  const rotatedQaPassword=crypto.randomBytes(24).toString('base64url');
  const teamCreated=await api('/api/v1/users',{method:'POST',headers:{Authorization:'Bearer '+globex.token},body:{name:'QA Payroll Role Test',email:'qa-payroll-role-'+Date.now()+'@example.test',password:initialQaPassword,role:'Manager',title:'Automated role regression'}});
  assert(teamCreated.status===201,'Owner can create a temporary isolated role-test user');
  const teamId=teamCreated.data.user.id;
  const teamReset=await api('/api/v1/users/'+teamId+'/reset-password',{method:'POST',headers:{Authorization:'Bearer '+globex.token},body:{newPassword:rotatedQaPassword}});
  assert(teamReset.status===200,'Owner/admin password reset endpoint succeeds for another user');
  const teamLogin=await api('/api/v1/auth/login',{method:'POST',body:{email:teamCreated.data.user.email,password:rotatedQaPassword}});
  assert(teamLogin.status===200,'Reset user can sign in with the new password');
  const salaryRoutes=[
    ['/api/v1/payroll?month=2026-09','payroll preview'],
    ['/api/v1/payroll/checks?month=2026-09','payroll preflight checks'],
    ['/api/v1/payroll/runs','payroll run history'],
    ['/api/v1/payroll/advances','salary advances']
  ];
  for(const [endpoint,label] of salaryRoutes){
    const denied=await api(endpoint,{headers:{Authorization:'Bearer '+teamLogin.data.token}});
    assert(denied.status===403,'Manager cannot access '+label);
  }
  await query("UPDATE users SET role='viewer' WHERE id=$1 AND tenant_id=$2",[teamId,globex.user.tenantId]);
  const viewerLogin=await api('/api/v1/auth/login',{method:'POST',body:{email:teamCreated.data.user.email,password:rotatedQaPassword}});
  assert(viewerLogin.status===200,'Role-updated QA user can sign in as Viewer');
  for(const [endpoint,label] of salaryRoutes){
    const denied=await api(endpoint,{headers:{Authorization:'Bearer '+viewerLogin.data.token}});
    assert(denied.status===403,'Viewer cannot access '+label);
  }
  await query("UPDATE users SET role='admin' WHERE id=$1 AND tenant_id=$2",[teamId,globex.user.tenantId]);
  const adminLogin=await api('/api/v1/auth/login',{method:'POST',body:{email:teamCreated.data.user.email,password:rotatedQaPassword}});
  assert(adminLogin.status===200,'Role-updated QA user can sign in as Admin');
  for(const [endpoint,label] of salaryRoutes){
    const allowed=await api(endpoint,{headers:{Authorization:'Bearer '+adminLogin.data.token}});
    assert(allowed.status===200,'Admin can access '+label);
  }

  console.log('\n[Test Step 8.5] Permanent employee deletion safety and cascade audit');
  const deletionEmployeeRes = await query(
    "INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,status) VALUES($1,$2,$3,$4,$5,$6,'Active') RETURNING id",
    [acme.user.tenantId, 'DEL-QA-' + Date.now(), 'Permanent Delete QA Employee', 'QA', 'Tester', 25000]
  );
  const deletionEmployeeId = deletionEmployeeRes.rows[0].id;
  await query(
    "INSERT INTO punch_logs(tenant_id,employee_id,punch_time,punch_type) VALUES($1,$2,$3,'in')",
    [acme.user.tenantId, deletionEmployeeId, '2026-10-15T09:00:00+05:30']
  );
  await query(
    "INSERT INTO daily_attendance(tenant_id,employee_id,work_date,status,first_in,last_out) VALUES($1,$2,'2026-10-15','Present',$3,$4)",
    [acme.user.tenantId, deletionEmployeeId, '2026-10-15T09:00:00+05:30', '2026-10-15T18:00:00+05:30']
  );
  await query(
    "INSERT INTO leave_requests(tenant_id,employee_id,leave_type,start_date,end_date,days_count,reason,status) VALUES($1,$2,'Casual Leave','2026-10-20','2026-10-20',1,'QA cascade test','Pending')",
    [acme.user.tenantId, deletionEmployeeId]
  );
  await query(
    "INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status) VALUES($1,$2,'2026-10','Pending')",
    [acme.user.tenantId, deletionEmployeeId]
  );
  await query(
    "INSERT INTO salary_advances(tenant_id,employee_id,original_amount,remaining_balance,monthly_deduction,start_month,status) VALUES($1,$2,1000,1000,100,'2026-10','Active')",
    [acme.user.tenantId, deletionEmployeeId]
  );
  await query(
    "INSERT INTO overtime_approvals(tenant_id,employee_id,work_date,overtime_minutes,status) VALUES($1,$2,'2026-10-15',60,'Pending')",
    [acme.user.tenantId, deletionEmployeeId]
  );
  await query(
    "INSERT INTO attendance_breaks(tenant_id,employee_id,work_date,started_at,ended_at) VALUES($1,$2,'2026-10-15','2026-10-15T12:00:00+05:30','2026-10-15T12:30:00+05:30')",
    [acme.user.tenantId, deletionEmployeeId]
  );
  await query(
    "INSERT INTO employee_documents(tenant_id,employee_id,document_type,original_name,mime_type,size_bytes,encrypted_content,uploaded_by) VALUES($1,$2,'other','qa.txt','text/plain',1,'encrypted-test',$3)",
    [acme.user.tenantId, deletionEmployeeId, acme.user.id]
  );
  await query(
    "INSERT INTO employee_status_history(tenant_id,employee_id,previous_status,new_status,reason,changed_by) VALUES($1,$2,NULL,'Active','QA deletion fixture',$3)",
    [acme.user.tenantId, deletionEmployeeId, acme.user.id]
  );

  const crossTenantPreview = await api('/api/v1/employees/' + deletionEmployeeId + '/permanent-delete-preview', {
    headers: { Authorization: 'Bearer ' + globex.token }
  });
  assert(crossTenantPreview.status === 404, 'Another tenant cannot preview a different tenant employee for deletion');
  const survivesCrossTenantAttempt = await query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2', [acme.user.tenantId, deletionEmployeeId]);
  assert(survivesCrossTenantAttempt.rows.length === 1, 'Cross-tenant deletion preview does not mutate employee data');

  const deletePreview = await api('/api/v1/employees/' + deletionEmployeeId + '/permanent-delete-preview', {
    headers: { Authorization: 'Bearer ' + acme.token }
  });
  assert(deletePreview.status === 200, 'Owner can preview permanent employee deletion impact');
  assert(deletePreview.data.linkedRecords.punchLogs === 1, 'Deletion preview counts linked punch logs');
  assert(deletePreview.data.linkedRecords.attendanceRecords === 1, 'Deletion preview counts linked attendance history');
  assert(deletePreview.data.linkedRecords.leaveRequests === 1, 'Deletion preview counts linked leave requests');
  assert(deletePreview.data.linkedRecords.payrollApprovals === 1, 'Deletion preview counts linked payroll approvals');
  assert(deletePreview.data.linkedRecords.salaryAdvances === 1, 'Deletion preview counts linked salary advances');
  assert(deletePreview.data.linkedRecords.employeeDocuments === 1, 'Deletion preview counts linked employee documents');

  const deletedEmployee = await api('/api/v1/employees/' + deletionEmployeeId + '/permanent', {
    method: 'DELETE',
    headers: { Authorization: 'Bearer ' + acme.token }
  });
  assert(deletedEmployee.status === 200, 'Owner can permanently delete a selected employee');
  assert(deletedEmployee.data.deletedRecords.attendanceRecords === 1, 'Deletion response reports the linked attendance records removed');
  const employeeAfterDelete = await query('SELECT id FROM employees WHERE tenant_id=$1 AND id=$2', [acme.user.tenantId, deletionEmployeeId]);
  assert(employeeAfterDelete.rows.length === 0, 'Permanent deletion removes the employee row');
  const cascadedRows = await query(
    "SELECT (SELECT COUNT(*)::int FROM punch_logs WHERE tenant_id=$1 AND employee_id=$2) AS punches, " +
    "(SELECT COUNT(*)::int FROM daily_attendance WHERE tenant_id=$1 AND employee_id=$2) AS attendance, " +
    "(SELECT COUNT(*)::int FROM leave_requests WHERE tenant_id=$1 AND employee_id=$2) AS leaves, " +
    "(SELECT COUNT(*)::int FROM payroll_approvals WHERE tenant_id=$1 AND employee_id=$2) AS payroll, " +
    "(SELECT COUNT(*)::int FROM salary_advances WHERE tenant_id=$1 AND employee_id=$2) AS advances, " +
    "(SELECT COUNT(*)::int FROM employee_documents WHERE tenant_id=$1 AND employee_id=$2) AS documents",
    [acme.user.tenantId, deletionEmployeeId]
  );
  assert(Object.values(cascadedRows.rows[0]).every(value => Number(value) === 0), 'Permanent deletion cascades linked records in the tenant');
  const permanentDeleteAudit = await query(
    "SELECT id,metadata FROM audit_logs WHERE tenant_id=$1 AND action='employee.permanently_deleted' AND entity_id=$2",
    [acme.user.tenantId, deletionEmployeeId]
  );
  assert(permanentDeleteAudit.rows.length === 1, 'Permanent deletion leaves an audit event after the employee row is removed');
  assert(permanentDeleteAudit.rows[0].metadata.employeeCode === deletePreview.data.employee.empCode, 'Deletion audit retains the employee code');

  const ownerReset=await api('/api/v1/saas/tenants/'+globex.user.tenantId+'/reset-owner-password',{method:'POST',headers:{Authorization:'Bearer '+superAdmin.token},body:{ownerUserId:globex.user.id}});
  assert(ownerReset.status===200&&typeof ownerReset.data.temporaryPassword==='string','SuperAdmin can issue a temporary password for a locked-out owner');
  const ownerRelogin=await api('/api/v1/auth/login',{method:'POST',body:{email:'sarah@globex.demo',password:ownerReset.data.temporaryPassword}});
  assert(ownerRelogin.status===200,'Owner can log in with the issued recovery password');

  console.log('\n[Test Step 7] Subscription lifecycle enforcement');
  await query("UPDATE subscriptions SET current_period_end = NOW() - INTERVAL '1 day' WHERE tenant_id = $1", [acme.user.tenantId]);
  const expiredTenantAccess = await api('/api/v1/employees', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(expiredTenantAccess.status === 403, `Expired subscription blocks tenant API access: ${JSON.stringify(expiredTenantAccess.data)}`);
  assert(expiredTenantAccess.data?.code === 'SUBSCRIPTION_INACTIVE', 'Expired subscription returns a stable lifecycle error code');

  console.log('\n========================================================');

  console.log(' SAFE SAAS BACKEND VERIFICATION SUITE PASSED');
  console.log('========================================================');
}

runTests()
  .then(() => {
    if (socketClient) socketClient.disconnect();
    if (server) server.close();
  })
  .catch(err => {
    console.error('\nTest Suite Failed:', err);
    if (socketClient) socketClient.disconnect();
    if (server) server.close();
    process.exitCode = 1;
  });
