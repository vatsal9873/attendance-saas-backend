// Staffivo payroll engine: finalized attendance, overtime, break, salary and compliance policies.
const express=require('express');
const {query,getClient}=require('../config/database');
const {verifyToken,requireRoles}=require('../middleware/auth');
const {tenantContext}=require('../middleware/tenant_context');
const {isUuid}=require('../middleware/security');
const {getISTMonthStr,getISTDateStr}=require('../utils/istTime');
const {audit}=require('../services/audit_service');
const {getRulesForDate}=require('../services/rules_service');

const router=express.Router();
router.use(verifyToken,tenantContext);

function monthRange(month){
  if(!/^\d{4}-\d{2}$/.test(String(month||'')))throw new Error('Invalid payroll month.');
  const [y,m]=String(month).split('-').map(Number);
  if(m<1||m>12)throw new Error('Invalid payroll month.');
  return{start:`${y}-${String(m).padStart(2,'0')}-01`,end:m===12?`${y+1}-01-01`:`${y}-${String(m+1).padStart(2,'0')}-01`};
}
function parseSchedule(raw){try{return typeof raw==='string'?JSON.parse(raw):(raw||{})}catch{return{}}}
function dateOnly(value,label='date'){
  if(value instanceof Date){if(Number.isNaN(value.getTime()))throw new Error(`Invalid ${label}.`);return value.toISOString().slice(0,10);}
  const text=String(value??'').trim();const match=/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(text);if(!match)throw new Error(`Invalid ${label}.`);
  const y=Number(match[1]),m=Number(match[2]),d=Number(match[3]);const probe=new Date(Date.UTC(y,m-1,d,12));
  if(m<1||m>12||d<1||probe.getUTCFullYear()!==y||probe.getUTCMonth()!==m-1||probe.getUTCDate()!==d)throw new Error(`Invalid ${label}.`);
  return`${match[1]}-${match[2]}-${match[3]}`;
}
function dateRange(start,endExclusive){
  const s=dateOnly(start,'range start'),e=dateOnly(endExclusive,'range end');const out=[];const d=new Date(`${s}T12:00:00Z`);const end=new Date(`${e}T12:00:00Z`);
  while(d<end){out.push(d.toISOString().slice(0,10));d.setUTCDate(d.getUTCDate()+1)}return out;
}
function dayKey(dateStr){return['sun','mon','tue','wed','thu','fri','sat'][new Date(`${dateOnly(dateStr)}T12:00:00Z`).getUTCDay()]}
function minutes(time){const m=/^(\d{2}):(\d{2})$/.exec(String(time||''));return m?Number(m[1])*60+Number(m[2]):0}
function getWeekOfMonth(dateStr){return Math.floor((Number(String(dateStr).slice(8,10))-1)/7)+1}
function isScheduled(schedule,dateStr){
  const row=schedule[dayKey(dateStr)]||{};
  return Boolean(row.working&&!(Array.isArray(row.offWeeks)&&row.offWeeks.map(Number).includes(getWeekOfMonth(dateStr))));
}
function expectedFor(schedule,dateStr,holiday,breakRules){
  if(holiday)return 0;
  const row=schedule[dayKey(dateStr)]||{};if(!isScheduled(schedule,dateStr))return 0;
  const start=minutes(row.start||'09:00'),end=minutes(row.end||'18:00');const span=end>=start?end-start:1440-start+end;
  return Math.max(0,span-Math.max(0,Number(breakRules?.breakMinutes)||0));
}
function workDays(schedule,dates,holidayDates,breakRules){return dates.filter(d=>expectedFor(schedule,d,holidayDates.has(d),breakRules)>0)}
function roundDown(value,step){const n=Math.max(0,Number(value)||0),s=Math.max(1,Number(step)||1);return Math.floor(n/s)*s}
function roundMoney(value,mode){
  const n=Math.max(0,Number(value)||0),step=Math.max(0,Number(mode)||0);return step?Math.round(n/step)*step:Math.round(n);
}
function nextDate(dateStr){const d=new Date(dateOnly(dateStr)+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)}
function complianceFor(emp,gross,settings){
  const s=settings||{};const base=Number(emp.basic_salary||0)>0?Number(emp.basic_salary):Number(emp.base_salary||0);const out={employee:{},employer:{},base};
  if(s.pfEnabled&&emp.pf_applicable){const b=base*Math.max(0,Number(s.pfBasePercent)||0)/100;out.employee.pf=Math.round(b*Math.max(0,Number(s.pfEmployeeRate)||0)/100);out.employer.pf=Math.round(b*Math.max(0,Number(s.pfEmployerRate)||0)/100);}
  if(s.esiEnabled&&emp.esic_applicable){const b=base*Math.max(0,Number(s.esiBasePercent)||0)/100;out.employee.esi=Math.round(b*Math.max(0,Number(s.esiEmployeeRate)||0)/100);out.employer.esi=Math.round(b*Math.max(0,Number(s.esiEmployerRate)||0)/100);}
  if(s.ptEnabled&&emp.pt_applicable){out.employee.pt=Math.round(Math.max(0,Number(s.ptFixedAmount)||0));}
  if(s.tdsEnabled&&emp.tds_applicable){out.employee.tds=s.tdsMode==='fixed'?Math.round(Math.max(0,Number(s.tdsFixedAmount)||0)):Math.round(Math.max(0,gross)*Math.max(0,Number(s.tdsRate)||0)/100);}
  out.employeeTotal=Object.values(out.employee).reduce((a,b)=>a+Number(b||0),0);out.employerTotal=Object.values(out.employer).reduce((a,b)=>a+Number(b||0),0);return out;
}
function normalizedOvertime(a,kind,rules,approval){
  let ot=Math.max(0,Number(a.overtime_minutes||0));
  if(!rules.enabled)return 0;
  if(kind==='holiday'&&!rules.holiday)return 0;
  if(kind==='weeklyOff'&&!rules.weeklyOff)return 0;
  if(kind==='normal'&&!rules.normalDay)return 0;
  if(rules.requiresApproval&&!rules.autoApprove&&String(approval?.status||'Pending')!=='Approved')return 0;
  if(ot<Math.max(0,Number(rules.minimumMinutes)||0))return 0;
  const max=Math.max(0,Number(rules.maximumMinutesPerDay)||0);if(max>0)ot=Math.min(ot,max);
  return roundDown(ot,Math.max(1,Number(rules.roundingMinutes)||1));
}
function computeRow(emp,attendance,leaves,evaluationDates,denominatorDates,holidays,rules,advanceRows,otApprovals){
  const schedule=parseSchedule(emp.schedule);const holidayByDate=new Map(holidays.map(h=>[dateOnly(h.holiday_date),h]));const holidayDates=new Set(holidays.map(h=>dateOnly(h.holiday_date)));
  const joinDate=emp.date_joined?dateOnly(emp.date_joined,'joining date'):null;
  const evalDates=evaluationDates.filter(d=>!joinDate||d>=joinDate);
  const scheduledDays=workDays(schedule,denominatorDates,holidayDates,rules.break);
  const scheduledSet=new Set(scheduledDays);
  const preJoinDates=joinDate?denominatorDates.filter(d=>d<joinDate):[];
  const preJoinUnits=rules.salary.salaryBasis==='calendar_days' ? preJoinDates.length : workDays(schedule,preJoinDates,holidayDates,rules.break).length;
  const paidLeaveDates=new Set(),unpaidLeaveDates=new Set();
  (leaves||[]).filter(l=>l.status==='Approved').forEach(l=>dateRange(l.start_date,nextDate(l.end_date)).forEach(d=>{
    if(!scheduledSet.has(d))return;const isPaid=l.is_paid!==undefined?Boolean(l.is_paid):String(l.leave_type||'').toLowerCase()!=='unpaid leave';
    (isPaid?paidLeaveDates:unpaidLeaveDates).add(d);
  }));
  const attendanceByDate=new Map((attendance||[]).map(a=>[dateOnly(a.work_date,'attendance work date'),a]));
  let present=0,half=0,absent=0,incomplete=0,leave=0,deductionUnits=0;
  let overtimeMinutes=0,overtimeNormal=0,overtimeWeeklyOff=0,overtimeHoliday=0,pendingOvertimeMinutes=0,overtimePay=0;
  for(const d of evalDates){
    const a=attendanceByDate.get(d),holiday=holidayByDate.get(d),scheduled=scheduledSet.has(d),weeklyOff=!holiday&&!scheduled;
    if(!scheduled){
      if(holiday){
        const holidayRules={...rules.overtime,holiday:Boolean(rules.overtime.holiday&&holiday.overtime_enabled!==false)};
        const ot=normalizedOvertime(a||{},'holiday',holidayRules,otApprovals.get(d));
        if(a&&a.last_out){
          overtimeHoliday+=ot;
          if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);
        }else if(!a&&!holiday.paid&&rules.salary.absenceDeduction)deductionUnits+=1;
      }else if(weeklyOff&&a&&a.last_out){
        const ot=normalizedOvertime(a,'weeklyOff',rules.overtime,otApprovals.get(d));
        if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);
        overtimeWeeklyOff+=ot;
      }
      continue;
    }
    if(paidLeaveDates.has(d)){leave++;continue}
    if(unpaidLeaveDates.has(d)){leave++;if(rules.salary.unpaidLeaveDeduction)deductionUnits+=1;continue}
    if(!a){absent++;if(rules.salary.absenceDeduction)deductionUnits+=1;continue}
    if(a.status==='On Leave'){leave++;continue}
    if(['Present','Late','Early Leave','Late + Early Leave'].includes(a.status)){if(a.last_out)present++;else{incomplete++;if(rules.salary.missingPunchDeduction)deductionUnits+=1}}
    else if(a.status==='Half Day'){if(a.last_out){half++;if(rules.salary.halfDayDeduction)deductionUnits+=Number(rules.salary.halfDayDeductionUnits||0.5)}else{incomplete++;if(rules.salary.missingPunchDeduction)deductionUnits+=1}}
    else if(a.status==='Incomplete / Missing Punch'){incomplete++;if(rules.salary.missingPunchDeduction)deductionUnits+=1}
    else if(a.status==='Absent'){absent++;if(rules.salary.absenceDeduction)deductionUnits+=1}
    if(a.last_out&&!a.is_weekly_off&&!a.is_holiday){
      const ot=normalizedOvertime(a,'normal',rules.overtime,otApprovals.get(d));if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);overtimeNormal+=ot;
    }
  }
  const dailyDenominator=rules.salary.salaryBasis==='fixed_days'
    ?Math.max(1,Number(rules.salary.fixedDays)||26)
    :rules.salary.salaryBasis==='calendar_days'
      ?Math.max(1,denominatorDates.length)
      :Math.max(1,scheduledDays.length);
  const perDay=Number(emp.base_salary||0)/dailyDenominator;
  const avgShiftMinutes=scheduledDays.reduce((sum,d)=>sum+expectedFor(schedule,d,null,rules.break),0)/Math.max(1,scheduledDays.length);
  const hourlyBasis=Number(rules.salary.hoursPerDay)>0?Number(rules.salary.hoursPerDay):Math.max(1,avgShiftMinutes/60);
  const hourly=perDay/hourlyBasis;
  const normalMult=Math.max(0,Number(rules.overtime.rateMultiplier)||0),weeklyMult=Math.max(0,Number(rules.overtime.weeklyOffMultiplier??normalMult)||0),holidayMult=Math.max(0,Number(rules.overtime.holidayMultiplier??normalMult)||0);
  const overtimeByType={normalHours:overtimeNormal/60,weeklyOffHours:overtimeWeeklyOff/60,holidayHours:overtimeHoliday/60};
  overtimePay=Math.round((overtimeNormal/60)*hourly*normalMult+(overtimeWeeklyOff/60)*hourly*weeklyMult+(overtimeHoliday/60)*hourly*holidayMult);
  overtimeMinutes=overtimeNormal+overtimeWeeklyOff+overtimeHoliday;
  const totalDeductionUnits=deductionUnits+preJoinUnits;
  const attendanceDeductions=Math.round(totalDeductionUnits*perDay);
  const advanceDeduction=(advanceRows||[]).filter(x=>x.status==='Active'&&String(x.start_month)<=String(rules.month)).reduce((s,x)=>s+Math.min(Number(x.monthly_deduction||0),Math.max(0,Number(x.remaining_balance||0))),0);
  const allowanceTotal=Math.max(0,Number(emp.hra||0))+Math.max(0,Number(emp.special_allowance||0))+Math.max(0,Number(emp.variable_pay||0));
  const grossSalary=Math.max(0,Math.round(Number(emp.base_salary||0)+allowanceTotal+overtimePay));
  const compliance=complianceFor(emp,grossSalary,rules.compliance);const totalDeductions=attendanceDeductions+compliance.employeeTotal+advanceDeduction;
  const finalSalary=roundMoney(Math.max(0,grossSalary-totalDeductions),rules.salary.finalRounding);
  return{
    employeeId:emp.id,employeeName:emp.name,empCode:emp.emp_code,department:emp.department,baseSalary:Number(emp.base_salary||0),
    scheduledDays:scheduledDays.length,daysPresent:present,daysHalf:half,daysAbsent:absent,daysLeave:leave,daysIncomplete:incomplete,
    deductionUnits:Math.round(totalDeductionUnits*100)/100,attendanceDeductions,statutoryDeductions:compliance.employeeTotal,statutory:{employee:compliance.employee,employer:compliance.employer,employerTotal:compliance.employerTotal},
    advanceDeduction:Math.round(advanceDeduction),overtimePay,overtimeMinutes,overtimeHours:Math.round((overtimeMinutes/60)*100)/100,overtimeByType,
    grossSalary,totalDeductions,finalSalary,pendingOvertimeMinutes,flagged:absent>2||incomplete>0||pendingOvertimeMinutes>0||overtimeMinutes>10*60
  };
}
async function computeAllRows(tenantId,month){
  const {start,end}=monthRange(month);const today=getISTDateStr();const effectiveEnd=end>today?today:end;const effectiveDates=dateRange(start,effectiveEnd);const denominatorDates=dateRange(start,end);
  const [employeesRes,attendanceRes,leaveRes,holidayRes,rulesRes,advanceRes,otApprovalRes,approvalRes]=await Promise.all([
    query(`SELECT e.*,s.schedule,p.basic_salary,p.hra,p.special_allowance,p.variable_pay,p.pf_applicable,p.esic_applicable,p.pt_applicable,p.tds_applicable FROM employees e LEFT JOIN shifts s ON e.shift_id=s.id LEFT JOIN employee_profiles p ON p.employee_id=e.id WHERE e.tenant_id=$1 AND e.status='Active'`,[tenantId]),
    query('SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]),
    query(`SELECT employee_id,start_date,end_date,days_count,status,leave_type,is_paid FROM leave_requests WHERE tenant_id=$1 AND status='Approved' AND start_date < $3 AND end_date >= $2`,[tenantId,start,end]),
    query('SELECT holiday_date,name,paid,overtime_enabled,branch_id FROM company_holidays WHERE tenant_id=$1 AND holiday_date >= $2 AND holiday_date < $3',[tenantId,start,end]),
    getRulesForDate(tenantId,['salary','overtime','attendance','break','compliance'],start),
    query('SELECT * FROM salary_advances WHERE tenant_id=$1 AND status=\'Active\' AND remaining_balance>0 ORDER BY created_at ASC',[tenantId]),
    query('SELECT employee_id,work_date,status,overtime_minutes FROM overtime_approvals WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]),
    query('SELECT employee_id,status FROM payroll_approvals WHERE tenant_id=$1 AND period_month=$2',[tenantId,month])
  ]);
  const ruleMap=rulesRes && typeof rulesRes==='object' ? rulesRes : {};
  const merge=(key,defaults)=>({...defaults,...(ruleMap[key]?.settings||{})});
  const rules={
    salary:merge('salary',{salaryBasis:'scheduled_days',fixedDays:26,hoursPerDay:0,halfDayDeductionUnits:0.5,unpaidLeaveDeduction:true,absenceDeduction:true,halfDayDeduction:true,missingPunchDeduction:false,finalRounding:'1'}),
    overtime:merge('overtime',{enabled:true,rateMultiplier:1.5,weeklyOffMultiplier:1.5,holidayMultiplier:2,minimumMinutes:15,roundingMinutes:15,maximumMinutesPerDay:240,normalDay:true,weeklyOff:true,holiday:true,requiresApproval:false,autoApprove:true}),
    attendance:merge('attendance',{lateGraceMinutes:10,earlyLeaveGraceMinutes:10,halfDayAfterMinutes:240,absentAfterMinutes:0,missingPunchDeduction:false}),
    break:merge('break',{breakMinutes:60,multipleBreaks:true,excessBreakAction:'deduct',openBreakAction:'exception'}),
    compliance:merge('compliance',{pfEnabled:false,pfEmployeeRate:0,pfEmployerRate:0,pfBasePercent:100,esiEnabled:false,esiEmployeeRate:0,esiEmployerRate:0,esiBasePercent:100,ptEnabled:false,ptFixedAmount:0,tdsEnabled:false,tdsMode:'percent',tdsRate:0,tdsFixedAmount:0})
  };
  rules.overtime.enabled=ruleMap.overtime?ruleMap.overtime.enabled!==false:true;
  rules.salary.missingPunchDeduction=rules.attendance.missingPunchDeduction!==false;
  rules.month=month;
  const approvals=new Map(approvalRes.rows.map(r=>[String(r.employee_id),r.status]));const otByEmployee=new Map();
  for(const x of otApprovalRes.rows){if(!otByEmployee.has(String(x.employee_id)))otByEmployee.set(String(x.employee_id),new Map());otByEmployee.get(String(x.employee_id)).set(dateOnly(x.work_date),x)}
  const rows=employeesRes.rows.map(emp=>{
    const holidays=holidayRes.rows.filter(h=>!h.branch_id||String(h.branch_id)===String(emp.branch_id));
    const otApprovals=otByEmployee.get(String(emp.id))||new Map();
    return{...computeRow(emp,attendanceRes.rows.filter(a=>a.employee_id===emp.id),leaveRes.rows.filter(l=>l.employee_id===emp.id),effectiveDates,denominatorDates,holidays,rules,advanceRes.rows.filter(a=>a.employee_id===emp.id),otApprovals),approvalStatus:approvals.get(String(emp.id))||'Pending'};
  });
  return{rows,rules,ruleSnapshot:JSON.parse(JSON.stringify(rules))};
}

router.get('/',async(req,res)=>{
  const month=req.query.month||getISTMonthStr();
  try{
    const data=await computeAllRows(req.tenantId,month);const ready=data.rows.filter(r=>r.approvalStatus==='Ready');const locked=await query('SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2',[req.tenantId,month]);
    res.json({month,locked:locked.rows.some(r=>r.status==='Finalized'),status:locked.rows[0]?.status||'Draft',totalPayroll:ready.reduce((s,r)=>s+r.finalSalary,0),readyCount:ready.length,pendingCount:data.rows.length-ready.length,flaggedCount:data.rows.filter(r=>r.flagged).length,rows:data.rows,ruleSnapshot:data.ruleSnapshot});
  }catch(err){console.error('[Payroll Preview Error]',err);res.status(400).json({error:err.message||'Failed to compute payroll.'})}
});

router.put('/approve',requireRoles('owner','admin'),async(req,res)=>{
  const{month,employeeIds,status}=req.body||{};
  if(!/^\d{4}-\d{2}$/.test(String(month||''))||!Array.isArray(employeeIds)||!employeeIds.length)return res.status(400).json({error:'month and a non-empty employeeIds array are required'});
  if(!['Ready','Pending'].includes(status))return res.status(400).json({error:'status must be "Ready" or "Pending"'});
  if(employeeIds.some(id=>!isUuid(id))||new Set(employeeIds).size!==employeeIds.length)return res.status(400).json({error:'employeeIds must be valid and unique UUIDs.'});
  const lock=await query('SELECT status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2',[req.tenantId,month]);if(lock.rows[0]?.status==='Finalized')return res.status(409).json({error:'Payroll is finalized and locked.'});
  let client;
  try{
    client=await getClient();await client.query('BEGIN');await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const placeholders=employeeIds.map((_,i)=>String.fromCharCode(36)+(i+2)).join(',');
    const valid=await client.query(`SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' AND id IN (${placeholders}) FOR UPDATE`,[req.tenantId,...employeeIds]);
    if(valid.rows.length!==employeeIds.length){await client.query('ROLLBACK');return res.status(400).json({error:'One or more employees are invalid for this organization.'})}
    for(const id of employeeIds)await client.query(`INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,updated_at) VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(tenant_id,employee_id,period_month) DO UPDATE SET status=$4,updated_at=NOW()`,[req.tenantId,id,month,status]);
    await client.query('COMMIT');await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.updated',entityType:'payroll',metadata:{month,employeeIds,status},ipAddress:req.ip});res.json({updated:employeeIds.length,status});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Approve Error]',err);res.status(500).json({error:'Failed to update payroll approval status.'})}finally{if(client)client.release()}
});

router.post('/run',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.body?.month||getISTMonthStr();if(!/^\d{4}-\d{2}$/.test(String(month)))return res.status(400).json({error:'Invalid payroll month.'});
  try { if (monthRange(month).end > getISTDateStr()) return res.status(400).json({error:'Payroll can only be finalized after the selected month has ended.'}); } catch (err) { return res.status(400).json({error:'Invalid payroll month.'}); }
  let client;
  try{
    client=await getClient();await client.query('BEGIN');await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const existing=await client.query('SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',[req.tenantId,month]);
    if(existing.rows.length&&existing.rows[0].status==='Finalized'){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll for this month is already finalized and locked.'})}
    const data=await computeAllRows(req.tenantId,month);const ready=data.rows.filter(r=>r.approvalStatus==='Ready');const pending=data.rows.filter(r=>r.approvalStatus!=='Ready');
    if(!ready.length){await client.query('ROLLBACK');return res.status(400).json({error:'No payroll rows are marked Ready. Review and approve at least one employee first.'})}
    const total=ready.reduce((s,r)=>s+r.finalSalary,0);
    const result=await client.query(`INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at) VALUES($1,$2,$3,'Finalized',$4,NOW())
      ON CONFLICT(tenant_id,period_month) DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW() RETURNING *`,[req.tenantId,month,total,JSON.stringify({rows:ready,ruleSnapshot:data.ruleSnapshot})]);
    // Apply each active salary advance's own capped monthly deduction only after finalization.
    for(const row of ready){
      if(Number(row.advanceDeduction||0)<=0)continue;
      const advances=await client.query(
        `SELECT id,remaining_balance,monthly_deduction FROM salary_advances
         WHERE tenant_id=$1 AND employee_id=$2 AND status='Active' AND remaining_balance>0 AND start_month <= $3
         ORDER BY created_at ASC,id ASC FOR UPDATE`,
        [req.tenantId,row.employeeId,month]
      );
      for(const advance of advances.rows){
        const deduction=Math.min(Number(advance.monthly_deduction||0),Math.max(0,Number(advance.remaining_balance||0)));
        if(deduction<=0)continue;
        await client.query(
          `UPDATE salary_advances SET remaining_balance=GREATEST(0,remaining_balance-$1),updated_at=NOW(),status=CASE WHEN remaining_balance-$1<=0 THEN 'Closed' ELSE status END WHERE id=$2 AND tenant_id=$3`,
          [deduction,advance.id,req.tenantId]
        );
      }
    }
    await client.query('COMMIT');await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.finalized',entityType:'payroll_run',entityId:result.rows[0].id,metadata:{month,paidCount:ready.length,pendingCount:pending.length,totalPayout:total,ruleSnapshot:data.ruleSnapshot},ipAddress:req.ip});
    res.json({payrollRun:result.rows[0],paidCount:ready.length,pendingCount:pending.length,pendingEmployees:pending.map(r=>r.employeeName)});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Run Error]',err);res.status(400).json({error:err.message||'Failed to run payroll.'})}finally{if(client)client.release()}
});

router.get('/runs',async(req,res)=>{
  try{
    const result=await query(`SELECT id,period_month,total_payout,status,summary,finalized_at,created_at
      FROM payroll_runs WHERE tenant_id=$1 ORDER BY period_month DESC LIMIT 24`,[req.tenantId]);
    res.json({runs:result.rows.map(run=>{
      let summary=run.summary||{};
      if(typeof summary==='string'){try{summary=JSON.parse(summary)}catch{summary={}}}
      return {...run,summary,employee_count:Array.isArray(summary.rows)?summary.rows.length:0};
    })});
  }catch(err){console.error('[Payroll History Error]',err);res.status(500).json({error:'Failed to load payroll history.'})}
});

router.get('/advances',requireRoles('owner','admin','manager','viewer'),async(req,res)=>{
  try{
    const conditions=['a.tenant_id=$1'];const params=[req.tenantId];
    if(req.query.employeeId){params.push(req.query.employeeId);conditions.push(`a.employee_id=$${params.length}`)}
    const r=await query(`SELECT a.*,e.name AS employee_name,e.emp_code FROM salary_advances a JOIN employees e ON e.id=a.employee_id WHERE ${conditions.join(' AND ')} ORDER BY a.created_at DESC`,params);
    res.json({advances:r.rows});
  }catch(err){res.status(500).json({error:'Failed to fetch salary advances.'})}
});
router.post('/advances',requireRoles('owner','admin'),async(req,res)=>{
  const employeeId=String(req.body?.employeeId||''),amount=Number(req.body?.amount),monthlyDeduction=Number(req.body?.monthlyDeduction),startMonth=String(req.body?.startMonth||getISTMonthStr());
  let validStartMonth=false;try{monthRange(startMonth);validStartMonth=true}catch{}
  if(!isUuid(employeeId)||!Number.isFinite(amount)||amount<=0||Math.round(amount*100)!==amount*100||!Number.isFinite(monthlyDeduction)||monthlyDeduction<=0||Math.round(monthlyDeduction*100)!==monthlyDeduction*100||monthlyDeduction>amount||!validStartMonth)return res.status(400).json({error:'Provide a valid employee, amounts with at most two decimal places, monthly deduction between 0 and the advance amount, and a real start month.'});
  try{
    const e=await query('SELECT id FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,req.tenantId]);if(!e.rows.length)return res.status(404).json({error:'Employee not found.'});
    const r=await query(`INSERT INTO salary_advances(tenant_id,employee_id,original_amount,remaining_balance,monthly_deduction,start_month,notes,created_by) VALUES($1,$2,$3,$3,$4,$5,$6,$7) RETURNING *`,[req.tenantId,employeeId,amount,monthlyDeduction,startMonth,String(req.body?.notes||'').slice(0,1000),req.user.id]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'salary_advance.created',entityType:'salary_advance',entityId:r.rows[0].id,metadata:{employeeId,amount,monthlyDeduction,startMonth},ipAddress:req.ip});res.status(201).json({advance:r.rows[0]});
  }catch(err){res.status(500).json({error:'Failed to create salary advance.'})}
});
router.put('/advances/:id',requireRoles('owner','admin'),async(req,res)=>{
  const hasAmount=Object.prototype.hasOwnProperty.call(req.body||{},'monthlyDeduction');
  const hasStatus=Object.prototype.hasOwnProperty.call(req.body||{},'status');
  const deduction=hasAmount?Number(req.body.monthlyDeduction):null;
  const status=hasStatus?String(req.body.status):null;
  if(hasAmount&&(!Number.isFinite(deduction)||deduction<=0||Math.round(deduction*100)!==deduction*100))return res.status(400).json({error:'Monthly deduction must be a positive amount with at most two decimal places.'});
  if(hasStatus&&!['Active','Closed'].includes(status))return res.status(400).json({error:'Status must be Active or Closed.'});
  try{
    const existing=await query('SELECT remaining_balance FROM salary_advances WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);
    if(!existing.rows.length)return res.status(404).json({error:'Salary advance not found.'});
    if(hasAmount&&deduction>Number(existing.rows[0].remaining_balance))return res.status(400).json({error:'Monthly deduction cannot exceed the remaining advance balance.'});
    if(status==='Active'&&Number(existing.rows[0].remaining_balance)<=0)return res.status(400).json({error:'A fully repaid advance cannot be reactivated.'});
    const r=await query('UPDATE salary_advances SET monthly_deduction=COALESCE($1,monthly_deduction),notes=COALESCE($2,notes),status=COALESCE($3,status),updated_at=NOW() WHERE id=$4 AND tenant_id=$5 RETURNING *',[deduction,req.body?.notes===undefined?null:String(req.body.notes).slice(0,1000),status,req.params.id,req.tenantId]);
    res.json({advance:r.rows[0]});
  }catch(err){console.error('[Payroll Advance Update Error]',err);res.status(500).json({error:'Failed to update salary advance.'})}
});
router.delete('/advances/:id',requireRoles('owner','admin'),async(req,res)=>{
  try{const r=await query('UPDATE salary_advances SET status=\'Closed\',updated_at=NOW() WHERE id=$1 AND tenant_id=$2 RETURNING id',[req.params.id,req.tenantId]);if(!r.rows.length)return res.status(404).json({error:'Salary advance not found.'});res.status(204).end()}catch(err){res.status(500).json({error:'Failed to close salary advance.'})}
});

module.exports=router;
module.exports.computeAllRows=computeAllRows;
module.exports.computeRow=computeRow;
module.exports.normalizedOvertime=normalizedOvertime;
module.exports.roundMoney=roundMoney;
module.exports.monthRange=monthRange;
+(i+2)).join(',');
    const valid=await client.query(`SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' AND id IN (${placeholders}) FOR UPDATE`,[req.tenantId,...employeeIds]);
    if(valid.rows.length!==employeeIds.length){await client.query('ROLLBACK');return res.status(400).json({error:'One or more employees are invalid for this organization.'})}
    for(const id of employeeIds)await client.query(`INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,updated_at) VALUES($1,$2,$3,$4,NOW()) ON CONFLICT(tenant_id,employee_id,period_month) DO UPDATE SET status=$4,updated_at=NOW()`,[req.tenantId,id,month,status]);
    await client.query('COMMIT');await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.updated',entityType:'payroll',metadata:{month,employeeIds,status},ipAddress:req.ip});res.json({updated:employeeIds.length,status});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Approve Error]',err);res.status(500).json({error:'Failed to update payroll approval status.'})}finally{if(client)client.release()}
});

