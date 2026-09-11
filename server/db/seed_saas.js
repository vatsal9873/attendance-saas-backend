require('dotenv').config();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { query, migrate } = require('../config/database');

function hashApiKey(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

async function seed() {
  // migrate() has already run once in index.js's boot sequence immediately before this is
  // called — re-running it here was redundant, and (only under pg-mem, the local-testing
  // in-memory Postgres) reapplying CREATE TABLE IF NOT EXISTS against tables that already
  // exist trips a real limitation in that tool. Real Postgres/Neon doesn't have this issue.
  console.log('[Seed] Cleaning old records...');
  // Wipe tables in reverse dependency order
  await query('DELETE FROM daily_attendance');
  await query('DELETE FROM punch_logs');
  await query('DELETE FROM leave_requests');
  await query('DELETE FROM payroll_runs');
  await query('DELETE FROM employees');
  await query('DELETE FROM shifts');
  await query('DELETE FROM devices');
  await query('DELETE FROM users');
  await query('DELETE FROM subscriptions');
  await query('DELETE FROM tenants');

  console.log('[Seed] Seeding SuperAdmin...');
  const superAdminPasswordHash = await bcrypt.hash('SuperAdmin123!', 10);
  const superAdminRes = await query(
    `INSERT INTO users (tenant_id, email, password_hash, name, role, title, is_active)
     VALUES (NULL, $1, $2, $3, 'superadmin', 'SaaS Platform Owner', TRUE)
     RETURNING id, email, role`,
    ['superadmin@saasattendance.com', superAdminPasswordHash, 'SaaS Super Admin']
  );
  const superAdmin = superAdminRes.rows[0];
  console.log(`[Seed] SuperAdmin created: ${superAdmin.email}`);

  // 1. Seed Tenant 1: Acme Technologies
  console.log('[Seed] Seeding Tenant 1 (Acme Technologies)...');
  const acmeRes = await query(
    `INSERT INTO tenants (slug, name, plan_tier, status, max_employees, max_devices, billing_email)
     VALUES ('acme', 'Acme Technologies India Pvt. Ltd.', 'pro', 'active', 100, 5, 'billing@acmetechnologies.demo')
     RETURNING id, slug, name`,
    []
  );
  const acme = acmeRes.rows[0];

  // Subscription for Acme
  await query(
    `INSERT INTO subscriptions (tenant_id, plan_tier, status, billing_cycle, amount, currency, current_period_start, current_period_end, provider)
     VALUES ($1, 'pro', 'active', 'monthly', 4999.00, 'INR', NOW(), NOW() + INTERVAL '30 days', 'manual')`,
    [acme.id]
  );

  // Users for Acme
  const demoUserPassword = await bcrypt.hash('demo1234', 10);
  await query(
    `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
     VALUES ($1, 'elena@workforceclarity.demo', $2, 'Elena Vasquez', 'owner', 'Operations Director')`,
    [acme.id, demoUserPassword]
  );
  await query(
    `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
     VALUES ($1, 'arjun@workforceclarity.demo', $2, 'Arjun Mehta', 'manager', 'HR Manager')`,
    [acme.id, demoUserPassword]
  );

  // Shifts for Acme
  const shift1Schedule = {
    mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    tue: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    wed: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    thu: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    fri: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    sat: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    sun: { working: false }
  };
  const shift1Res = await query(
    `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule)
     VALUES ($1, 'Slot 1 — Full Week (Mon–Sat, Sun Off)', 10, $2)
     RETURNING id`,
    [acme.id, JSON.stringify(shift1Schedule)]
  );
  const shift1Id = shift1Res.rows[0].id;

  const shift2Schedule = {
    mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    tue: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    wed: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    thu: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    fri: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
    sat: { working: true, start: '09:00', end: '13:00', isHalfDay: true },
    sun: { working: false }
  };
  const shift2Res = await query(
    `INSERT INTO shifts (tenant_id, name, grace_period_minutes, schedule)
     VALUES ($1, 'Slot 2 — Mon–Fri Full, Sat Half-Day', 10, $2)
     RETURNING id`,
    [acme.id, JSON.stringify(shift2Schedule)]
  );
  const shift2Id = shift2Res.rows[0].id;

  // Biometric Devices for Acme
  const acmeDeviceRawKey = 'acme_device_main_gate_secret_2026';
  const acmeDeviceKeyHash = hashApiKey(acmeDeviceRawKey);

  const deviceRes = await query(
    `INSERT INTO devices (tenant_id, name, serial_number, device_type, api_key_hash, location, status)
     VALUES ($1, 'Main Entrance Scanner', 'BIO-ACME-01', 'fingerprint', $2, 'Bengaluru HQ - Gate 1', 'online')
     RETURNING id`,
    [acme.id, acmeDeviceKeyHash]
  );
  const device1Id = deviceRes.rows[0].id;

  // Employees for Acme
  const emp1Res = await query(
    `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, shift_id, assigned_device_id, biometric_pin, status)
     VALUES ($1, 'EMP-1001', 'Tejas Patel', 'tejas@acmetechnologies.demo', '+91 98765 43210', 'Engineering', 'Senior Developer', 85000.00, $2, $3, '1001', 'Active')
     RETURNING id`,
    [acme.id, shift1Id, device1Id]
  );
  const emp1Id = emp1Res.rows[0].id;

  const emp2Res = await query(
    `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, shift_id, assigned_device_id, biometric_pin, status)
     VALUES ($1, 'EMP-1002', 'Priya Sharma', 'priya@acmetechnologies.demo', '+91 98765 43211', 'Human Resources', 'HR Lead', 65000.00, $2, $3, '1002', 'Active')
     RETURNING id`,
    [acme.id, shift2Id, device1Id]
  );
  const emp2Id = emp2Res.rows[0].id;

  // 2. Seed Tenant 2: Globex (to verify multi-tenancy)
  console.log('[Seed] Seeding Tenant 2 (Globex Corp for tenant isolation testing)...');
  const globexRes = await query(
    `INSERT INTO tenants (slug, name, plan_tier, status, max_employees, max_devices, billing_email)
     VALUES ('globex', 'Globex International', 'starter', 'active', 10, 1, 'contact@globex.demo')
     RETURNING id, slug, name`,
    []
  );
  const globex = globexRes.rows[0];

  await query(
    `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
     VALUES ($1, 'sarah@globex.demo', $2, 'Sarah Connor', 'owner', 'Managing Director')`,
    [globex.id, demoUserPassword]
  );

  console.log('[Seed] SaaS Database seeded successfully!');
  console.log('----------------------------------------------------');
  console.log('SaaS SuperAdmin Credentials:');
  console.log('  Email:    superadmin@saasattendance.com');
  console.log('  Password: SuperAdmin123!');
  console.log('');
  console.log('Tenant 1 (Acme) Credentials:');
  console.log('  Email:    elena@workforceclarity.demo');
  console.log('  Password: demo1234');
  console.log('  Device Key: ' + acmeDeviceRawKey);
  console.log('  Device Serial: BIO-ACME-01');
  console.log('----------------------------------------------------');

  return {
    superAdmin,
    acme,
    globex,
    deviceKey: acmeDeviceRawKey,
    deviceSerial: 'BIO-ACME-01'
  };
}

if (require.main === module) {
  // Running `npm run seed` directly (not via the server's boot sequence) — migrate first.
  migrate()
    .then(() => seed())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Seed Error]', err);
      process.exit(1);
    });
}

module.exports = { seed, hashApiKey };
