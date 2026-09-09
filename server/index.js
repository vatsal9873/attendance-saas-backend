const express = require('express');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { signToken, requireAuth } = require('./auth');
const { todayStr, isWithinMonth, computePayrollForEmployee, dayKeyFor, timeToMinutes, shiftDayConfig, GRACE_MINUTES, DAY_KEYS } = require('./logic');

const http = require('http');
const realtime = require('./services/realtime_service');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

// Initialize Socket.io Real-time WebSocket broadcasting
realtime.init(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- MULTI-TENANT SAAS V1 API ROUTES ----------
app.use('/api/v1/auth', require('./routes/auth_routes'));
app.use('/api/v1/saas', require('./routes/saas_routes'));
app.use('/api/v1/devices', require('./routes/device_routes'));
app.use('/api/v1/employees', require('./routes/employee_routes'));
app.use('/api/v1/shifts', require('./routes/shift_routes'));
app.use('/api/v1/attendance', require('./routes/attendance_routes'));
app.use('/api/v1/leave', require('./routes/leave_routes'));

const ASSIGNABLE_ROLES = ['Owner', 'Admin', 'Manager', 'Viewer'];

// ---------- AUTH ----------
// NOTE: there is deliberately no public /api/auth/signup endpoint. New logins are
// only created by an existing Owner/Admin via Settings > Team & Access (POST /api/users).
// This is a single-company system — everyone who logs in shares the same data.

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.all('users').find(u => u.email.toLowerCase() === String(email || '').toLowerCase());
  if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  const token = signToken(user);
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, title: user.title } });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// ---------- TEAM & ACCESS (login users) ----------

app.get('/api/users', requireAuth, (req, res) => {
  const users = db.all('users').map(u => ({ id: u.id, name: u.name, email: u.email, role: u.role, title: u.title }));
  res.json({ users, total: users.length });
});

app.post('/api/users', requireAuth, (req, res) => {
  // Only an Owner or Admin can grant access to someone new.
  if (!['Owner', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only an Owner or Admin can add new logins' });
  }
  const { name, email, password, role, title } = req.body || {};
  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'name, email, password, and role are required' });
  }
  if (!ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'password must be at least 8 characters' });
  }
  const existing = db.all('users').find(u => u.email.toLowerCase() === email.toLowerCase());
  if (existing) {
    return res.status(409).json({ error: 'A login with this email already exists' });
  }
  const created = db.insert('users', {
    name, email, role, title: title || '',
    passwordHash: bcrypt.hashSync(password, 8),
  });
  res.status(201).json({ user: { id: created.id, name: created.name, email: created.email, role: created.role, title: created.title } });
});

app.put('/api/users/:id', requireAuth, (req, res) => {
  if (!['Owner', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only an Owner or Admin can change access levels' });
  }
  const { role, title } = req.body || {};
  if (role && !ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  }
  const patch = {};
  if (role) patch.role = role;
  if (title !== undefined) patch.title = title;
  const updated = db.update('users', req.params.id, patch);
  if (!updated) return res.status(404).json({ error: 'User not found' });
  res.json({ user: { id: updated.id, name: updated.name, email: updated.email, role: updated.role, title: updated.title } });
});

app.delete('/api/users/:id', requireAuth, (req, res) => {
  if (!['Owner', 'Admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Only an Owner or Admin can revoke access' });
  }
  if (Number(req.params.id) === req.user.id) {
    return res.status(400).json({ error: 'You cannot remove your own access' });
  }
  const allUsers = db.all('users');
  const target = allUsers.find(u => u.id === Number(req.params.id));
  if (!target) return res.status(404).json({ error: 'User not found' });
  const ownerCount = allUsers.filter(u => u.role === 'Owner').length;
  if (target.role === 'Owner' && ownerCount <= 1) {
    return res.status(400).json({ error: 'Cannot remove the last Owner account' });
  }
  db.remove('users', req.params.id);
  res.status(204).end();
});

