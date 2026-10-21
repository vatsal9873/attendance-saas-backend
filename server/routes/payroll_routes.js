// Staffivo payroll engine: finalized attendance, overtime, break, salary and compliance policies.
const express=require('express');
const crypto=require('crypto');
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
function payDayDenominator(basis,fixedDays,monthDates,scheduledDates){
  const key=String(basis||'scheduled_days').trim().toLowerCase();
  if(key==='calendar_days')return Math.max(1,monthDates.length);
  if(key==='fixed_days')return Math.max(1,Number(fixedDays)||26);
  if(key==='scheduled_days')return Math.max(1,scheduledDates.length);
  return Math.max(1,monthDates.length);
}
function toPaise(value){const n=Number(value);return Number.isFinite(n)?Math.round(n*100):0}
function fromPaise(value){return Number(value||0)/100}
function addMoney(...values){return fromPaise(values.reduce((sum,value)=>sum+toPaise(value),0))}
function payrollRowHash(row){
  const payload={
    salaryUnit:row.salaryUnit,salaryBasis:row.salaryBasis,dayRateDenominator:row.dayRateDenominator,
    regularRate:row.regularRate,regularEarnings:row.regularEarnings,payableBaseEarnings:row.payableBaseEarnings,
    payableDays:row.payableDays,payableHours:row.payableHours,scheduledDays:row.scheduledDays,
    daysPresent:row.daysPresent,daysHalf:row.daysHalf,daysAbsent:row.daysAbsent,daysLeave:row.daysLeave,
    daysIncomplete:row.daysIncomplete,unapprovedOnLeave:row.unapprovedOnLeave,deductionUnits:row.deductionUnits,
    attendanceDeductions:row.attendanceDeductions,statutoryDeductions:row.statutoryDeductions,
    statutory:row.statutory,advanceDeduction:row.advanceDeduction,scheduledAdvanceDeduction:row.scheduledAdvanceDeduction,
    overtimePay:row.overtimePay,overtimeMinutes:row.overtimeMinutes,overtimeByType:row.overtimeByType,
    grossSalary:row.grossSalary,totalDeductions:row.totalDeductions,finalSalary:row.finalSalary,
    salaryComponents:row.salaryComponents,monthlyCtc:row.monthlyCtc,salaryStructureMode:row.salaryStructureMode,
    salaryStructureWarning:row.salaryStructureWarning
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
function roundDown(value,step){const n=Math.max(0,Number(value)||0),s=Math.max(1,Number(step)||1);return Math.floor(n/s)*s}
function roundMoney(value,mode){
  const cents=Math.max(0,toPaise(value));
  const stepPaise=Math.max(0,Math.round((Number(mode)||0)*100));
  return fromPaise(stepPaise?Math.round(cents/stepPaise)*stepPaise:cents);
}
function roundSignedCents(value){const n=Number(value);return Number.isFinite(n)?Math.round((n+Math.sign(n||1)*Number.EPSILON)*100)/100:0;}
function attendanceMinutes(a,fallbackMinutes,breakMinutes){
  for(const key of ['effective_minutes','effectiveMinutes','worked_minutes','work_minutes']){const parsed=nullableAmount(a?.[key]);if(parsed!==null)return parsed;}
  const first=a?.first_in??a?.firstIn,last=a?.last_out??a?.lastOut;
  if(first!=null&&last!=null){
    const firstDate=first instanceof Date?first:new Date(first),lastDate=last instanceof Date?last:new Date(last);
    if(!Number.isNaN(firstDate.getTime())&&!Number.isNaN(lastDate.getTime())&&(first instanceof Date||last instanceof Date||String(first).includes('T')||String(last).includes('T'))){let elapsed=(lastDate.getTime()-firstDate.getTime())/60000;if(elapsed<0)elapsed+=1440;return Math.max(0,elapsed-Math.max(0,Number(breakMinutes)||0));}
    const toClock=value=>{const m=/^(\d{1,2}):(\d{2})/.exec(String(value||''));return m?Number(m[1])*60+Number(m[2]):null;};
    const start=toClock(first),end=toClock(last);if(start!==null&&end!==null){let elapsed=end-start;if(elapsed<0)elapsed+=1440;return Math.max(0,elapsed-Math.max(0,Number(breakMinutes)||0));}
  }
  return last!=null?Math.max(0,Number(fallbackMinutes)||0):0;
}
function nextDate(dateStr){const d=new Date(dateOnly(dateStr)+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)}
function nullableAmount(value){
  if(value===undefined||value===null||String(value).trim()==='')return null;
  const n=Number(value);return Number.isFinite(n)&&n>=0?n:null;
}
function roundCents(value){return fromPaise(Math.max(0,toPaise(value)));}
function salaryPlanFor(emp){
  const requested=String(emp.salary_unit||'month').trim().toLowerCase();
  const invalidUnit=!['month','day','hour'].includes(requested);
  const unit=invalidUnit?'month':requested;
  const baseSalary=Math.max(0,Number(emp.base_salary)||0);
  const monthlyCtc=nullableAmount(emp.monthly_ctc);
  const components={
    basic:nullableAmount(emp.basic_salary),
    hra:nullableAmount(emp.hra),
    specialAllowance:nullableAmount(emp.special_allowance),
    variablePay:nullableAmount(emp.variable_pay)
  };
  const anyComponent=Object.values(components).some(value=>value!==null);
  const monthlyFieldsPresent=monthlyCtc!==null||anyComponent;
  const coreComponentsComplete=components.basic!==null&&components.hra!==null&&components.specialAllowance!==null;
  const ctcIncomplete=unit==='month'&&monthlyCtc!==null&&!coreComponentsComplete;
  let regularRate=baseSalary,mode='base_salary_fallback',warningMessage='';
  if(unit==='month'&&ctcIncomplete){
    warningMessage='Monthly CTC is entered, but Basic Salary, HRA or Special Allowance is missing. Payroll is temporarily using Base Salary; complete the salary structure to reconcile CTC.';
    mode='base_salary_fallback_ctc_incomplete';
  }else if(unit==='month'&&anyComponent&&!coreComponentsComplete){
    warningMessage='Basic Salary, HRA or Special Allowance is missing. Payroll is using the full Base Salary amount until the salary structure is complete.';
    mode='base_salary_fallback';
  }else if(unit==='month'&&coreComponentsComplete){
    regularRate=components.basic+components.hra+components.specialAllowance+(components.variablePay===null?0:components.variablePay);
    mode=monthlyCtc===null?'salary_components_without_ctc':'salary_components';
  }else if(unit==='month'){
    // Base Salary is the full monthly amount. Do not add partially supplied components to it.
    regularRate=baseSalary;
    mode='base_salary_fallback';
  }else if(unit!=='month'&&monthlyFieldsPresent){
    warningMessage='Monthly CTC and salary components are not added to a Day/Hour rate. Payroll uses the selected Base Salary unit; review statutory wage settings if this employee is not monthly-paid.';
    mode='unit_rate';
  }else if(unit!=='month'){
    mode='unit_rate';
  }
  if(invalidUnit)warningMessage='Invalid salary unit "'+requested+'". Payroll preview falls back to monthly mode; correct the employee salary unit before finalization.';
  return{unit,requestedUnit:requested,invalidUnit,baseSalary,monthlyCtc,components,regularRate:Math.max(0,regularRate),mode,ctcIncomplete,monthlyFieldsPresent,warningMessage};
}
function complianceFor(emp,gross,settings,baseOverride,tdsBaseOverride){
  const s=settings||{};
  const configuredBasic=nullableAmount(emp.basic_salary);
  const base=baseOverride!==undefined&&baseOverride!==null?Math.max(0,Number(baseOverride)||0):(configuredBasic===null?Math.max(0,Number(emp.base_salary)||0):configuredBasic);
  const out={employee:{},employer:{},base};
  if(s.pfEnabled&&emp.pf_applicable){const b=base*Math.max(0,Number(s.pfBasePercent)||0)/100;out.employee.pf=Math.round(b*Math.max(0,Number(s.pfEmployeeRate)||0)/100);out.employer.pf=Math.round(b*Math.max(0,Number(s.pfEmployerRate)||0)/100);}
  if(s.esiEnabled&&emp.esic_applicable){const b=base*Math.max(0,Number(s.esiBasePercent)||0)/100;out.employee.esi=Math.round(b*Math.max(0,Number(s.esiEmployeeRate)||0)/100);out.employer.esi=Math.round(b*Math.max(0,Number(s.esiEmployerRate)||0)/100);}
  if(s.ptEnabled&&emp.pt_applicable){out.employee.pt=Math.round(Math.max(0,Number(s.ptFixedAmount)||0));}
  if(s.tdsEnabled&&emp.tds_applicable){out.employee.tds=s.tdsMode==='fixed'?Math.round(Math.max(0,Number(s.tdsFixedAmount)||0)):Math.round(Math.max(0,Number(tdsBaseOverride===undefined?gross:tdsBaseOverride)||0)*Math.max(0,Number(s.tdsRate)||0)/100);}
  out.employeeTotal=Object.values(out.employee).reduce((a,b)=>a+Number(b||0),0);
  out.employerTotal=Object.values(out.employer).reduce((a,b)=>a+Number(b||0),0);
  return out;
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
  const plan=salaryPlanFor(emp),salaryUnit=plan.unit,schedule=parseSchedule(emp.schedule);
  const holidayByDate=new Map(holidays.map(h=>[dateOnly(h.holiday_date),h]));
  const holidayDates=new Set(holidays.map(h=>dateOnly(h.holiday_date)));
  const joinDate=emp.date_joined?dateOnly(emp.date_joined,'joining date'):null;
  const evalDates=evaluationDates.filter(d=>!joinDate||d>=joinDate);
  const scheduledDays=workDays(schedule,denominatorDates,holidayDates,rules.break),scheduledSet=new Set(scheduledDays);
  const payBasisDates=denominatorDates.filter(d=>{
    if(!isScheduled(schedule,d))return false;
    const holiday=holidayByDate.get(d);
    return !holiday||holiday.paid!==false;
  });
  const salaryBasis=String(rules.salary.salaryBasis||'scheduled_days').toLowerCase();
  const dayDenominator=payDayDenominator(salaryBasis,rules.salary.fixedDays,denominatorDates,payBasisDates);
  const preJoinDates=joinDate?denominatorDates.filter(d=>d<joinDate):[];
  const preJoinUnits=salaryUnit!=='month'?0:salaryBasis==='calendar_days'
    ?preJoinDates.length
    :salaryBasis==='scheduled_days'
      ?payBasisDates.filter(d=>d<joinDate).length
      :preJoinDates.length;
  const paidLeaveDates=new Set(),unpaidLeaveDates=new Set();
  (leaves||[]).filter(l=>l.status==='Approved').forEach(l=>{
    const allocations=Array.isArray(l.allocations)?l.allocations:[];
    if(allocations.length){
      allocations.forEach(allocation=>{
        const d=dateOnly(allocation.work_date??allocation.date,'leave allocation date');
        if(!scheduledSet.has(d))return;
        (allocation.is_paid?paidLeaveDates:unpaidLeaveDates).add(d);
      });
      return;
    }
    // Legacy fallback: use the configured policy flag first; never infer pay status from the label.
    const isPaid=l.is_paid!==undefined&&l.is_paid!==null?Boolean(l.is_paid)
      :(l.policy_paid!==undefined&&l.policy_paid!==null?Boolean(l.policy_paid):true);
    dateRange(l.start_date,nextDate(l.end_date)).forEach(d=>{
      if(!scheduledSet.has(d))return;
      (isPaid?paidLeaveDates:unpaidLeaveDates).add(d);
    });
  });
  const attendanceByDate=new Map((attendance||[]).map(a=>[dateOnly(a.work_date,'attendance work date'),a]));
  let present=0,half=0,absent=0,incomplete=0,leave=0,unapprovedOnLeave=0,paidLeaveUnits=0,unpaidLeaveUnits=0,deductionUnits=0;
  let overtimeMinutes=0,overtimeNormal=0,overtimeWeeklyOff=0,overtimeHoliday=0,pendingOvertimeMinutes=0,overtimePay=0;
  let payableDayUnits=0,payableRegularMinutes=0,paidHolidayUnits=0;
  const breakMinutes=Math.max(0,Number(rules.break?.breakMinutes)||0);
  const shiftMinutes=dateStr=>Math.max(0,expectedFor(schedule,dateStr,null,rules.break));
  const countDay=units=>{payableDayUnits+=Math.max(0,Number(units)||0);};
  const countMinutes=minutesWorked=>{payableRegularMinutes+=Math.max(0,Number(minutesWorked)||0);};
  for(const d of evalDates){
    const a=attendanceByDate.get(d),holiday=holidayByDate.get(d),scheduled=scheduledSet.has(d),weeklyOff=!holiday&&!scheduled,expectedMinutes=shiftMinutes(d);
    if(!scheduled){
      if(holiday){
        if(holiday.paid){
          paidHolidayUnits+=1;
          if(salaryUnit==='day')countDay(1);
          if(salaryUnit==='hour')countMinutes(expectedMinutes);
        }
        const holidayRules={...rules.overtime,holiday:Boolean(rules.overtime.holiday&&holiday.overtime_enabled!==false)};
        const ot=normalizedOvertime(a||{},'holiday',holidayRules,otApprovals.get(d));
        if(a&&a.last_out){
          overtimeHoliday+=ot;
          if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);
        }else if(!a&&!holiday.paid&&salaryUnit==='month'&&rules.salary.absenceDeduction)deductionUnits+=1;
      }else if(weeklyOff&&a&&a.last_out){
        const ot=normalizedOvertime(a,'weeklyOff',rules.overtime,otApprovals.get(d));
        if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);
        overtimeWeeklyOff+=ot;
      }
      continue;
    }
    if(paidLeaveDates.has(d)){leave++;paidLeaveUnits++;countDay(1);countMinutes(expectedMinutes);continue;}
    if(unpaidLeaveDates.has(d)){
      leave++;unpaidLeaveUnits++;
      if(rules.salary.unpaidLeaveDeduction){if(salaryUnit==='month')deductionUnits+=1;}
      else{countDay(1);countMinutes(expectedMinutes);}
      continue;
    }
    if(!a){
      absent++;
      if(rules.salary.absenceDeduction){if(salaryUnit==='month')deductionUnits+=1;}
      else{countDay(1);countMinutes(expectedMinutes);}
      continue;
    }
    if(a.status==='On Leave'){
      // Only an approved leave request above can make this a paid/unpaid leave day.
      // A materialized status alone must not bypass the absence policy.
      unapprovedOnLeave++;absent++;
      if(rules.salary.absenceDeduction){if(salaryUnit==='month')deductionUnits+=1;}
      else{countDay(1);countMinutes(expectedMinutes);}
      continue;
    }
    if(['Present','Late','Early Leave','Late + Early Leave'].includes(a.status)){
      if(a.last_out){
        present++;
        const worked=attendanceMinutes(a,expectedMinutes,breakMinutes);
        countDay(1);countMinutes(Math.min(expectedMinutes,worked));
      }else{
        incomplete++;
        if(rules.salary.missingPunchDeduction){if(salaryUnit==='month')deductionUnits+=1;}
        else if(salaryUnit==='day')countDay(1);
      }
    }else if(a.status==='Half Day'){
      if(a.last_out){
        half++;
        const halfDeduction=rules.salary.halfDayDeduction?Math.max(0,Number(rules.salary.halfDayDeductionUnits)||0.5):0;
        if(salaryUnit==='month')deductionUnits+=halfDeduction;
        countDay(Math.max(0,1-halfDeduction));
        const worked=attendanceMinutes(a,Math.max(0,expectedMinutes/2),breakMinutes);
        countMinutes(Math.min(expectedMinutes,worked));
      }else{
        incomplete++;
        if(rules.salary.missingPunchDeduction){if(salaryUnit==='month')deductionUnits+=1;}
        else if(salaryUnit==='day')countDay(0.5);
      }
    }else if(a.status==='Incomplete / Missing Punch'){
      incomplete++;
      if(rules.salary.missingPunchDeduction){if(salaryUnit==='month')deductionUnits+=1;}
      else if(salaryUnit==='day')countDay(1);
      const logged=nullableAmount(a.effective_minutes??a.worked_minutes);
      // No punch-out means unpaid until corrected, even if effective_minutes has a stale value.
      if(salaryUnit==='hour'&&logged!==null&&(a.last_out||!rules.salary.missingPunchDeduction))countMinutes(Math.min(expectedMinutes,logged));
    }else if(a.status==='Absent'){
      absent++;
      if(rules.salary.absenceDeduction){if(salaryUnit==='month')deductionUnits+=1;}
      else{countDay(1);countMinutes(expectedMinutes);}
    }
    if(a.last_out&&!a.is_weekly_off&&!a.is_holiday){
      const ot=normalizedOvertime(a,'normal',rules.overtime,otApprovals.get(d));
      if(rules.overtime.requiresApproval&&!rules.overtime.autoApprove&&ot===0&&Number(a.overtime_minutes||0)>0)pendingOvertimeMinutes+=Number(a.overtime_minutes||0);
      overtimeNormal+=ot;
    }
  }
  const calendarDays=Math.max(1,denominatorDates.length),scheduledCount=Math.max(1,scheduledDays.length);
  const avgShiftMinutes=scheduledDays.reduce((sum,d)=>sum+shiftMinutes(d),0)/scheduledCount;
  const hoursPerDay=Math.max(1,Number(rules.salary.hoursPerDay)>0?Number(rules.salary.hoursPerDay):avgShiftMinutes/60);
  const monthlyDailyRate=plan.regularRate/dayDenominator;
  const dailyRate=salaryUnit==='day'?plan.regularRate:monthlyDailyRate;
  // A monthly employee's derived OT hour must use the same day-rate basis as absence deductions.
  const hourlyRate=salaryUnit==='hour'?plan.regularRate:dailyRate/hoursPerDay;
  const configuredOvertimeRate=nullableAmount(emp.overtime_rate),overtimeHourlyRate=configuredOvertimeRate===null?hourlyRate:configuredOvertimeRate;
  const normalMult=Math.max(0,Number(rules.overtime.rateMultiplier)||0),weeklyMult=Math.max(0,Number(rules.overtime.weeklyOffMultiplier??normalMult)||0),holidayMult=Math.max(0,Number(rules.overtime.holidayMultiplier??normalMult)||0);
  const overtimeByType={normalHours:overtimeNormal/60,weeklyOffHours:overtimeWeeklyOff/60,holidayHours:overtimeHoliday/60};
  overtimePay=roundCents((overtimeNormal/60)*overtimeHourlyRate*normalMult+(overtimeWeeklyOff/60)*overtimeHourlyRate*weeklyMult+(overtimeHoliday/60)*overtimeHourlyRate*holidayMult);
  overtimeMinutes=overtimeNormal+overtimeWeeklyOff+overtimeHoliday;
  const totalDeductionUnits=salaryUnit==='month'?deductionUnits+preJoinUnits:0;
  const attendanceDeductions=salaryUnit==='month'?Math.min(plan.regularRate,roundCents(totalDeductionUnits*monthlyDailyRate)):0;
  const scheduledAdvanceDeduction=(advanceRows||[]).filter(x=>x.status==='Active'&&String(x.start_month)<=String(rules.month)).reduce((sum,x)=>sum+Math.min(toPaise(x.monthly_deduction||0),Math.max(0,toPaise(x.remaining_balance||0))),0)/100;
  const regularEarnings=salaryUnit==='month'?plan.regularRate:salaryUnit==='day'?plan.regularRate*payableDayUnits:plan.regularRate*(payableRegularMinutes/60);
  const payableBaseEarnings=salaryUnit==='month'?Math.max(0,regularEarnings-attendanceDeductions):regularEarnings;
  const grossSalary=addMoney(Math.max(0,regularEarnings),overtimePay);
  const fullBasic=nullableAmount(emp.basic_salary);
  const statutoryBase=fullBasic===null?plan.baseSalary:fullBasic;
  const complianceBase=salaryUnit==='month'?Math.max(0,statutoryBase-(statutoryBase/dayDenominator)*totalDeductionUnits):Math.max(0,regularEarnings);
  const compliance=complianceFor(emp,grossSalary,rules.compliance,complianceBase,addMoney(payableBaseEarnings,overtimePay));
  const fullCompliance=complianceFor(emp,regularEarnings,rules.compliance,salaryUnit==='month'?statutoryBase:regularEarnings);
  const netBeforeAdvancePaise=Math.max(0,toPaise(grossSalary)-toPaise(attendanceDeductions)-toPaise(compliance.employeeTotal));
  const advanceDeduction=fromPaise(Math.min(toPaise(scheduledAdvanceDeduction),netBeforeAdvancePaise));
  const advanceRecoveryReduced=toPaise(advanceDeduction)<toPaise(scheduledAdvanceDeduction);
  const totalDeductions=fromPaise(toPaise(attendanceDeductions)+toPaise(compliance.employeeTotal)+toPaise(advanceDeduction));
  const finalSalary=roundMoney(fromPaise(Math.max(0,toPaise(grossSalary)-toPaise(totalDeductions))),rules.salary.finalRounding);
  const employerCost=addMoney(payableBaseEarnings,overtimePay,compliance.employerTotal);
  let ctcDifference=null;
  if(salaryUnit==='month'&&plan.monthlyCtc!==null&&!plan.ctcIncomplete){
    ctcDifference=roundSignedCents(plan.monthlyCtc-addMoney(plan.regularRate,fullCompliance.employerTotal));
    if(Math.abs(ctcDifference)>Math.max(1,plan.monthlyCtc*0.01)&&!plan.warningMessage){
      plan.warningMessage='Monthly CTC does not reconcile with configured salary components plus employer statutory contributions. Review the breakdown; CTC is not added to earnings.';
    }
  }
  const salaryStructureWarning=Boolean(plan.warningMessage);
  return{
    employeeId:emp.id,employeeName:emp.name,empCode:emp.emp_code,department:emp.department,baseSalary:plan.baseSalary,
    salaryUnit,salaryBasis,dayRateDenominator:dayDenominator,invalidSalaryUnit:plan.invalidUnit,monthlyCtc:plan.monthlyCtc,salaryStructureMode:plan.mode,salaryStructureWarning,salaryStructureMessage:plan.warningMessage||null,
    salaryComponents:plan.components,regularRate:roundCents(plan.regularRate),regularEarnings:roundCents(regularEarnings),payableBaseEarnings:roundCents(payableBaseEarnings),
    payableDays:roundCents(payableDayUnits),payableHours:roundCents(payableRegularMinutes/60),ctcDifference,employerCost,
    scheduledDays:scheduledDays.length,daysPresent:present,daysHalf:half,daysAbsent:absent,daysLeave:leave,daysIncomplete:incomplete,unapprovedOnLeave,
    paidLeaveUnits:roundCents(paidLeaveUnits),unpaidLeaveUnits:roundCents(unpaidLeaveUnits),paidHolidayUnits:roundCents(paidHolidayUnits),
    deductionUnits:roundCents(salaryUnit==='month'?totalDeductionUnits:deductionUnits),attendanceDeductions,
    statutoryDeductions:compliance.employeeTotal,statutory:{employee:compliance.employee,employer:compliance.employer,employerTotal:compliance.employerTotal,base:compliance.base},
    advanceDeduction:roundCents(advanceDeduction),scheduledAdvanceDeduction:roundCents(scheduledAdvanceDeduction),advanceRecoveryReduced,overtimePay,overtimeMinutes,overtimeHours:roundCents(overtimeMinutes/60),overtimeByType,
    grossSalary,totalDeductions,finalSalary,pendingOvertimeMinutes,
    flagged:absent>2||incomplete>0||unapprovedOnLeave>0||pendingOvertimeMinutes>0||overtimeMinutes>10*60||salaryStructureWarning||advanceRecoveryReduced
  };
}
async function computeAllRows(tenantId,month,db=query){
  const {start,end}=monthRange(month);const today=getISTDateStr();const effectiveEnd=end>today?today:end;const effectiveDates=dateRange(start,effectiveEnd);const denominatorDates=dateRange(start,end);
  const [employeesRes,attendanceRes,leaveRes,allocationRes,holidayRes,rulesRes,advanceRes,otApprovalRes,approvalRes]=await Promise.all([
    db(`SELECT e.*,s.schedule,p.monthly_ctc,p.basic_salary,p.hra,p.special_allowance,p.variable_pay,p.overtime_rate,p.pf_applicable,p.esic_applicable,p.pt_applicable,p.tds_applicable FROM employees e LEFT JOIN shifts s ON e.shift_id=s.id LEFT JOIN employee_profiles p ON p.employee_id=e.id WHERE e.tenant_id=$1 AND e.status='Active'`,[tenantId]),
    db('SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]),
    db(`SELECT l.id,l.employee_id,l.start_date,l.end_date,l.days_count,l.status,l.leave_type,l.is_paid,l.leave_policy_id,p.paid AS policy_paid FROM leave_requests l LEFT JOIN leave_policies p ON p.id=l.leave_policy_id AND p.tenant_id=l.tenant_id WHERE l.tenant_id=$1 AND l.status='Approved' AND l.start_date < $3 AND l.end_date >= $2`,[tenantId,start,end]),
    db('SELECT leave_request_id,employee_id,work_date,units,is_paid FROM leave_day_allocations WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]),
    db('SELECT holiday_date,name,paid,overtime_enabled,branch_id FROM company_holidays WHERE tenant_id=$1 AND holiday_date >= $2 AND holiday_date < $3',[tenantId,start,end]),
    getRulesForDate(tenantId,['salary','overtime','attendance','break','compliance'],start,db),
    db('SELECT * FROM salary_advances WHERE tenant_id=$1 AND status=\'Active\' AND remaining_balance>0 ORDER BY created_at ASC',[tenantId]),
    db('SELECT employee_id,work_date,status,overtime_minutes FROM overtime_approvals WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]),
    db('SELECT employee_id,status,approved_net,approved_hash FROM payroll_approvals WHERE tenant_id=$1 AND period_month=$2',[tenantId,month])
  ]);
  const ruleMap=rulesRes && typeof rulesRes==='object' ? rulesRes : {};
  const merge=(key,defaults)=>({...defaults,...(ruleMap[key]?.settings||{})});
  const rules={
    salary:merge('salary',{salaryBasis:'scheduled_days',fixedDays:26,hoursPerDay:0,halfDayDeductionUnits:0.5,unpaidLeaveDeduction:true,absenceDeduction:true,halfDayDeduction:true,missingPunchDeduction:true,finalRounding:'1'}),
    overtime:merge('overtime',{enabled:true,rateMultiplier:1.5,weeklyOffMultiplier:1.5,holidayMultiplier:2,minimumMinutes:15,roundingMinutes:15,maximumMinutesPerDay:240,normalDay:true,weeklyOff:true,holiday:true,requiresApproval:false,autoApprove:true}),
    attendance:merge('attendance',{lateGraceMinutes:10,earlyLeaveGraceMinutes:10,halfDayAfterMinutes:240,absentAfterMinutes:0,missingPunchDeduction:true}),
    break:merge('break',{breakMinutes:60,multipleBreaks:true,excessBreakAction:'deduct',openBreakAction:'exception'}),
    compliance:merge('compliance',{pfEnabled:false,pfEmployeeRate:0,pfEmployerRate:0,pfBasePercent:100,esiEnabled:false,esiEmployeeRate:0,esiEmployerRate:0,esiBasePercent:100,ptEnabled:false,ptFixedAmount:0,tdsEnabled:false,tdsMode:'percent',tdsRate:0,tdsFixedAmount:0})
  };
  rules.overtime.enabled=ruleMap.overtime?ruleMap.overtime.enabled!==false:true;
  rules.salary.missingPunchDeduction=Boolean(rules.attendance.missingPunchDeduction);
  rules.month=month;
  const allocationsByRequest=new Map();
  for(const allocation of allocationRes.rows){
    const key=String(allocation.leave_request_id);
    if(!allocationsByRequest.has(key))allocationsByRequest.set(key,[]);
    allocationsByRequest.get(key).push({work_date:dateOnly(allocation.work_date),units:Number(allocation.units||1),is_paid:Boolean(allocation.is_paid)});
  }
  const approvals=new Map(approvalRes.rows.map(r=>[String(r.employee_id),r.status]));const otByEmployee=new Map();
  for(const x of otApprovalRes.rows){if(!otByEmployee.has(String(x.employee_id)))otByEmployee.set(String(x.employee_id),new Map());otByEmployee.get(String(x.employee_id)).set(dateOnly(x.work_date),x)}
  const rows=employeesRes.rows.map(emp=>{
    const holidays=holidayRes.rows.filter(h=>!h.branch_id||String(h.branch_id)===String(emp.branch_id));
    const otApprovals=otByEmployee.get(String(emp.id))||new Map();
    const employeeLeaves=leaveRes.rows.filter(l=>l.employee_id===emp.id).map(l=>({...l,allocations:allocationsByRequest.get(String(l.id))||[]}));
    const row=computeRow(emp,attendanceRes.rows.filter(a=>a.employee_id===emp.id),employeeLeaves,effectiveDates,denominatorDates,holidays,rules,advanceRes.rows.filter(a=>a.employee_id===emp.id),otApprovals);
    const approval=approvalRes.rows.find(r=>String(r.employee_id)===String(emp.id));
    return{...row,approvalStatus:approval?.status||'Pending',approvedNet:approval?.approved_net==null?null:Number(approval.approved_net),approvedHash:approval?.approved_hash||null};
  });
  return{rows,rules,ruleSnapshot:JSON.parse(JSON.stringify(rules))};
}

 
async function collectPayrollChecks(tenantId,month,db=query,computedData=null){
  const {start,end}=monthRange(month);
  const data=computedData||await computeAllRows(tenantId,month,db);
  const [incompleteRes,correctionRes,pendingLeaveRes,otRes]=await Promise.all([
    db(`SELECT employee_id,work_date,status,first_in,last_out FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3 AND (status='Incomplete / Missing Punch' OR (status IN ('Present','Late','Early Leave','Late + Early Leave','Half Day') AND last_out IS NULL)) ORDER BY work_date,employee_id`,[tenantId,start,end]),
    db('SELECT employee_id,work_date,correction_reason,proposed_out FROM daily_attendance WHERE tenant_id=$1 AND correction_requested=TRUE AND work_date >= $2 AND work_date < $3 ORDER BY work_date,employee_id',[tenantId,start,end]),
    db(`SELECT id,employee_id,leave_type,start_date,end_date,days_count FROM leave_requests WHERE tenant_id=$1 AND status='Pending' AND start_date < $3::date AND end_date >= $2::date ORDER BY start_date,employee_id`,[tenantId,start,end]),
    data.rules.overtime.requiresApproval&&!data.rules.overtime.autoApprove
      ?db(`SELECT employee_id,work_date,overtime_minutes,status FROM overtime_approvals WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3 AND status<>'Approved' AND overtime_minutes>0 ORDER BY work_date,employee_id`,[tenantId,start,end])
      :Promise.resolve({rows:[]})
  ]);
  const hardBlocks=[],warnings=[];
  for(const row of data.rows){
    if(row.invalidSalaryUnit)hardBlocks.push({type:'invalid_salary_unit',employeeId:row.employeeId,employeeName:row.employeeName,message:'Salary unit is invalid. Set it to month, day or hour.'});
    if(!(Number(row.regularRate)>0))hardBlocks.push({type:'missing_salary',employeeId:row.employeeId,employeeName:row.employeeName,message:'Salary is missing or zero. Configure a positive salary before finalization.'});
    if(row.salaryStructureWarning)warnings.push({type:'salary_structure',employeeId:row.employeeId,employeeName:row.employeeName,message:row.salaryStructureMessage||'Review salary structure.'});
    if(row.unapprovedOnLeave>0)warnings.push({type:'unapproved_on_leave',employeeId:row.employeeId,employeeName:row.employeeName,count:row.unapprovedOnLeave,message:'Attendance is marked On Leave without an approved leave request. Payroll applies the normal absence policy.'});
    if(row.flagged&&!row.salaryStructureWarning&&row.unapprovedOnLeave===0)warnings.push({type:'flagged_payroll_row',employeeId:row.employeeId,employeeName:row.employeeName,message:'This payroll row has attendance or overtime exceptions that should be reviewed.'});
  }
  incompleteRes.rows.forEach(r=>warnings.push({type:'incomplete_punch',employeeId:r.employee_id,date:dateOnly(r.work_date),status:r.status,message:'Incomplete punch requires review.'}));
  correctionRes.rows.forEach(r=>warnings.push({type:'pending_attendance_correction',employeeId:r.employee_id,date:dateOnly(r.work_date),message:'Attendance correction is awaiting review.'}));
  pendingLeaveRes.rows.forEach(r=>warnings.push({type:'pending_leave',leaveRequestId:r.id,employeeId:r.employee_id,startDate:dateOnly(r.start_date),endDate:dateOnly(r.end_date),message:'A leave request overlapping this pay period is awaiting review.'}));
  otRes.rows.forEach(r=>warnings.push({type:'pending_overtime_approval',employeeId:r.employee_id,date:dateOnly(r.work_date),minutes:Number(r.overtime_minutes||0),message:'Overtime requires approval before it can be included.'}));
  return {month,hardBlocks,warnings,canFinalize:hardBlocks.length===0,requiresAcknowledgement:warnings.length>0};
}

router.get('/checks',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.query.month||getISTMonthStr();
  try{monthRange(month);const checks=await collectPayrollChecks(req.tenantId,month);res.json(checks)}
  catch(err){res.status(400).json({error:err.message||'Failed to run payroll checks.'})}
});

router.get('/',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.query.month||getISTMonthStr();
  try{
    monthRange(month);
    const locked=await query('SELECT id,status,total_payout,summary,finalized_at FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2',[req.tenantId,month]);
    const run=locked.rows.find(r=>r.status==='Finalized');
    if(run){
      let summary=run.summary||{};
      if(typeof summary==='string'){try{summary=JSON.parse(summary)}catch{summary={}}}
      const rows=Array.isArray(summary.rows)?summary.rows:[];
      const pendingEmployees=Array.isArray(summary.pendingEmployees)?summary.pendingEmployees:[];
      const totalPayroll=fromPaise(rows.reduce((sum,row)=>sum+toPaise(row.finalSalary??row.final_salary),0));
      return res.json({month,locked:true,status:'Finalized',totalPayroll,readyCount:rows.length,pendingCount:pendingEmployees.length,flaggedCount:rows.filter(r=>r.flagged).length,rows,ruleSnapshot:summary.ruleSnapshot||{},checksAcknowledgement:summary.checksAcknowledgement||null,pendingEmployees});
    }
    const data=await computeAllRows(req.tenantId,month);
    const ready=data.rows.filter(r=>r.approvalStatus==='Ready');
    res.json({month,locked:false,status:locked.rows[0]?.status||'Draft',totalPayroll:fromPaise(ready.reduce((sum,row)=>sum+toPaise(row.finalSalary),0)),readyCount:ready.length,pendingCount:data.rows.length-ready.length,flaggedCount:data.rows.filter(r=>r.flagged).length,rows:data.rows,ruleSnapshot:data.ruleSnapshot});
  }catch(err){console.error('[Payroll Preview Error]',err);res.status(400).json({error:err.message||'Failed to compute payroll.'})}
});

router.put('/approve',requireRoles('owner','admin'),async(req,res)=>{
  const{month,employeeIds,status}=req.body||{};
  let range;
  try{range=monthRange(month)}catch{return res.status(400).json({error:'Provide a valid payroll month in YYYY-MM format.'})}
  if(range.start>getISTDateStr())return res.status(400).json({error:'Payroll approvals cannot be set for a future month.'});
  if(!Array.isArray(employeeIds)||!employeeIds.length)return res.status(400).json({error:'month and a non-empty employeeIds array are required'});
  if(!['Ready','Pending'].includes(status))return res.status(400).json({error:'status must be "Ready" or "Pending"'});
  if(employeeIds.some(id=>!isUuid(id))||new Set(employeeIds).size!==employeeIds.length)return res.status(400).json({error:'employeeIds must be valid and unique UUIDs.'});
  let client;
  try{
    client=await getClient();await client.query('BEGIN');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const lock=await client.query('SELECT status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',[req.tenantId,month]);
    if(lock.rows[0]?.status==='Finalized'){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll is finalized and locked.'})}
    const placeholders=employeeIds.map((_,i)=>'
    let data=null;
    if(status==='Ready')data=await computeAllRows(req.tenantId,month,client.query.bind(client));
    const rowMap=new Map((data?.rows||[]).map(row=>[String(row.employeeId),row]));
    for(const id of employeeIds){
      const row=rowMap.get(String(id));
      if(status==='Ready'&&!row){await client.query('ROLLBACK');return res.status(400).json({error:'Payroll row could not be calculated for one or more selected employees.'})}
      const approvedNet=status==='Ready'?row.finalSalary:null;
      const approvedHash=status==='Ready'?payrollRowHash(row):null;
      await client.query(
        `INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,approved_net,approved_hash,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,NOW())
         ON CONFLICT(tenant_id,employee_id,period_month) DO UPDATE SET status=$4,approved_net=$5,approved_hash=$6,updated_at=NOW()`,
        [req.tenantId,id,month,status,approvedNet,approvedHash]
      );
    }
    await client.query('COMMIT');
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.updated',entityType:'payroll',metadata:{month,employeeIds,status,approvedHashes:status==='Ready'},ipAddress:req.ip});
    res.json({updated:employeeIds.length,status});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Approve Error]',err);res.status(500).json({error:'Failed to update payroll approval status.'})}finally{if(client)client.release()}
});

router.post('/run',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.body?.month||getISTMonthStr();
  let range;
  try{range=monthRange(month)}catch{return res.status(400).json({error:'Invalid payroll month.'})}
  if(range.end>getISTDateStr())return res.status(400).json({error:'Payroll can only be finalized after the selected month has ended.'});
  let client;
  try{
    client=await getClient();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const existing=await client.query('SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',[req.tenantId,month]);
    if(existing.rows.some(r=>r.status==='Finalized')){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll for this month is already finalized and locked.'})}
    const txQuery=client.query.bind(client);
    const data=await computeAllRows(req.tenantId,month,txQuery);
    const checks=await collectPayrollChecks(req.tenantId,month,txQuery,data);
    if(checks.hardBlocks.length){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll has hard-blocking validation errors. Correct them before finalization.',hardBlocks:checks.hardBlocks,warnings:checks.warnings})}
    if(checks.requiresAcknowledgement&&req.body?.acknowledgeWarnings!==true){await client.query('ROLLBACK');return res.status(409).json({error:'Review the payroll warnings and confirm acknowledgeWarnings=true before finalization.',warnings:checks.warnings,hardBlocks:[]})}

    const originallyReady=data.rows.filter(row=>row.approvalStatus==='Ready');
    const changedSinceApproval=originallyReady.filter(row=>{
      const hash=payrollRowHash(row);
      return !row.approvedHash||row.approvedNet===null||row.approvedHash!==hash||toPaise(row.approvedNet)!==toPaise(row.finalSalary);
    });
    for(const row of changedSinceApproval){
      await txQuery("UPDATE payroll_approvals SET status='Pending',approved_net=NULL,approved_hash=NULL,updated_at=NOW() WHERE tenant_id=$1 AND employee_id=$2 AND period_month=$3",[req.tenantId,row.employeeId,month]);
    }
    const changedIds=new Set(changedSinceApproval.map(row=>String(row.employeeId)));
    const ready=data.rows.filter(row=>row.approvalStatus==='Ready'&&!changedIds.has(String(row.employeeId)));
    const pendingEmployees=data.rows.filter(row=>row.approvalStatus!=='Ready'||changedIds.has(String(row.employeeId))).map(row=>({employeeId:row.employeeId,employeeName:row.employeeName}));
    if(!ready.length){
      if(changedSinceApproval.length){
        await client.query('COMMIT');
        await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.stale',entityType:'payroll',metadata:{month,changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary})),reason:'Payroll changed after approval; rows returned to Pending.'},ipAddress:req.ip});
        const changedDetails=changedSinceApproval.map(row=>row.employeeName+' (approved ₹'+Number(row.approvedNet||0).toFixed(2)+', current ₹'+Number(row.finalSalary||0).toFixed(2)+')').join('; ');
        return res.status(409).json({error:'Payroll changed after approval for '+changedDetails+'. The affected rows were returned to Pending; review and approve them again.',changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary})),paidCount:0});
      }
      await client.query('ROLLBACK');
      return res.status(400).json({error:'No payroll rows are marked Ready. Review and approve at least one employee first.'});
    }

    const total=fromPaise(ready.reduce((sum,row)=>sum+toPaise(row.finalSalary),0));
    const checksAcknowledgement={acknowledged:req.body?.acknowledgeWarnings===true,warnings:checks.warnings};
    const summary={rows:ready,ruleSnapshot:data.ruleSnapshot,pendingEmployees,checksAcknowledgement,changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary}))};
    const result=await txQuery(`INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at) VALUES($1,$2,$3,'Finalized',$4,NOW())
      ON CONFLICT(tenant_id,period_month) DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW() RETURNING *`,[req.tenantId,month,total,JSON.stringify(summary)]);
    // Only recover advance money actually included in the employee's net deduction.
    for(const row of ready){
      let recoveryRemaining=Math.max(0,toPaise(row.advanceDeduction||0));
      if(!recoveryRemaining)continue;
      const advances=await txQuery(
        `SELECT id,remaining_balance,monthly_deduction FROM salary_advances
         WHERE tenant_id=$1 AND employee_id=$2 AND status='Active' AND remaining_balance>0 AND start_month <= $3
         ORDER BY created_at ASC,id ASC FOR UPDATE`,
        [req.tenantId,row.employeeId,month]
      );
      for(const advance of advances.rows){
        if(recoveryRemaining<=0)break;
        const scheduled=Math.min(toPaise(advance.monthly_deduction||0),Math.max(0,toPaise(advance.remaining_balance||0)));
        const applied=Math.min(scheduled,recoveryRemaining);
        if(applied<=0)continue;
        await txQuery(
          `UPDATE salary_advances SET remaining_balance=GREATEST(0,remaining_balance-$1::numeric),updated_at=NOW(),status=CASE WHEN remaining_balance-$1::numeric<=0 THEN 'Closed' ELSE status END WHERE id=$2 AND tenant_id=$3`,
          [fromPaise(applied),advance.id,req.tenantId]
        );
        recoveryRemaining-=applied;
      }
    }
    await client.query('COMMIT');
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.finalized',entityType:'payroll_run',entityId:result.rows[0].id,metadata:{month,paidCount:ready.length,pendingCount:pendingEmployees.length,totalPayout:total,ruleSnapshot:data.ruleSnapshot,acknowledgeWarnings:checksAcknowledgement.acknowledged,acknowledgedWarnings:checks.warnings,changedSinceApproval:summary.changedSinceApproval},ipAddress:req.ip});
    res.json({payrollRun:result.rows[0],paidCount:ready.length,pendingCount:pendingEmployees.length,pendingEmployees:pendingEmployees.map(row=>row.employeeName),changedSinceApproval:summary.changedSinceApproval,checksAcknowledgement});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Run Error]',err);res.status(400).json({error:err.message||'Failed to run payroll.'})}finally{if(client)client.release()}
});

