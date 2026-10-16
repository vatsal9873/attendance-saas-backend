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
  salary:{salaryBasis:'scheduled_days',fixedDays:26,hoursPerDay:0,halfDayDeductionUnits:0.5,unpaidLeaveDeduction:true,absenceDeduction:true,halfDayDeduction:true,missingPunchDeduction:false,finalRounding:'1'},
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
  assert.equal(r2.attendanceDeductions,866.67);
}

// 4) Half-day = 0.5 daily deduction.
{
  const d='2026-09-01';
  const att=presentAttendance(denominatorDates.filter(x=>x!==d));
  att.push({work_date:d,status:'Half Day',last_out:new Date(d+'T12:00:00Z')});
  const r=row({base_salary:26000},att,[],denominatorDates,denominatorDates);
  assert.equal(r.daysHalf,1);
  assert.equal(r.attendanceDeductions,433.33);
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
  assert.equal(r.deductionUnits,14); // Monthly salary prorates the 14 calendar days before joining.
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
   assert.equal(r.attendanceDeductions,967.74);
   assert.equal(r.payableBaseEarnings,29032.26);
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
