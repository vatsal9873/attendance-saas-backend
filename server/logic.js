// Pure calculation helpers used by multiple routes.

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isWithinMonth(dateStr, monthStr) {
  // dateStr: YYYY-MM-DD, monthStr: YYYY-MM
  return dateStr.startsWith(monthStr);
}

function dayKeyFor(dateInput) {
  // dateInput can be a Date object or a 'YYYY-MM-DD' string
  const d = typeof dateInput === 'string' ? new Date(dateInput + 'T00:00:00') : dateInput;
  return DAY_KEYS[d.getDay()];
}

function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Returns { working, start, end, isHalfDay, expectedMinutes } for a given shift + date.
// Falls back to a sane default (Mon-Sat 09:00-18:00, Sun off) if no shift is assigned,
// so the app never breaks for employees created before shifts existed.
function shiftDayConfig(shift, dateInput) {
  const key = dayKeyFor(dateInput);
  if (!shift || !shift.days || !shift.days[key]) {
    const working = key !== 'sun';
    return working
      ? { working: true, start: '09:00', end: '18:00', isHalfDay: false, expectedMinutes: 540 }
      : { working: false, expectedMinutes: 0 };
  }
  const cfg = shift.days[key];
  if (!cfg.working) return { working: false, expectedMinutes: 0 };
  const expectedMinutes = timeToMinutes(cfg.end) - timeToMinutes(cfg.start);
  return { working: true, start: cfg.start, end: cfg.end, isHalfDay: !!cfg.isHalfDay, expectedMinutes };
}

const GRACE_MINUTES = 10;

function computePayrollForEmployee(employee, monthAttendance, monthLeave) {
  const daysPresent = monthAttendance.filter(a => a.status === 'Present' || a.status === 'Late').length;
  const daysAbsent = monthAttendance.filter(a => a.status === 'Absent').length;
  const daysOnLeave = monthAttendance.filter(a => a.status === 'On Leave').length;
  const totalWorkingDaysLogged = monthAttendance.length;

  const perDayRate = employee.baseSalary / (totalWorkingDaysLogged || 26);

  // Overtime: sum of minutes worked beyond THAT DAY'S expected shift length (half-days
  // and off-days have their own expectedMinutes stored on the record, set at punch time).
  let overtimeMinutes = 0;
  monthAttendance.forEach(a => {
    const expected = typeof a.expectedMinutes === 'number' ? a.expectedMinutes : 480;
    if ((a.status === 'Present' || a.status === 'Late') && a.effectiveMinutes > expected) {
      overtimeMinutes += (a.effectiveMinutes - expected);
    }
  });
  const overtimeHours = overtimeMinutes / 60;
  const hourlyRate = employee.baseSalary / (totalWorkingDaysLogged || 26) / 8;
  const overtimePay = Math.round(overtimeHours * hourlyRate * 1.5);

  // Unapproved absences get deducted; approved leave (matched from leaveRequests) does not
  const approvedLeaveDays = monthLeave
    .filter(l => l.status === 'Approved')
    .reduce((sum, l) => sum + l.days, 0);
  const unpaidAbsentDays = Math.max(0, daysAbsent - approvedLeaveDays);
  const deductions = Math.round(unpaidAbsentDays * perDayRate);

  const finalSalary = Math.round(employee.baseSalary - deductions + overtimePay);

  const needsReview = daysAbsent > 2 || overtimeHours > 10;

  return {
    employeeId: employee.id,
    daysPresent,
    daysAbsent,
    daysOnLeave,
    baseSalary: employee.baseSalary,
    deductions,
    overtimePay,
    overtimeHours: Math.round(overtimeHours * 10) / 10,
    finalSalary,
    status: needsReview ? 'Needs Review' : 'Ready',
  };
}

module.exports = {
  todayStr, isWithinMonth, computePayrollForEmployee,
  DAY_KEYS, dayKeyFor, timeToMinutes, minutesToTime, shiftDayConfig, GRACE_MINUTES,
};
