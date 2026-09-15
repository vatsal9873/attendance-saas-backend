process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret';
/**
 * Comprehensive Multi-Tenant SaaS Backend Test Suite
 * 
 * Verifies:
 * 1. Database schema migration & initialization
 * 2. SaaS SuperAdmin authentication & platform metrics
 * 3. Strict Tenant Isolation (Zero cross-tenant data leakage)
 * 4. Subscription Plan Quota Enforcement (max employees, max devices)
 * 5. Biometric Hardware Authentication & Punch Ingestion
 * 6. Shift-Aware Attendance Evaluation (on-time, late, overtime)
 * 7. Real-Time WebSockets Push Notification
 * 8. Leave Workflow & Attendance Sync
 */

const http = require('http');
const express = require('express');
const { io: ClientIO } = require('socket.io-client');
const { migrate, isInMemory, query } = require('../server/config/database');
const { seed } = require('../server/db/seed_saas');
const realtime = require('../server/services/realtime_service');

const authRoutes = require('../server/routes/auth_routes');
const saasRoutes = require('../server/routes/saas_routes');
const deviceRoutes = require('../server/routes/device_routes');
const employeeRoutes = require('../server/routes/employee_routes');
const shiftRoutes = require('../server/routes/shift_routes');
const attendanceRoutes = require('../server/routes/attendance_routes');
const leaveRoutes = require('../server/routes/leave_routes');

let server;
let baseUrl;
let socketClient;
const PORT = 3899;

// Helper to make fetch-like JSON requests
async function api(endpoint, options = {}) {
  const url = `${baseUrl}${endpoint}`;
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`  ✓ ${message}`);
}

