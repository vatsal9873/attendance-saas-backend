// Payroll calculation: schedule-aware, leave-aware and deterministic for a completed month.
const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { isUuid } = require('../middleware/security');
const { getISTMonthStr, getISTDateStr } = require('../utils/istTime');
const { audit } = require('../services/audit_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('Invalid payroll month.');
  const [y, m] = String(month).split('-').map(Number);
  if (m < 1 || m > 12) throw new Error('Invalid payroll month.');
  const start = `${y}-${String(m).padStart(2, '0')}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end };
}

function parseSchedule(raw) {
  try { return typeof raw === 'string' ? JSON.parse(raw) : (raw || {}); } catch { return {}; }
}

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
  if (m < 1 || m > 12 || d < 1 || probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) throw new Error(`Invalid ${label}.`);
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function dateRange(start, endExclusive) {
  const s = dateOnly(start, 'range start');
  const e = dateOnly(endExclusive, 'range end');
  const out = [];
  const d = new Date(`${s}T12:00:00Z`);
  const end = new Date(`${e}T12:00:00Z`);
  while (d < end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function dayKey(dateStr) {
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${dateOnly(dateStr)}T12:00:00Z`).getUTCDay()];
}

function minutes(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function getWeekOfMonth(dateStr){return Math.floor((Number(String(dateStr).slice(8,10))-1)/7)+1}
function isScheduled(schedule,dateStr){
  const row=schedule[dayKey(dateStr)]||{};
  return Boolean(row.working && !(Array.isArray(row.offWeeks)&&row.offWeeks.map(Number).includes(getWeekOfMonth(dateStr))));
}
function expectedFor(schedule,dateStr,holiday){
  if(holiday)return 0;
  const row=schedule[dayKey(dateStr)]||{};
  if(!isScheduled(schedule,dateStr))return 0;
  const start=minutes(row.start||'09:00'),end=minutes(row.end||'18:00');
  return end>=start?end-start:1440-start+end;
}
function workDays(schedule,dates,holidayDates){return dates.filter(d=>expectedFor(schedule,d,!holidayDates.has(d))>0)}
function roundOvertimeMinutes(value,step){
  const n=Math.max(0,Number(value)||0);const s=Math.max(1,Number(step)||1);return Math.floor(n/s)*s;
}
function computeRow(emp, attendance, leaves, effectiveDates, holidays, payrollRules, overtimeRules){
  const schedule=parseSchedule(emp.schedule);const holidayByDate=new Map(holidays.map(h=>[dateOnly(h.holiday_date),h]));const holidayDates=new Set(holidays.map(h=>dateOnly(h.holiday_date)));
  const scheduledDays=workDays(schedule,effectiveDates,holidayDates);
  const paidLeaveDates=new Set(),unpaidLeaveDates=new Set();
  leaves.filter(l=>l.status==='Approved').forEach(l=>dateRange(l.start_date,nextDate(l.end_date)).forEach(d=>{if(!scheduledDays.includes(d))return;if(l.leave_type==='Unpaid Leave')unpaidLeaveDates.add(d);else paidLeaveDates.add(d)}));
  const attendanceByDate=new Map(attendance.map(a=>[dateOnly(a.work_date,'attendance work date'),a]));const scheduledSet=new Set(scheduledDays);
  let present=0,half=0,absent=0,incomplete=0,leave=0,overtimeMinutes=0,deductionUnits=0;
  for(const d of effectiveDates){
    const a=attendanceByDate.get(d);const holiday=holidayByDate.get(d);const scheduled=scheduledSet.has(d);const dayRule=schedule[dayKey(d)]||{};
    const weeklyOff=!holiday&&!scheduled;
    if(!scheduled){
      if(holiday){
        if(a&&['Present','Late','Half Day'].includes(a.status)&&overtimeRules.enabled&&overtimeRules.holiday&&holiday.overtime_enabled!==false)overtimeMinutes+=Math.max(0,Number(a.effective_minutes||0));
        else if(!a&&!holiday.paid&&payrollRules.absenceDeduction)deductionUnits+=1;
      }else if(weeklyOff&&a&&['Present','Late','Half Day'].includes(a.status)&&overtimeRules.enabled&&overtimeRules.weeklyOff)overtimeMinutes+=Math.max(0,Number(a.effective_minutes||0));
      continue;
    }
    if(paidLeaveDates.has(d)){leave++;continue}
    if(unpaidLeaveDates.has(d)){leave++;if(payrollRules.unpaidLeaveDeduction)deductionUnits+=1;continue}
    if(!a){absent++;if(payrollRules.absenceDeduction)deductionUnits+=1;continue}
    if(a.status==='On Leave'){leave++;continue}
    if(['Present','Late'].includes(a.status)){
      if(a.last_out)present++;else{incomplete++;if(payrollRules.missingPunchDeduction)deductionUnits+=1}
    }else if(a.status==='Half Day'){
      if(a.last_out){half++;if(payrollRules.halfDayDeduction)deductionUnits+=0.5}else{incomplete++;if(payrollRules.missingPunchDeduction)deductionUnits+=1}
    }else if(a.status==='Absent'){absent++;if(payrollRules.absenceDeduction)deductionUnits+=1}
    if(overtimeRules.enabled&&overtimeRules.normalDay)overtimeMinutes+=Math.max(0,Number(a.overtime_minutes||0));
  }
  overtimeMinutes=roundOvertimeMinutes(overtimeMinutes,overtimeRules.roundingMinutes);
  const basis=payrollRules.salaryBasis;const denominator=basis==='fixed_days'?Math.max(1,payrollRules.fixedDays||26):basis==='calendar_days'?Math.max(1,effectiveDates.length):Math.max(1,scheduledDays.length);
  const perDay=Number(emp.base_salary)/denominator;const avgShiftMinutes=scheduledDays.reduce((sum,d)=>sum+expectedFor(schedule,d,null),0)/Math.max(1,scheduledDays.length);const hourlyBasis=Number(payrollRules.hoursPerDay)>0?Number(payrollRules.hoursPerDay):Math.max(1,avgShiftMinutes/60);const hourly=perDay/hourlyBasis;
  const overtimeHours=overtimeMinutes/60;const overtimePay=Math.round(overtimeHours*hourly*Math.max(0,Number(overtimeRules.rateMultiplier)||0));
  const deductions=Math.round(deductionUnits*perDay);const finalSalary=Math.max(0,Math.round(Number(emp.base_salary)-deductions+overtimePay));
  return{employeeId:emp.id,employeeName:emp.name,empCode:emp.emp_code,department:emp.department,baseSalary:Number(emp.base_salary),scheduledDays:scheduledDays.length,daysPresent:present,daysHalf:half,daysAbsent:absent,daysLeave:leave,daysIncomplete:incomplete,deductionUnits:Math.round(deductionUnits*10)/10,deductions,overtimePay,overtimeHours:Math.round(overtimeHours*100)/100,finalSalary,flagged:absent>2||incomplete>0||overtimeHours>10};
}
function nextDate(dateStr){const d=new Date(dateOnly(dateStr)+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10)}
async function computeAllRows(tenantId,month){
  const {start,end}=monthRange(month);const today=getISTDateStr();const effectiveEnd=end>today?nextDate(today):end;const effectiveDates=dateRange(start,effectiveEnd);
  const employeesRes=await query(`SELECT e.*,s.schedule FROM employees e LEFT JOIN shifts s ON e.shift_id=s.id WHERE e.tenant_id=$1 AND e.status='Active'`,[tenantId]);
  const attendanceRes=await query('SELECT * FROM daily_attendance WHERE tenant_id=$1 AND work_date >= $2 AND work_date < $3',[tenantId,start,end]);
  const leaveRes=await query(`SELECT employee_id,start_date,end_date,days_count,status,leave_type FROM leave_requests WHERE tenant_id=$1 AND status='Approved' AND start_date < $3 AND end_date >= $2`,[tenantId,start,end]);
  const holidayRes=await query('SELECT holiday_date,name,paid,overtime_enabled,branch_id FROM company_holidays WHERE tenant_id=$1 AND holiday_date >= $2 AND holiday_date < $3',[tenantId,start,end]);
  const rulesRes=await query('SELECT rule_key,enabled,settings FROM company_rules WHERE tenant_id=$1 AND rule_key IN (\'salary\',\'overtime\',\'attendance\')',[tenantId]);
  const ruleMap=Object.fromEntries(rulesRes.rows.map(r=>[r.rule_key,{enabled:r.enabled,settings:r.settings||{}}]));
  const payrollRules={...(ruleMap.salary?.settings||{})};const attendanceRules={...(ruleMap.attendance?.settings||{})};const overtimeRules={...(ruleMap.overtime?.settings||{})};
  payrollRules.absenceDeduction=payrollRules.absenceDeduction!==false;payrollRules.unpaidLeaveDeduction=payrollRules.unpaidLeaveDeduction!==false;payrollRules.halfDayDeduction=payrollRules.halfDayDeduction!==false;payrollRules.missingPunchDeduction=attendanceRules.missingPunchDeduction!==false;
  overtimeRules.enabled=ruleMap.overtime?ruleMap.overtime.enabled!==false:true;
  const approvalsRes=await query('SELECT employee_id,status FROM payroll_approvals WHERE tenant_id=$1 AND period_month=$2',[tenantId,month]);const approvalByEmployee={};approvalsRes.rows.forEach(r=>approvalByEmployee[r.employee_id]=r.status);
  return employeesRes.rows.map(emp=>{const holidays=holidayRes.rows.filter(h=>!h.branch_id||String(h.branch_id)===String(emp.branch_id));return{...computeRow(emp,attendanceRes.rows.filter(a=>a.employee_id===emp.id),leaveRes.rows.filter(l=>l.employee_id===emp.id),effectiveDates,holidays,payrollRules,overtimeRules),approvalStatus:approvalByEmployee[emp.id]||'Pending'}})
}

router.get('/', async (req, res) => {
  const month = req.query.month || getISTMonthStr();
  try {
    const rows = await computeAllRows(req.tenantId, month);
    const ready = rows.filter(r => r.approvalStatus === 'Ready');
    const locked = await query('SELECT id FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2', [req.tenantId, month]);
    res.json({
      month,
      locked: locked.rows.length > 0,
      totalPayroll: ready.reduce((s, r) => s + r.finalSalary, 0),
      readyCount: ready.length,
      pendingCount: rows.length - ready.length,
      flaggedCount: rows.filter(r => r.flagged).length,
      rows,
    });
  } catch (err) {
    console.error('[Payroll Preview Error]', err);
    res.status(400).json({ error: err.message || 'Failed to compute payroll.' });
  }
});

router.put('/approve', requireRoles('owner', 'admin'), async (req, res) => {
  const { month, employeeIds, status } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(String(month || '')) || !Array.isArray(employeeIds) || !employeeIds.length) {
    return res.status(400).json({ error: 'month and a non-empty employeeIds array are required' });
  }
  if (!['Ready', 'Pending'].includes(status)) return res.status(400).json({ error: 'status must be "Ready" or "Pending"' });
  if (employeeIds.some(id => !isUuid(id))) return res.status(400).json({ error: 'employeeIds must contain valid UUIDs.' });
  if (new Set(employeeIds).size !== employeeIds.length) return res.status(400).json({ error: 'employeeIds must not contain duplicates.' });

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [req.tenantId]);

    const placeholders = employeeIds.map((_, index) => `$${index + 2}`).join(',');
    const valid = await client.query(
      `SELECT id FROM employees
       WHERE tenant_id=$1 AND status='Active' AND id IN (${placeholders})
       FOR UPDATE`,
      [req.tenantId, ...employeeIds]
    );
    if (valid.rows.length !== employeeIds.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'One or more employees are invalid for this organization.' });
    }

    for (const id of employeeIds) {
      await client.query(
        `INSERT INTO payroll_approvals(tenant_id,employee_id,period_month,status,updated_at)
         VALUES($1,$2,$3,$4,NOW())
         ON CONFLICT(tenant_id,employee_id,period_month)
         DO UPDATE SET status=$4,updated_at=NOW()`,
        [req.tenantId, id, month, status]
      );
    }

    await client.query('COMMIT');
    await audit({
      tenantId: req.tenantId,
      userId: req.user.id,
      action: 'payroll.approval.updated',
      entityType: 'payroll',
      metadata: { month, employeeIds, status },
      ipAddress: req.ip,
    });
    return res.json({ updated: employeeIds.length, status });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    console.error('[Payroll Approve Error]', err);
    return res.status(500).json({ error: 'Failed to update payroll approval status.' });
  } finally {
    if (client) client.release();
  }
});

