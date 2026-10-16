const fs = require('fs');
const path = require('path');
const assert = require('assert');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase10-test-secret';

const db = require('../server/config/database');
const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'employee_routes.js'), 'utf8');
const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'employee_profile_schema.sql'), 'utf8');
const privacy = require('../server/services/employee_privacy_service');
const employeesPage = fs.readFileSync(path.join(__dirname, '..', 'public', 'employees.html'), 'utf8');
const redesignedForm = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'employee-form-redesign.js'), 'utf8');

(async () => {
  await db.migrate();
  assert(schema.includes('CREATE TABLE IF NOT EXISTS employee_documents'));
  assert(schema.includes('CREATE TABLE IF NOT EXISTS employee_status_history'));
  assert(routes.includes("router.get('/:id/status-history'"));
  assert(routes.includes("router.post('/:id/documents'"));
  assert(routes.includes("router.get('/:id/documents/:documentId/download'"));
  assert(routes.includes('Managers may not change salary'));
  assert(routes.includes('encryptBuffer(buffer)'));
  assert(routes.includes('decryptBuffer(document.rows[0].encrypted_content)'));
  assert(redesignedForm.includes('data-document-type'));
  assert(redesignedForm.includes('multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.docx"'));
  assert(redesignedForm.includes('profilePhotoFile'));
  assert(routes.includes("router.get('/:id/photo'"));
  assert(routes.includes("profilePhoto: ['Profile photo'"));
  assert(employeesPage.includes('/documents'));
  assert(routes.includes("router.get('/:id/permanent-delete-preview'"), 'Permanent deletion preview is available');
  assert(routes.includes("router.delete('/:id/permanent'"), 'Permanent deletion route is separate from archive');
  assert(routes.includes("employee.permanently_deleted"), 'Permanent deletion writes a durable audit event');
  assert(employeesPage.includes('data-permanent-delete-employee'), 'Employee rows expose a dedicated permanent Delete button');
  assert(employeesPage.includes('permanent-delete-preview'), 'Delete UI previews linked-data impact before confirmation');
  assert(employeesPage.includes('typedCode.trim()'), 'Delete UI requires an exact employee-code confirmation');
  const inlineScripts = [...employeesPage.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
  assert(inlineScripts.length > 0, 'Employee page has inline scripts to check');
  for (const [index, script] of inlineScripts.entries()) {
    assert.doesNotThrow(() => new Function(script), `Employee page inline script ${index + 1} parses`);
  }

  const tenant = await db.query("INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING id", [`phase10-${Date.now()}`, 'Phase 10 Test']);
  const tenantId = tenant.rows[0].id;
  const user = await db.query("INSERT INTO users(tenant_id,email,password_hash,name,role,is_active) VALUES($1,$2,$3,$4,$5,TRUE) RETURNING id", [tenantId, `phase10-${Date.now()}@test.local`, 'x', 'Phase10 Owner', 'owner']);
  const employee = await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary,status) VALUES($1,'P10-1','Phase10 Employee','IT','Engineer',50000,'Active') RETURNING id", [tenantId]);
  const employeeId = employee.rows[0].id;

  const encrypted = privacy.encryptBuffer(Buffer.from('phase10 document contents'));
  assert.notStrictEqual(encrypted, 'phase10 document contents');
  assert.strictEqual(privacy.decryptBuffer(encrypted).toString('utf8'), 'phase10 document contents');

  await db.query('INSERT INTO employee_status_history(tenant_id,employee_id,previous_status,new_status,reason,changed_by) VALUES($1,$2,$3,$4,$5,$6)', [tenantId, employeeId, null, 'Active', 'Employee created', user.rows[0].id]);
  const history = await db.query('SELECT new_status,reason FROM employee_status_history WHERE tenant_id=$1 AND employee_id=$2', [tenantId, employeeId]);
  assert.strictEqual(history.rows[0].new_status, 'Active');

  await db.query('INSERT INTO employee_documents(tenant_id,employee_id,document_type,original_name,mime_type,size_bytes,encrypted_content,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [tenantId, employeeId, 'pan', 'pan.pdf', 'application/pdf', 10, encrypted, user.rows[0].id]);
  const doc = await db.query('SELECT original_name,size_bytes FROM employee_documents WHERE employee_id=$1', [employeeId]);
  assert.strictEqual(doc.rows[0].original_name, 'pan.pdf');
  assert.strictEqual(Number(doc.rows[0].size_bytes), 10);

  console.log('Phase 10 employee permissions, secure documents, and status-history regression checks passed.');
})().catch(err => { console.error(err); process.exit(1); });