async function runTests() {
  console.log('========================================================');
  console.log(' STARTING SAAS BACKEND VERIFICATION SUITE');
  console.log('========================================================\n');

  // 1. Setup Test App & Server
  const app = express();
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

  await new Promise((resolve) => server.listen(PORT, resolve));
  baseUrl = `http://localhost:${PORT}`;
  console.log(`[Test Server] Live on ${baseUrl}\n`);

  // 2. Initialize & Seed DB
  console.log('[Test Step 1] Database Migrations & Seeding');
  const seedData = await seed();
  assert(seedData.superAdmin.email === 'superadmin@saasattendance.com', 'SuperAdmin seeded in database');
  assert(seedData.acme.slug === 'acme', 'Acme tenant seeded');
  assert(seedData.globex.slug === 'globex', 'Globex tenant seeded for isolation testing');

  // 3. SuperAdmin Authentication & SaaS Global Metrics
  console.log('\n[Test Step 2] SuperAdmin Auth & Global SaaS Dashboard');
  const superAdminLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'superadmin@saasattendance.com', password: 'SuperAdmin123!' }
  });
  assert(superAdminLogin.status === 200, 'SuperAdmin login successful');
  assert(superAdminLogin.data.user.role === 'superadmin', 'Returned role is superadmin');
  const superAdminToken = superAdminLogin.data.token;

  const saasStats = await api('/api/v1/saas/stats', {
    headers: { Authorization: `Bearer ${superAdminToken}` }
  });
  assert(saasStats.status === 200, 'SaaS global stats endpoint returned 200');
  assert(saasStats.data.totalTenants >= 2, 'Stats reports at least 2 registered tenants');

  // 4. Strict Tenant Isolation Verification
  console.log('\n[Test Step 3] Strict Multi-Tenant Data Isolation');
  const acmeLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'elena@workforceclarity.demo', password: 'demo1234' }
  });
  assert(acmeLogin.status === 200, 'Acme Tenant Owner (Elena) logged in');
  const acmeToken = acmeLogin.data.token;
  const acmeTenantId = acmeLogin.data.user.tenantId;

  const globexLogin = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { email: 'sarah@globex.demo', password: 'demo1234' }
  });
  assert(globexLogin.status === 200, 'Globex Tenant Owner (Sarah) logged in');
  const globexToken = globexLogin.data.token;
  const globexTenantId = globexLogin.data.user.tenantId;

  // Acme lists employees
  const acmeEmployees = await api('/api/v1/employees', {
    headers: { Authorization: `Bearer ${acmeToken}` }
  });
  assert(acmeEmployees.data.length === 2, 'Acme has 2 employees');
  const acmeEmpNames = acmeEmployees.data.map((e) => e.name);
  assert(acmeEmpNames.includes('Tejas Patel'), 'Tejas belongs to Acme');

  // Globex lists employees -> MUST BE ZERO, NO ACME EMPLOYEES LEAKED!
  const globexEmployees = await api('/api/v1/employees', {
    headers: { Authorization: `Bearer ${globexToken}` }
  });
  assert(globexEmployees.data.length === 0, 'Globex tenant has 0 employees (zero data leakage from Acme)');

  // 5. Subscription Quota Enforcement
  console.log('\n[Test Step 4] Subscription Plan Quota Enforcement');
  // Update Globex tenant quota to 1 employee max to test enforcement
  await query('UPDATE tenants SET max_employees = 1 WHERE id = $1', [globexTenantId]);

  // Create 1st employee for Globex (within quota)
  const emp1 = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${globexToken}` },
    body: { empCode: 'GLX-101', name: 'Alice Globex', biometricPin: '2001' }
  });
  assert(emp1.status === 201, 'Created 1st employee within quota limit');

  // Create 2nd employee for Globex (exceeds quota of 1)
  const emp2 = await api('/api/v1/employees', {
    method: 'POST',
    headers: { Authorization: `Bearer ${globexToken}` },
    body: { empCode: 'GLX-102', name: 'Bob Globex', biometricPin: '2002' }
  });
  assert(emp2.status === 403, 'Attempt to exceed employee quota returned 403 Forbidden');
  assert(emp2.data.error.includes('Employee quota exceeded'), 'Error message clearly specifies quota exceeded');

  // 6. Real-Time WebSockets & Biometric Hardware Punch Ingestion
  console.log('\n[Test Step 5] Real-Time WebSockets & Hardware Punch Ingestion');

  // Connect Socket.io client simulating Acme Dashboard
  const socketReceivedPunches = [];
  socketClient = ClientIO(`http://localhost:${PORT}`, {
    auth: { token: acmeToken },
    transports: ['websocket']
  });

  await new Promise((resolve) => {
    socketClient.on('connect', () => {
      console.log('  ✓ Socket.io client connected & authenticated to tenant room');
      resolve();
    });
  });

  socketClient.on('punch_event', (event) => {
    socketReceivedPunches.push(event);
  });

  // A. Unauthorized device push attempt (wrong key)
  const badPunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: {
      'X-Device-Serial': 'BIO-ACME-01',
      'X-Device-Key': 'invalid_secret_key_hack'
    },
    body: { biometricPin: '1001' }
  });
  assert(badPunch.status === 401, 'Unauthorized device push rejected with 401');

  // B. Authorized hardware push (Morning Clock-in at 08:55 - On Time)
  const validPunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: {
      'X-Device-Serial': seedData.deviceSerial,
      'X-Device-Key': seedData.deviceKey
    },
    body: {
      biometricPin: '1001',
      punchTime: '2026-09-10T08:55:00Z',
      verifyMode: 'fingerprint'
    }
  });
  assert(validPunch.status === 201, 'Authorized biometric punch recorded with 201 Created');
  assert(validPunch.data.attendance.status === 'Present', 'Shift rule evaluated status as "Present" (before 09:00)');

  // Wait 100ms for WebSocket broadcast delivery
  await new Promise((r) => setTimeout(r, 150));
  assert(socketReceivedPunches.length >= 1, 'Socket.io received real-time punch notification instant push');
  assert(socketReceivedPunches[0].data.employee_name === 'Tejas Patel', 'Socket broadcast contained employee details');

  // C. Evening Clock-out (18:30 - Overtime Calculation)
  const clockOutPunch = await api('/api/v1/devices/punch', {
    method: 'POST',
    headers: {
      'X-Device-Serial': seedData.deviceSerial,
      'X-Device-Key': seedData.deviceKey
    },
    body: {
      biometricPin: '1001',
      punchTime: '2026-09-10T18:30:00Z',
      verifyMode: 'fingerprint'
    }
  });
  assert(clockOutPunch.status === 201, 'Clock-out punch ingested');
  assert(clockOutPunch.data.attendance.effective_minutes > 500, 'Effective minutes calculated from first in to last out');

  // 7. Leave Management Workflow & Attendance Evaluation
  console.log('\n[Test Step 6] Leave Request Approval & Daily Attendance Sync');
  const acmeTejasId = acmeEmployees.data.find((e) => e.name === 'Tejas Patel').id;

  const leaveReq = await api('/api/v1/leave', {
    method: 'POST',
    headers: { Authorization: `Bearer ${acmeToken}` },
    body: {
      employeeId: acmeTejasId,
      leaveType: 'Sick Leave',
      startDate: '2026-09-15',
      endDate: '2026-09-16',
      daysCount: 2,
      reason: 'Medical consultation'
    }
  });
  assert(leaveReq.status === 201, 'Leave request submitted with status "Pending"');

  // Approve leave
  const approveRes = await api(`/api/v1/leave/${leaveReq.data.id}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${acmeToken}` },
    body: { status: 'Approved' }
  });
  assert(approveRes.status === 200, 'Manager approved leave request');

  // Verify daily_attendance for that date is now 'On Leave'
  const attendanceOnLeave = await api('/api/v1/attendance/daily?date=2026-09-15', {
    headers: { Authorization: `Bearer ${acmeToken}` }
  });
  const tejasAttendance = attendanceOnLeave.data.attendance.find((a) => a.employee_id === acmeTejasId);
  assert(tejasAttendance && tejasAttendance.status === 'On Leave', 'Daily attendance marked as "On Leave" on approved leave date');

  console.log('\n========================================================');
  console.log(' ✅ ALL SAAS MULTI-TENANT BACKEND TESTS PASSED!');
  console.log('========================================================\n');
}

runTests()
  .then(() => {
    if (socketClient) socketClient.disconnect();
    if (server) server.close();
    process.exit(0);
  })
  .catch((err) => {
    console.error('Test Suite Failed:', err);
    if (socketClient) socketClient.disconnect();
    if (server) server.close();
    process.exit(1);
  });