router.post('/run',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.body?.month||getISTMonthStr();if(!/^\d{4}-\d{2}$/.test(String(month)))return res.status(400).json({error:'Invalid payroll month.'});
  try { if (monthRange(month).end > getISTDateStr()) return res.status(400).json({error:'Payroll can only be finalized after the selected month has ended.'}); } catch (err) { return res.status(400).json({error:'Invalid payroll month.'}); }
  let client;
  try{
    client=await getClient();await client.query('BEGIN');await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const existing=await client.query('SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',[req.tenantId,month]);
    if(existing.rows.length&&existing.rows[0].status==='Finalized'){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll for this month is already finalized and locked.'})}
    const data=await computeAllRows(req.tenantId,month);const ready=data.rows.filter(r=>r.approvalStatus==='Ready');const pending=data.rows.filter(r=>r.approvalStatus!=='Ready');
    if(!ready.length){await client.query('ROLLBACK');return res.status(400).json({error:'No payroll rows are marked Ready. Review and approve at least one employee first.'})}
    const total=ready.reduce((s,r)=>s+r.finalSalary,0);
    const result=await client.query(`INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at) VALUES($1,$2,$3,'Finalized',$4,NOW())
      ON CONFLICT(tenant_id,period_month) DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW() RETURNING *`,[req.tenantId,month,total,JSON.stringify({rows:ready,ruleSnapshot:data.ruleSnapshot})]);
    // Apply each active salary advance's own capped monthly deduction only after finalization.
    for(const row of ready){
      if(Number(row.advanceDeduction||0)<=0)continue;
      const advances=await client.query(
        `SELECT id,remaining_balance,monthly_deduction FROM salary_advances
         WHERE tenant_id=$1 AND employee_id=$2 AND status='Active' AND remaining_balance>0 AND start_month <= $3
         ORDER BY created_at ASC,id ASC FOR UPDATE`,
        [req.tenantId,row.employeeId,month]
      );
      for(const advance of advances.rows){
        const deduction=Math.min(Number(advance.monthly_deduction||0),Math.max(0,Number(advance.remaining_balance||0)));
        if(deduction<=0)continue;
        await client.query(
          `UPDATE salary_advances SET remaining_balance=GREATEST(0,remaining_balance-$1),updated_at=NOW(),status=CASE WHEN remaining_balance-$1<=0 THEN 'Closed' ELSE status END WHERE id=$2 AND tenant_id=$3`,
          [deduction,advance.id,req.tenantId]
        );
      }
    }
    await client.query('COMMIT');await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.finalized',entityType:'payroll_run',entityId:result.rows[0].id,metadata:{month,paidCount:ready.length,pendingCount:pending.length,totalPayout:total,ruleSnapshot:data.ruleSnapshot},ipAddress:req.ip});
    res.json({payrollRun:result.rows[0],paidCount:ready.length,pendingCount:pending.length,pendingEmployees:pending.map(r=>r.employeeName)});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Run Error]',err);res.status(400).json({error:err.message||'Failed to run payroll.'})}finally{if(client)client.release()}
});

