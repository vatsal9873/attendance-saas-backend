require('dotenv').config();
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci-test-jwt-secret';
if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
  throw new Error('SaaS regression suite must run against isolated pg-mem; refusing configured PostgreSQL connection.');
}

const { Server } = require('socket.io');
const { io: Client } = require('socket.io-client');
const http = require('http');
const app = require('../server/index').app;
const { migrate } = require('../server/config/database');
const { seed } = require('../server/db/seed_saas');

let baseUrl;
let server;
let socketServer;

async function api(path, options = {}) {
  const headers = { Connection: 'close', ...(options.headers || {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const text = await response.text();
  let data = text;
  if (text) {
    try { data = JSON.parse(text); } catch {}
  }
  return { status: response.status, data };
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

async function login(email, password) {
  const result = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password }
  });
  assert(result.status === 200, `Login failed for ${email}: ${JSON.stringify(result.data)}`);
  assert(result.data?.token, `No token returned for ${email}`);
  return result.data.token;
}

async function closeServers(socketClient) {
  try { socketClient?.disconnect(); } catch {}
  try { socketServer?.close(); } catch {}
  if (!server) return;
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await Promise.race([
    new Promise(resolve => server.close(() => resolve())),
    new Promise(resolve => setTimeout(resolve, 1000))
  ]);
}

async function runTests() {
  console.log('========================================================');
  console.log(' STARTING SAFE SAAS BACKEND VERIFICATION SUITE');
  console.log(' Database mode: pg-mem only (destructive seed is isolated)');
  console.log('========================================================');

  await migrate();
  const seedData = await seed();
  console.log('  ✓ SuperAdmin seeded');
  console.log('  ✓ Acme tenant seeded');
  console.log('  ✓ Globex tenant seeded');

  server = http.createServer(app);
  socketServer = new Server(server, { cors: { origin: '*' } });
  require('../server/socket')(socketServer);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  console.log('\n[Test Step 2] Authentication & tenant isolation');
  const superAdminToken = await login('superadmin@saasattendance.com', 'SuperAdmin123!');
  const acmeToken = await login('elena@workforceclarity.demo', 'demo1234');
  const globexToken = await login('sarah@globex.demo', 'demo1234');
  console.log('  ✓ Login succeeded for superadmin@saasattendance.com');
  console.log('  ✓ Login succeeded for elena@workforceclarity.demo');
  console.log('  ✓ Login succeeded for sarah@globex.demo');

  const acmeEmployees = await api('/api/v1/employees', { headers: { Authorization: `Bearer ${acmeToken}` } });
  assert(acmeEmployees.status === 200, `Acme employee list returned 200: ${JSON.stringify(acmeEmployees.data)}`);
  assert(Array.isArray(acmeEmployees.data?.employees), 'Employee API returns the current { employees, total } shape');
  console.log('  ✓ Acme employee list returned 200');
  console.log('  ✓ Employee API returns the current { employees, total } shape');
  assert(acmeEmployees.data.employees.length === 2, 'Acme starts with 2 employees');
  console.log('  ✓ Acme starts with 2 employees');
  const tejasInitial = acmeEmployees.data.employees.find(e => e.name === 'Tejas Patel');
  assert(tejasInitial, 'Tejas belongs to Acme');
  console.log('  ✓ Tejas belongs to Acme');

  const globexEmployees = await api('/api/v1/employees', { headers: { Authorization: `Bearer ${globexToken}` } });
  assert(globexEmployees.status === 200, `Globex employee list returned 200: ${JSON.stringify(globexEmployees.data)}`);
  assert(!globexEmployees.data.employees.some(e => e.tenant_id === tejasInitial.tenant_id), 'Globex cannot see Acme employees');
  console.log('  ✓ Globex employee list returned 200');
  console.log('  ✓ Globex cannot see Acme employees');

  const stats = await api('/api/v1/saas/stats', { headers: { Authorization: `Bearer ${superAdminToken}` } });
  assert(stats.status === 200, `SuperAdmin SaaS stats returned 200: ${JSON.stringify(stats.data)}`);
  assert(stats.data?.tenants?.length >= 2, 'SaaS stats include both seeded tenants');
  console.log('  ✓ SuperAdmin SaaS stats returned 200');
  console.log('  ✓ SaaS stats include both seeded tenants');

  console.log('\n[Test Step 3] Employee quota enforcement');
  const createWithinQuota = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acmeToken}` },
    body: {
      name: 'CI Quota User', email: 'ci-quota@acme.demo', phone: '9999999999', department: 'QA', role: 'Tester',
      baseSalary: 50000, shiftId: tejasInitial.shift_id, biometricPin: '9001'
    }
  });
  assert(createWithinQuota.status === 201, `Employee can be created within quota: ${JSON.stringify(createWithinQuota.data)}`);
  console.log('  ✓ Employee can be created within quota');

  const secondQuotaAttempt = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acmeToken}` },
    body: {
      name: 'CI Quota User 2', email: 'ci-quota2@acme.demo', phone: '9999999998', department: 'QA', role: 'Tester',
      baseSalary: 50000, shiftId: tejasInitial.shift_id, biometricPin: '9002'
    }
  });
  assert(secondQuotaAttempt.status === 403, `Second employee is rejected after quota is reached: ${JSON.stringify(secondQuotaAttempt.data)}`);
  assert(/limit|quota|maximum/i.test(String(secondQuotaAttempt.data?.error || '')), 'Quota error explains the limit');
  console.log('  ✓ Second employee is rejected after quota is reached');
  console.log('  ✓ Quota error explains the limit');

  console.log('\n[Test Step 4] Biometric authentication & attendance');
  const socketReceivedPunches = [];
  const socketClient = Client(baseUrl, { auth: { token: acmeToken }, transports: ['websocket'] });
  socketClient.on('attendance:updated', payload => socketReceivedPunches.push(payload));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket.io dashboard connection timed out')), 4000);
    socketClient.on('connect', () => { clearTimeout(timer); resolve(); });
    socketClient.on('connect_error', reject);
  });
  console.log('  ✓ Socket.io dashboard connection authenticated');

  const invalidDevicePunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': 'invalid-key' },
    body: { biometricPin: '1001', punchTime: '2026-09-10T08:55:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(invalidDevicePunch.status === 401, `Invalid device key is rejected: ${JSON.stringify(invalidDevicePunch.data)}`);
  console.log('  ✓ Invalid device key is rejected');

  const clockIn = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': seedData.deviceKey },
    body: { biometricPin: '1001', punchTime: '2026-09-10T08:55:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(clockIn.status === 201, `Valid biometric punch is accepted: ${JSON.stringify(clockIn.data)}`);
  console.log('  ✓ Valid biometric punch is accepted');
  assert(clockIn.data.attendance.status === 'Present', 'Morning punch is evaluated as Present');
  console.log('  ✓ Morning punch is evaluated as Present');
  await new Promise(resolve => setTimeout(resolve, 150));
  assert(socketReceivedPunches.length >= 1, 'Punch event is broadcast through Socket.io');
  console.log('  ✓ Punch event is broadcast through Socket.io');

  const clockOut = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: { 'X-Device-Serial': seedData.deviceSerial, 'X-Device-Key': seedData.deviceKey },
    body: { biometricPin: '1001', punchTime: '2026-09-10T18:30:00+05:30', verifyMode: 'fingerprint' }
  });
  assert(clockOut.status === 201, `Clock-out punch is accepted: ${JSON.stringify(clockOut.data)}`);
  console.log('  ✓ Clock-out punch is accepted');
  assert(clockOut.data.attendance.effective_minutes > 500, 'Effective minutes are calculated');
  console.log('  ✓ Effective minutes are calculated');

  console.log('\n[Test Step 5] Leave workflow');
  const tejas = acmeEmployees.data.employees.find(e => e.name === 'Tejas Patel');
  const leaveReq = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acmeToken}` },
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
  assert(leaveReq.data.leaveRequest?.status === 'Pending', `New leave request starts Pending: ${JSON.stringify(leaveReq.data)}`);

  const approveRes = await api(`/api/v1/leave/${leaveReq.data.leaveRequest.id}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${acmeToken}` },
    body: { status: 'Approved' }
  });
  assert(approveRes.status === 200, `Pending leave can be approved: ${JSON.stringify(approveRes.data)}`);
  console.log('  ✓ Pending leave can be approved');

  const attendanceOnLeave = await api('/api/v1/attendance/daily?date=2026-09-15', {
    headers: { Authorization: `Bearer ${acmeToken}` }
  });
  assert(attendanceOnLeave.status === 200, `Attendance lookup after leave approval returned 200: ${JSON.stringify(attendanceOnLeave.data)}`);
  const tejasAttendance = attendanceOnLeave.data.attendance.find(a => a.employee_id === tejas.id);
  assert(tejasAttendance?.status === 'On Leave', `Approved leave creates On Leave attendance: ${JSON.stringify(tejasAttendance)}`);
  console.log('  ✓ Approved leave creates On Leave attendance');

  console.log('\n========================================================');
  console.log(' SAFE SAAS BACKEND VERIFICATION SUITE PASSED');
  console.log('========================================================');
  await closeServers(socketClient);
}

runTests().catch(async err => {
  console.error(`\nTest Suite Failed: ${err.stack || err}`);
  await closeServers();
  process.exitCode = 1;
});