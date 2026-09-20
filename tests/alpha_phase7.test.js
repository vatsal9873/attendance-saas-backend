const fs = require('fs');
const path = require('path');
const assert = require('assert');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.DATABASE_URL_UNPOOLED;

const db = require('../server/config/database');
const leavePolicyService = require('../server/services/leave_policy_service');
const leaveRoutes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'leave_routes.js'), 'utf8');
const schema = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8');
const leavePage = fs.readFileSync(path.join(__dirname, '..', 'public', 'leave.html'), 'utf8');
const leaveSettings = fs.readFileSync(path.join(__dirname, '..', 'public', 'leave-settings.html'), 'utf8');

(async () => {
  await db.migrate();
  assert(schema.includes('CREATE TABLE IF NOT EXISTS leave_policies'));
  assert(schema.includes('CREATE TABLE IF NOT EXISTS leave_policy_assignments'));
  assert(schema.includes('CREATE TABLE IF NOT EXISTS leave_balances'));
  assert(schema.includes('ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS leave_policy_id'));
  assert(schema.includes('ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS balance_before'));
  assert(leaveRoutes.includes("router.get('/settings', requireRoles('owner', 'admin', 'manager', 'viewer')"));
  assert(leaveRoutes.includes("router.post('/settings/policies', requireRoles('owner')"));
  assert(leaveRoutes.includes("router.put('/settings/policies/:id', requireRoles('owner')"));
  assert(leaveRoutes.includes("router.delete('/settings/policies/:id', requireRoles('owner')"));
  assert(leaveRoutes.includes("router.post('/settings/balances/adjust', requireRoles('owner')"));
  assert(leaveRoutes.includes("router.post('/settings/balances/reset', requireRoles('owner')"));
  assert(leaveRoutes.includes('validateAssignmentEmployeeIds(req.tenantId, employeeIds)'), 'Leave policy assignments must be validated before policy mutation');
  assert(leaveRoutes.includes("storedLeaveType=policy.paid?policy.name:'Unpaid Leave'"));
  assert(leaveRoutes.includes('balanceBefore') && leaveRoutes.includes('balanceAfter'));
  assert(leavePage.includes('leave-settings.html'));
  assert(leavePage.includes('/api/v1/leave/settings'));
  assert(leaveSettings.includes('Create Leave Type'));
  assert(leaveSettings.includes('Adjust Balance'));
  assert(leaveSettings.includes('Reset / Initialize Year'));
  assert(leaveSettings.includes('disablePolicy'));

  const tenant = await db.query("INSERT INTO tenants(slug,name) VALUES($1,$2) RETURNING id", [`leave-test-${Date.now()}`, 'Leave Test']);
  const tenantId = tenant.rows[0].id;
  const employee = await db.query("INSERT INTO employees(tenant_id,emp_code,name,department,role,base_salary) VALUES($1,'EMP-1001','Test Employee','IT','Engineer',10000) RETURNING id", [tenantId]);
  const employeeId = employee.rows[0].id;
  const policies = await leavePolicyService.ensureDefaultLeavePolicies(tenantId);
  assert.strictEqual(policies.length, 4);
  const sick = policies.find(p => p.name === 'Sick Leave');
  const casual = policies.find(p => p.name === 'Casual Leave');
  const paid = policies.find(p => p.name === 'Paid Leave');
  const unpaid = policies.find(p => p.name === 'Unpaid Leave');
  assert.strictEqual(sick.annualAllowance, 12);
  assert.strictEqual(casual.annualAllowance, 10);
  assert.strictEqual(paid.annualAllowance, 15);
  assert.strictEqual(unpaid.paid, false);
  assert.strictEqual(unpaid.deductsBalance, false);

  const leaveYear = new Date().getUTCFullYear();
  await leavePolicyService.initializeBalances(tenantId, leaveYear);
  const balances = await db.query('SELECT p.name,b.allocated_days FROM leave_balances b JOIN leave_policies p ON p.id=b.policy_id WHERE b.tenant_id=$1 AND b.employee_id=$2 ORDER BY p.name', [tenantId, employeeId]);
  const byName = Object.fromEntries(balances.rows.map(r => [r.name, Number(r.allocated_days)]));
  assert.strictEqual(byName['Sick Leave'], 12);
  assert.strictEqual(byName['Casual Leave'], 10);
  assert.strictEqual(byName['Paid Leave'], 15);

  const custom = await db.query(`INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
    VALUES($1,'Festival Leave',TRUE,2,TRUE,TRUE,TRUE,3,'all',CURRENT_DATE,TRUE) RETURNING id`, [tenantId]);
  const customId = custom.rows[0].id;
  await db.query(`INSERT INTO leave_balances(tenant_id,employee_id,policy_id,leave_year,allocated_days,used_days,adjustment_days)
    VALUES($1,$2,$3,$4,2,0,0)`, [tenantId, employeeId, customId, leaveYear - 1]);
  await leavePolicyService.initializeBalances(tenantId, leaveYear);
  const carried = await db.query('SELECT allocated_days FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4', [tenantId, employeeId, customId, leaveYear]);
  assert.strictEqual(Number(carried.rows[0].allocated_days), 4);

  console.log('Phase 7 leave policy and owner control regression checks passed.');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
