/**
 * Staffivo attendance calculation engine.
 * Shift Policy + weekly-off occurrences + holiday calendar + attendance rules.
 */
const { getISTDayKey, getISTMinutesOfDay, getISTDateStr } = require('../utils/istTime');

function timeStringToMinutes(timeStr) {
  const m=/^(\d{2}):(\d{2})$/.exec(String(timeStr||''));
  if(!m)return 0;
  const h=Number(m[1]),min=Number(m[2]);
  return h>23||min>59?0:h*60+min;
}
function getDayKey(dateObj){return getISTDayKey(dateObj)}
function getDayKeyFromDateStr(dateStr){const [y,m,d]=String(dateStr).split('-').map(Number);return ['sun','mon','tue','wed','thu','fri','sat'][new Date(Date.UTC(y,m-1,d,12)).getUTCDay()]}
function getWeekOfMonth(dateStr){const d=Number(String(dateStr).slice(8,10));return Math.floor((d-1)/7)+1}
function isWeeklyOff(dayRule,dateStr){const week=getWeekOfMonth(dateStr);return Array.isArray(dayRule?.offWeeks)&&dayRule.offWeeks.map(Number).includes(week)}
function minutesBetweenSchedule(start,end){const a=timeStringToMinutes(start||'09:00'),b=timeStringToMinutes(end||'18:00');return b>=a?b-a:1440-a+b}
function relativeMinutes(dateObj,workDate){let mins=getISTMinutesOfDay(dateObj);const date=getISTDateStr(dateObj);if(date>workDate)mins+=1440;return mins}
function calculatePunchWindow(sorted){
  if(!sorted.length)return{firstIn:null,lastOut:null,effectiveMinutes:0};
  const explicit=sorted.some(p=>['in','out'].includes(String(p.punch_type||'').toLowerCase()));
  if(!explicit){const first=sorted[0],last=sorted.length>1?sorted[sorted.length-1]:null;return{firstIn:first.punch_time,lastOut:last?.punch_time||null,effectiveMinutes:last?Math.max(0,Math.round((new Date(last.punch_time)-new Date(first.punch_time))/60000)):0};}
  let firstIn=null,lastOut=null,openIn=null,effectiveMinutes=0;
  for(const p of sorted){const type=String(p.punch_type||'auto').toLowerCase();const time=new Date(p.punch_time);if(Number.isNaN(time.getTime()))continue;
    if(type==='in'){if(!firstIn)firstIn=p.punch_time;if(!openIn)openIn=p;continue}
    if(type==='out'){if(openIn){const n=Math.round((time-new Date(openIn.punch_time))/60000);if(n>=0)effectiveMinutes+=n;lastOut=p.punch_time;openIn=null}continue}
    if(!firstIn)firstIn=p.punch_time;if(openIn){const n=Math.round((time-new Date(openIn.punch_time))/60000);if(n>=0)effectiveMinutes+=n;lastOut=p.punch_time;openIn=null}else openIn=p;
  }
  if(!firstIn&&sorted[0])firstIn=sorted[0].punch_time;
  if(!lastOut&&sorted.length>1){const candidate=sorted[sorted.length-1];if(firstIn&&new Date(candidate.punch_time)>new Date(firstIn))lastOut=candidate.punch_time}
  if(effectiveMinutes===0&&firstIn&&lastOut)effectiveMinutes=Math.max(0,Math.round((new Date(lastOut)-new Date(firstIn))/60000));
  return{firstIn,lastOut,effectiveMinutes};
}
function evaluateDayAttendance(shift,punches,dateStr,calendar={}){
  const schedule=shift?.schedule||{};const key=getDayKeyFromDateStr(dateStr);const configured=schedule[key]||{working:false};
  const weeklyOff=!configured.working||isWeeklyOff(configured,dateStr);const holiday=calendar?.holiday||null;const isHoliday=Boolean(holiday);
  const dayRule={...configured,working:Boolean(configured.working&&!isWeeklyOff(configured,dateStr)&&!isHoliday)};
  const grace=Number.isFinite(Number(shift?.attendance_late_grace_minutes))?Number(shift.attendance_late_grace_minutes):(Number.isFinite(Number(shift?.grace_period_minutes))?Number(shift.grace_period_minutes):10);
  const earlyGrace=Math.max(0,Number(shift?.early_leave_grace_minutes||0));
  const expectedMinutes=dayRule.working?(dayRule.start&&dayRule.end?minutesBetweenSchedule(dayRule.start,dayRule.end):480):0;
  const weeklyOffFlag=!isHoliday&&(weeklyOff||isWeeklyOff(configured,dateStr));
  if(!punches?.length)return{status:isHoliday?(holiday.paid?'Holiday':'Unpaid Holiday'):(weeklyOffFlag?'Off':'Absent'),firstIn:null,lastOut:null,effectiveMinutes:0,expectedMinutes,overtimeMinutes:0,lateMinutes:0,earlyLeaveMinutes:0,isHalfDay:Boolean(dayRule.working&&dayRule.isHalfDay),isWeeklyOff:weeklyOffFlag,isHoliday,holidayName:holiday?.name||null,holidayPaid:holiday?.paid!==false,weekOfMonth:getWeekOfMonth(dateStr)};
  const sorted=[...punches].sort((a,b)=>new Date(a.punch_time)-new Date(b.punch_time));const win=calculatePunchWindow(sorted);const inDate=win.firstIn?new Date(win.firstIn):null;const outDate=win.lastOut?new Date(win.lastOut):null;
  if(isHoliday||weeklyOffFlag)return{status:'Present',firstIn:win.firstIn,lastOut:win.lastOut,effectiveMinutes:win.effectiveMinutes,expectedMinutes:0,overtimeMinutes:holiday?.overtime_enabled===false?0:win.effectiveMinutes,lateMinutes:0,earlyLeaveMinutes:0,isHalfDay:false,isWeeklyOff:weeklyOffFlag,isHoliday,holidayName:holiday?.name||null,holidayPaid:holiday?.paid!==false,weekOfMonth:getWeekOfMonth(dateStr)};
  const expectedStart=timeStringToMinutes(dayRule.start||'09:00');const expectedEnd=expectedStart+minutesBetweenSchedule(dayRule.start||'09:00',dayRule.end||'18:00');
  const inRel=inDate?relativeMinutes(inDate,dateStr):0;const outRel=outDate?relativeMinutes(outDate,dateStr):0;
  const lateMinutes=inDate&&inRel>expectedStart+grace?inRel-expectedStart:0;
  const earlyLeaveMinutes=outDate&&outRel<expectedEnd-earlyGrace?Math.max(0,expectedEnd-outRel):0;
  let status=lateMinutes>0?'Late':'Present';if(dayRule.isHalfDay)status='Half Day';
  return{status,firstIn:win.firstIn,lastOut:win.lastOut,effectiveMinutes:win.effectiveMinutes,expectedMinutes,overtimeMinutes:Math.max(0,win.effectiveMinutes-expectedMinutes),lateMinutes,earlyLeaveMinutes,isHalfDay:Boolean(dayRule.isHalfDay),isWeeklyOff:false,isHoliday:false,holidayName:null,holidayPaid:true,weekOfMonth:getWeekOfMonth(dateStr)};
}
async function getCalendarForDate(db,tenantId,dateStr,branchId){
  const r=await db.query('SELECT id,name,paid,overtime_enabled FROM company_holidays WHERE tenant_id=$1 AND holiday_date=$2::date AND (branch_id IS NULL OR branch_id=$3) ORDER BY branch_id NULLS LAST LIMIT 1',[tenantId,dateStr,branchId||null]);return r.rows[0]||null;
}
async function ensureDailyAttendanceForDate(tenantId,dateStr){
  if(!tenantId||!/^(\d{4})-(\d{2})-(\d{2})$/.test(String(dateStr||'')))throw new Error('tenantId and a valid YYYY-MM-DD date are required.');
  const db=require('../config/database');const attendanceRuleRes=await db.query("SELECT settings FROM company_rules WHERE tenant_id=$1 AND rule_key='attendance' LIMIT 1",[tenantId]);const attendanceSettings=attendanceRuleRes.rows[0]?.settings||{};const employees=(await db.query("SELECT e.id,e.shift_id,e.branch_id,s.schedule,s.grace_period_minutes FROM employees e LEFT JOIN shifts s ON s.id=e.shift_id WHERE e.tenant_id=$1 AND e.status='Active'",[tenantId])).rows;
  const existing=(await db.query('SELECT employee_id,status,correction_requested,correction_reviewed_at FROM daily_attendance WHERE tenant_id=$1 AND work_date=$2::date',[tenantId,dateStr])).rows;const existingBy=new Map(existing.map(r=>[String(r.employee_id),r]));
  const leaves=(await db.query("SELECT employee_id FROM leave_requests WHERE tenant_id=$1 AND status='Approved' AND start_date <= $2::date AND end_date >= $2::date",[tenantId,dateStr])).rows;const onLeave=new Set(leaves.map(r=>String(r.employee_id)));
  const anchor=new Date(dateStr+'T12:00:00Z');anchor.setUTCDate(anchor.getUTCDate()+1);const nextDate=anchor.toISOString().slice(0,10);let created=0,reconciled=0;
  for(const emp of employees){
    const schedule=typeof emp.schedule==='string'?JSON.parse(emp.schedule):(emp.schedule||{});const shift={schedule,grace_period_minutes:emp.grace_period_minutes||10,early_leave_grace_minutes:Number(attendanceSettings.earlyLeaveGraceMinutes||0),attendance_late_grace_minutes:Number(attendanceSettings.lateGraceMinutes||10)};const holiday=await getCalendarForDate(db,tenantId,dateStr,emp.branch_id);
    const punches=(await db.query('SELECT punch_time,punch_type FROM punch_logs WHERE tenant_id=$1 AND employee_id=$2 AND punch_time >= $3::timestamptz AND punch_time < $4::timestamptz ORDER BY punch_time ASC',[tenantId,emp.id,dateStr+'T00:00:00+05:30',nextDate+'T00:00:00+05:30'])).rows;
    const evaluated=evaluateDayAttendance(shift,punches,dateStr,{holiday});const status=onLeave.has(String(emp.id))?'On Leave':evaluated.status;const ex=existingBy.get(String(emp.id));
    if(!ex){await db.query(`INSERT INTO daily_attendance(tenant_id,employee_id,work_date,shift_id,status,first_in,last_out,effective_minutes,expected_minutes,overtime_minutes,late_minutes,early_leave_minutes,is_half_day,is_weekly_off,is_holiday,holiday_name,holiday_paid,week_of_month,updated_at)
      VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW()) ON CONFLICT(tenant_id,employee_id,work_date) DO NOTHING`,[tenantId,emp.id,dateStr,emp.shift_id,status,evaluated.firstIn,evaluated.lastOut,evaluated.effectiveMinutes,evaluated.expectedMinutes,evaluated.overtimeMinutes,evaluated.lateMinutes,evaluated.earlyLeaveMinutes,evaluated.isHalfDay,evaluated.isWeeklyOff,evaluated.isHoliday,evaluated.holidayName,evaluated.holidayPaid,evaluated.weekOfMonth]);created++;continue;}
    if(!ex.correction_requested&&!ex.correction_reviewed_at){await db.query(`UPDATE daily_attendance SET shift_id=$1,status=$2,first_in=$3,last_out=$4,effective_minutes=$5,expected_minutes=$6,overtime_minutes=$7,late_minutes=$8,early_leave_minutes=$9,is_half_day=$10,is_weekly_off=$11,is_holiday=$12,holiday_name=$13,holiday_paid=$14,week_of_month=$15,updated_at=NOW() WHERE tenant_id=$16 AND employee_id=$17 AND work_date=$18::date`,[emp.shift_id,status,evaluated.firstIn,evaluated.lastOut,evaluated.effectiveMinutes,evaluated.expectedMinutes,evaluated.overtimeMinutes,evaluated.lateMinutes,evaluated.earlyLeaveMinutes,evaluated.isHalfDay,evaluated.isWeeklyOff,evaluated.isHoliday,evaluated.holidayName,evaluated.holidayPaid,evaluated.weekOfMonth,tenantId,emp.id,dateStr]);reconciled++;}
  }
  return{created,reconciled};
}
module.exports={timeStringToMinutes,getDayKey,evaluateDayAttendance,calculatePunchWindow,ensureDailyAttendanceForDate,getWeekOfMonth,isWeeklyOff};