router.get('/runs',async(req,res)=>{
  try{
    const result=await query(`SELECT id,period_month,total_payout,status,summary,finalized_at,created_at
      FROM payroll_runs WHERE tenant_id=$1 ORDER BY period_month DESC LIMIT 24`,[req.tenantId]);
    res.json({runs:result.rows.map(run=>{
      let summary=run.summary||{};
      if(typeof summary==='string'){try{summary=JSON.parse(summary)}catch{summary={}}}
      return {...run,summary,employee_count:Array.isArray(summary.rows)?summary.rows.length:0};
    })});
  }catch(err){console.error('[Payroll History Error]',err);res.status(500).json({error:'Failed to load payroll history.'})}
});

router.get('/advances',requireRoles('owner','admin','manager','viewer'),async(req,res)=>{
  try{
    const conditions=['a.tenant_id=$1'];const params=[req.tenantId];
    if(req.query.employeeId){params.push(req.query.employeeId);conditions.push(`a.employee_id=$${params.length}`)}
    const r=await query(`SELECT a.*,e.name AS employee_name,e.emp_code FROM salary_advances a JOIN employees e ON e.id=a.employee_id WHERE ${conditions.join(' AND ')} ORDER BY a.created_at DESC`,params);
    res.json({advances:r.rows});
  }catch(err){res.status(500).json({error:'Failed to fetch salary advances.'})}
});
router.post('/advances',requireRoles('owner','admin'),async(req,res)=>{
  const employeeId=String(req.body?.employeeId||''),amount=Number(req.body?.amount),monthlyDeduction=Number(req.body?.monthlyDeduction),startMonth=String(req.body?.startMonth||getISTMonthStr());
  let validStartMonth=false;try{monthRange(startMonth);validStartMonth=true}catch{}
  if(!isUuid(employeeId)||!Number.isFinite(amount)||amount<=0||Math.round(amount*100)!==amount*100||!Number.isFinite(monthlyDeduction)||monthlyDeduction<=0||Math.round(monthlyDeduction*100)!==monthlyDeduction*100||monthlyDeduction>amount||!validStartMonth)return res.status(400).json({error:'Provide a valid employee, amounts with at most two decimal places, monthly deduction between 0 and the advance amount, and a real start month.'});
  try{
    const e=await query('SELECT id FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,req.tenantId]);if(!e.rows.length)return res.status(404).json({error:'Employee not found.'});
    const r=await query(`INSERT INTO salary_advances(tenant_id,employee_id,original_amount,remaining_balance,monthly_deduction,start_month,notes,created_by) VALUES($1,$2,$3,$3,$4,$5,$6,$7) RETURNING *`,[req.tenantId,employeeId,amount,monthlyDeduction,startMonth,String(req.body?.notes||'').slice(0,1000),req.user.id]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'salary_advance.created',entityType:'salary_advance',entityId:r.rows[0].id,metadata:{employeeId,amount,monthlyDeduction,startMonth},ipAddress:req.ip});res.status(201).json({advance:r.rows[0]});
  }catch(err){res.status(500).json({error:'Failed to create salary advance.'})}
});
router.put('/advances/:id',requireRoles('owner','admin'),async(req,res)=>{
  const hasAmount=Object.prototype.hasOwnProperty.call(req.body||{},'monthlyDeduction');
  const hasStatus=Object.prototype.hasOwnProperty.call(req.body||{},'status');
  const deduction=hasAmount?Number(req.body.monthlyDeduction):null;
  const status=hasStatus?String(req.body.status):null;
  if(hasAmount&&(!Number.isFinite(deduction)||deduction<=0||Math.round(deduction*100)!==deduction*100))return res.status(400).json({error:'Monthly deduction must be a positive amount with at most two decimal places.'});
  if(hasStatus&&!['Active','Closed'].includes(status))return res.status(400).json({error:'Status must be Active or Closed.'});
  try{
    const existing=await query('SELECT remaining_balance FROM salary_advances WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);
    if(!existing.rows.length)return res.status(404).json({error:'Salary advance not found.'});
    if(hasAmount&&deduction>Number(existing.rows[0].remaining_balance))return res.status(400).json({error:'Monthly deduction cannot exceed the remaining advance balance.'});
    if(status==='Active'&&Number(existing.rows[0].remaining_balance)<=0)return res.status(400).json({error:'A fully repaid advance cannot be reactivated.'});
    const r=await query('UPDATE salary_advances SET monthly_deduction=COALESCE($1,monthly_deduction),notes=COALESCE($2,notes),status=COALESCE($3,status),updated_at=NOW() WHERE id=$4 AND tenant_id=$5 RETURNING *',[deduction,req.body?.notes===undefined?null:String(req.body.notes).slice(0,1000),status,req.params.id,req.tenantId]);
    res.json({advance:r.rows[0]});
  }catch(err){console.error('[Payroll Advance Update Error]',err);res.status(500).json({error:'Failed to update salary advance.'})}
});
router.delete('/advances/:id',requireRoles('owner','admin'),async(req,res)=>{
  try{const r=await query('UPDATE salary_advances SET status=\'Closed\',updated_at=NOW() WHERE id=$1 AND tenant_id=$2 RETURNING id',[req.params.id,req.tenantId]);if(!r.rows.length)return res.status(404).json({error:'Salary advance not found.'});res.status(204).end()}catch(err){res.status(500).json({error:'Failed to close salary advance.'})}
});

module.exports=router;
module.exports.computeAllRows=computeAllRows;
module.exports.computeRow=computeRow;
module.exports.normalizedOvertime=normalizedOvertime;
module.exports.roundMoney=roundMoney;
module.exports.monthRange=monthRange;
