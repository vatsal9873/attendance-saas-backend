/**
 * Staffivo attendance engine.
 * Shift Policy + Attendance Policy + Break Policy + Holiday/Leave calendar.
 */
const { getISTMinutesOfDay, getISTDateStr } = require('../utils/istTime');

function timeStringToMinutes(timeStr) {
  const m=/^(\d{2}):(\d{2})$/.exec(String(timeStr||''));
  if(!m)return 0;
  const h=Number(m[1]),min=Number(m[2]);
  return h>23||min>59?0:h*60+min;
}
function getDayKey(dateObj){
  const d = new Date(dateObj);
  return ['sun','mon','tue','wed','thu','fri','sat'][d.getUTCDay()];
}
function getDayKeyFromDateStr(dateStr){
  const [y,m,d]=String(dateStr).split('-').map(Number);
  return ['sun','mon','tue','wed','thu','fri','sat'][new Date(Date.UTC(y,m-1,d,12)).getUTCDay()];
}
function getWeekOfMonth(dateStr){
  const d=Number(String(dateStr).slice(8,10));
  return Math.floor((d-1)/7)+1;
}
function isWeeklyOff(dayRule,dateStr){
  const week=getWeekOfMonth(dateStr);
  return Array.isArray(dayRule?.offWeeks)&&dayRule.offWeeks.map(Number).includes(week);
}
function minutesBetweenSchedule(start,end){
  const a=timeStringToMinutes(start||'09:00'),b=timeStringToMinutes(end||'18:00');
  return b>=a?b-a:1440-a+b;
}
function relativeMinutes(dateObj,workDate){
  const mins=getISTMinutesOfDay(dateObj);
  const date=getISTDateStr(dateObj);
  return date>workDate?mins+1440:mins;
}
function calculatePunchWindow(sorted){
  if(!sorted.length)return{firstIn:null,lastOut:null,effectiveMinutes:0,openPunch:false};
  const explicit=sorted.some(p=>['in','out'].includes(String(p.punch_type||'').toLowerCase()));
  if(!explicit){
    const first=sorted[0],last=sorted.length>1?sorted[sorted.length-1]:null;
    return{firstIn:first.punch_time,lastOut:last?.punch_time||null,effectiveMinutes:last?Math.max(0,Math.round((new Date(last.punch_time)-new Date(first.punch_time))/60000)):0,openPunch:sorted.length<2};
  }
  let firstIn=null,lastOut=null,openIn=null,effectiveMinutes=0;
  for(const p of sorted){
    const type=String(p.punch_type||'auto').toLowerCase();
    const time=new Date(p.punch_time);
    if(Number.isNaN(time.getTime()))continue;
    if(type==='in'){
      if(!firstIn)firstIn=p.punch_time;
      if(!openIn)openIn=p;
      continue;
    }
    if(type==='out'){
      if(openIn){
        const n=Math.round((time-new Date(openIn.punch_time))/60000);
        if(n>=0)effectiveMinutes+=n;
        lastOut=p.punch_time;
        openIn=null;
      }
      continue;
    }
    if(!firstIn)firstIn=p.punch_time;
    if(openIn){
      const n=Math.round((time-new Date(openIn.punch_time))/60000);
      if(n>=0)effectiveMinutes+=n;
      lastOut=p.punch_time;
      openIn=null;
    }else openIn=p;
  }
  if(!firstIn&&sorted[0])firstIn=sorted[0].punch_time;
  if(!lastOut&&sorted.length>1){
    const candidate=sorted[sorted.length-1];
    if(firstIn&&new Date(candidate.punch_time)>new Date(firstIn))lastOut=candidate.punch_time;
  }
  if(effectiveMinutes===0&&firstIn&&lastOut)effectiveMinutes=Math.max(0,Math.round((new Date(lastOut)-new Date(firstIn))/60000));
  return{firstIn,lastOut,effectiveMinutes,openPunch:Boolean(openIn)};
}
function summarizeBreaks(breaks,breakSettings){
  const allowed=Math.max(0,Number(breakSettings?.breakMinutes)||0);
  const action=String(breakSettings?.excessBreakAction||'deduct');
  let raw=0,closed=0,open=false;
  for(const b of (breaks||[])){
    const s=new Date(b.started_at),e=b.ended_at?new Date(b.ended_at):null;
    if(Number.isNaN(s.getTime()))continue;
    if(!e){open=true;continue;}
    const mins=Math.max(0,Math.round((e-s)/60000));
    raw+=mins;closed++;
  }
  const excess=Math.max(0,raw-allowed);
  const deducted=action==='record_only'?Math.min(raw,allowed):raw;
  return{allowedMinutes:allowed,rawMinutes:raw,deductedMinutes:deducted,excessMinutes:excess,openBreak:open,closedBreakCount:closed};
}
function expectedWorkingMinutes(shift,breakSettings){
  const schedule=shift?.schedule||{};
  const key=shift?.dateKey;
  const dayRule=schedule[key]||{};
  if(!dayRule.working)return 0;
  const span=minutesBetweenSchedule(dayRule.start||'09:00',dayRule.end||'18:00');
  return Math.max(0,span-Math.max(0,Number(breakSettings?.breakMinutes)||0));
}
function overtimeAfterShiftEnd(lastOut,workDate,expectedEndMinutes,breakRows){
  if(!lastOut)return 0;
  const outRel=relativeMinutes(new Date(lastOut),workDate);
  if(outRel<=expectedEndMinutes)return 0;
  let breakAfterShift=0;
  for(const b of (breakRows||[])){
    const s=new Date(b.started_at),e=b.ended_at?new Date(b.ended_at):null;
    if(Number.isNaN(s.getTime())||!e||Number.isNaN(e.getTime()))continue;
    const start=Math.max(expectedEndMinutes,relativeMinutes(s,workDate));
    const end=Math.min(outRel,relativeMinutes(e,workDate));
    if(end>start)breakAfterShift+=end-start;
  }
  return Math.max(0,Math.round(outRel-expectedEndMinutes-breakAfterShift));
}
function evaluateDayAttendance(shift,punches,dateStr,calendar={},attendanceRules={},breakSettings={}){
  const schedule=shift?.schedule||{};
  const key=getDayKeyFromDateStr(dateStr);
  const configured=schedule[key]||{working:false};
  const weeklyOff=!configured.working||isWeeklyOff(configured,dateStr);
  const holiday=calendar?.holiday||null;
  const isHoliday=Boolean(holiday);
  const breakSummary=calendar?.breakSummary||summarizeBreaks([],breakSettings);const breakRows=calendar?.breakRows||[];
  const dayRule={...configured,working:Boolean(configured.working&&!isWeeklyOff(configured,dateStr)&&!isHoliday)};
  // Grace-period precedence:
  // 1) tenant Attendance Policy rule for the selected work date
  // 2) assigned Shift Policy grace_period_minutes
  // 3) safe 10-minute fallback for legacy records with no configured value
  //
  // The same resolved grace model is used for both late-arrival and early-leave
  // evaluation unless the Attendance Policy explicitly provides separate values.
  const lateGraceSource = attendanceRules?.lateGraceMinutes !== undefined && attendanceRules?.lateGraceMinutes !== null && attendanceRules?.lateGraceMinutes !== ''
    ? attendanceRules.lateGraceMinutes
    : (shift?.grace_period_minutes ?? 10);
  const earlyGraceSource = attendanceRules?.earlyLeaveGraceMinutes !== undefined && attendanceRules?.earlyLeaveGraceMinutes !== null && attendanceRules?.earlyLeaveGraceMinutes !== ''
    ? attendanceRules.earlyLeaveGraceMinutes
    : (shift?.early_leave_grace_minutes ?? shift?.grace_period_minutes ?? 10);
  const grace=Math.max(0,Number(lateGraceSource)||0);
  const earlyGrace=Math.max(0,Number(earlyGraceSource)||0);
  const expectedMinutes=dayRule.working?Math.max(0,minutesBetweenSchedule(dayRule.start||'09:00',dayRule.end||'18:00')-breakSummary.allowedMinutes):0;
  const weeklyOffFlag=!isHoliday&&(weeklyOff||isWeeklyOff(configured,dateStr));
  if(!punches?.length){
    return{
      status:isHoliday?(holiday.paid===false?'Unpaid Holiday':'Holiday'):(weeklyOffFlag?'Off':'Absent'),
      firstIn:null,lastOut:null,effectiveMinutes:0,expectedMinutes,overtimeMinutes:0,lateMinutes:0,earlyLeaveMinutes:0,
      isHalfDay:false,isWeeklyOff:weeklyOffFlag,isHoliday,holidayName:holiday?.name||null,holidayPaid:holiday?.paid!==false,
      weekOfMonth:getWeekOfMonth(dateStr),breakMinutes:0,excessBreakMinutes:0,openBreak:Boolean(breakSummary.openBreak)
    };
  }
  const sorted=[...punches].sort((a,b)=>new Date(a.punch_time)-new Date(b.punch_time));
  const win=calculatePunchWindow(sorted);
  const inDate=win.firstIn?new Date(win.firstIn):null;
  const outDate=win.lastOut?new Date(win.lastOut):null;
  const effectiveMinutes=Math.max(0,Number(win.effectiveMinutes||0)-Number(breakSummary.deductedMinutes||0));
  const missingPunch=!win.lastOut;
  if(isHoliday||weeklyOffFlag){
    return{
      status:missingPunch?'Incomplete / Missing Punch':'Present',
      firstIn:win.firstIn,lastOut:win.lastOut,effectiveMinutes,expectedMinutes:0,overtimeMinutes:missingPunch?0:Math.max(0,effectiveMinutes),
      lateMinutes:0,earlyLeaveMinutes:0,isHalfDay:false,isWeeklyOff:weeklyOffFlag,isHoliday,holidayName:holiday?.name||null,
      holidayPaid:holiday?.paid!==false,weekOfMonth:getWeekOfMonth(dateStr),
      breakMinutes:breakSummary.deductedMinutes,excessBreakMinutes:breakSummary.excessMinutes,openBreak:Boolean(breakSummary.openBreak)
    };
  }
  const expectedStart=timeStringToMinutes(dayRule.start||'09:00');
  const expectedEnd=expectedStart+minutesBetweenSchedule(dayRule.start||'09:00',dayRule.end||'18:00');
  const lateThreshold=expectedStart+grace;
  const earlyLeaveThreshold=expectedEnd-earlyGrace;
  const inRel=inDate?relativeMinutes(inDate,dateStr):0;
  const outRel=outDate?relativeMinutes(outDate,dateStr):0;
  // Boundary is inclusive: punch exactly at start + grace is still on time.
  const lateMinutes=inDate&&inRel>lateThreshold?inRel-expectedStart:0;
  // Boundary is inclusive: punch exactly at end - grace is still acceptable.
  const earlyLeaveMinutes=outDate&&outRel<earlyLeaveThreshold?Math.max(0,expectedEnd-outRel):0;
  const halfDayThreshold=Math.max(0,Number(attendanceRules?.halfDayAfterMinutes)||0);
  const absentThreshold=Math.max(0,Number(attendanceRules?.absentAfterMinutes)||0);
  let status='Present';
  if(missingPunch){
    status='Incomplete / Missing Punch';
  }else if(absentThreshold>0&&effectiveMinutes<absentThreshold){
    status='Absent';
  }else if(dayRule.isHalfDay===true||(halfDayThreshold>0&&effectiveMinutes<halfDayThreshold)){
    status='Half Day';
  }else if(lateMinutes>0&&earlyLeaveMinutes>0){
    status='Late + Early Leave';
  }else if(lateMinutes>0){
    status='Late';
  }else if(earlyLeaveMinutes>0){
    status='Early Leave';
  }
  const overtimeMinutes=missingPunch?0:overtimeAfterShiftEnd(win.lastOut,dateStr,expectedEnd,calendar?.breakRows||[]);
  return{
    status,firstIn:win.firstIn,lastOut:win.lastOut,effectiveMinutes,expectedMinutes,overtimeMinutes,lateMinutes,earlyLeaveMinutes,
    lateGraceMinutes:grace,earlyLeaveGraceMinutes:earlyGrace,
    expectedStartMinutes:expectedStart,expectedEndMinutes:expectedEnd,
    lateThresholdMinutes:lateThreshold,earlyLeaveThresholdMinutes:earlyLeaveThreshold,
    isHalfDay:status==='Half Day',isWeeklyOff:false,isHoliday:false,holidayName:null,holidayPaid:true,weekOfMonth:getWeekOfMonth(dateStr),
    breakMinutes:breakSummary.deductedMinutes,excessBreakMinutes:breakSummary.excessMinutes,openBreak:Boolean(breakSummary.openBreak)
  };
}
async function getCalendarForDate(db,tenantId,dateStr,branchId){
  const r=await db.query('SELECT id,name,paid,overtime_enabled FROM company_holidays WHERE tenant_id=$1 AND holiday_date=$2::date AND (branch_id IS NULL OR branch_id=$3) ORDER BY branch_id NULLS LAST LIMIT 1',[tenantId,dateStr,branchId||null]);
  return r.rows[0]||null;
}
async function ensureDailyAttendanceForDate(tenantId,dateStr){
  if(!tenantId||!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr||'')))throw new Error('tenantId and a valid YYYY-MM-DD date are required.');
  const db=require('../config/database');
  const {getRulesForDate}=require('./rules_service');
  const ruleMap=await getRulesForDate(tenantId,['attendance','break'],dateStr);
  const attendanceSettings=ruleMap.attendance?.settings||{};
  const breakSettings=ruleMap.break?.settings||{};
  // Never materialize attendance before an employee's joining date. Keep legacy
  // rows with no date_joined eligible, but exclude future hires from past days.
  const employees=(await db.query("SELECT e.id,e.shift_id,e.branch_id,s.schedule,s.grace_period_minutes FROM employees e LEFT JOIN shifts s ON s.id=e.shift_id WHERE e.tenant_id=$1 AND e.status='Active' AND (e.date_joined IS NULL OR e.date_joined <= $2::date)",[tenantId,dateStr])).rows;
  const existing=(await db.query('SELECT employee_id,status,correction_requested,correction_reviewed_at FROM daily_attendance WHERE tenant_id=$1 AND work_date=$2::date',[tenantId,dateStr])).rows;
  const existingBy=new Map(existing.map(r=>[String(r.employee_id),r]));
  const leaves=(await db.query("SELECT employee_id FROM leave_requests WHERE tenant_id=$1 AND status='Approved' AND start_date <= $2::date AND end_date >= $2::date",[tenantId,dateStr])).rows;
  const onLeave=new Set(leaves.map(r=>String(r.employee_id)));
  const anchor=new Date(dateStr+'T12:00:00Z');anchor.setUTCDate(anchor.getUTCDate()+1);const nextDate=anchor.toISOString().slice(0,10);
  let created=0,reconciled=0;
  for(const emp of employees){
    const schedule=typeof emp.schedule==='string'?JSON.parse(emp.schedule):(emp.schedule||{});
    // Use the same precedence as the live biometric path: date-effective
    // Attendance Policy values first, then the employee's assigned Shift grace.
    const shift={schedule,grace_period_minutes:emp.grace_period_minutes ?? 10};
    const holiday=await getCalendarForDate(db,tenantId,dateStr,emp.branch_id);
    const [punchRes,breakRes]=await Promise.all([
      db.query('SELECT punch_time,punch_type FROM punch_logs WHERE tenant_id=$1 AND employee_id=$2 AND punch_time >= $3::timestamptz AND punch_time < $4::timestamptz ORDER BY punch_time ASC',[tenantId,emp.id,dateStr+'T00:00:00+05:30',nextDate+'T00:00:00+05:30']),
      db.query('SELECT started_at,ended_at FROM attendance_breaks WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date ORDER BY started_at ASC',[tenantId,emp.id,dateStr])
    ]);
    const punches=punchRes.rows;
    const breakSummary=summarizeBreaks(breakRes.rows,breakSettings);
    const evaluated=evaluateDayAttendance(shift,punches,dateStr,{holiday,breakSummary,breakRows:breakRes.rows},attendanceSettings,breakSettings);
    const status=(onLeave.has(String(emp.id))&&!punches.length)?'On Leave':evaluated.status;
    const ex=existingBy.get(String(emp.id));
    if(!ex){
      await db.query(`INSERT INTO daily_attendance(tenant_id,employee_id,work_date,shift_id,status,first_in,last_out,effective_minutes,expected_minutes,overtime_minutes,late_minutes,early_leave_minutes,is_half_day,is_weekly_off,is_holiday,holiday_name,holiday_paid,week_of_month,break_minutes,excess_break_minutes,open_break,updated_at)
        VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()) ON CONFLICT(tenant_id,employee_id,work_date) DO NOTHING`,[
        tenantId,emp.id,dateStr,emp.shift_id,status,evaluated.firstIn,evaluated.lastOut,evaluated.effectiveMinutes,evaluated.expectedMinutes,evaluated.overtimeMinutes,
        evaluated.lateMinutes,evaluated.earlyLeaveMinutes,evaluated.isHalfDay,evaluated.isWeeklyOff,evaluated.isHoliday,evaluated.holidayName,evaluated.holidayPaid,
        evaluated.weekOfMonth,evaluated.breakMinutes,evaluated.excessBreakMinutes,evaluated.openBreak
      ]);
      created++;continue;
    }
    if(!ex.correction_requested&&!ex.correction_reviewed_at){
      await db.query(`UPDATE daily_attendance SET shift_id=$1,status=$2,first_in=$3,last_out=$4,effective_minutes=$5,expected_minutes=$6,overtime_minutes=$7,late_minutes=$8,early_leave_minutes=$9,is_half_day=$10,is_weekly_off=$11,is_holiday=$12,holiday_name=$13,holiday_paid=$14,week_of_month=$15,break_minutes=$16,excess_break_minutes=$17,open_break=$18,updated_at=NOW() WHERE tenant_id=$19 AND employee_id=$20 AND work_date=$21::date`,[
        emp.shift_id,status,evaluated.firstIn,evaluated.lastOut,evaluated.effectiveMinutes,evaluated.expectedMinutes,evaluated.overtimeMinutes,evaluated.lateMinutes,evaluated.earlyLeaveMinutes,
        evaluated.isHalfDay,evaluated.isWeeklyOff,evaluated.isHoliday,evaluated.holidayName,evaluated.holidayPaid,evaluated.weekOfMonth,
        evaluated.breakMinutes,evaluated.excessBreakMinutes,evaluated.openBreak,tenantId,emp.id,dateStr
      ]);
      reconciled++;
    }
  }
  return{created,reconciled};
}
module.exports={
  timeStringToMinutes,getDayKey,evaluateDayAttendance,calculatePunchWindow,ensureDailyAttendanceForDate,getWeekOfMonth,isWeeklyOff,
  summarizeBreaks,minutesBetweenSchedule,expectedWorkingMinutes
};
