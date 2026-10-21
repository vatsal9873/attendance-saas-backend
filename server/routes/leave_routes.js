const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTDateStr } = require('../utils/istTime');
const { audit } = require('../services/audit_service');
const { assertPayrollMonthUnlocked, assertPayrollRangeUnlocked } = require('../services/payroll_lock_service');
const {
  ensureDefaultLeavePolicies,
  initializeBalances,
  getPolicyForLeave,
  employeeEligible,
  ensureBalance,
  snapshot,
  mapPolicy,
  number,
  yearOf,
} = require('../services/leave_policy_service');

const router = express.Router();
router.use(verifyToken, tenantContext);
const LEGACY_BALANCE_KEYS = { 'Sick Leave': 'sick', 'Casual Leave': 'casual', 'Paid Leave': 'paid' };

function parseDateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
  const [y, m, d] = String(value).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== value ? null : dt;
}
function inclusiveDays(start, end) { return Math.round((end - start) / 86400000) + 1; }
function nextDate(value) {
  const d=parseDateOnly(String(value||'').slice(0,10));
  if(!d)throw Object.assign(new Error('A valid ISO work date is required.'),{statusCode:400});
  d.setUTCDate(d.getUTCDate()+1);
  return d.toISOString().slice(0,10);
}
function dateRange(startValue,endExclusiveValue) {
  const start=parseDateOnly(startValue),end=parseDateOnly(endExclusiveValue);
  if(!start||!end||end<start)return [];
  const dates=[];
  for(const d=new Date(start);d<end;d.setUTCDate(d.getUTCDate()+1))dates.push(d.toISOString().slice(0,10));
  return dates;
}
function yearRange(year) { return { start: `${year}-01-01`, end: `${Number(year) + 1}-01-01` }; }
function cleanDate(value) { return value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10); }
function dateOnly(value) { const date=cleanDate(value); return parseDateOnly(date) ? date : ''; }
function normalizeLegacyBalances(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; }
}