// ---------- SHIFTS (time slots) ----------

function validateShiftDays(days) {
  if (!days || typeof days !== 'object') return 'days object is required';
  for (const key of DAY_KEYS) {
    const cfg = days[key];
    if (!cfg || typeof cfg.working !== 'boolean') return `days.${key}.working (true/false) is required`;
    if (cfg.working) {
      if (!/^\d{2}:\d{2}$/.test(cfg.start || '') || !/^\d{2}:\d{2}$/.test(cfg.end || '')) {
        return `days.${key} needs start and end times in HH:MM format`;
      }
      if (timeToMinutes(cfg.end) <= timeToMinutes(cfg.start)) {
        return `days.${key}.end must be after start`;
      }
    }
  }
  return null;
}

app.get('/api/shifts', requireAuth, (req, res) => {
  const shifts = db.all('shifts');
  const employees = db.all('employees');
  const withCounts = shifts.map(s => ({ ...s, assignedEmployeeCount: employees.filter(e => e.shiftId === s.id).length }));
  res.json({ shifts: withCounts, total: withCounts.length });
});

app.post('/api/shifts', requireAuth, (req, res) => {
  const { name, days } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name is required' });
  const err = validateShiftDays(days);
  if (err) return res.status(400).json({ error: err });
  const created = db.insert('shifts', { name, days });
  res.status(201).json({ shift: created });
});

app.put('/api/shifts/:id', requireAuth, (req, res) => {
  const existing = db.findById('shifts', req.params.id);
  if (!existing) return res.status(404).json({ error: 'Shift not found' });
  const { name, days } = req.body || {};
  if (days) {
    const err = validateShiftDays(days);
    if (err) return res.status(400).json({ error: err });
  }
  const patch = {};
  if (name) patch.name = name;
  if (days) patch.days = days;
  const updated = db.update('shifts', req.params.id, patch);
  res.json({ shift: updated });
});

app.delete('/api/shifts/:id', requireAuth, (req, res) => {
  const inUse = db.all('employees').filter(e => e.shiftId === Number(req.params.id));
  if (inUse.length > 0) {
    return res.status(400).json({ error: `Cannot delete: ${inUse.length} employee(s) are still assigned to this shift. Reassign them first.` });
  }
  const ok = db.remove('shifts', req.params.id);
  if (!ok) return res.status(404).json({ error: 'Shift not found' });
  res.status(204).end();
});

// ---------- DASHBOARD ----------

app.get('/api/dashboard/summary', requireAuth, (req, res) => {
  const today = todayStr();
  const employees = db.all('employees');
  const attendanceToday = db.all('attendance').filter(a => a.date === today);
  const devices = db.all('devices');
  const leave = db.all('leaveRequests');

  const present = attendanceToday.filter(a => a.status === 'Present' || a.status === 'Late').length;
  const absent = attendanceToday.filter(a => a.status === 'Absent').length;
  const late = attendanceToday.filter(a => a.status === 'Late').length;

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dayRecords = db.all('attendance').filter(a => a.date === ds);
    days.push({
      date: ds,
      label: d.toLocaleDateString('en-US', { weekday: 'short' }),
      present: dayRecords.filter(a => a.status === 'Present' || a.status === 'Late').length,
      absent: dayRecords.filter(a => a.status === 'Absent').length,
      late: dayRecords.filter(a => a.status === 'Late').length,
    });
  }

  const pendingLeave = leave.filter(l => l.status === 'Pending');
  const offlineDevices = devices.filter(d => d.status === 'Offline');

  const recentActivity = attendanceToday
    .slice()
    .sort((a, b) => (b.firstIn || '').localeCompare(a.firstIn || ''))
    .slice(0, 8)
    .map(a => {
      const emp = employees.find(e => e.id === a.employeeId);
      return { employee: emp ? emp.name : 'Unknown', status: a.status, firstIn: a.firstIn, date: a.date };
    });

  res.json({
    presentToday: present,
    absentToday: absent,
    lateToday: late,
    totalEmployees: employees.length,
    weeklyTrend: days,
    needsAttention: {
      pendingLeaveCount: pendingLeave.length,
      offlineDeviceCount: offlineDevices.length,
      offlineDevices: offlineDevices.map(d => d.name),
    },
    devices: devices.map(d => ({ id: d.id, name: d.name, status: d.status, lastSyncedAt: d.lastSyncedAt })),
    recentActivity,
  });
});

