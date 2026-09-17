const { query } = require('../config/database');

const DEFAULT_LEAVE_POLICIES = [
  { name: 'Sick Leave', paid: true, annualAllowance: 12, maxConsecutiveDays: null, requiresApproval: true, deductsBalance: true, carryForward: false, carryForwardMax: 0 },
  { name: 'Casual Leave', paid: true, annualAllowance: 10, maxConsecutiveDays: null, requiresApproval: true, deductsBalance: true, carryForward: false, carryForwardMax: 0 },
  { name: 'Paid Leave', paid: true, annualAllowance: 15, maxConsecutiveDays: null, requiresApproval: true, deductsBalance: true, carryForward: false, carryForwardMax: 0 },
  { name: 'Unpaid Leave', paid: false, annualAllowance: 0, maxConsecutiveDays: null, requiresApproval: true, deductsBalance: false, carryForward: false, carryForwardMax: 0 },
];
const LEGACY_BALANCE_KEYS = { 'Sick Leave': 'sick', 'Casual Leave': 'casual', 'Paid Leave': 'paid' };
function number(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function yearOf(value = new Date()) { const d = value instanceof Date ? value : new Date(value); return d.getUTCFullYear(); }
function mapPolicy(row) {
  if (!row) return null;
  return { id:row.id, tenantId:row.tenant_id, name:row.name, paid:Boolean(row.paid), annualAllowance:number(row.annual_allowance), maxConsecutiveDays:row.max_consecutive_days==null?null:Number(row.max_consecutive_days), requiresApproval:Boolean(row.requires_approval), deductsBalance:Boolean(row.deducts_balance), carryForward:Boolean(row.carry_forward), carryForwardMax:number(row.carry_forward_max), applicability:row.applicability, effectiveFrom:row.effective_from, effectiveTo:row.effective_to, isActive:Boolean(row.is_active) };
}
async function ensureDefaultLeavePolicies(tenantId) {
  for (const policy of DEFAULT_LEAVE_POLICIES) {
    await query(`INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'all',CURRENT_DATE,TRUE)
      ON CONFLICT(tenant_id,name) DO NOTHING`,
      [tenantId,policy.name,policy.paid,policy.annualAllowance,policy.maxConsecutiveDays,policy.requiresApproval,policy.deductsBalance,policy.carryForward,policy.carryForwardMax]);
  }
  const result=await query('SELECT * FROM leave_policies WHERE tenant_id=$1 ORDER BY is_active DESC,name ASC',[tenantId]); return result.rows.map(mapPolicy);
}
async function initializeBalances(tenantId,leaveYear) {
  const year=Number(leaveYear)||yearOf();
  const previousYear=year-1;
  const employees=(await query("SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' ORDER BY id",[tenantId])).rows;
  const policies=(await query("SELECT * FROM leave_policies WHERE tenant_id=$1 AND is_active=TRUE AND deducts_balance=TRUE ORDER BY name",[tenantId])).rows.map(mapPolicy);
  for(const employee of employees){
    for(const policy of policies){
      if(policy.applicability==='selected'){
        const assignment=await query('SELECT 1 FROM leave_policy_assignments WHERE policy_id=$1 AND employee_id=$2',[policy.id,employee.id]);
        if(!assignment.rows.length)continue;
      }
      let allocation=number(policy.annualAllowance);
      if(policy.carryForward){
        const previous=await query('SELECT allocated_days,used_days,adjustment_days FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4',[tenantId,employee.id,policy.id,previousYear]);
        if(previous.rows.length){
          const available=number(previous.rows[0].allocated_days)+number(previous.rows[0].adjustment_days)-number(previous.rows[0].used_days);
          allocation+=Math.max(0,Math.min(available,number(policy.carryForwardMax)));
        }
      }
      await query(`INSERT INTO leave_balances(tenant_id,employee_id,policy_id,leave_year,allocated_days,used_days,adjustment_days)
        VALUES($1,$2,$3,$4,$5,0,0) ON CONFLICT(tenant_id,employee_id,policy_id,leave_year) DO NOTHING`,
        [tenantId,employee.id,policy.id,year,allocation]);
    }
  }
}
async function getPolicyForLeave(tenantId,{policyId,leaveType}) {
  if(policyId){const result=await query('SELECT * FROM leave_policies WHERE id=$1 AND tenant_id=$2',[policyId,tenantId]);return result.rows[0]?mapPolicy(result.rows[0]):null;}
  if(!leaveType)return null;
  let result=await query('SELECT * FROM leave_policies WHERE tenant_id=$1 AND name=$2',[tenantId,String(leaveType).trim()]);
  if(!result.rows.length){
    await ensureDefaultLeavePolicies(tenantId);
    result=await query('SELECT * FROM leave_policies WHERE tenant_id=$1 AND name=$2',[tenantId,String(leaveType).trim()]);
  }
  return result.rows[0]?mapPolicy(result.rows[0]):null;
}
async function employeeEligible(tenantId,employeeId,policy,effectiveDate){
  if(!policy||!policy.isActive)return false; const effective=new Date(`${effectiveDate}T12:00:00Z`);
  if(policy.effectiveFrom&&effective<new Date(`${String(policy.effectiveFrom).slice(0,10)}T12:00:00Z`))return false;
  if(policy.effectiveTo&&effective>new Date(`${String(policy.effectiveTo).slice(0,10)}T12:00:00Z`))return false;
  const employeeRes=await query('SELECT status FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,tenantId]); if(!employeeRes.rows.length||employeeRes.rows[0].status!=='Active')return false;
  if(policy.applicability==='selected'){const assignment=await query('SELECT 1 FROM leave_policy_assignments WHERE policy_id=$1 AND employee_id=$2',[policy.id,employeeId]);if(!assignment.rows.length)return false;}
  return true;
}
async function ensureBalance(tenantId,employeeId,policy,leaveYear){
  if(!policy||!policy.deductsBalance)return null; const year=Number(leaveYear)||yearOf(); const existing=await query('SELECT * FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4',[tenantId,employeeId,policy.id,year]); if(existing.rows.length)return existing.rows[0];
  const employeeRes=await query('SELECT leave_balances FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,tenantId]); const legacy=employeeRes.rows[0]?.leave_balances; const legacyKey=LEGACY_BALANCE_KEYS[policy.name]; let legacyUsed=0;
  if(legacyKey&&legacy){const value=typeof legacy==='string'?(()=>{try{return JSON.parse(legacy)}catch{return {}}})():legacy;legacyUsed=number(value?.[legacyKey]?.used,0);}
  let carry=0; if(policy.carryForward&&year>1){const previous=await query('SELECT allocated_days,used_days,adjustment_days FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4',[tenantId,employeeId,policy.id,year-1]);if(previous.rows.length){const available=number(previous.rows[0].allocated_days)+number(previous.rows[0].adjustment_days)-number(previous.rows[0].used_days);carry=Math.max(0,Math.min(available,number(policy.carryForwardMax)));}}
  const insert=await query(`INSERT INTO leave_balances(tenant_id,employee_id,policy_id,leave_year,allocated_days,used_days,adjustment_days) VALUES($1,$2,$3,$4,$5,$6,0) ON CONFLICT(tenant_id,employee_id,policy_id,leave_year) DO NOTHING RETURNING *`,[tenantId,employeeId,policy.id,year,number(policy.annualAllowance)+carry,legacyUsed]); if(insert.rows.length)return insert.rows[0];
  const retry=await query('SELECT * FROM leave_balances WHERE tenant_id=$1 AND employee_id=$2 AND policy_id=$3 AND leave_year=$4',[tenantId,employeeId,policy.id,year]);return retry.rows[0]||null;
}
function snapshot(row,approvedUsed=null){if(!row)return null;const allocated=number(row.allocated_days),adjustment=number(row.adjustment_days),storedUsed=number(row.used_days),used=approvedUsed==null?storedUsed:Math.max(storedUsed,number(approvedUsed));return{id:row.id,allocatedDays:allocated,usedDays:used,adjustmentDays:adjustment,remainingDays:Math.max(0,allocated+adjustment-used),overdrawnDays:Math.max(0,used-(allocated+adjustment)),leaveYear:Number(row.leave_year)};}
module.exports={DEFAULT_LEAVE_POLICIES,LEGACY_BALANCE_KEYS,yearOf,mapPolicy,ensureDefaultLeavePolicies,initializeBalances,getPolicyForLeave,employeeEligible,ensureBalance,snapshot,number};
