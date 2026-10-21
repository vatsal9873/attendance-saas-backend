const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-jwt-secret';
const payroll = require('../server/routes/payroll_routes');
const { computeRow } = payroll;

const schedule = {
  mon:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  tue:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  wed:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  thu:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  fri:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  sat:{working:true,start:'09:00',end:'18:00',offWeeks:[]},
  sun:{working:false,offWeeks:[]},
};
const allDays = date => new Date(date + 'T12:00:00Z');
function monthDates(month){
  const [y,m]=month.split('-').map(Number);
  const out=[];
  const d=new Date(Date.UTC(y,m-1,1,12));
  while(d.getUTCMonth()===m-1){out.push(d.toISOString().slice(0,10));d.setUTCDate(d.getUTCDate()+1);}
  return out;
}
const denominatorDates = monthDates('2026-09');
const evaluationDates = denominatorDates.slice(0,20);
function isScheduledDate(d){ return new Date(d+'T12:00:00Z').getUTCDay()!==0; }
function presentAttendance(dates){ return dates.filter(isScheduledDate).map(d=>({work_date:d,status:'Present',last_out:new Date(d+'T18:00:00Z')})); }

const baseRules = {
  month:'2026-09',
  salary:{salaryBasis:'scheduled_days',fixedDays:26,hoursPerDay:0,halfDayDeductionUnits:0.5,unpaidLeaveDeduction:true,absenceDeduction:true,halfDayDeduction:true,missingPunchDeduction:true,finalRounding:'1'},
  overtime:{enabled:true,rateMultiplier:1.5,weeklyOffMultiplier:1.5,holidayMultiplier:2,minimumMinutes:15,roundingMinutes:15,maximumMinutesPerDay:240,normalDay:true,weeklyOff:true,holiday:true,requiresApproval:false,autoApprove:true},
  break:{breakMinutes:60},
  compliance:{pfEnabled:false,pfEmployeeRate:0,pfEmployerRate:0,pfBasePercent:100,esiEnabled:false,esiEmployeeRate:0,esiEmployerRate:0,esiBasePercent:100,ptEnabled:false,ptFixedAmount:0,tdsEnabled:false,tdsMode:'percent',tdsRate:0,tdsFixedAmount:0}
};
function emp(extra={}){return Object.assign({id:'e1',name:'Test',emp_code:'E001',department:'IT',base_salary:30000,date_joined:'2026-01-01',schedule},extra);}
function row(extraEmp={},attendance=[],leaves=[],evalDates=evaluationDates,denomDates=denominatorDates,holidays=[],rules=baseRules,advances=[],otApprovals=new Map()){
  return computeRow(emp(extraEmp),attendance,leaves,evalDates,denomDates,holidays,rules,advances,otApprovals);
}

// 1) Base Salary is the full monthly amount; partial structure fields are not added to it.
{
  const r=row({base_salary:30000,hra:5000,special_allowance:2000,variable_pay:1000},[],[],[],denominatorDates);
  assert.equal(r.grossSalary,30000);
  assert.equal(r.finalSalary,30000);
  assert.equal(r.salaryStructureMode,'base_salary_fallback');
}

// 1b) A complete Basic/HRA/Special structure drives earnings without adding Base Salary twice.
{
  const r=row({base_salary:30000,salary_unit:'month',monthly_ctc:29000,basic_salary:20000,hra:5000,special_allowance:3000,variable_pay:1000},[],[],[],denominatorDates);
  assert.equal(r.regularRate,29000);
  assert.equal(r.grossSalary,29000);
  assert.equal(r.salaryStructureMode,'salary_components');
  assert.equal(r.ctcDifference,0);
  assert.equal(r.salaryStructureWarning,false);
}

// 2) Full-month denominator stays stable for a partial/current-month preview.
{
  const eval10=evaluationDates.slice(0,10); const r=row({base_salary:30000},presentAttendance(eval10),[],eval10,denominatorDates);
  assert.equal(r.scheduledDays,26);
  assert.equal(r.grossSalary,30000);
  assert.equal(r.attendanceDeductions,0);
}

// 3) One absence deducts exactly one daily unit under scheduled-day basis.
{
  const oneAbsentDate='2026-09-30';
  const att2=presentAttendance(denominatorDates.filter(d=>d!==oneAbsentDate));
  const r2=row({base_salary:26000},att2,[],denominatorDates,denominatorDates);
  assert.ok(r2.daysAbsent>=1);
  assert.equal(r2.attendanceDeductions,1000);
}

