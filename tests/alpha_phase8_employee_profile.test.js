const fs = require('fs');
const path = require('path');
const assert = require('assert');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase8-test-secret';

const db = require('../server/config/database');
const privacy = require('../server/services/employee_privacy_service');
const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'employee_routes.js'), 'utf8');
const profileSchema = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'employee_profile_schema.sql'), 'utf8');
const employeesPage = fs.readFileSync(path.join(__dirname, '..', 'public', 'employees.html'), 'utf8');
const redesignedForm = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'employee-form-redesign.js'), 'utf8');
const apiJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'api.js'), 'utf8');

(async () => {
  await db.migrate();

  assert(profileSchema.includes('CREATE TABLE IF NOT EXISTS employee_profiles'));
  assert(profileSchema.includes('CREATE TABLE IF NOT EXISTS employee_private_data'));
  assert(profileSchema.includes('rfid_card'));
  assert(routes.includes("router.get('/:id/profile'"));
  assert(routes.includes("router.put('/:id/profile', requireRoles('owner', 'admin')"));
  assert(routes.includes("router.put('/:id/profile/basic', requireRoles('owner', 'admin', 'manager')"));
  assert(routes.includes('encryptObject(privatePayload)'));
  assert(routes.includes('maskPrivateData(decrypted)'));
  assert(routes.includes('reporting_manager_id'));
  assert(employeesPage.includes('employee-form-redesign.js'));
  assert(redesignedForm.includes('Main Information'));
  assert(redesignedForm.includes('name="salaryUnit"'));
  assert(redesignedForm.includes('profilePhotoFile'));
  assert(redesignedForm.includes('/photo') || employeesPage.includes('/photo'));
  assert(employeesPage.includes('Government, payroll & bank details'));
  assert(redesignedForm.includes('Documents'));
  assert(redesignedForm.includes('documentFile-${key}') || redesignedForm.includes('data-document-type'));
  assert(employeesPage.includes('Aadhaar number'));
  assert(employeesPage.includes('Bank account number'));
  assert(apiJs.includes('function addEmployeeDateJoined'));
  assert(apiJs.includes("const isEmployeeProfile = /^\\/api\\/v1\\/employees\\/[^/]+\\/profile(?:\\/basic)?$/"));

  const tenant = await db.query("INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING id", [`employee-profile-${Date.now()}`, 'Employee Profile Test']);
  const tenantId = tenant.rows[0].id;
  const manager = await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary) VALUES($1,'EMP-2001','Manager','IT','Manager',50000) RETURNING id", [tenantId]);
  const employee = await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,reporting_manager_id) VALUES($1,'EMP-2002','Test Employee','IT','Engineer',30000,$2) RETURNING id", [tenantId, manager.rows[0].id]);

  await db.query("INSERT INTO employee_profiles(employee_id,date_of_birth,city,state,monthly_ctc,basic_salary,pf_applicable,documents_received) VALUES($1,'1995-01-10','Surat','Gujarat',500000,25000,TRUE,$2)", [employee.rows[0].id, JSON.stringify({ aadhaar: true, pan: true, bankProof: false })]);
  const privatePayload = { aadhaar: '123456789012', pan: 'ABCDE1234F', bankAccountNumber: '001234567890', ifsc: 'HDFC0001234' };
  const encrypted = privacy.encryptObject(privatePayload);
  assert.notStrictEqual(encrypted, JSON.stringify(privatePayload));
  assert.deepStrictEqual(privacy.decryptObject(encrypted), privatePayload);
  assert.strictEqual(privacy.maskPrivateData(privatePayload).aadhaarMasked, 'XXXX-XXXX-9012');
  assert.strictEqual(privacy.maskPrivateData(privatePayload).panMasked, 'XXXXX1234F');
  assert.strictEqual(privacy.maskPrivateData(privatePayload).bankAccountMasked, '••••7890');

  const profile = await db.query('SELECT employee_id,city,state,monthly_ctc FROM employee_profiles WHERE employee_id=$1', [employee.rows[0].id]);
  assert.strictEqual(profile.rows.length, 1);
  assert.strictEqual(profile.rows[0].city, 'Surat');
  assert.strictEqual(Number(profile.rows[0].monthly_ctc), 500000);

  const privateRow = await db.query('INSERT INTO employee_private_data(employee_id,encrypted_payload) VALUES($1,$2) RETURNING employee_id', [employee.rows[0].id, encrypted]);
  assert.strictEqual(privateRow.rows[0].employee_id, employee.rows[0].id);

  console.log('Phase 8 employee profile, encrypted private data, and onboarding regression checks passed.');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
