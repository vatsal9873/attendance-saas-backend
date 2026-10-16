require('dotenv').config();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { query, migrate } = require('../config/database');

function hashApiKey(key) { return crypto.createHash('sha256').update(key).digest('hex'); }

function assertDevelopmentSeedAllowed() {
  const env = String(process.env.NODE_ENV || '').toLowerCase();
  if (env === 'production') throw new Error('Refusing to run destructive SaaS seed in NODE_ENV=production.');
  if (process.env.ALLOW_DESTRUCTIVE_SEED !== 'true') {
    throw new Error('Destructive SaaS seed is disabled by default. Set ALLOW_DESTRUCTIVE_SEED=true only in an isolated development/test environment.');
  }
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) {
    throw new Error('Refusing to run destructive SaaS seed against configured PostgreSQL/Neon. Use an isolated local database or the guarded test fixture path.');
  }
}

function seedSecret(name, testFallback) {
  const configured = process.env[name];
  if (configured) return configured;
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'test') return testFallback;
  throw new Error(`Missing ${name}. Provide development fixture secrets explicitly; test-only fallback is disabled outside NODE_ENV=test.`);
}

async function seed() {
  assertDevelopmentSeedAllowed();
  const superAdminPassword = seedSecret('SAAS_SEED_SUPERADMIN_PASSWORD', 'SuperAdmin123!');
  const demoUserPassword = seedSecret('SAAS_SEED_DEMO_PASSWORD', 'demo1234');
  const acmeDeviceRawKey = seedSecret('SAAS_SEED_DEVICE_KEY', 'acme_device_main_gate_secret_2026');

  console.log('[Seed] Cleaning old records...');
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
  const superAdminPasswordHash = await bcrypt.hash(superAdminPassword, 10);
  const superAdminRes = await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title,is_active)
    VALUES (NULL,$1,$2,$3,'superadmin','SaaS Platform Owner',TRUE) RETURNING id,email,role`,
    ['superadmin@saasattendance.com', superAdminPasswordHash, 'SaaS Super Admin']);
  const superAdmin = superAdminRes.rows[0];

  const acmeRes = await query(`INSERT INTO tenants (slug,name,plan_tier,status,max_employees,max_devices,billing_email)
    VALUES ('acme','Acme Technologies India Pvt. Ltd.','pro','active',100,5,'billing@acmetechnologies.demo') RETURNING id,slug,name`, []);
  const acme = acmeRes.rows[0];
  await query(`INSERT INTO subscriptions (tenant_id,plan_tier,status,billing_cycle,amount,currency,current_period_start,current_period_end,provider)
    VALUES ($1,'pro','active','monthly',4999.00,'INR',NOW(),NOW()+INTERVAL '30 days','manual')`, [acme.id]);

  const demoUserPasswordHash = await bcrypt.hash(demoUserPassword, 10);
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'elena@staffivo.demo',$2,'Elena Vasquez','owner','Operations Director')`, [acme.id, demoUserPasswordHash]);
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'arjun@staffivo.demo',$2,'Arjun Mehta','manager','HR Manager')`, [acme.id, demoUserPasswordHash]);

  const shift1 = { mon:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, tue:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, wed:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, thu:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, fri:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, sat:{working:true,start:'09:00',end:'18:00',isHalfDay:false}, sun:{working:false} };
  const shift1Res = await query(`INSERT INTO shifts (tenant_id,name,grace_period_minutes,schedule) VALUES ($1,'Slot 1 — Full Week (Mon–Sat, Sun Off)',10,$2) RETURNING id`, [acme.id, JSON.stringify(shift1)]);
  const shift1Id = shift1Res.rows[0].id;
  const shift2 = { ...shift1, sat:{working:true,start:'09:00',end:'13:00',isHalfDay:true} };
  const shift2Res = await query(`INSERT INTO shifts (tenant_id,name,grace_period_minutes,schedule) VALUES ($1,'Slot 2 — Mon–Fri Full, Sat Half-Day',10,$2) RETURNING id`, [acme.id, JSON.stringify(shift2)]);
  const shift2Id = shift2Res.rows[0].id;

  const deviceRes = await query(`INSERT INTO devices (tenant_id,name,serial_number,device_type,api_key_hash,location,status)
    VALUES ($1,'Main Entrance Scanner','BIO-ACME-01','fingerprint',$2,'Bengaluru HQ - Gate 1','online') RETURNING id`, [acme.id, hashApiKey(acmeDeviceRawKey)]);
  const device1Id = deviceRes.rows[0].id;
  const defaultLeaveBalances = JSON.stringify({ sick: { total: 12, used: 0 }, casual: { total: 10, used: 0 }, paid: { total: 15, used: 0 } });
  const emp1Res = await query(`INSERT INTO employees (tenant_id,emp_code,name,email,phone,department,role,base_salary,shift_id,assigned_device_id,biometric_pin,status,leave_balances)
    VALUES ($1,'EMP-1001','Tejas Patel','tejas@acmetechnologies.demo','+91 98765 43210','Engineering','Senior Developer',85000.00,$2,$3,'1001','Active',$4) RETURNING id`, [acme.id, shift1Id, device1Id, defaultLeaveBalances]);
  const emp2Res = await query(`INSERT INTO employees (tenant_id,emp_code,name,email,phone,department,role,base_salary,shift_id,assigned_device_id,biometric_pin,status,leave_balances)
    VALUES ($1,'EMP-1002','Priya Sharma','priya@acmetechnologies.demo','+91 98765 43211','Human Resources','HR Lead',65000.00,$2,$3,'1002','Active',$4) RETURNING id`, [acme.id, shift2Id, device1Id, defaultLeaveBalances]);

  // Keep payroll/leave regressions on a period when the fixtures were already employed.
  // The production schema default is CURRENT_DATE, which makes historical month tests misleading.
  await query("UPDATE employees SET date_joined='2025-01-01' WHERE tenant_id=$1", [acme.id]);

  const globexRes = await query(`INSERT INTO tenants (slug,name,plan_tier,status,max_employees,max_devices,billing_email)
    VALUES ('globex','Globex International','starter','active',10,1,'contact@globex.demo') RETURNING id,slug,name`, []);
  const globex = globexRes.rows[0];
  await query(`INSERT INTO users (tenant_id,email,password_hash,name,role,title) VALUES ($1,'sarah@globex.demo',$2,'Sarah Connor','owner','Managing Director')`, [globex.id, demoUserPasswordHash]);

  if (!superAdmin || !emp1Res.rows[0] || !emp2Res.rows[0]) throw new Error('Seed verification failed.');
  console.log('[Seed] SaaS Database seeded successfully!');
  return { superAdmin, acme, globex, deviceKey: acmeDeviceRawKey, deviceSerial: 'BIO-ACME-01' };
}

if (require.main === module) {
  migrate().then(seed).then(() => process.exit(0)).catch(err => { console.error('[Seed Error]', err); process.exit(1); });
}

module.exports = { seed, hashApiKey, assertDevelopmentSeedAllowed, seedSecret };