// 4) Half-day = 0.5 daily deduction.
{
  const d='2026-09-01';
  const att=presentAttendance(denominatorDates.filter(x=>x!==d));
  att.push({work_date:d,status:'Half Day',last_out:new Date(d+'T12:00:00Z')});
  const r=row({base_salary:26000},att,[],denominatorDates,denominatorDates);
  assert.equal(r.daysHalf,1);
  assert.equal(r.attendanceDeductions,500);
}

// 5) Normal overtime uses base hourly salary, 1.5x, 15-minute floor rounding.
{
  const d='2026-09-01';
  const att=denominatorDates.filter(x=>x!==d).map(x=>({work_date:x,status:'Present',last_out:new Date(x+'T12:00:00Z')}));
  att.push({work_date:d,status:'Present',last_out:new Date(d+'T18:20:00Z'),overtime_minutes:20});
  const r=row({base_salary:26000},att,[],denominatorDates,denominatorDates);
  // 20 min rounds down to 15; 26000/26/8 * 1.5 * .25h = 187.5 => 188.
  assert.equal(r.overtimeMinutes,15);
  assert.equal(r.overtimePay,46.88);
}

// 6) Holiday overtime obeys the holiday's own overtime_enabled switch.
{
  const d='2026-09-02';
  const att=[{work_date:d,status:'Present',last_out:new Date(d+'T18:30:00Z'),overtime_minutes:30}];
  const holidayOff=[{holiday_date:d,paid:true,overtime_enabled:false}];
  const noOt=row({base_salary:26000},att,[],[d],[d],holidayOff);
  assert.equal(noOt.overtimeMinutes,0);
  const holidayOn=[{holiday_date:d,paid:true,overtime_enabled:true}];
  const yesOt=row({base_salary:26000},att,[],[d],[d],holidayOn);
  assert.equal(yesOt.overtimeMinutes,30);
}

// 7) Weekly-off overtime is paid separately from normal overtime.
{
  const d='2026-09-06'; // Sunday
  const att=[{work_date:d,status:'Present',last_out:new Date(d+'T11:00:00Z'),overtime_minutes:120,is_weekly_off:true}];
  const r=row({base_salary:26000},att,[],[d],[d]);
  assert.equal(r.overtimeByType.weeklyOffHours,2);
  assert.ok(r.overtimePay>0);
}

// 8) Salary advance is capped by remaining balance and respects start month.
{
  const advances=[{status:'Active',start_month:'2026-08',monthly_deduction:2500,remaining_balance:1500}];
  const r=row({},[],[],[],denominatorDates,[],baseRules,advances);
  assert.equal(r.advanceDeduction,1500);
}

// 9) Salary-basis denominators are correct for fixed-day and calendar-day policies.
{
  const fixed=JSON.parse(JSON.stringify(baseRules));
  fixed.salary.salaryBasis='fixed_days';
  fixed.salary.fixedDays=26;
  const r=row({base_salary:26000},[],[],[],denominatorDates,[],fixed,[]);
  assert.equal(r.finalSalary,26000);

  const calendar=JSON.parse(JSON.stringify(baseRules));
  calendar.salary.salaryBasis='calendar_days';
  const c=row({base_salary:30000},[],[],[],denominatorDates,[],calendar,[]);
  assert.equal(c.finalSalary,30000);
}

// 10) Joining date excludes pre-joining workdays from payable salary and from absence counts.
{
  const join='2026-09-15';
  const evalAfter=denominatorDates.filter(d=>d>=join);
  const r=row({base_salary:30000,date_joined:join},presentAttendance(evalAfter),[],evalAfter,denominatorDates);
  assert.equal(r.daysAbsent,0);
  assert.equal(r.deductionUnits,12); // scheduled_days counts only the 12 working-schedule dates before joining.
}

// 11) Employee statutory applicability gates deductions.
{
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.compliance={pfEnabled:true,pfEmployeeRate:12,pfEmployerRate:12,pfBasePercent:100,esiEnabled:false,esiEmployeeRate:0,esiEmployerRate:0,esiBasePercent:100,ptEnabled:false,ptFixedAmount:0,tdsEnabled:false,tdsMode:'percent',tdsRate:0,tdsFixedAmount:0};
  const r=row({base_salary:30000,basic_salary:20000,pf_applicable:true},[],[],[],denominatorDates,[],rules);
  assert.equal(r.statutoryDeductions,2400);
  assert.equal(r.finalSalary,27600);
}

