// Payroll calculation: schedule-aware, leave-aware and deterministic for a completed month.
const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getISTMonthStr, getISTDateStr } = require('../utils/istTime');

const router = express.Router();
router.use(verifyToken, tenantContext);

function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('Invalid payroll month.');
  const [y,m] = String(month).split('-').map(Number);
  if (m < 1 || m > 12) throw new Error('Invalid payroll month.');
  const start = `${y}-${String(m).padStart(2,'0')}-01`;
  const end = m === 12 ? `${y+1}-01-01` : `${y}-${String(m+1).padStart(2,'0')}-01`;
  return { start, end };
}
function parseSchedule(raw) { try { return typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch { return {}; } }
function dateOnly(value, label = 'date') {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`Invalid ${label}.`);
    return value.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T|$)/.exec(text);
  if (!match) throw new Error(`Invalid ${label}.`);
  const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d, 12));
  if (m < 1 || m > 12 || d < 1 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw new Error(`Invalid ${label}.`);
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}
function dateRange(start, endExclusive) {
  const startDate = dateOnly(start, 'range start');
  const endDate = dateOnly(endExclusive, 'range end');
  const out=[]; const d=new Date(`${startDate}T12:00:00Z`); const end=new Date(`${endDate}T12:00:00Z`);
  while(d<end){ out.push(d.toISOString().slice(0,10)); d.setUTCDate(d.getUTCDate()+1); } return out;
}
function dayKey(dateStr){ return ['sun','mon','tue','wed','thu','fri','sat'][new Date(`${dateOnly(dateStr)}T12:00:00Z`).getUTCDay()]; }
function minutes(t){ const m=/^(\d{2}):(\d{2})$/.exec(String(t||'')); if(!m)return 0; return Number(m[1])*60+Number(m[2]); }
function expectedFor(schedule,dateStr){ const r=schedule[dayKey(dateStr)]||{}; if(!r.working)return 0; const s=minutes(r.start||'09:00'), e=minutes(r.end||'18:00'); return e>=s?e-s:1440-s+e; }
function workDays(schedule, dates){ return dates.filter(d=>expectedFor(schedule,d)>0); }
function overlapLeaveDays(leaves, dateStr){
  return leaves.filter(l=>l.start_date <= dateStr && l.end_date >= dateStr).reduce((sum,l)=>sum+Number(l.days_count||0)/Math.max(1, inclusiveDays(l.start_date,l.end_date)),0);
}
function inclusiveDays(a,b){
  const start = dateOnly(a, 'leave start');
  const end = dateOnly(b, 'leave end');
  return Math.round((new Date(`${start}T12:00:00Z`)-new Date(`${end}T12:00:00Z`))/86400000)*-1+1;
}

function computeRow(emp, attendance, leaves, monthDates, effectiveDates) {
  const schedule=parseSchedule(emp.schedule);
  const scheduledDays=workDays(schedule,effectiveDates);
  const paidLeaveDates = new Set();
  const unpaidLeaveDates = new Set();
  leaves.filter(l=>l.status==='Approved').forEach(l=>{
    dateRange(l.start_date,l.end_dateNext || nextDate(l.end_date)).forEach(d=>{
      if (!scheduledDays.includes(d)) return;
      if (l.leave_type === 'Unpaid Leave') unpaidLeaveDates.add(d); else paidLeaveDates.add(d);
    });
  });
  const attendanceByDate=new Map(attendance.map(a=>[dateOnly(a.work_date,'attendance work date'),a]));
  let present=0, half=0, absent=0, incomplete=0, leave=0, overtimeMinutes=0;
  let deductionUnits=0;
  for(const d of scheduledDays){
    const a=attendanceByDate.get(d);
    if(paidLeaveDates.has(d)){ leave++; continue; }
    if(unpaidLeaveDates.has(d)){ leave++; deductionUnits += 1; continue; }
    if(!a){ absent++; deductionUnits += 1; continue; }
    if(a.status==='On Leave'){ leave++; deductionUnits += 1; continue; }
    if(['Present','Late'].includes(a.status)){ if(a.last_out) present++; else { incomplete++; deductionUnits += 1; } }
    else if(a.status==='Half Day'){ if(a.last_out) { half++; deductionUnits += 0.5; } else { incomplete++; deductionUnits += 1; } }
    else if(a.status==='Absent'){ absent++; deductionUnits += 1; }
    overtimeMinutes += Number(a.overtime_minutes||0);
  }
  const workingDayCount=Math.max(1, scheduledDays.length);
  const perDay=Number(emp.base_salary)/workingDayCount;
  const hourly=perDay/8;
  const overtimeHours=overtimeMinutes/60;
  const overtimePay=Math.round(overtimeHours*hourly*1.5);
  const deductions=Math.round(deductionUnits*perDay);
  const finalSalary=Math.max(0,Math.round(Number(emp.base_salary)-deductions+overtimePay));
  return {employeeId:emp.id,employeeName:emp.name,empCode:emp.emp_code,department:emp.department,
    baseSalary:Number(emp.base_salary),scheduledDays:scheduledDays.length,daysPresent:present,daysHalf:half,daysAbsent:absent,
    daysLeave:leave,daysIncomplete:incomplete,deductionUnits:Math.round(deductionUnits*10)/10,deductions,overtimePay,overtimeHours:Math.round(overtimeHours*10)/10,
    finalSalary,flagged:absent>2||incomplete>0||overtimeHours>10};
}
function nextDate(dateStr){ const d=new Date(`${dateOnly(dateStr)}T12:00:00Z`); d.setUTCDate(d.getUTCDate()+1); return d.toISOString().slice(0,10); }

