require('dotenv').config();

// This suite calls seed(), which intentionally wipes and recreates the test database.
// Never allow it to run against Neon or another configured PostgreSQL database.
if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
  throw new Error('test_saas_backend.js uses a destructive seed and must run without DATABASE_URL/DATABASE_URL_UNPOOLED.');
}

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret';

const http = require('http');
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
const payrollRoutes = require('../server/routes/payroll_routes');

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
  app.use('/api/v1/payroll', payrollRoutes);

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
  const acme = await login('elena@workforceclarity.demo', 'demo1234');
  const globex = await login('sarah@globex.demo', 'demo1234');

  const cookieMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: acme._sessionCookie } });
  assert(cookieMeRes.status === 200, 'HttpOnly session cookie authenticates the /me endpoint');
  const cookieMe = await cookieMeRes.json();
  assert(cookieMe.user?.email === 'elena@workforceclarity.demo', 'Cookie session resolves the correct tenant user');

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
  assert(validPunch.data.attendance.status === 'Present', 'Morning punch is evaluated as Present');

  await new Promise(resolve => setTimeout(resolve, 150));
  assert(socketReceivedPunches.length >= 1, 'Punch event is broadcast through Socket.io');

  const clockOut = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': seedData.deviceKey },
    body: { biometricPin: '1001', punchTime: '2026-09-10T18:30:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(clockOut.status === 201, 'Clock-out punch is accepted');
  assert(clockOut.data.attendance.effective_minutes > 500, 'Effective minutes are calculated');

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

  const approveRes = await api(`/api/v1/leave/${leaveReq.data.leaveRequest.id}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { status: 'Approved' }
  });
  assert(approveRes.status === 200, 'Pending leave can be approved');
  const repeatApprove = await api(`/api/v1/leave/${leaveReq.data.leaveRequest.id}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(repeatApprove.status === 409, 'Already approved leave cannot be approved twice');

  const rejectedLeave = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: {
      employeeId: tejas.id,
      leaveType: 'Sick Leave',
      startDate: '2026-09-25',
      endDate: '2026-09-25',
      daysCount: 1,
      reason: 'Reject path QA'
    }
  });
  assert(rejectedLeave.status === 201, 'Second leave request is created for rejection-path testing');

  const rejectRes = await api(`/api/v1/leave/${rejectedLeave.data.leaveRequest.id}/reject`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(rejectRes.status === 200, 'Pending leave can be rejected');

  const overBalanceLeave = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: {
      employeeId: tejas.id,
      leaveType: 'Sick Leave',
      startDate: '2026-10-01',
      endDate: '2026-10-11',
      daysCount: 11,
      reason: 'Balance boundary QA'
    }
  });
  assert(overBalanceLeave.status === 400, 'Leave request exceeding the remaining balance is rejected');

  const balanceRes = await query('SELECT leave_balances FROM employees WHERE id = $1', [tejas.id]);
  const balanceRaw = balanceRes.rows[0].leave_balances;
  const balance = typeof balanceRaw === 'string' ? JSON.parse(balanceRaw) : balanceRaw;
  assert(Number(balance.sick.used) === 2, 'Approved paid sick leave consumes exactly two balance days');

  const attendanceOnLeave = await api('/api/v1/attendance/daily?date=2026-09-15', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  const tejasAttendance = attendanceOnLeave.data.attendance.find(a => a.employee_id === tejas.id);
  assert(tejasAttendance?.status === 'On Leave', 'Approved leave creates On Leave attendance');

  console.log('\n[Test Step 6] Payroll workflow');
  const futurePayrollRun = await api('/api/v1/payroll/run', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-10' }
  });
  assert(futurePayrollRun.status === 400, 'Future-month payroll cannot be finalized');

  const payrollPreview = await api('/api/v1/payroll?month=2026-09', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(payrollPreview.status === 200, `Payroll preview returns 200: ${JSON.stringify(payrollPreview.data)}`);
  assert(payrollPreview.data.rows.length === 2, 'Payroll preview contains both active Acme employees');
  const tejasPayroll = payrollPreview.data.rows.find(r => r.employeeId === tejas.id);
  assert(tejasPayroll && tejasPayroll.daysLeave >= 2, 'Payroll recognizes approved paid leave');
  assert(Number(tejasPayroll.deductions) >= 0 && Number(tejasPayroll.finalSalary) >= 0, 'Payroll produces non-negative salary values');

  const payrollApprove = await api('/api/v1/payroll/approve', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-09', employeeIds: [tejas.id], status: 'Ready' }
  });
  assert(payrollApprove.status === 200, `Payroll employee can be marked Ready: ${JSON.stringify(payrollApprove.data)}`);

  const payrollRun = await api('/api/v1/payroll/run', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-09' }
  });
  assert(payrollRun.status === 200, `Approved payroll can be finalized: ${JSON.stringify(payrollRun.data)}`);
  assert(payrollRun.data.paidCount === 1, 'Only the Ready employee is finalized for payout');

  const lockedPreview = await api('/api/v1/payroll?month=2026-09', {
    headers: { Authorization: `Bearer ${acme.token}` }
  });
  assert(lockedPreview.status === 200 && lockedPreview.data.locked === true, 'Finalized payroll month is locked');

  const lockedPayrollApprove = await api('/api/v1/payroll/approve', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${acme.token}` },
    body: { month: '2026-09', employeeIds: [tejas.id], status: 'Pending' }
  });
  assert(lockedPayrollApprove.status === 409, 'Finalized payroll cannot have approval status changed');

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