// 10) Multiple salary advances are modeled independently and total only their own capped deductions.
{
  const advances=[
    {status:'Active',start_month:'2026-08',monthly_deduction:1000,remaining_balance:600},
    {status:'Active',start_month:'2026-08',monthly_deduction:1500,remaining_balance:2000}
  ];
  const r=row({},[],[],[],denominatorDates,[],baseRules,advances);
  assert.equal(r.advanceDeduction,2100);
}


 // Salary-unit and salary-structure regressions.
 {
   const oct=monthDates('2026-10'), absentDate='2026-10-05';
   const attendance=presentAttendance(oct.filter(d=>d!==absentDate));
   const r=row({base_salary:30000,salary_unit:'month'},attendance,[],oct,oct);
   assert.equal(r.scheduledDays,27); // Every Monday-Saturday in October is scheduled under this test shift.
   assert.equal(r.attendanceDeductions,1111.11);
   assert.equal(r.payableBaseEarnings,28888.89);
   assert.equal(r.salaryUnit,'month');
 }
 {
   const dates=monthDates('2026-10');
   const r=row({base_salary:1000,salary_unit:'day'},presentAttendance(dates),[],dates,dates);
   assert.equal(r.payableDays,27);
   assert.equal(r.grossSalary,27000);
   assert.equal(r.attendanceDeductions,0);
 }
 {
   const dates=monthDates('2026-10'), d='2026-10-05';
   const attendance=[{work_date:d,status:'Present',first_in:new Date(d+'T09:00:00Z'),last_out:new Date(d+'T13:00:00Z'),effective_minutes:240}];
   const r=row({base_salary:100,salary_unit:'hour',monthly_ctc:60000,basic_salary:30000,hra:10000,special_allowance:5000},attendance,[],[d],dates);
   assert.equal(r.salaryUnit,'hour');
   assert.equal(r.regularEarnings,400);
   assert.equal(r.grossSalary,400);
   assert.equal(r.salaryStructureWarning,true);
 }
 {
   const r=row({base_salary:30000,salary_unit:'month',monthly_ctc:50000,basic_salary:25000,hra:null,special_allowance:5000},[],[],[],denominatorDates);
   assert.equal(r.regularRate,30000);
   assert.equal(r.salaryStructureWarning,true);
   assert.equal(r.salaryStructureMode,'base_salary_fallback_ctc_incomplete');
   assert.equal(r.grossSalary,30000);
 }


{
  const dates=denominatorDates,d='2026-09-01';
  const attendance=presentAttendance(dates.filter(x=>x!==d));
  attendance.push({work_date:d,status:'Present',last_out:new Date(d+'T18:20:00Z'),overtime_minutes:20});
  const calendar=JSON.parse(JSON.stringify(baseRules));
  calendar.salary.salaryBasis='calendar_days';calendar.salary.finalRounding='0.01';
  const r=row({base_salary:26000},attendance,[],dates,dates,[],calendar);
  assert.equal(r.overtimeMinutes,15);
  assert.equal(r.overtimePay,40.63);
  const scheduled=JSON.parse(JSON.stringify(baseRules));
  scheduled.salary.salaryBasis='scheduled_days';scheduled.salary.finalRounding='0.01';
  const sr=row({base_salary:26000},attendance,[],dates,dates,[],scheduled);
  assert.equal(sr.overtimePay,46.88);
}
{
  // Statutory contributions are rounded independently to whole rupees using Math.round.
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.finalRounding='0.01';
  rules.compliance={...rules.compliance,pfEnabled:true,pfBasePercent:100,pfEmployeeRate:12,pfEmployerRate:12};
  const r=row({base_salary:20,salary_unit:'month',basic_salary:10.5,pf_applicable:true},[],[],[],denominatorDates,[],rules);
  assert.equal(r.statutory.employee.pf,1);
  assert.equal(r.statutory.employer.pf,1);
}
{
  // Calendar basis remains tied to real month length (including leap February).
  for(const month of ['2027-02','2028-02','2026-04','2026-01']){
    const dates=monthDates(month),absenceDate=dates.find(isScheduledDate);
    const rules=JSON.parse(JSON.stringify(baseRules));
    rules.salary.salaryBasis='calendar_days';rules.salary.finalRounding='0.01';
    const attendance=presentAttendance(dates.filter(d=>d!==absenceDate));
    const r=row({base_salary:26000},attendance,[],dates,dates,[],rules);
    assert.equal(r.dayRateDenominator,dates.length,month+' calendar denominator');
    assert.equal(r.attendanceDeductions,Math.round((26000/dates.length+Number.EPSILON)*100)/100,month+' single-absence deduction');
  }
}