router.post('/run', requireRoles('owner', 'admin'), async (req, res) => {
  const month = req.body?.month || getISTMonthStr();
  if (!/^\d{4}-\d{2}$/.test(String(month))) return res.status(400).json({ error: 'Invalid payroll month.' });

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');
    await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [req.tenantId]);

    const existing = await client.query(
      'SELECT id,status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 FOR UPDATE',
      [req.tenantId, month]
    );
    if (existing.rows.length && existing.rows[0].status === 'Finalized') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Payroll for this month is already finalized and locked.' });
    }

    const rows = await computeAllRows(req.tenantId, month);
    const ready = rows.filter(r => r.approvalStatus === 'Ready');
    const pending = rows.filter(r => r.approvalStatus !== 'Ready');
    if (!ready.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No payroll rows are marked Ready. Review and approve at least one employee first.' });
    }

    const total = ready.reduce((s, r) => s + r.finalSalary, 0);
    const result = await client.query(
      `INSERT INTO payroll_runs(tenant_id,period_month,total_payout,status,summary,finalized_at)
       VALUES($1,$2,$3,'Finalized',$4,NOW())
       ON CONFLICT(tenant_id,period_month)
       DO UPDATE SET total_payout=$3,summary=$4,status='Finalized',finalized_at=NOW()
       RETURNING *`,
      [req.tenantId, month, total, JSON.stringify(ready)]
    );

    await client.query('COMMIT');
    await audit({
      tenantId: req.tenantId,
      userId: req.user.id,
      action: 'payroll.finalized',
      entityType: 'payroll_run',
      entityId: result.rows[0].id,
      metadata: { month, paidCount: ready.length, pendingCount: pending.length, totalPayout: total },
      ipAddress: req.ip,
    });

    return res.json({
      payrollRun: result.rows[0],
      paidCount: ready.length,
      pendingCount: pending.length,
      pendingEmployees: pending.map(r => r.employeeName),
    });
  } catch (err) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    console.error('[Payroll Run Error]', err);
    return res.status(400).json({ error: err.message || 'Failed to run payroll.' });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
