const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { ingestPunch } = require('../services/device_service');
const { getISTDateStr, formatISTTime, getISTMinutesOfDay } = require('../utils/istTime');
const { audit } = require('../services/audit_service');
const { evaluateDayAttendance, ensureDailyAttendanceForDate } = require('../services/attendance_service');
const { getRulesForDate } = require('../services/rules_service');
const { assertPayrollMonthUnlocked } = require('../services/payroll_lock_service');

function monthRange(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new Error('Invalid month.');
  const [y, m] = month.split('-').map(Number);
  const start = `${month}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { start, end };
}

function proposedOutDate(workDate, firstIn, proposedOut) {
  const base = new Date(`${workDate}T${proposedOut}:00+05:30`);
  if (Number.isNaN(base.getTime())) throw new Error('Invalid proposed checkout time.');
  if (!firstIn) return base;
  const proposedMinutes = Number(proposedOut.slice(0, 2)) * 60 + Number(proposedOut.slice(3, 5));
  const firstMinutes = getISTMinutesOfDay(new Date(firstIn));
  if (proposedMinutes < firstMinutes) base.setUTCDate(base.getUTCDate() + 1);
  return base;
}

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/', async (req, res) => {
  const { date, employeeId, month, filter } = req.query;
  // Always materialize the requested work date. Previously the Attendance Records
  // page could load with no date parameter and therefore return no daily rows on
  // a fresh day until another page (such as Dashboard) had materialized today.
  const candidateDate = String(date || getISTDateStr()).trim();
  // Be defensive against locale/cached-client date strings. The attendance API
  // works internally only with ISO calendar dates.
  const requestedDate = /^\d{4}-\d{2}-\d{2}$/.test(candidateDate) ? candidateDate : getISTDateStr();
  try {
    await ensureDailyAttendanceForDate(req.tenantId, requestedDate);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid attendance date.' });
  }
  const conditions = ['a.tenant_id = $1'];
  const params = [req.tenantId];
  params.push(requestedDate); conditions.push(`a.work_date = $${params.length}`);
  if (month) { const { start, end } = monthRange(month); params.push(start, end); conditions.push(`a.work_date >= $${params.length - 1} AND a.work_date < $${params.length}`); }
  if (employeeId) { params.push(employeeId); conditions.push(`a.employee_id = $${params.length}`); }
  if (filter === 'needs-approval') conditions.push('a.correction_requested = TRUE');
  if (filter === 'issues') { params.push(getISTDateStr()); conditions.push(`(a.status = 'Absent' OR (a.status IN ('Present','Late','Half Day') AND a.last_out IS NULL AND a.work_date < $${params.length}))`); }

  try {
    const result = await query(`SELECT a.*, e.name AS employee_name, e.emp_code, e.department, COALESCE(oa.status,'Pending') AS overtime_approval_status FROM daily_attendance a JOIN employees e ON e.id = a.employee_id LEFT JOIN overtime_approvals oa ON oa.tenant_id=a.tenant_id AND oa.employee_id=a.employee_id AND oa.work_date=a.work_date WHERE ${conditions.join(' AND ')} AND (e.date_joined IS NULL OR e.date_joined <= a.work_date) ORDER BY a.work_date DESC LIMIT 500`, params);
    const attendance = result.rows.map(r => ({ ...r, first_in: formatISTTime(r.first_in), last_out: formatISTTime(r.last_out), date: r.work_date instanceof Date ? r.work_date.toISOString().slice(0, 10) : String(r.work_date).slice(0, 10), employee: { name: r.employee_name, empCode: r.emp_code, department: r.department } }));
    res.json({ attendance, total: attendance.length });
  } catch (err) { console.error('[List Attendance Error]', err); res.status(500).json({ error: 'Failed to fetch attendance.' }); }
});

router.get('/:id/history', async (req,res)=>{try{const r=await query(`SELECT a.id,a.action,a.metadata,a.created_at,u.name AS changed_by_name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.tenant_id=$1 AND a.entity_type='attendance' AND a.entity_id=$2 ORDER BY a.created_at DESC`,[req.tenantId,req.params.id]);res.json({history:r.rows})}catch(err){console.error('[Attendance History Error]',err);res.status(500).json({error:'Failed to load attendance history.'})}});
router.post('/:id/manual-correction', requireRoles('owner','admin','manager'), async (req,res)=>{
  const { firstIn, lastOut, reason }=req.body||{};
  const hasFirstIn = firstIn !== undefined && firstIn !== null && String(firstIn).trim() !== '';
  const hasLastOut = lastOut !== undefined && lastOut !== null && String(lastOut).trim() !== '';
  if (!hasFirstIn && !hasLastOut) return res.status(400).json({error:'Enter a Punch In or Punch Out time to make a correction.'});
  const normalizedReason = typeof reason === 'string' ? reason.normalize('NFC').trim() : '';
  if (!normalizedReason) return res.status(400).json({error:'A correction reason is required.'});
  if (normalizedReason.length > 500) return res.status(400).json({error:'Correction reason must be 500 characters or fewer.'});
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(normalizedReason)) return res.status(400).json({error:'Correction reason contains unsupported control characters.'});
  if(hasFirstIn&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(firstIn).trim()))return res.status(400).json({error:'Punch In must be a valid 24-hour HH:MM time.'});
  if(hasLastOut&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(lastOut).trim()))return res.status(400).json({error:'Punch Out must be a valid 24-hour HH:MM time.'});
  try{
    const existing=await query('SELECT a.*,s.schedule,s.grace_period_minutes,e.branch_id FROM daily_attendance a JOIN employees e ON e.id=a.employee_id LEFT JOIN shifts s ON s.id=a.shift_id WHERE a.id=$1 AND a.tenant_id=$2',[req.params.id,req.tenantId]);
    if(!existing.rows.length)return res.status(404).json({error:'Attendance record not found.'});
    const record=existing.rows[0];const workDate=record.work_date instanceof Date?record.work_date.toISOString().slice(0,10):String(record.work_date).slice(0,10);await assertPayrollMonthUnlocked(req.tenantId,workDate);
    const toDateTime=(value,base)=>{const dt=new Date(base+'T'+String(value).trim()+':00+05:30');if(Number.isNaN(dt.getTime()))throw new Error('Invalid correction time.');return dt.toISOString()};
    const newIn=hasFirstIn?toDateTime(firstIn,workDate):record.first_in;
    const newOut=hasLastOut?proposedOutDate(workDate,newIn,lastOut.trim()).toISOString():record.last_out;
    if(newIn&&newOut&&new Date(newOut)<=new Date(newIn))return res.status(400).json({error:'Punch Out must be after Punch In.'});
    const schedule=typeof record.schedule==='string'?JSON.parse(record.schedule):(record.schedule||{});const holidayRes=await query('SELECT id,name,paid,overtime_enabled FROM company_holidays WHERE tenant_id=$1 AND holiday_date=$2::date AND (branch_id IS NULL OR branch_id=$3) ORDER BY branch_id NULLS LAST LIMIT 1',[req.tenantId,workDate,record.branch_id||null]);const rules=await getRulesForDate(req.tenantId,['attendance','break'],workDate);const settings=rules.attendance?.settings||{};const breakSettings=rules.break?.settings||{};
    const breakRes=await query('SELECT started_at,ended_at FROM attendance_breaks WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date ORDER BY started_at ASC',[req.tenantId,record.employee_id,workDate]);const breakSummary=require('../services/attendance_service').summarizeBreaks(breakRes.rows,breakSettings);const evaluated=require('../services/attendance_service').evaluateDayAttendance({schedule,grace_period_minutes:record.grace_period_minutes||10,early_leave_grace_minutes:Number(settings.earlyLeaveGraceMinutes||10)},[{punch_time:newIn,punch_type:'in'},{punch_time:newOut,punch_type:'out'}].filter(x=>x.punch_time),workDate,{holiday:holidayRes.rows[0]||null,breakSummary,breakRows:breakRes.rows},settings,breakSettings);
    const upd=await query(`UPDATE daily_attendance SET first_in=$1,last_out=$2,status=$3,effective_minutes=$4,expected_minutes=$5,overtime_minutes=$6,late_minutes=$7,early_leave_minutes=$8,is_half_day=$9,is_weekly_off=$10,is_holiday=$11,holiday_name=$12,holiday_paid=$13,week_of_month=$14,correction_requested=FALSE,correction_reviewed_by=$15,correction_reviewed_at=NOW(),correction_reason=$16,break_minutes=$17,excess_break_minutes=$18,open_break=$19,updated_at=NOW() WHERE id=$20 AND tenant_id=$21 RETURNING *`,[newIn,newOut,evaluated.status,evaluated.effectiveMinutes,evaluated.expectedMinutes,evaluated.overtimeMinutes,evaluated.lateMinutes,evaluated.earlyLeaveMinutes,evaluated.isHalfDay,evaluated.isWeeklyOff,evaluated.isHoliday,evaluated.holidayName,evaluated.holidayPaid,evaluated.weekOfMonth,req.user.id,normalizedReason,evaluated.breakMinutes,evaluated.excessBreakMinutes,evaluated.openBreak,req.params.id,req.tenantId]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'attendance.manual_correction',entityType:'attendance',entityId:req.params.id,metadata:{originalFirstIn:record.first_in,originalLastOut:record.last_out,newFirstIn:newIn,newLastOut:newOut,reason:normalizedReason,changedBy:req.user.id,changedAt:new Date().toISOString()},ipAddress:req.ip});
    res.json({attendance:upd.rows[0]});
  }catch(err){console.error('[Manual Attendance Correction Error]',err);res.status(err.statusCode||400).json({error:err.message||'Failed to correct attendance.'})}
});


router.post('/:id/correction', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { reason, proposedOut } = req.body || {};
  if (reason !== undefined && String(reason).length > 1000) return res.status(400).json({ error: 'Correction reason is too long.' });
  if (!/^\d{2}:\d{2}$/.test(String(proposedOut || '')) || Number(proposedOut.slice(0,2)) > 23 || Number(proposedOut.slice(3,5)) > 59) return res.status(400).json({ error: 'proposedOut must be a valid HH:MM time.' });
  try {
    const existing = await query('SELECT id, work_date, first_in, correction_requested FROM daily_attendance WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (!existing.rows.length) return res.status(404).json({ error: 'Record not found.' });
    if (existing.rows[0].correction_requested) return res.status(409).json({ error: 'This attendance record already has a pending correction.' });
    const workDate = existing.rows[0].work_date instanceof Date ? existing.rows[0].work_date.toISOString().slice(0, 10) : String(existing.rows[0].work_date).slice(0, 10);
    await assertPayrollMonthUnlocked(req.tenantId,workDate);
    const proposedDateTime = proposedOutDate(workDate, existing.rows[0].first_in, proposedOut);
    const result = await query(`UPDATE daily_attendance SET correction_requested = TRUE, correction_reason = $1, proposed_out = $2, correction_requested_by = $3, correction_reviewed_by = NULL, correction_reviewed_at = NULL, updated_at = NOW() WHERE id = $4 AND tenant_id = $5 AND correction_requested = FALSE RETURNING *`, [String(reason || '').trim() || null, proposedDateTime, req.user.id, req.params.id, req.tenantId]);
    if (!result.rows.length) return res.status(409).json({ error: 'Correction was already requested. Refresh and try again.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'attendance.correction_requested', entityType: 'attendance', entityId: req.params.id, metadata: { originalOut: existing.rows[0].last_out, proposedOut: proposedDateTime.toISOString(), reason: String(reason || '').trim() || null, changedAt: new Date().toISOString() }, ipAddress: req.ip });
    res.json({ attendance: result.rows[0] });
  } catch (err) { console.error('[Request Correction Error]', err); res.status(err.statusCode||400).json({ error: err.message || 'Failed to request correction.' }); }
});

router.post('/:id/approve-correction', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  try {
    const existing = await query(
      `SELECT a.*,s.schedule,s.grace_period_minutes,e.branch_id
       FROM daily_attendance a LEFT JOIN shifts s ON s.id=a.shift_id JOIN employees e ON e.id=a.employee_id
       WHERE a.id = $1 AND a.tenant_id = $2`,
      [req.params.id, req.tenantId]
    );
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Record not found.' });
    const record = existing.rows[0];
     await assertPayrollMonthUnlocked(req.tenantId,record.work_date);
    if (!record.correction_requested || !record.proposed_out) return res.status(400).json({ error: 'No pending proposed out time is available.' });
    if (record.correction_requested_by && String(record.correction_requested_by) === String(req.user.id)) return res.status(403).json({ error: 'The person who requested a correction cannot approve the same correction.' });
    const proposedOut = new Date(record.proposed_out);
    if (Number.isNaN(proposedOut.getTime())) return res.status(400).json({ error: 'Stored proposed checkout is invalid.' });
    if (record.first_in && proposedOut <= new Date(record.first_in)) return res.status(400).json({ error: 'Proposed checkout must be after check-in.' });

    const schedule = typeof record.schedule === 'string' ? JSON.parse(record.schedule) : (record.schedule || {});
    const rules=await getRulesForDate(req.tenantId,['attendance','break'],record.work_date);const attendanceSettings=rules.attendance?.settings||{};const breakSettings=rules.break?.settings||{};const breakRes=await query('SELECT started_at,ended_at FROM attendance_breaks WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date ORDER BY started_at ASC',[req.tenantId,record.employee_id,record.work_date]);const breakSummary=require('../services/attendance_service').summarizeBreaks(breakRes.rows,breakSettings);const holidayRes=await query('SELECT id,name,paid,overtime_enabled FROM company_holidays WHERE tenant_id=$1 AND holiday_date=$2::date AND (branch_id IS NULL OR branch_id=$3) ORDER BY branch_id NULLS LAST LIMIT 1',[req.tenantId,record.work_date,record.branch_id||null]);const evaluated = evaluateDayAttendance(
      { schedule, grace_period_minutes: record.grace_period_minutes || 10 },
      [
        { punch_time: record.first_in, punch_type: 'in' },
        { punch_time: proposedOut.toISOString(), punch_type: 'out' }
      ].filter(p => p.punch_time),
      record.work_date instanceof Date ? record.work_date.toISOString().slice(0, 10) : String(record.work_date).slice(0, 10),
      {holiday:holidayRes.rows[0]||null,breakSummary,breakRows:breakRes.rows},attendanceSettings,breakSettings
    );

    const result = await query(
      `UPDATE daily_attendance SET
        status = $1, first_in = COALESCE(first_in,$2), last_out = $3,
        effective_minutes = $4, expected_minutes = $5, overtime_minutes = $6, late_minutes = $7, early_leave_minutes = $8,
        is_half_day = $9, break_minutes=$10, excess_break_minutes=$11, open_break=$12, correction_requested = FALSE, correction_reviewed_by = $13,
        correction_reviewed_at = NOW(), updated_at = NOW()
       WHERE id = $14 AND tenant_id = $15 AND correction_requested = TRUE RETURNING *`,
      [
        evaluated.status, record.first_in || null, proposedOut, evaluated.effectiveMinutes, evaluated.expectedMinutes,
        evaluated.overtimeMinutes, evaluated.lateMinutes, evaluated.earlyLeaveMinutes, evaluated.isHalfDay, evaluated.breakMinutes, evaluated.excessBreakMinutes, evaluated.openBreak, req.user.id, req.params.id, req.tenantId
      ]
    );
    if (!result.rows.length) return res.status(409).json({ error: 'Correction was already processed. Refresh and try again.' });
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'attendance.correction_approved', entityType: 'attendance', entityId: req.params.id, metadata: { requestedBy: record.correction_requested_by || null, originalOut: record.last_out, newOut: proposedOut.toISOString(), reason: record.correction_reason || null, effectiveMinutes: evaluated.effectiveMinutes, overtimeMinutes: evaluated.overtimeMinutes, status: evaluated.status, changedAt: new Date().toISOString() }, ipAddress: req.ip });
    res.json({ attendance: result.rows[0] });
  } catch (err) { console.error('[Approve Correction Error]', err); res.status(err.statusCode||500).json({ error: err.message||'Failed to approve correction.' }); }
});

router.get('/daily', async (req, res) => {
  const dateStr = req.query.date || getISTDateStr();
  try {
    await ensureDailyAttendanceForDate(req.tenantId, dateStr);
    const recordsRes = await query(`SELECT a.*, e.name AS employee_name, e.emp_code, e.department, e.role, s.name AS shift_name FROM daily_attendance a JOIN employees e ON a.employee_id = e.id LEFT JOIN shifts s ON a.shift_id = s.id WHERE a.tenant_id = $1 AND a.work_date = $2 ORDER BY a.first_in ASC NULLS LAST, e.name ASC`, [req.tenantId, dateStr]);
    res.json({ date: dateStr, attendance: recordsRes.rows });
  } catch (err) { console.error('[Get Daily Attendance Error]', err); res.status(500).json({ error: 'Failed to fetch daily attendance.' }); }
});

router.get('/stats', async (req, res) => {
  const dateStr = req.query.date || getISTDateStr();
  try {
    await ensureDailyAttendanceForDate(req.tenantId, dateStr);
    const totalEmpRes = await query("SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1 AND status = 'Active'", [req.tenantId]);
    const totalEmployees = totalEmpRes.rows[0].count;
    const statsRes = await query(`SELECT COUNT(*) FILTER (WHERE status = 'Present')::int AS present_count, COUNT(*) FILTER (WHERE status = 'Late')::int AS late_count, COUNT(*) FILTER (WHERE status = 'Half Day')::int AS half_day_count, COUNT(*) FILTER (WHERE status = 'Absent')::int AS absent_count, COUNT(*) FILTER (WHERE status = 'On Leave')::int AS on_leave_count, COALESCE(SUM(overtime_minutes), 0)::int AS total_overtime_minutes FROM daily_attendance WHERE tenant_id = $1 AND work_date = $2`, [req.tenantId, dateStr]);
    const stats = statsRes.rows[0];
    res.json({ date: dateStr, totalEmployees, present: stats.present_count, late: stats.late_count, halfDay: stats.half_day_count, absent: stats.absent_count, onLeave: stats.on_leave_count, totalOvertimeMinutes: stats.total_overtime_minutes });
  } catch (err) { console.error('[Attendance Stats Error]', err); res.status(500).json({ error: 'Failed to fetch attendance stats.' }); }
});

router.get('/punches', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  try {
    const punchesRes = await query(`SELECT p.id,p.tenant_id,p.device_id,p.employee_id,p.punch_time,p.punch_type,p.verify_mode,p.external_event_id,p.created_at,
      e.name AS employee_name,e.emp_code,e.department,d.name AS device_name,d.serial_number AS device_serial
      FROM punch_logs p JOIN employees e ON p.employee_id = e.id
      LEFT JOIN devices d ON p.device_id = d.id
      WHERE p.tenant_id = $1 ORDER BY p.punch_time DESC LIMIT $2`, [req.tenantId, limit]);
    res.json(punchesRes.rows);
  } catch (err) { console.error('[Get Punches Error]', err); res.status(500).json({ error: 'Failed to fetch punch logs.' }); }
});

router.post('/manual-punch', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const { employeeId, biometricPin, punchTime, punchType = 'auto', deviceId } = req.body;
  try {
    let pin = biometricPin;
    if (!pin && employeeId) {
      const empRes = await query('SELECT biometric_pin, emp_code FROM employees WHERE id = $1 AND tenant_id = $2', [employeeId, req.tenantId]);
      if (empRes.rows.length > 0) pin = empRes.rows[0].biometric_pin || empRes.rows[0].emp_code;
    }
    if (!pin) return res.status(400).json({ error: 'employeeId or biometricPin is required.' });
    const result = await ingestPunch({ tenantId: req.tenantId, deviceId: deviceId || null, biometricPin: pin, punchTime: punchTime || new Date().toISOString(), punchType, verifyMode: 'manual_web' });
    res.status(201).json({ message: 'Manual punch recorded successfully.', ...result });
  } catch (err) { console.error('[Manual Punch Error]', err); res.status(400).json({ error: err.message }); }
});

router.get('/breaks/active', async (req, res) => {
  const dateStr = String(req.query.date || getISTDateStr());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return res.status(400).json({ error: 'Invalid date.' });
  try {
    const result = await query(
      `SELECT b.id, b.employee_id, b.work_date, b.started_at, e.name AS employee_name, e.emp_code
       FROM attendance_breaks b
       JOIN employees e ON e.id = b.employee_id
       WHERE b.tenant_id = $1 AND b.work_date = $2 AND b.ended_at IS NULL
       ORDER BY b.started_at ASC`,
      [req.tenantId, dateStr]
    );
    res.json({ breaks: result.rows.map(row => ({
      id: row.id,
      employeeId: row.employee_id,
      workDate: row.work_date,
      startedAt: row.started_at,
      employee: { name: row.employee_name, empCode: row.emp_code }
    })) });
  } catch (err) {
    console.error('[Get Active Breaks Error]', err);
    res.status(500).json({ error: 'Failed to fetch active breaks.' });
  }
});

router.post('/break/start', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const employeeId = String(req.body?.employeeId || '').trim();
  if (!employeeId) return res.status(400).json({ error: 'employeeId is required.' });
  const dateStr = getISTDateStr();

  try {
    const employeeRes = await query(
      `SELECT e.id, e.name, e.emp_code, e.status, a.status AS attendance_status, a.first_in, a.last_out
       FROM employees e
       LEFT JOIN daily_attendance a ON a.employee_id = e.id AND a.tenant_id = e.tenant_id AND a.work_date = $2
       WHERE e.id = $1 AND e.tenant_id = $3
       LIMIT 1`,
      [employeeId, dateStr, req.tenantId]
    );
    if (!employeeRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const employee = employeeRes.rows[0];
    if (employee.status !== 'Active') return res.status(400).json({ error: 'Only active employees can start a break.' });
    if (!employee.first_in || employee.last_out) return res.status(400).json({ error: 'Employee must have an active attendance session before starting a break.' });
    if (['Absent', 'On Leave', 'Off'].includes(employee.attendance_status)) return res.status(400).json({ error: 'Employee is not currently present.' });

    const ruleRow=await query("SELECT settings FROM company_rules WHERE tenant_id=$1 AND rule_key='break' LIMIT 1",[req.tenantId]);
    const breakSettings=ruleRow.rows[0]?.settings||{};
    const existing = await query(
      'SELECT id FROM attendance_breaks WHERE tenant_id = $1 AND employee_id = $2 AND ended_at IS NULL LIMIT 1',
      [req.tenantId, employeeId]
    );
    if (existing.rows.length) return res.status(409).json({ error: 'Employee is already on break.' });
    if(breakSettings.multipleBreaks===false){
      const used=await query('SELECT id FROM attendance_breaks WHERE tenant_id=$1 AND employee_id=$2 AND work_date=$3::date LIMIT 1',[req.tenantId,employeeId,dateStr]);
      if(used.rows.length)return res.status(409).json({error:'Multiple breaks are disabled by the Break Policy.'});
    }

    const result = await query(
      `INSERT INTO attendance_breaks (tenant_id, employee_id, work_date, started_at, started_by)
       VALUES ($1, $2, $3, NOW(), $4)
       RETURNING id, employee_id, work_date, started_at`,
      [req.tenantId, employeeId, dateStr, req.user.id]
    );
    await audit({
      tenantId: req.tenantId, userId: req.user.id, action: 'attendance.break_started',
      entityType: 'attendance_break', entityId: result.rows[0].id,
      metadata: { employeeId, workDate: dateStr }, ipAddress: req.ip
    });
    res.status(201).json({ break: result.rows[0] });
  } catch (err) {
    console.error('[Start Break Error]', err);
    if (err.code === '23505') return res.status(409).json({ error: 'Employee is already on break.' });
    res.status(500).json({ error: 'Failed to start break.' });
  }
});

router.post('/break/end', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const employeeId = String(req.body?.employeeId || '').trim();
  if (!employeeId) return res.status(400).json({ error: 'employeeId is required.' });

  try {
    const active = await query(
      `SELECT b.id, b.employee_id, b.work_date, b.started_at
       FROM attendance_breaks b
       JOIN employees e ON e.id = b.employee_id
       WHERE b.tenant_id = $1 AND b.employee_id = $2 AND b.ended_at IS NULL
         AND e.status = 'Active'
       ORDER BY b.started_at DESC LIMIT 1`,
      [req.tenantId, employeeId]
    );
    if (!active.rows.length) return res.status(404).json({ error: 'No active break found for this employee.' });

    const result = await query(
      `UPDATE attendance_breaks
       SET ended_at = NOW(), ended_by = $1
       WHERE id = $2 AND tenant_id = $3 AND ended_at IS NULL
       RETURNING id, employee_id, work_date, started_at, ended_at`,
      [req.user.id, active.rows[0].id, req.tenantId]
    );
    if (!result.rows.length) return res.status(409).json({ error: 'Break was already ended. Refresh and try again.' });
    await audit({
      tenantId: req.tenantId, userId: req.user.id, action: 'attendance.break_ended',
      entityType: 'attendance_break', entityId: result.rows[0].id,
      metadata: { employeeId, workDate: result.rows[0].work_date }, ipAddress: req.ip
    });
    res.json({ break: result.rows[0] });
  } catch (err) {
    console.error('[End Break Error]', err);
    res.status(500).json({ error: 'Failed to end break.' });
  }
});


router.get('/breaks', async (req,res)=>{
  const dateStr=String(req.query.date||getISTDateStr());
  const employeeId=req.query.employeeId?String(req.query.employeeId):null;
  if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(dateStr))return res.status(400).json({error:'Invalid date.'});
  try{
    const params=[req.tenantId,dateStr];let where='b.tenant_id=$1 AND b.work_date=$2::date';
    if(employeeId){params.push(employeeId);where+=' AND b.employee_id=$3';}
    const r=await query(`SELECT b.*,e.name AS employee_name,e.emp_code
      FROM attendance_breaks b JOIN employees e ON e.id=b.employee_id
      WHERE ${where} ORDER BY b.work_date DESC,b.started_at ASC`,params);
    res.json({breaks:r.rows});
  }catch(err){console.error('[Break History Error]',err);res.status(500).json({error:'Failed to fetch break history.'})}
});

router.put('/breaks/:id', requireRoles('owner','admin','manager'), async(req,res)=>{
  const endedAt=String(req.body?.endedAt||'').trim(),reason=String(req.body?.reason||'').trim();
  if(!/^([01]\\d|2[0-3]):[0-5]\\d$/.test(endedAt))return res.status(400).json({error:'endedAt must be HH:MM.'});
  if(!reason)return res.status(400).json({error:'A correction reason is required.'});
  try{
    const r=await query('SELECT * FROM attendance_breaks WHERE id=$1 AND tenant_id=$2',[req.params.id,req.tenantId]);
    if(!r.rows.length)return res.status(404).json({error:'Break not found.'});
    const row=r.rows[0],workDate=row.work_date instanceof Date?row.work_date.toISOString().slice(0,10):String(row.work_date).slice(0,10);await assertPayrollMonthUnlocked(req.tenantId,workDate);
    const ended=new Date(workDate+'T'+endedAt+':00+05:30');
    if(Number.isNaN(ended.getTime())||ended<=new Date(row.started_at))return res.status(400).json({error:'Break end must be after its start.'});
    const upd=await query('UPDATE attendance_breaks SET ended_at=$1,ended_by=$2 WHERE id=$3 AND tenant_id=$4 RETURNING *',[ended.toISOString(),req.user.id,req.params.id,req.tenantId]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'attendance.break_corrected',entityType:'attendance_break',entityId:req.params.id,metadata:{originalEndedAt:row.ended_at,newEndedAt:ended.toISOString(),reason,changedAt:new Date().toISOString()},ipAddress:req.ip});
    await ensureDailyAttendanceForDate(req.tenantId,workDate);
    res.json({break:upd.rows[0]});
  }catch(err){console.error('[Break Correction Error]',err);res.status(err.statusCode||400).json({error:err.message||'Failed to correct break.'})}
});

router.post('/overtime/:id/approve', requireRoles('owner','admin','manager'), async(req,res)=>{
  try{
    const r=await query('SELECT a.*,e.name AS employee_name FROM daily_attendance a JOIN employees e ON e.id=a.employee_id WHERE a.id=$1 AND a.tenant_id=$2',[req.params.id,req.tenantId]);
    if(!r.rows.length)return res.status(404).json({error:'Attendance record not found.'});
    const row=r.rows[0];await assertPayrollMonthUnlocked(req.tenantId,row.work_date);const minutes=Number(row.overtime_minutes||0);
    const updated=await query(`INSERT INTO overtime_approvals(tenant_id,employee_id,work_date,overtime_minutes,status,reason,approved_by,approved_at,updated_at)
      VALUES($1,$2,$3,$4,'Approved',$5,$6,NOW(),NOW())
      ON CONFLICT(tenant_id,employee_id,work_date) DO UPDATE SET overtime_minutes=$4,status='Approved',reason=$5,approved_by=$6,approved_at=NOW(),updated_at=NOW()
      RETURNING *`,[req.tenantId,row.employee_id,row.work_date,minutes,String(req.body?.reason||'Approved by manager').slice(0,500),req.user.id]);
    await audit({tenantId:req.tenantId,userId:req.user.id,action:'overtime.approved',entityType:'attendance',entityId:row.id,metadata:{workDate:row.work_date,overtimeMinutes:minutes},ipAddress:req.ip});
    res.json({approval:updated.rows[0]});
  }catch(err){console.error('[Overtime Approval Error]',err);res.status(err.statusCode||500).json({error:err.message||'Failed to approve overtime.'})}
});

module.exports = router;