// Payroll basis and pay-impact regressions from the audit prompt.
{
  const dates=denominatorDates;
  const absentDate='2026-09-01';
  for (const [basis,fixedDays,expected] of [
    ['calendar_days',26,866.67],
    ['scheduled_days',26,1000.00],
    ['fixed_days',26,1000.00],
    ['fixed_days',30,866.67],
  ]) {
    const rules=JSON.parse(JSON.stringify(baseRules));
    rules.salary.salaryBasis=basis;
    rules.salary.fixedDays=fixedDays;
    rules.salary.finalRounding='0.01';
    const attendance=presentAttendance(dates.filter(d=>d!==absentDate));
    const r=row({base_salary:26000},attendance,[],dates,dates,[],rules);
    assert.equal(r.dayRateDenominator,basis==='calendar_days'?30:fixedDays);
    assert.equal(r.attendanceDeductions,expected, basis+' / fixedDays='+fixedDays+' one-absence deduction');
  }
}
{
  const dates=denominatorDates,halfDate='2026-09-01';
  const attendance=presentAttendance(dates.filter(d=>d!==halfDate));
  attendance.push({work_date:halfDate,status:'Half Day',last_out:new Date(halfDate+'T13:00:00Z'),effective_minutes:180});
  const calendar=JSON.parse(JSON.stringify(baseRules));
  calendar.salary.salaryBasis='calendar_days';calendar.salary.finalRounding='0.01';
  const c=row({base_salary:26000},attendance,[],dates,dates,[],calendar);
  assert.equal(c.attendanceDeductions,433.33);
  const scheduled=JSON.parse(JSON.stringify(baseRules));
  scheduled.salary.salaryBasis='scheduled_days';scheduled.salary.finalRounding='0.01';
  const s=row({base_salary:26000},attendance,[],dates,dates,[],scheduled);
  assert.equal(s.attendanceDeductions,500);
}
{
  const dates=denominatorDates,join='2026-09-11';
  const evalDates=dates.filter(d=>d>=join);
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='calendar_days';rules.salary.finalRounding='0.01';
  const r=row({base_salary:26000,date_joined:join},presentAttendance(evalDates),[],evalDates,dates,[],rules);
  assert.equal(r.deductionUnits,10);
  assert.equal(r.attendanceDeductions,8666.67);
}
{
  const dates=denominatorDates;
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='scheduled_days';rules.salary.finalRounding='0.01';
  const r=row({base_salary:26000},[],[],dates,dates,[],rules);
  assert.equal(r.daysAbsent,26);
  assert.equal(r.attendanceDeductions,26000);
  assert.ok(r.attendanceDeductions<=r.regularRate);
}
{
  // Percentage TDS is based on payable earnings after attendance deductions, plus overtime.
  const dates=denominatorDates,absentDate='2026-09-01';
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='calendar_days';rules.salary.finalRounding='0.01';
  rules.compliance={...rules.compliance,tdsEnabled:true,tdsMode:'percent',tdsRate:10};
  const r=row({base_salary:26000,tds_applicable:true},presentAttendance(dates.filter(d=>d!==absentDate)),[],dates,dates,[],rules);
  assert.equal(r.attendanceDeductions,866.67);
  assert.equal(r.statutory.employee.tds,2513);
}
{
  // Scheduled advance repayment cannot exceed net salary available before advances.
  const dates=denominatorDates,scheduled=dates.filter(isScheduledDate),absent=new Set(scheduled.slice(0,14));
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='scheduled_days';rules.salary.finalRounding='0.01';
  const r=row({base_salary:2600},presentAttendance(scheduled.filter(d=>!absent.has(d))),[],dates,dates,[],rules,[
    {status:'Active',start_month:'2026-08',monthly_deduction:1500,remaining_balance:2000}
  ]);
  assert.equal(r.attendanceDeductions,1400);
  assert.equal(r.finalSalary,0);
  assert.equal(r.advanceDeduction,1200);
  assert.equal(r.scheduledAdvanceDeduction,1500);
  assert.equal(r.advanceRecoveryReduced,true);
}
{
  const dates=denominatorDates,d='2026-09-01';
  const rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='scheduled_days';rules.salary.finalRounding='0.01';
  const incomplete=[{work_date:d,status:'Incomplete / Missing Punch',first_in:new Date(d+'T09:00:00Z'),last_out:null,effective_minutes:360}];
  const r=row({base_salary:26000},incomplete,[],[d],dates,[],rules);
  assert.equal(r.daysIncomplete,1);
  assert.equal(r.attendanceDeductions,1000);
  const day=row({base_salary:1000,salary_unit:'day'},[{work_date:d,status:'Present',first_in:new Date(d+'T09:00:00Z'),last_out:null,effective_minutes:360}],[],[d],dates,[],rules);
  assert.equal(day.grossSalary,0);
  const hour=row({base_salary:100,salary_unit:'hour'},[{work_date:d,status:'Incomplete / Missing Punch',first_in:new Date(d+'T09:00:00Z'),last_out:null,effective_minutes:240}],[],[d],dates,[],rules);
  assert.equal(hour.grossSalary,0);
}
{
  const d='2026-09-01',dates=denominatorDates,rules=JSON.parse(JSON.stringify(baseRules));
  rules.salary.salaryBasis='calendar_days';rules.salary.finalRounding='0.01';
  const r=row({base_salary:26000},[{work_date:d,status:'On Leave',first_in:null,last_out:null}],[],[d],dates,[],rules);
  assert.equal(r.unapprovedOnLeave,1);
  assert.equal(r.daysAbsent,1);
  assert.equal(r.attendanceDeductions,866.67);
  assert.equal(r.flagged,true);
}
{
  const payrollSource=fs.readFileSync(path.join(__dirname,'../server/routes/payroll_routes.js'),'utf8');
  const leaveSource=fs.readFileSync(path.join(__dirname,'../server/routes/leave_routes.js'),'utf8');
  const attendanceSource=fs.readFileSync(path.join(__dirname,'../server/routes/attendance_routes.js'),'utf8');
  const rulesSource=fs.readFileSync(path.join(__dirname,'../server/routes/rules_routes.js'),'utf8');
  const schema=fs.readFileSync(path.join(__dirname,'../server/db/schema.sql'),'utf8');
  assert.equal(payrollSource.includes("BEGIN ISOLATION LEVEL REPEATABLE READ"),true);
  assert.equal(payrollSource.includes("await computeAllRows(req.tenantId,month,txQuery)"),true);
  assert.equal(payrollSource.includes("router.get('/',requireRoles('owner','admin')"),true);
  assert.equal(payrollSource.includes("router.get('/runs',requireRoles('owner','admin')"),true);
  assert.equal(payrollSource.includes("router.get('/advances',requireRoles('owner','admin')"),true);
  assert.equal(payrollSource.includes("approved_hash"),true);
  assert.equal(payrollSource.includes("acknowledgeWarnings"),true);
  assert.equal(payrollSource.includes("router.get('/checks',requireRoles('owner','admin')"),true);
  assert.equal(leaveSource.includes('leave_day_allocations'),true);
  assert.equal(attendanceSource.includes("assertPayrollMonthUnlocked(req.tenantId,workDate)"),true);
  assert.equal(rulesSource.includes("await assertPayrollMonthUnlocked(req.tenantId,date)"),true);
  assert.equal(schema.includes("ADD COLUMN IF NOT EXISTS approved_net"),true);
  assert.equal(schema.includes("CREATE TABLE IF NOT EXISTS leave_day_allocations"),true);
}

// Static regression checks for the bugs shown in the UI.
{
  const payrollSource=fs.readFileSync(path.join(__dirname,'../server/routes/payroll_routes.js'),'utf8');
  const payrollHtml=fs.readFileSync(path.join(__dirname,'../public/payroll.html'),'utf8');
  assert.equal(payrollSource.includes('rulesRes.rows.map'),false);
  assert.equal(payrollSource.includes('p.monthly_ctc,p.basic_salary,p.hra,p.special_allowance,p.variable_pay,p.overtime_rate'),true);
  assert.equal(payrollHtml.includes('Salary structure review'),true);
  assert.equal(payrollHtml.includes('Payable hours'),true);
  assert.equal(payrollSource.includes("const ruleMap=rulesRes && typeof rulesRes==='object' ? rulesRes : {};"),true);
  const scripts=[...payrollHtml.matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
  const inline=scripts[scripts.length-1];
  assert.doesNotThrow(()=>new Function(inline));
}

console.log('Payroll critical formula tests: PASS');