router.get('/runs',requireRoles('owner','admin'),async(req,res)=>{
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

router.get('/advances',requireRoles('owner','admin'),async(req,res)=>{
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
    const e=await query('SELECT id,status FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,req.tenantId]);if(!e.rows.length)return res.status(404).json({error:'Employee not found.'});if(e.rows[0].status!=='Active')return res.status(400).json({error:'Salary advances can only be created for Active employees.'});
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
module.exports.payDayDenominator=payDayDenominator;
module.exports.payrollRowHash=payrollRowHash;
module.exports.collectPayrollChecks=collectPayrollChecks;
+(i+2)).join(',');
    const valid=await client.query("SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' AND id IN ("+placeholders+") FOR UPDATE",[req.tenantId,...employeeIds]);
    if(valid.rows.length!==employeeIds.length){await client.query('ROLLBACK');return res.status(400).json({error:'One or more employees are invalid for this organization.'})}
    let data=null;
    if(status==='Ready')data=await computeAllRows(req.tenantId,month,client.query.bind(client));
    const rowMap=new Map((data?.rows||[]).map(row=>[String(row.employeeId),row]));
    for(const id of employeeIds){
      const row=rowMap.get(String(id));
      if(status==='Ready'&&!row){await client.query('ROLLBACK');return res.status(400).json({error:'Payroll row could not be calculated for one or more selected employees.'})}
      const approvedNet=status==='Ready'?row.finalSalary:null;
      const approvedHash=status==='Ready'?payrollRowHash(row):null;
      await client.query(
        `INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,approved_net,approved_hash,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,NOW())
         ON CONFLICT(tenant_id,employee_id,period_month) DO UPDATE SET status=$4,approved_net=$5,approved_hash=$6,updated_at=NOW()`,
        [req.tenantId,id,month,status,approvedNet,approvedHash]
      );
    }
    await client.query('COMMIT');
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.updated',entityType:'payroll',metadata:{month,employeeIds,status,approvedHashes:status==='Ready'},ipAddress:req.ip});
    res.json({updated:employeeIds.length,status});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Approve Error]',err);res.status(500).json({error:'Failed to update payroll approval status.'})}finally{if(client)client.release()}
});

router.post('/run',requireRoles('owner','admin'),async(req,res)=>{
  const month=req.body?.month||getISTMonthStr();
  let range;
  try{range=monthRange(month)}catch{return res.status(400).json({error:'Invalid payroll month.'})}
  if(range.end>getISTDateStr())return res.status(400).json({error:'Payroll can only be finalized after the selected month has ended.'});
  let client;
  try{
    client=await getClient();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.tenantId]);
    const existing=await client.query('SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',[req.tenantId,month]);
    if(existing.rows.some(r=>r.status==='Finalized')){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll for this month is already finalized and locked.'})}
    const txQuery=client.query.bind(client);
    const data=await computeAllRows(req.tenantId,month,txQuery);
    const checks=await collectPayrollChecks(req.tenantId,month,txQuery,data);
    if(checks.hardBlocks.length){await client.query('ROLLBACK');return res.status(409).json({error:'Payroll has hard-blocking validation errors. Correct them before finalization.',hardBlocks:checks.hardBlocks,warnings:checks.warnings})}
    if(checks.requiresAcknowledgement&&req.body?.acknowledgeWarnings!==true){await client.query('ROLLBACK');return res.status(409).json({error:'Review the payroll warnings and confirm acknowledgeWarnings=true before finalization.',warnings:checks.warnings,hardBlocks:[]})}

    const originallyReady=data.rows.filter(row=>row.approvalStatus==='Ready');
    const changedSinceApproval=originallyReady.filter(row=>{
      const hash=payrollRowHash(row);
      return !row.approvedHash||row.approvedNet===null||row.approvedHash!==hash||toPaise(row.approvedNet)!==toPaise(row.finalSalary);
    });
    for(const row of changedSinceApproval){
      await txQuery("UPDATE payroll_approvals SET status='Pending',approved_net=NULL,approved_hash=NULL,updated_at=NOW() WHERE tenant_id=$1 AND employee_id=$2 AND period_month=$3",[req.tenantId,row.employeeId,month]);
    }
    const changedIds=new Set(changedSinceApproval.map(row=>String(row.employeeId)));
    const ready=data.rows.filter(row=>row.approvalStatus==='Ready'&&!changedIds.has(String(row.employeeId)));
    const pendingEmployees=data.rows.filter(row=>row.approvalStatus!=='Ready'||changedIds.has(String(row.employeeId))).map(row=>({employeeId:row.employeeId,employeeName:row.employeeName}));
    if(!ready.length){
      if(changedSinceApproval.length){
        await client.query('COMMIT');
        await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.approval.stale',entityType:'payroll',metadata:{month,changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary})),reason:'Payroll changed after approval; rows returned to Pending.'},ipAddress:req.ip});
        const changedDetails=changedSinceApproval.map(row=>row.employeeName+' (approved ₹'+Number(row.approvedNet||0).toFixed(2)+', current ₹'+Number(row.finalSalary||0).toFixed(2)+')').join('; ');
        return res.status(409).json({error:'Payroll changed after approval for '+changedDetails+'. The affected rows were returned to Pending; review and approve them again.',changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary})),paidCount:0});
      }
      await client.query('ROLLBACK');
      return res.status(400).json({error:'No payroll rows are marked Ready. Review and approve at least one employee first.'});
    }

    const total=fromPaise(ready.reduce((sum,row)=>sum+toPaise(row.finalSalary),0));
    const checksAcknowledgement={acknowledged:req.body?.acknowledgeWarnings===true,warnings:checks.warnings};
    const summary={rows:ready,ruleSnapshot:data.ruleSnapshot,pendingEmployees,checksAcknowledgement,changedSinceApproval:changedSinceApproval.map(row=>({employeeId:row.employeeId,employeeName:row.employeeName,approvedNet:row.approvedNet,currentNet:row.finalSalary}))};
    const result=await txQuery(`INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at) VALUES($1,$2,$3,'Finalized',$4,NOW())
      ON CONFLICT(tenant_id,period_month) DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW() RETURNING *`,[req.tenantId,month,total,JSON.stringify(summary)]);
    // Only recover advance money actually included in the employee's net deduction.
    for(const row of ready){
      let recoveryRemaining=Math.max(0,toPaise(row.advanceDeduction||0));
      if(!recoveryRemaining)continue;
      const advances=await txQuery(
        `SELECT id,remaining_balance,monthly_deduction FROM salary_advances
         WHERE tenant_id=$1 AND employee_id=$2 AND status='Active' AND remaining_balance>0 AND start_month <= $3
         ORDER BY created_at ASC,id ASC FOR UPDATE`,
        [req.tenantId,row.employeeId,month]
      );
      for(const advance of advances.rows){
        if(recoveryRemaining<=0)break;
        const scheduled=Math.min(toPaise(advance.monthly_deduction||0),Math.max(0,toPaise(advance.remaining_balance||0)));
        const applied=Math.min(scheduled,recoveryRemaining);
        if(applied<=0)continue;
        await txQuery(
          `UPDATE salary_advances SET remaining_balance=GREATEST(0,remaining_balance-$1::numeric),updated_at=NOW(),status=CASE WHEN remaining_balance-$1::numeric<=0 THEN 'Closed' ELSE status END WHERE id=$2 AND tenant_id=$3`,
          [fromPaise(applied),advance.id,req.tenantId]
        );
        recoveryRemaining-=applied;
      }
    }
    await client.query('COMMIT');
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'payroll.finalized',entityType:'payroll_run',entityId:result.rows[0].id,metadata:{month,paidCount:ready.length,pendingCount:pendingEmployees.length,totalPayout:total,ruleSnapshot:data.ruleSnapshot,acknowledgeWarnings:checksAcknowledgement.acknowledged,acknowledgedWarnings:checks.warnings,changedSinceApproval:summary.changedSinceApproval},ipAddress:req.ip});
    res.json({payrollRun:result.rows[0],paidCount:ready.length,pendingCount:pendingEmployees.length,pendingEmployees:pendingEmployees.map(row=>row.employeeName),changedSinceApproval:summary.changedSinceApproval,checksAcknowledgement});
  }catch(err){if(client){try{await client.query('ROLLBACK')}catch{}}console.error('[Payroll Run Error]',err);res.status(400).json({error:err.message||'Failed to run payroll.'})}finally{if(client)client.release()}
});

router.get('/runs',requireRoles('owner','admin'),async(req,res)=>{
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

router.get('/advances',requireRoles('owner','admin'),async(req,res)=>{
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
    const e=await query('SELECT id,status FROM employees WHERE id=$1 AND tenant_id=$2',[employeeId,req.tenantId]);if(!e.rows.length)return res.status(404).json({error:'Employee not found.'});if(e.rows[0].status!=='Active')return res.status(400).json({error:'Salary advances can only be created for Active employees.'});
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
module.exports.payDayDenominator=payDayDenominator;
module.exports.payrollRowHash=payrollRowHash;
module.exports.collectPayrollChecks=collectPayrollChecks;