const VALID_APPLICABILITY = new Set(['all', 'selected']);
function validatePolicyInput(body, existing = {}) {
  const merged = {
    name: body.name !== undefined ? String(body.name).trim() : existing.name,
    paid: body.paid !== undefined ? Boolean(body.paid) : Boolean(existing.paid),
    annualAllowance: body.annualAllowance !== undefined ? Number(body.annualAllowance) : Number(existing.annual_allowance),
    maxConsecutiveDays: body.maxConsecutiveDays === null || body.maxConsecutiveDays === '' ? null : (body.maxConsecutiveDays !== undefined ? Number(body.maxConsecutiveDays) : existing.max_consecutive_days),
    requiresApproval: body.requiresApproval !== undefined ? Boolean(body.requiresApproval) : Boolean(existing.requires_approval),
    deductsBalance: body.deductsBalance !== undefined ? Boolean(body.deductsBalance) : Boolean(existing.deducts_balance),
    carryForward: body.carryForward !== undefined ? Boolean(body.carryForward) : Boolean(existing.carry_forward),
    carryForwardMax: body.carryForwardMax !== undefined ? Number(body.carryForwardMax) : Number(existing.carry_forward_max || 0),
    applicability: body.applicability !== undefined ? String(body.applicability) : (existing.applicability || 'all'),
    effectiveFrom: body.effectiveFrom !== undefined ? String(body.effectiveFrom) : cleanDate(existing.effective_from || getISTDateStr()),
    effectiveTo: body.effectiveTo === null || body.effectiveTo === ''
      ? null
      : (body.effectiveTo !== undefined ? String(body.effectiveTo) : (existing.effective_to ? cleanDate(existing.effective_to) : null)),
  };
  if (!merged.name || merged.name.length > 100) return { error: 'Leave type name is required and must be 100 characters or fewer.' };
  if (!Number.isInteger(merged.annualAllowance) || merged.annualAllowance < 0 || merged.annualAllowance > 365) return { error: 'Annual allowance must be a whole number between 0 and 365 days.' };
  if (merged.maxConsecutiveDays !== null && (!Number.isInteger(merged.maxConsecutiveDays) || merged.maxConsecutiveDays < 1 || merged.maxConsecutiveDays > 365)) return { error: 'Maximum consecutive days must be a whole number between 1 and 365, or blank.' };
  if (!Number.isInteger(merged.carryForwardMax) || merged.carryForwardMax < 0 || merged.carryForwardMax > 365) return { error: 'Carry-forward maximum must be a whole number between 0 and 365 days.' };
  if (!merged.carryForward) merged.carryForwardMax = 0;
  if (!VALID_APPLICABILITY.has(merged.applicability)) return { error: 'Applicability must be all or selected.' };
  if (!parseDateOnly(merged.effectiveFrom)) return { error: 'Effective-from date must be YYYY-MM-DD.' };
  if (merged.effectiveTo && !parseDateOnly(merged.effectiveTo)) return { error: 'Effective-to date must be YYYY-MM-DD.' };
  if (merged.effectiveTo && merged.effectiveTo < merged.effectiveFrom) return { error: 'Effective-to date cannot be before effective-from date.' };
  return { value: merged };
}
async function replaceAssignments(tenantId, policyId, employeeIds) {
  await query('DELETE FROM leave_policy_assignments WHERE tenant_id=$1 AND policy_id=$2', [tenantId, policyId]);
  if (!employeeIds.length) return;
  const valid = await query('SELECT id FROM employees WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [tenantId, employeeIds]);
  if (valid.rows.length !== employeeIds.length) throw Object.assign(new Error('One or more selected employees do not belong to this organization.'), { statusCode: 400 });
  for (const employeeId of employeeIds) await query('INSERT INTO leave_policy_assignments(tenant_id,policy_id,employee_id) VALUES($1,$2,$3) ON CONFLICT(policy_id,employee_id) DO NOTHING', [tenantId, policyId, employeeId]);
}
async function ensureAndReadSettings(tenantId, year) {
  await ensureDefaultLeavePolicies(tenantId);
  await initializeBalances(tenantId, year);
  const [policiesRes, employeesRes, assignmentRes, balancesRes, usageRes] = await Promise.all([
    query('SELECT * FROM leave_policies WHERE tenant_id=$1 ORDER BY is_active DESC, name ASC', [tenantId]),
    query('SELECT id,name,emp_code,department FROM employees WHERE tenant_id=$1 AND status=\'Active\' ORDER BY name ASC', [tenantId]),
    query('SELECT policy_id,employee_id FROM leave_policy_assignments WHERE tenant_id=$1', [tenantId]),
    query('SELECT * FROM leave_balances WHERE tenant_id=$1 AND leave_year=$2', [tenantId, year]),
    query(`SELECT employee_id,leave_policy_id,leave_type,SUM(days_count)::numeric AS used_days FROM leave_requests WHERE tenant_id=$1 AND status='Approved' AND start_date >= $2::date AND start_date < $3::date GROUP BY employee_id,leave_policy_id,leave_type`, [tenantId, yearRange(year).start, yearRange(year).end]),
  ]);
  const policies = policiesRes.rows.map(mapPolicy);
  const assignmentSet = new Set(assignmentRes.rows.map(r => `${r.policy_id}:${r.employee_id}`));
  const selectedIds = new Map();
  for (const assignment of assignmentRes.rows) {
    if (!selectedIds.has(assignment.policy_id)) selectedIds.set(assignment.policy_id, []);
    selectedIds.get(assignment.policy_id).push(assignment.employee_id);
  }
  policies.forEach(policy => { policy.selectedEmployeeIds = selectedIds.get(policy.id) || []; });
  const balanceMap = new Map(balancesRes.rows.map(r => [`${r.employee_id}:${r.policy_id}`, r]));
  const usageMap = new Map();
  usageRes.rows.forEach(r => usageMap.set(`${r.employee_id}:${r.leave_policy_id || `name:${r.leave_type}`}`, number(r.used_days)));
  const balances = [];
  for (const employee of employeesRes.rows) {
    for (const policy of policies.filter(p => p.isActive)) {
      if (policy.applicability === 'selected' && !assignmentSet.has(`${policy.id}:${employee.id}`)) continue;
      const row = balanceMap.get(`${employee.id}:${policy.id}`);
      if (!row) continue;
      const usage = usageMap.get(`${employee.id}:${policy.id}`) ?? usageMap.get(`${employee.id}:name:${policy.name}`) ?? null;
      balances.push({ employeeId: employee.id, employeeName: employee.name, empCode: employee.emp_code, department: employee.department, policyId: policy.id, policyName: policy.name, paid: policy.paid, balance: snapshot(row, usage) });
    }
  }
  return { year, policies, employees: employeesRes.rows, balances };
}
async function approvedUsageForBalance(tenantId, employeeId, policy, startYear, endYearExclusive, excludeLeaveId = null) {
  const result = await query(
    `SELECT COALESCE(SUM(days_count),0)::numeric AS used_days FROM leave_requests WHERE tenant_id=$1 AND employee_id=$2 AND status='Approved' AND start_date >= $3::date AND start_date < $4::date AND (leave_policy_id=$5 OR (leave_policy_id IS NULL AND leave_type=$6)) ${excludeLeaveId ? 'AND id <> $7' : ''}`,
    excludeLeaveId ? [tenantId, employeeId, startYear, endYearExclusive, policy.id, policy.paid ? policy.name : 'Unpaid Leave', excludeLeaveId] : [tenantId, employeeId, startYear, endYearExclusive, policy.id, policy.paid ? policy.name : 'Unpaid Leave']
  );
  return number(result.rows[0]?.used_days);
}

router.get('/settings', requireRoles('owner', 'admin', 'manager', 'viewer'), async (req, res) => {
  try { res.json(await ensureAndReadSettings(req.tenantId, yearOf())); }
  catch (err) { console.error('[Get Leave Settings Error]', err); res.status(500).json({ error: 'Failed to load leave settings.' }); }
});

router.post('/settings/policies', requireRoles('owner'), async (req, res) => {
  const checked = validatePolicyInput(req.body || {});
  if (checked.error) return res.status(400).json({ error: checked.error });
  const p = checked.value;
  const employeeIds = Array.isArray(req.body.employeeIds) ? [...new Set(req.body.employeeIds.map(String))] : [];
  if (p.applicability === 'selected' && !employeeIds.length) return res.status(400).json({ error: 'Select at least one employee for a selected-employee leave policy.' });
  try {
    const duplicate = await query('SELECT id FROM leave_policies WHERE tenant_id=$1 AND LOWER(name)=LOWER($2)', [req.tenantId, p.name]);
    if (duplicate.rows.length) return res.status(409).json({ error: 'A leave type with this name already exists.' });
    const created = await query(`INSERT INTO leave_policies (tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,effective_to,is_active,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12::date,TRUE,NOW()) RETURNING *`, [req.tenantId,p.name,p.paid,p.annualAllowance,p.maxConsecutiveDays,p.requiresApproval,p.deductsBalance,p.carryForward,p.carryForwardMax,p.applicability,p.effectiveFrom,p.effectiveTo]);
    await replaceAssignments(req.tenantId, created.rows[0].id, employeeIds);
    await audit({ tenantId:req.tenantId,userId:req.user.id,action:'leave.policy.created',entityType:'leave_policy',entityId:created.rows[0].id,metadata:{name:p.name},ipAddress:req.ip });
    res.status(201).json({ policy:mapPolicy(created.rows[0]) });
  } catch (err) { console.error('[Create Leave Policy Error]',err); res.status(err.statusCode || 500).json({error:err.statusCode ? err.message : 'Failed to create leave policy.'}); }
});

router.put('/settings/policies/:id', requireRoles('owner'), async (req, res) => {
  try {
    const existingRes = await query('SELECT * FROM leave_policies WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!existingRes.rows.length) return res.status(404).json({error:'Leave policy not found.'});
    const checked = validatePolicyInput(req.body || {}, existingRes.rows[0]);
    if (checked.error) return res.status(400).json({error:checked.error});
    const p = checked.value;
    const employeeIds = Array.isArray(req.body.employeeIds) ? [...new Set(req.body.employeeIds.map(String))] : [];
    if (p.applicability === 'selected' && !employeeIds.length) return res.status(400).json({error:'Select at least one employee for a selected-employee leave policy.'});
    const duplicate = await query('SELECT id FROM leave_policies WHERE tenant_id=$1 AND LOWER(name)=LOWER($2) AND id<>$3',[req.tenantId,p.name,req.params.id]);
    if (duplicate.rows.length) return res.status(409).json({error:'A leave type with this name already exists.'});
    const updated = await query(`UPDATE leave_policies SET name=$1,paid=$2,annual_allowance=$3,max_consecutive_days=$4,requires_approval=$5,deducts_balance=$6,carry_forward=$7,carry_forward_max=$8,applicability=$9,effective_from=$10::date,effective_to=$11::date,is_active=$12,updated_at=NOW() WHERE id=$13 AND tenant_id=$14 RETURNING *`, [p.name,p.paid,p.annualAllowance,p.maxConsecutiveDays,p.requiresApproval,p.deductsBalance,p.carryForward,p.carryForwardMax,p.applicability,p.effectiveFrom,p.effectiveTo,req.body.isActive===undefined?existingRes.rows[0].is_active:Boolean(req.body.isActive),req.params.id,req.tenantId]);
    await replaceAssignments(req.tenantId,req.params.id,employeeIds);
    if (req.body.syncCurrentYear === true) await query('UPDATE leave_balances SET allocated_days=$1,updated_at=NOW() WHERE tenant_id=$2 AND policy_id=$3 AND leave_year=$4',[p.annualAllowance,req.tenantId,req.params.id,yearOf()]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'leave.policy.updated',entityType:'leave_policy',entityId:req.params.id,metadata:{name:p.name,syncCurrentYear:req.body.syncCurrentYear===true},ipAddress:req.ip});
    res.json({policy:mapPolicy(updated.rows[0])});
  } catch (err) { console.error('[Update Leave Policy Error]',err); res.status(err.statusCode || 500).json({error:err.statusCode ? err.message : 'Failed to update leave policy.'}); }
});

router.delete('/settings/policies/:id', requireRoles('owner'), async (req,res) => {
  try {
    const existing = await query('SELECT id,name FROM leave_policies WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);
    if (!existing.rows.length) return res.status(404).json({error:'Leave policy not found.'});
    await query('UPDATE leave_policies SET is_active=FALSE,updated_at=NOW() WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'leave.policy.disabled',entityType:'leave_policy',entityId:req.params.id,metadata:{name:existing.rows[0].name},ipAddress:req.ip});
    res.json({message:'Leave policy disabled.'});
  } catch (err) { console.error('[Disable Leave Policy Error]',err); res.status(500).json({error:'Failed to disable leave policy.'}); }
});

router.post('/settings/balances/adjust', requireRoles('owner'), async (req,res) => {
  const employeeId=String(req.body?.employeeId||''), policyId=String(req.body?.policyId||''), delta=Number(req.body?.delta), reason=String(req.body?.reason||'').trim();
  if (!employeeId || !policyId || !Number.isInteger(delta) || delta===0 || !reason) return res.status(400).json({error:'employeeId, policyId, a non-zero whole-day delta and reason are required.'});
  if (Math.abs(delta)>366) return res.status(400).json({error:'Balance adjustments must be between -366 and 366 whole days.'});
  try {
    const [employeeRes,policyRes]=await Promise.all([query('SELECT id,name,status FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,req.tenantId]),query('SELECT * FROM leave_policies WHERE id=$1 AND tenant_id=$2',[policyId,req.tenantId])]);
    if (!employeeRes.rows.length) return res.status(404).json({error:'Employee not found.'});
    if (!policyRes.rows.length) return res.status(404).json({error:'Leave policy not found.'});
    const policy=mapPolicy(policyRes.rows[0]);
    if (!policy.deductsBalance) return res.status(400).json({error:'This leave type does not use a balance.'});
    if (!(await employeeEligible(req.tenantId,employeeId,policy,getISTDateStr()))) return res.status(400).json({error:'Employee is not eligible for this leave policy.'});
    const balance=await ensureBalance(req.tenantId,employeeId,policy,yearOf());
    const after=number(balance.adjustment_days)+delta;
    const available=number(balance.allocated_days)+after-number(balance.used_days);
    if (available<0) return res.status(400).json({error:'This adjustment would make the available balance negative.'});
    const updated=await query('UPDATE leave_balances SET adjustment_days=$1,updated_at=NOW() WHERE id=$2 RETURNING *',[after,balance.id]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'leave.balance.adjusted',entityType:'leave_balance',entityId:balance.id,metadata:{employeeId,policyId,delta,reason},ipAddress:req.ip});
    res.json({balance:snapshot(updated.rows[0]),message:'Leave balance adjusted.'});
  } catch(err){console.error('[Adjust Leave Balance Error]',err);res.status(500).json({error:'Failed to adjust leave balance.'});}
});

router.post('/settings/balances/reset', requireRoles('owner'), async (req,res) => {
  const year=Number(req.body?.year), current=yearOf(), confirmReset=req.body?.confirm===true;
  if (!Number.isInteger(year)||year<current-1||year>current+5) return res.status(400).json({error:'Provide a valid leave year.'});
  if (year<=current&&!confirmReset) return res.status(400).json({error:'Resetting an existing leave year requires confirm=true.'});
  try {
    const [employeesRes,policiesRes]=await Promise.all([query("SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' ORDER BY id",[req.tenantId]),query('SELECT * FROM leave_policies WHERE tenant_id=$1 AND is_active=TRUE',[req.tenantId])]);
    let count=0;
    for(const employee of employeesRes.rows){
      for(const row of policiesRes.rows){
        const policy=mapPolicy(row); if(!policy.deductsBalance) continue;
        if(policy.applicability==='selected'){const assigned=await query('SELECT 1 FROM leave_policy_assignments WHERE policy_id=$1 AND employee_id=$2',[policy.id,employee.id]);if(!assigned.rows.length)continue;}
        let carry=0;
        if(policy.carryForward&&year>1){const prev=await query('SELECT allocated_days,used_days,adjustment_days FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4',[req.tenantId,employee.id,policy.id,year-1]);if(prev.rows.length){const available=number(prev.rows[0].allocated_days)+number(prev.rows[0].adjustment_days)-number(prev.rows[0].used_days);carry=Math.max(0,Math.min(available,number(policy.carryForwardMax)));}}
        await query(`INSERT INTO leave_balances(tenant_id,employee_id,policy_id,leave_year,allocated_days,used_days,adjustment_days) VALUES($1,$2,$3,$4,$5,0,0) ON CONFLICT(tenant_id,employee_id,policy_id,leave_year) DO UPDATE SET allocated_days=$5,used_days=0,adjustment_days=0,updated_at=NOW()`,[req.tenantId,employee.id,policy.id,year,number(policy.annualAllowance)+carry]);
        count++;
      }
    }
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'leave.balance.reset',entityType:'leave_balance',metadata:{year,count},ipAddress:req.ip});
    res.json({message:`Leave balances initialized/reset for ${year}.`,year,count});
  } catch(err){console.error('[Reset Leave Balances Error]',err);res.status(500).json({error:'Failed to reset leave balances.'});}
});

router.get('/', async (req,res) => {
  const {status,employeeId}=req.query; const conditions=['l.tenant_id=$1']; const params=[req.tenantId];
  if(status&&status!=='All'){params.push(status);conditions.push(`l.status=$${params.length}`);} if(employeeId){params.push(employeeId);conditions.push(`l.employee_id=$${params.length}`);}
  try{
    const leavesRes=await query(`SELECT l.*,e.name AS employee_name,e.emp_code,e.department,p.name AS policy_name,p.paid AS policy_paid,p.deducts_balance AS policy_deducts_balance FROM leave_requests l JOIN employees e ON l.employee_id=e.id LEFT JOIN leave_policies p ON p.id=l.leave_policy_id WHERE ${conditions.join(' AND ')} ORDER BY l.applied_on DESC,l.created_at DESC`,params);
    const leaveRequests=leavesRes.rows.map(r=>({...r,type:r.policy_name||r.leave_type,days:Number(r.days_count),paid:r.is_paid,balanceBefore:r.balance_before==null?null:Number(r.balance_before),balanceAfter:r.balance_after==null?null:Number(r.balance_after),employee:{name:r.employee_name,empCode:r.emp_code,department:r.department},policy:{id:r.leave_policy_id,name:r.policy_name||r.leave_type,paid:r.policy_paid??r.is_paid,deductsBalance:r.policy_deducts_balance}}));
    res.json({leaveRequests,total:leaveRequests.length});
  }catch(err){console.error('[Get Leaves Error]',err);res.status(500).json({error:'Failed to fetch leave requests.'});}
});

router.post('/', requireRoles('owner','admin','manager'), async (req,res) => {
  const {employeeId,leavePolicyId,leaveType,type,startDate,endDate,daysCount,days,reason}=req.body||{}; const finalDays=Number(daysCount!==undefined?daysCount:days); const start=parseDateOnly(startDate),end=parseDateOnly(endDate);
  if(!employeeId||!start||!end||end<start||!Number.isInteger(finalDays)||finalDays<=0)return res.status(400).json({error:'Provide a valid employee, leave type, start date, end date and positive number of days.'});
  const calendarDays=inclusiveDays(start,end); if(!Number.isInteger(calendarDays)||finalDays!==calendarDays)return res.status(400).json({error:`Leave days must exactly match the selected date range (${calendarDays} day(s)).`});
  try{
    const policy=await getPolicyForLeave(req.tenantId,{policyId:leavePolicyId,leaveType:leaveType||type});
    if(!policy||!policy.isActive)return res.status(400).json({error:'Select a valid active leave type.'});
    if(policy.maxConsecutiveDays&&finalDays>policy.maxConsecutiveDays)return res.status(400).json({error:`${policy.name} allows at most ${policy.maxConsecutiveDays} consecutive day(s).`});
    if(!(await employeeEligible(req.tenantId,employeeId,policy,cleanDate(start))))return res.status(400).json({error:'Employee is not eligible for this leave policy or it is outside the policy effective dates.'});
    const overlapRes=await query(`SELECT id FROM leave_requests WHERE tenant_id=$1 AND employee_id=$2 AND status IN ('Pending','Approved') AND start_date <= $4::date AND end_date >= $3::date LIMIT 1`,[req.tenantId,employeeId,startDate,endDate]);
    if(overlapRes.rows.length)return res.status(409).json({error:'This employee already has a pending or approved leave overlapping these dates.'});
    if(policy.deductsBalance)await ensureBalance(req.tenantId,employeeId,policy,yearOf(start)); // Excess requested days are allocated unpaid at approval, in date order.
    const storedLeaveType=policy.paid?policy.name:'Unpaid Leave';
    const insertRes=await query(`INSERT INTO leave_requests(tenant_id,employee_id,leave_type,leave_policy_id,is_paid,start_date,end_date,days_count,reason,status,applied_on) VALUES($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,'Pending',$10::date) RETURNING *`,[req.tenantId,employeeId,storedLeaveType,policy.id,policy.paid,startDate,endDate,finalDays,String(reason||'').trim(),getISTDateStr()]);
    if(!policy.requiresApproval){const transition=await transitionLeave(req,'Approved',insertRes.rows[0].id);return res.status(transition.code).json(transition.body);}
    res.status(201).json({leaveRequest:insertRes.rows[0]});
  }catch(err){console.error('[Create Leave Error]',err);res.status(err.statusCode||500).json({error:err.statusCode?err.message:'Failed to submit leave request.'});}
});

async function transitionLeave(req,status,leaveId){
  let client;
  try{
    client=await getClient(); await client.query('BEGIN');
    // Lock only the leave-request row. Keeping the policy lookup separate also
    // works with pg-mem, which does not parse PostgreSQL's "FOR UPDATE OF alias".
    const existingRes=await client.query('SELECT * FROM leave_requests WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[leaveId,req.tenantId]);
    if(!existingRes.rows.length){await client.query('ROLLBACK');return{code:404,body:{error:'Leave request not found.'}};}
    const existing=existingRes.rows[0];
    if(existing.leave_policy_id){
      const policyMeta=await client.query('SELECT id AS policy_id_actual,deducts_balance AS policy_deducts_balance,paid AS policy_paid,name AS policy_name FROM leave_policies WHERE id=$1 AND tenant_id=$2',[existing.leave_policy_id,req.tenantId]);
      if(policyMeta.rows.length)Object.assign(existing,policyMeta.rows[0]);
    }
    if(existing.status===status){await client.query('ROLLBACK');return{code:409,body:{error:`Leave request is already ${status}.`}};} if(existing.status!=='Pending'){await client.query('ROLLBACK');return{code:409,body:{error:'Only pending leave requests can be approved or rejected.'}};}
    let balanceBefore=null,balanceAfter=null,requestIsPaid=null;
    if(status==='Approved'){
      let policy = null;
      if (existing.policy_id_actual) {
        const policyRes = await client.query('SELECT * FROM leave_policies WHERE id=$1 AND tenant_id=$2', [existing.policy_id_actual, req.tenantId]);
        if (policyRes.rows.length) policy = mapPolicy(policyRes.rows[0]);
      }
      if (!policy) policy = await getPolicyForLeave(req.tenantId, { leaveType: existing.leave_type });
      const startValue=cleanDate(existing.start_date),endValue=cleanDate(existing.end_date);
      const start=parseDateOnly(startValue),end=parseDateOnly(endValue);
      const leaveDates=[];
      for(let d=new Date(start);d<=end;d.setUTCDate(d.getUTCDate()+1))leaveDates.push(d.toISOString().slice(0,10));
      const configuredPaid=policy?Boolean(policy.paid):(existing.is_paid===null||existing.is_paid===undefined?true:Boolean(existing.is_paid));
      const deductsBalance=Boolean(policy&&policy.deductsBalance);
      let balanceUsageIncrement=0;
      let available=0;
      let syncedUsed=0;
      let priorUsed=0;
      let balanceRow=null;
      if(deductsBalance){
        const year=yearOf(existing.start_date);
        let balanceRes=await client.query('SELECT * FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4 FOR UPDATE',[req.tenantId,existing.employee_id,policy.id,year]);
        if(!balanceRes.rows.length){
          await client.query('INSERT INTO leave_balances(tenant_id,employee_id,policy_id,leave_year,allocated_days,used_days,adjustment_days) VALUES($1,$2,$3,$4,$5,0,0) ON CONFLICT DO NOTHING',[req.tenantId,existing.employee_id,policy.id,year,policy.annualAllowance]);
          balanceRes=await client.query('SELECT * FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4 FOR UPDATE',[req.tenantId,existing.employee_id,policy.id,year]);
        }
        balanceRow=balanceRes.rows[0];
        const range=yearRange(year);
        const priorUsage=await client.query(
          `SELECT l.id,l.days_count,l.is_paid,p.paid AS policy_paid,p.deducts_balance AS policy_deducts_balance
           FROM leave_requests l
           LEFT JOIN leave_policies p ON p.id=l.leave_policy_id AND p.tenant_id=l.tenant_id
           WHERE l.tenant_id=$1 AND l.employee_id=$2 AND l.status='Approved'
             AND l.start_date >= $3::date AND l.start_date < $4::date
             AND (l.leave_policy_id=$5 OR (l.leave_policy_id IS NULL AND (l.leave_type=$6 OR l.leave_type=$7)))
             AND l.id<>$8`,
          [req.tenantId,existing.employee_id,range.start,range.end,policy.id,policy.name,'Unpaid Leave',leaveId]
        );
        if(priorUsage.rows.length){
          const priorIds=priorUsage.rows.map(row=>row.id);
          const allocationPlaceholders=priorIds.map((_,i)=>'$'+(i+3)).join(',');
          const priorAllocations=await client.query(
            `SELECT leave_request_id,units,is_paid FROM leave_day_allocations
             WHERE tenant_id=$1 AND employee_id=$2 AND leave_request_id IN (${allocationPlaceholders})`,
            [req.tenantId,existing.employee_id,...priorIds]
          );
          const allocationsByLeave=new Map();
          for(const allocation of priorAllocations.rows){
            const key=String(allocation.leave_request_id);
            if(!allocationsByLeave.has(key))allocationsByLeave.set(key,[]);
            allocationsByLeave.get(key).push(allocation);
          }
          for(const prior of priorUsage.rows){
            const allocations=allocationsByLeave.get(String(prior.id))||[];
            // Stored is_paid is authoritative. For older rows where it is null, use the
            // configured policy flag; only paid units consume the paid leave balance.
            const isPaid=prior.is_paid!==null&&prior.is_paid!==undefined
              ?Boolean(prior.is_paid)
              :(prior.policy_paid===null||prior.policy_paid===undefined?true:Boolean(prior.policy_paid));
            if(allocations.length){
              priorUsed+=allocations.filter(item=>Boolean(item.is_paid)).reduce((sum,item)=>sum+Number(item.units||1),0);
            }else if(isPaid){
              priorUsed+=Number(prior.days_count||0);
            }
          }
        }
        syncedUsed=Math.max(number(balanceRow.used_days),priorUsed);
        if(syncedUsed!==number(balanceRow.used_days))await client.query('UPDATE leave_balances SET used_days=$1,updated_at=NOW() WHERE id=$2',[syncedUsed,balanceRow.id]);
        balanceBefore=number(balanceRow.allocated_days)+number(balanceRow.adjustment_days)-syncedUsed;
        available=Math.max(0,balanceBefore);
      }

      const allocations=[];
      let allocationsPersisted=false;
      let remainingPaidBalance=available;
      if(configuredPaid&&deductsBalance&&balanceRow){
        // Reallocate the full policy/year by date, not approval order. This ensures an older leave
        // request approved later takes paid balance priority over later-dated approvals.
        const allocationYearRange=yearRange(yearOf(existing.start_date));
        const priorRowsRes=await client.query(
          "SELECT id,start_date,end_date,days_count,is_paid,leave_type,leave_policy_id FROM leave_requests WHERE tenant_id=$1 AND employee_id=$2 AND status='Approved' AND start_date >= $3::date AND start_date < $4::date AND (leave_policy_id=$5 OR (leave_policy_id IS NULL AND (leave_type=$6 OR leave_type=$7))) AND id<>$8",
          [req.tenantId,existing.employee_id,allocationYearRange.start,allocationYearRange.end,policy.id,policy.name,'Unpaid Leave',leaveId]
        );
        const priorRows=priorRowsRes.rows;
        const priorIds=priorRows.map(row=>row.id);
        let previousAllocationRows=[];
        if(priorIds.length){
          const placeholders=priorIds.map((_,i)=>'$'+(i+3)).join(',');
          const found=await client.query(
            "SELECT leave_request_id,work_date,units,is_paid FROM leave_day_allocations WHERE tenant_id=$1 AND employee_id=$2 AND leave_request_id IN ("+placeholders+")",
            [req.tenantId,existing.employee_id,...priorIds]
          );
          previousAllocationRows=found.rows;
        }
        const previousAllocations=new Map();
        for(const item of previousAllocationRows){
          previousAllocations.set(String(item.leave_request_id)+'|'+dateOnly(item.work_date),item);
        }
        const currentRequest={id:leaveId,start_date:startValue,end_date:endValue,days_count:leaveDates.length,is_paid:existing.is_paid,leave_type:existing.leave_type,leave_policy_id:policy.id};
        const allRequests=[...priorRows,currentRequest];
        const entries=[];
        for(const request of allRequests){
          const dates=dateRange(dateOnly(request.start_date),nextDate(dateOnly(request.end_date)));
          for(const workDate of dates)entries.push({requestId:String(request.id),request,workDate,units:1,isCurrent:String(request.id)===String(leaveId)});
        }
        entries.sort((a,b)=>a.workDate.localeCompare(b.workDate)||a.requestId.localeCompare(b.requestId));
        const balanceLimit=Math.max(0,number(balanceRow.allocated_days)+number(balanceRow.adjustment_days));
        const untrackedUsed=Math.max(0,syncedUsed-priorUsed);
        remainingPaidBalance=Math.max(0,balanceLimit-untrackedUsed);
        let newTotalPaidUnits=0;
        for(const entry of entries){
          entry.isPaid=remainingPaidBalance>=entry.units;
          if(entry.isPaid){remainingPaidBalance-=entry.units;newTotalPaidUnits+=entry.units;}
        }
        // If reallocation changes the paid status of any older leave date in a finalized period,
        // reject it instead of silently changing historical pay.
        for(const entry of entries.filter(item=>!item.isCurrent)){
          const key=entry.requestId+'|'+entry.workDate;
          const old=previousAllocations.get(key);
          const oldPaid=old?Boolean(old.is_paid):(entry.request.is_paid===null||entry.request.is_paid===undefined?true:Boolean(entry.request.is_paid));
          if(oldPaid!==entry.isPaid)await assertPayrollMonthUnlocked(req.tenantId,entry.workDate,client.query.bind(client));
        }
        const paidByRequest=new Map();
        for(const entry of entries){
          const key=entry.requestId;
          if(!paidByRequest.has(key))paidByRequest.set(key,[]);
          paidByRequest.get(key).push(entry);
          await client.query(
            "INSERT INTO leave_day_allocations(tenant_id,leave_request_id,employee_id,policy_id,work_date,units,is_paid) VALUES($1,$2,$3,$4,$5::date,$6,$7) ON CONFLICT(tenant_id,leave_request_id,work_date) DO UPDATE SET policy_id=EXCLUDED.policy_id,units=EXCLUDED.units,is_paid=EXCLUDED.is_paid",
            [req.tenantId,entry.requestId,existing.employee_id,entry.request.leave_policy_id||policy.id,entry.workDate,entry.units,entry.isPaid]
          );
        }
        for(const prior of priorRows){
          const requestEntries=paidByRequest.get(String(prior.id))||[];
          const fullyPaid=requestEntries.length>0&&requestEntries.every(item=>item.isPaid);
          if(Boolean(prior.is_paid)!==fullyPaid||prior.is_paid===null||prior.is_paid===undefined){
            await client.query("UPDATE leave_requests SET is_paid=$1 WHERE id=$2 AND tenant_id=$3 AND status='Approved'",[fullyPaid,prior.id,req.tenantId]);
          }
        }
        const currentAllocations=paidByRequest.get(String(leaveId))||[];
        for(const entry of currentAllocations)allocations.push({workDate:entry.workDate,isPaid:entry.isPaid,units:entry.units});
        const allPaid=allocations.length>0&&allocations.every(item=>item.isPaid);
        requestIsPaid=allPaid;
        const balanceUsageIncrement=newTotalPaidUnits-priorUsed;
        balanceBefore=Math.max(0,balanceLimit-untrackedUsed-priorUsed);
        balanceAfter=Math.max(0,balanceLimit-untrackedUsed-newTotalPaidUnits);
        await client.query("UPDATE leave_balances SET used_days=$1,updated_at=NOW() WHERE id=$2",[untrackedUsed+newTotalPaidUnits,balanceRow.id]);
        const legacyKey=LEGACY_BALANCE_KEYS[policy.name];
        if(legacyKey&&balanceUsageIncrement!==0){
          const legacyRes=await client.query('SELECT leave_balances FROM employees WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[existing.employee_id,req.tenantId]);
          if(legacyRes.rows.length){
            const legacy=normalizeLegacyBalances(legacyRes.rows[0].leave_balances);
            const item=legacy[legacyKey]&&typeof legacy[legacyKey]==='object'?legacy[legacyKey]:{total:number(policy.annualAllowance),used:0};
            item.used=Math.max(0,number(item.used)+balanceUsageIncrement);
            if(item.total===undefined)item.total=number(policy.annualAllowance);
            legacy[legacyKey]=item;
            await client.query('UPDATE employees SET leave_balances=$1,updated_at=NOW() WHERE id=$2 AND tenant_id=$3',[JSON.stringify(legacy),existing.employee_id,req.tenantId]);
          }
        }
        allocationsPersisted=true;
      }else{
        for(const workDate of leaveDates){
          let isPaid=configuredPaid;
          if(configuredPaid&&deductsBalance){
            isPaid=remainingPaidBalance>=1;
            if(isPaid){remainingPaidBalance-=1;balanceUsageIncrement+=1;}
          }
          allocations.push({workDate,isPaid,units:1});
        }
        const paidUnits=allocations.filter(item=>item.isPaid).reduce((sum,item)=>sum+item.units,0);
        if(deductsBalance&&!configuredPaid)balanceUsageIncrement=Math.min(leaveDates.length,Math.floor(available));
        requestIsPaid=allocations.length>0&&allocations.every(item=>item.isPaid);
        if(deductsBalance){
          if(configuredPaid)balanceUsageIncrement=paidUnits;
          balanceAfter=Math.max(0,available-balanceUsageIncrement);
          await client.query('UPDATE leave_balances SET used_days=$1,updated_at=NOW() WHERE id=$2',[syncedUsed+balanceUsageIncrement,balanceRow.id]);
          const legacyKey=LEGACY_BALANCE_KEYS[policy.name];
          if(legacyKey&&balanceUsageIncrement>0){
            const legacyRes=await client.query('SELECT leave_balances FROM employees WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[existing.employee_id,req.tenantId]);
            if(legacyRes.rows.length){
              const legacy=normalizeLegacyBalances(legacyRes.rows[0].leave_balances);
              const item=legacy[legacyKey]&&typeof legacy[legacyKey]==='object'?legacy[legacyKey]:{total:number(policy.annualAllowance),used:0};
              item.used=number(item.used)+balanceUsageIncrement;
              if(item.total===undefined)item.total=number(policy.annualAllowance);
              legacy[legacyKey]=item;
              await client.query('UPDATE employees SET leave_balances=$1,updated_at=NOW() WHERE id=$2 AND tenant_id=$3',[JSON.stringify(legacy),existing.employee_id,req.tenantId]);
            }
          }
        }
      }
      // Allocation rows are authoritative for mixed paid/unpaid requests; request-level is_paid
      // remains true only when every day is paid, for compatibility with older readers.
      if(!allocationsPersisted){
        for(const allocation of allocations){
          await client.query(
            "INSERT INTO leave_day_allocations(tenant_id,leave_request_id,employee_id,policy_id,work_date,units,is_paid) VALUES($1,$2,$3,$4,$5::date,$6,$7) ON CONFLICT(tenant_id,leave_request_id,work_date) DO UPDATE SET policy_id=EXCLUDED.policy_id,units=EXCLUDED.units,is_paid=EXCLUDED.is_paid",
            [req.tenantId,leaveId,existing.employee_id,policy?.id||existing.leave_policy_id||null,allocation.workDate,allocation.units,allocation.isPaid]
          );
        }
      }
      await assertPayrollRangeUnlocked(req.tenantId,startValue,endValue,client.query.bind(client));
      for(const dateStr of leaveDates){
        await client.query(
          `INSERT INTO daily_attendance(tenant_id,employee_id,work_date,status,updated_at)
           VALUES($1,$2,$3::date,'On Leave',NOW())
           ON CONFLICT(tenant_id,employee_id,work_date) DO UPDATE SET
             status=CASE WHEN daily_attendance.status IN ('Absent','Off','On Leave') THEN 'On Leave' ELSE daily_attendance.status END,
             updated_at=NOW()`,
          [req.tenantId,existing.employee_id,dateStr]
        );
      }
    }
    const updateRes=await client.query(`UPDATE leave_requests SET status=$1,reviewed_by=$2,reviewed_at=NOW(),balance_before=$3,balance_after=$4,is_paid=COALESCE($5,is_paid) WHERE id=$6 AND tenant_id=$7 AND status='Pending' RETURNING *`,[status,req.user.id,balanceBefore,balanceAfter,requestIsPaid,leaveId,req.tenantId]);
    if(!updateRes.rows.length){await client.query('ROLLBACK');return{code:409,body:{error:'Leave request was changed by another user. Refresh and try again.'}};}
    await client.query('COMMIT');
    await audit({tenantId:req.tenantId,userId:req.user.id,action:`leave.${status.toLowerCase()}`,entityType:'leave_request',entityId:leaveId,metadata:{employeeId:existing.employee_id,days:Number(existing.days_count),requestIsPaid,status,allocationsCreated:status==='Approved'},ipAddress:req.ip});
    return{code:200,body:{leaveRequest:updateRes.rows[0]}};
  }catch(err){
    if(client){try{await client.query('ROLLBACK');}catch{}}
    console.error('[Update Leave Status Error]',err);
    const message = err && err.statusCode ? err.message : (err && err.message ? err.message : 'Failed to update leave request.');
    return{code:err && err.statusCode ? err.statusCode : 500,body:{error:message}};
  }finally{if(client)client.release();}
}
router.patch('/:id/status',requireRoles('owner','admin','manager'),async(req,res)=>{const{status}=req.body||{};if(!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Status must be either "Approved" or "Rejected".'});const result=await transitionLeave(req,status,req.params.id);res.status(result.code).json(result.body);});
router.post('/:id/approve',requireRoles('owner','admin','manager'),async(req,res)=>{const result=await transitionLeave(req,'Approved',req.params.id);res.status(result.code).json(result.body);});
router.post('/:id/reject',requireRoles('owner','admin','manager'),async(req,res)=>{const result=await transitionLeave(req,'Rejected',req.params.id);res.status(result.code).json(result.body);});
module.exports=router;