// ---------- EMPLOYEES ----------

app.get('/api/employees', requireAuth, (req, res) => {
  const { search, department, status } = req.query;
  let list = db.all('employees');
  if (search) {
    const s = search.toLowerCase();
    list = list.filter(e => e.name.toLowerCase().includes(s) || e.empCode.toLowerCase().includes(s) || e.department.toLowerCase().includes(s));
  }
  if (department && department !== 'All') list = list.filter(e => e.department === department);
  if (status && status !== 'All') list = list.filter(e => e.status === status);

  const devices = db.all('devices');
  const attendance = db.all('attendance');
  const shifts = db.all('shifts');
  const enriched = list.map(e => {
    const device = devices.find(d => d.id === e.assignedDeviceId);
    const shift = shifts.find(s => s.id === e.shiftId);
    const lastRecord = attendance.filter(a => a.employeeId === e.id && a.firstIn).sort((a, b) => b.date.localeCompare(a.date))[0];
    return { ...e, assignedDeviceName: device ? device.name : null, shiftName: shift ? shift.name : 'No shift assigned', lastCheckIn: lastRecord ? `${lastRecord.date} ${lastRecord.firstIn}` : null };
  });
  res.json({ employees: enriched, total: enriched.length });
});

app.post('/api/employees', requireAuth, (req, res) => {
  const { name, department, role, baseSalary, assignedDeviceId, email, shiftId } = req.body || {};
  if (!name || !department || !role || !baseSalary) {
    return res.status(400).json({ error: 'name, department, role, and baseSalary are required' });
  }
  const existing = db.all('employees');
  const empCode = `EMP-${String(1000 + existing.length + 1)}`;
  const created = db.insert('employees', {
    empCode, name, department, role,
    baseSalary: Number(baseSalary),
    assignedDeviceId: assignedDeviceId ? Number(assignedDeviceId) : null,
    shiftId: shiftId ? Number(shiftId) : null,
    status: 'Active',
    email: email || `${name.toLowerCase().replace(/\s+/g, '.')}@workforceclarity.demo`,
    dateJoined: todayStr(),
    leaveBalances: { sick: { total: 12, used: 0 }, casual: { total: 10, used: 0 }, paid: { total: 15, used: 0 } },
  });
  res.status(201).json({ employee: created });
});