async function computeAllRows(tenantId,month){
  const {start,end}=monthRange(month);
  const today=getISTDateStr();
  // Never deduct future days if payroll is previewed for the current month.
  const effectiveEnd=end>today?nextDate(today):end;
  const monthDates=dateRange(start,end);
  const effectiveDates=dateRange(start,effectiveEnd);
  const employeesRes=await query(`SELECT e.*, s.schedule FROM employees e LEFT JOIN shifts s ON e.shift_id=s.id WHERE e.tenant_id=$1 AND e.status='Active'`,[tenantId]);
  const attendanceRes=await query(`SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3`,[tenantId,start,end]);
  const leaveRes=await query(`SELECT employee_id,start_date,end_date,days_count,status FROM leave_requests
    WHERE tenant_id=$1 AND status='Approved' AND start_date < $3 AND end_date >= $2`,[tenantId,start,end]);
  const approvalsRes=await query(`SELECT employee_id,status FROM payroll_approvals WHERE tenant_id=$1 AND period_month=$2`,[tenantId,month]);
  const approvalByEmployee={}; approvalsRes.rows.forEach(r=>approvalByEmployee[r.employee_id]=r.status);
  return employeesRes.rows.map(emp=>{
    const row=computeRow(emp,attendanceRes.rows.filter(a=>a.employee_id===emp.id),leaveRes.rows.filter(l=>l.employee_id===emp.id),monthDates,effectiveDates);
    return {...row,approvalStatus:approvalByEmployee[emp.id]||'Pending'};
  });
}

router.get('/',async(req,res)=>{ const month=req.query.month||getISTMonthStr(); try{ const rows=await computeAllRows(req.tenantId,month); const ready=rows.filter(r=>r.approvalStatus==='Ready'); const locked=await query('SELECT id FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2',[req.tenantId,month]); res.json({month,locked:locked.rows.length>0,totalPayroll:ready.reduce((s,r)=>s+r.finalSalary,0),readyCount:ready.length,pendingCount:rows.length-ready.length,flaggedCount:rows.filter(r=>r.flagged).length,rows}); }catch(err){console.error('[Payroll Preview Error]',err);res.status(400).json({error:err.message||'Failed to compute payroll.'});}});
router.put('/approve',requireRoles('owner','admin'),async(req,res)=>{const{month,employeeIds,status}=req.body||{};if(!/^\d{4}-\d{2}$/.test(month)||!Array.isArray(employeeIds)||!employeeIds.length)return res.status(400).json({error:'month and a non-empty employeeIds array are required'});if(!['Ready','Pending'].includes(status))return res.status(400).json({error:'status must be "Ready" or "Pending"'});try{const valid=await query(`SELECT id FROM employees WHERE tenant_id=$1 AND status='Active' AND id = ANY($2::uuid[])`,[req.tenantId,employeeIds]);if(valid.rows.length!==employeeIds.length)return res.status(400).json({error:'One or more employees are invalid for this organization.'});for(const id of employeeIds)await query(`INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,updated_at)VALUES($1,$2,$3,$4,NOW())ON CONFLICT(tenant_id,employee_id,period_month)DO UPDATE SET status=$4,updated_at=NOW()`,[req.tenantId,id,month,status]);res.json({updated:employeeIds.length,status});}catch(err){console.error('[Payroll Approve Error]',err);res.status(500).json({error:'Failed to update payroll approval status.'});}});
router.post('/run',requireRoles('owner','admin'),async(req,res)=>{const month=req.body.month||getISTMonthStr();try{const rows=await computeAllRows(req.tenantId,month);const ready=rows.filter(r=>r.approvalStatus==='Ready');const pending=rows.filter(r=>r.approvalStatus!=='Ready');if(!ready.length)return res.status(400).json({error:'No payroll rows are marked Ready. Review and approve at least one employee first.'});const total=ready.reduce((s,r)=>s+r.finalSalary,0);const result=await query(`INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at)VALUES($1,$2,$3,'Finalized',$4,NOW())ON CONFLICT(tenant_id,period_month)DO UPDATE SET total_payout=$3,summary=$4,finalized_at=NOW()RETURNING *`,[req.tenantId,month,total,JSON.stringify(ready)]);res.json({payrollRun:result.rows[0],paidCount:ready.length,pendingCount:pending.length,pendingEmployees:pending.map(r=>r.employeeName)});}catch(err){console.error('[Payroll Run Error]',err);res.status(400).json({error:err.message||'Failed to run payroll.'});}});
module.exports=router;