app.put('/api/employees/:id', requireAuth, (req, res) => {
  const updated = db.update('employees', req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Employee not found' });
  res.json({ employee: updated });
});

app.delete('/api/employees/:id', requireAuth, (req, res) => {
  const ok = db.remove('employees', req.params.id);
  if (!ok) return res.status(404).json({ error: 'Employee not found' });
  res.status(204).end();
});

// ---------- DEVICES ----------

app.get('/api/devices', requireAuth, (req, res) => {
  const devices = db.all('devices');
  const attendance = db.all('attendance');
  const today = todayStr();
  const withThroughput = devices.map(d => ({
    ...d,
    todaysCheckIns: attendance.filter(a => a.deviceId === d.id && a.date === today && a.firstIn).length,
  }));
  res.json({ devices: withThroughput });
});

app.post('/api/devices', requireAuth, (req, res) => {
  const { name, location, type, serial } = req.body || {};
  if (!name || !location || !type) return res.status(400).json({ error: 'name, location and type are required' });
  const created = db.insert('devices', { name, location, type, serial: serial || `SN-${Math.floor(Math.random() * 9000 + 1000)}`, status: 'Online', lastSyncedAt: new Date().toISOString() });
  res.status(201).json({ device: created });
});

app.put('/api/devices/:id', requireAuth, (req, res) => {
  const updated = db.update('devices', req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Device not found' });
  res.json({ device: updated });
});

app.post('/api/devices/:id/punch', requireAuth, (req, res) => {
  const device = db.findById('devices', req.params.id);
  if (!device) return res.status(404).json({ error: 'Device not found' });
  const { employeeId } = req.body || {};
  const employee = db.findById('employees', employeeId);
  if (!employee) return res.status(404).json({ error: 'Employee not found' });

  const today = todayStr();
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const shift = employee.shiftId ? db.findById('shifts', employee.shiftId) : null;
  const dayConfig = shiftDayConfig(shift, today);

  let record = db.all('attendance').find(a => a.employeeId === employee.id && a.date === today);
  if (!record || !record.firstIn) {
    // No record yet, OR an existing record with no check-in (e.g. seeded as Absent/On Leave
    // for today) — either way, this punch is establishing today's actual first check-in.
    let status = 'Present';
    if (dayConfig.working) {
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      const startMinutes = timeToMinutes(dayConfig.start);
      if (nowMinutes > startMinutes + GRACE_MINUTES) status = 'Late';
    }
    const patch = {
      employeeId: employee.id, date: today, shift: shift ? shift.name : 'No shift assigned',
      deviceId: device.id, status, firstIn: timeStr, lastOut: null,
      effectiveMinutes: 0, expectedMinutes: dayConfig.expectedMinutes, isHalfDay: dayConfig.isHalfDay || false,
      correctionRequested: false, note: 'Active shift',
    };
    record = record ? db.update('attendance', record.id, patch) : db.insert('attendance', patch);
  } else if (!record.lastOut) {
    const [inH, inM] = record.firstIn.split(':').map(Number);
    const effectiveMinutes = (now.getHours() * 60 + now.getMinutes()) - (inH * 60 + inM);
    record = db.update('attendance', record.id, { lastOut: timeStr, effectiveMinutes, note: null });
  }
  db.update('devices', device.id, { lastSyncedAt: new Date().toISOString() });
  res.json({ attendance: record });
});

// ---------- ATTENDANCE ----------

app.get('/api/attendance', requireAuth, (req, res) => {
  const { date, employeeId, month, filter } = req.query;
  let list = db.all('attendance');
  if (date) list = list.filter(a => a.date === date);
  if (month) list = list.filter(a => isWithinMonth(a.date, month));
  if (employeeId) list = list.filter(a => a.employeeId === Number(employeeId));
  if (filter === 'needs-approval') list = list.filter(a => a.correctionRequested);
  if (filter === 'issues') list = list.filter(a => a.status === 'Absent' || (a.status === 'Present' && !a.lastOut && a.date !== todayStr()));

  const employees = db.all('employees');
  list = list
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(a => ({ ...a, employee: employees.find(e => e.id === a.employeeId) }));
  res.json({ attendance: list, total: list.length });
});

app.post('/api/attendance/:id/correction', requireAuth, (req, res) => {
  const { reason, proposedOut } = req.body || {};
  const updated = db.update('attendance', req.params.id, { correctionRequested: true, correctionReason: reason, proposedOut });
  if (!updated) return res.status(404).json({ error: 'Record not found' });
  res.json({ attendance: updated });
});

app.post('/api/attendance/:id/approve-correction', requireAuth, (req, res) => {
  const record = db.findById('attendance', req.params.id);
  if (!record) return res.status(404).json({ error: 'Record not found' });
  const updated = db.update('attendance', req.params.id, {
    lastOut: record.proposedOut || record.lastOut,
    correctionRequested: false,
    status: 'Present',
  });
  res.json({ attendance: updated });
});

// ---------- LEAVE ----------

app.get('/api/leave', requireAuth, (req, res) => {
  const { status, employeeId } = req.query;
  let list = db.all('leaveRequests');
  if (status && status !== 'All') list = list.filter(l => l.status === status);
  if (employeeId) list = list.filter(l => l.employeeId === Number(employeeId));
  const employees = db.all('employees');
  list = list.map(l => ({ ...l, employee: employees.find(e => e.id === l.employeeId) }));
  res.json({ leaveRequests: list, total: list.length });
});

app.post('/api/leave', requireAuth, (req, res) => {
  const { employeeId, type, startDate, endDate, days, reason } = req.body || {};
  if (!employeeId || !type || !startDate || !endDate || !days) {
    return res.status(400).json({ error: 'employeeId, type, startDate, endDate and days are required' });
  }
  const created = db.insert('leaveRequests', {
    employeeId: Number(employeeId), type, startDate, endDate, days: Number(days),
    reason: reason || '', status: 'Pending', appliedOn: todayStr(),
  });
  res.status(201).json({ leaveRequest: created });
});

function leaveBalanceKeyFor(type) {
  if (/sick/i.test(type)) return 'sick';
  if (/casual/i.test(type)) return 'casual';
  if (/paid/i.test(type)) return 'paid';
  return null;
}

app.post('/api/leave/:id/approve', requireAuth, (req, res) => {
  const request = db.findById('leaveRequests', req.params.id);
  if (!request) return res.status(404).json({ error: 'Leave request not found' });
  const updated = db.update('leaveRequests', req.params.id, { status: 'Approved' });

  const employee = db.findById('employees', request.employeeId);
  const key = leaveBalanceKeyFor(request.type);
  if (employee && key && employee.leaveBalances[key]) {
    const balances = { ...employee.leaveBalances };
    balances[key] = { ...balances[key], used: balances[key].used + request.days };
    db.update('employees', employee.id, { leaveBalances: balances });
  }
  res.json({ leaveRequest: updated });
});

app.post('/api/leave/:id/reject', requireAuth, (req, res) => {
  const updated = db.update('leaveRequests', req.params.id, { status: 'Rejected' });
  if (!updated) return res.status(404).json({ error: 'Leave request not found' });
  res.json({ leaveRequest: updated });
});

// ---------- PAYROLL ----------

app.get('/api/payroll', requireAuth, (req, res) => {
  const month = req.query.month || todayStr().slice(0, 7);
  const employees = db.all('employees');
  const attendance = db.all('attendance').filter(a => isWithinMonth(a.date, month));
  const leave = db.all('leaveRequests');

  const rows = employees.map(emp => {
    const empAttendance = attendance.filter(a => a.employeeId === emp.id);
    const empLeave = leave.filter(l => l.employeeId === emp.id);
    const calc = computePayrollForEmployee(emp, empAttendance, empLeave);
    return { ...calc, employeeName: emp.name, empCode: emp.empCode, department: emp.department };
  });

  const savedRun = db.all('payrollRuns').find(r => r.month === month);

  res.json({
    month,
    locked: !!savedRun,
    totalPayroll: rows.reduce((s, r) => s + r.finalSalary, 0),
    readyCount: rows.filter(r => r.status === 'Ready').length,
    needsReviewCount: rows.filter(r => r.status === 'Needs Review').length,
    rows,
  });
});

app.post('/api/payroll/run', requireAuth, (req, res) => {
  const month = req.body.month || todayStr().slice(0, 7);
  const employees = db.all('employees');
  const attendance = db.all('attendance').filter(a => isWithinMonth(a.date, month));
  const leave = db.all('leaveRequests');

  const entries = employees.map(emp => {
    const empAttendance = attendance.filter(a => a.employeeId === emp.id);
    const empLeave = leave.filter(l => l.employeeId === emp.id);
    return computePayrollForEmployee(emp, empAttendance, empLeave);
  });

  const existing = db.all('payrollRuns').find(r => r.month === month);
  let run;
  if (existing) {
    run = db.update('payrollRuns', existing.id, { entries, generatedOn: new Date().toISOString() });
  } else {
    run = db.insert('payrollRuns', { month, entries, generatedOn: new Date().toISOString() });
  }
  res.json({ payrollRun: run });
});

// ---------- REPORTS ----------

app.get('/api/reports/summary', requireAuth, (req, res) => {
  const { start, end, department } = req.query;
  let employees = db.all('employees');
  if (department && department !== 'All') employees = employees.filter(e => e.department === department);
  let attendance = db.all('attendance');
  if (start) attendance = attendance.filter(a => a.date >= start);
  if (end) attendance = attendance.filter(a => a.date <= end);

  const rows = employees.map(emp => {
    const empAttendance = attendance.filter(a => a.employeeId === emp.id);
    const daysPresent = empAttendance.filter(a => a.status === 'Present' || a.status === 'Late').length;
    const daysAbsent = empAttendance.filter(a => a.status === 'Absent').length;
    const daysLate = empAttendance.filter(a => a.status === 'Late').length;
    const daysLeave = empAttendance.filter(a => a.status === 'On Leave').length;
    const totalMinutes = empAttendance.reduce((s, a) => s + (a.effectiveMinutes || 0), 0);
    return {
      employeeName: emp.name, empCode: emp.empCode, department: emp.department,
      daysPresent, daysAbsent, daysLate, daysLeave,
      totalHours: Math.round((totalMinutes / 60) * 10) / 10,
    };
  });
  res.json({ rows, total: rows.length });
});

app.get('/api/reports/export.csv', requireAuth, (req, res) => {
  const { start, end, department } = req.query;
  let employees = db.all('employees');
  if (department && department !== 'All') employees = employees.filter(e => e.department === department);
  let attendance = db.all('attendance');
  if (start) attendance = attendance.filter(a => a.date >= start);
  if (end) attendance = attendance.filter(a => a.date <= end);

  const header = 'Employee,Emp Code,Department,Days Present,Days Absent,Days Late,Total Hours\n';
  const lines = employees.map(emp => {
    const empAttendance = attendance.filter(a => a.employeeId === emp.id);
    const daysPresent = empAttendance.filter(a => a.status === 'Present' || a.status === 'Late').length;
    const daysAbsent = empAttendance.filter(a => a.status === 'Absent').length;
    const daysLate = empAttendance.filter(a => a.status === 'Late').length;
    const totalMinutes = empAttendance.reduce((s, a) => s + (a.effectiveMinutes || 0), 0);
    return [emp.name, emp.empCode, emp.department, daysPresent, daysAbsent, daysLate, Math.round((totalMinutes / 60) * 10) / 10].join(',');
  });
  const csv = header + lines.join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="attendance_report.csv"');
  res.send(csv);
});

// ---------- SETTINGS ----------

app.get('/api/settings/company', requireAuth, (req, res) => {
  const company = db.all('company');
  const employees = db.all('employees');
  res.json({ company, activeStaffCount: employees.filter(e => e.status === 'Active').length });
});

app.put('/api/settings/company', requireAuth, (req, res) => {
  const data = db.load();
  data.company = { ...data.company, ...req.body };
  db.save(data);
  res.json({ company: data.company });
});

const { migrate, isInMemory } = require('./config/database');
const { seed } = require('./db/seed_saas');

server.listen(PORT, async () => {
  console.log(`Workforce Clarity app running at http://localhost:${PORT}`);
  try {
    await migrate();
    if (isInMemory) {
      await seed();
    }
    console.log('[SaaS Engine] Multi-Tenant PostgreSQL & WebSocket server active.');
  } catch (err) {
    console.error('[SaaS Engine] Database initialization error:', err);
  }
});
