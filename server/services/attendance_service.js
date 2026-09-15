/**
 * Attendance & Shift Calculation Engine
 * Pure business logic mapping raw punches to evaluated daily attendance.
 */
const { getISTDayKey, getISTMinutesOfDay } = require('../utils/istTime');

function timeStringToMinutes(timeStr) {
  if (!timeStr) return 0;
  const match = /^(\d{2}):(\d{2})$/.exec(String(timeStr));
  if (!match) return 0;
  const h = Number(match[1]); const m = Number(match[2]);
  if (h > 23 || m > 59) return 0;
  return h * 60 + m;
}

function getDayKey(dateObj) { return getISTDayKey(dateObj); }

function getDayKeyFromDateStr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
}

function minutesBetweenSchedule(start, end) {
  const startMin = timeStringToMinutes(start || '09:00');
  const endMin = timeStringToMinutes(end || '18:00');
  return endMin >= startMin ? endMin - startMin : (24 * 60 - startMin) + endMin;
}

function evaluateDayAttendance(shift, punches, dateStr) {
  const schedule = shift?.schedule || {};
  const dayKey = getDayKeyFromDateStr(dateStr);
  const dayRule = schedule[dayKey] || { working: false };
  const graceMinutes = Number.isFinite(Number(shift?.grace_period_minutes)) ? Number(shift.grace_period_minutes) : 10;
  const expectedMinutes = dayRule.working
    ? (dayRule.start && dayRule.end ? minutesBetweenSchedule(dayRule.start, dayRule.end) : 480)
    : 0;

  if (!punches || punches.length === 0) {
    return { status: dayRule.working ? 'Absent' : 'Off', firstIn: null, lastOut: null, effectiveMinutes: 0,
      expectedMinutes, overtimeMinutes: 0, lateMinutes: 0, isHalfDay: Boolean(dayRule.working && dayRule.isHalfDay) };
  }

  const sorted = [...punches].sort((a, b) => new Date(a.punch_time) - new Date(b.punch_time));
  const firstPunch = sorted[0]; const lastPunch = sorted.length > 1 ? sorted[sorted.length - 1] : sorted[0];
  const firstInDate = new Date(firstPunch.punch_time); const lastOutDate = new Date(lastPunch.punch_time);
  const punchInMinutes = getISTMinutesOfDay(firstInDate);
  const effectiveMinutes = sorted.length > 1 ? Math.max(0, Math.round((lastOutDate - firstInDate) / 60000)) : 0;

  if (!dayRule.working) {
    return { status: 'Present', firstIn: firstPunch.punch_time, lastOut: sorted.length > 1 ? lastPunch.punch_time : null,
      effectiveMinutes, expectedMinutes: 0, overtimeMinutes: effectiveMinutes, lateMinutes: 0, isHalfDay: false };
  }

  const expectedStart = timeStringToMinutes(dayRule.start || '09:00');
  const isOvernight = timeStringToMinutes(dayRule.end || '18:00') < expectedStart;
  let lateMinutes = 0; let status = 'Present';
  if (!isOvernight && punchInMinutes > expectedStart + graceMinutes) { lateMinutes = punchInMinutes - expectedStart; status = 'Late'; }
  if (dayRule.isHalfDay) status = 'Half Day';

  return { status, firstIn: firstPunch.punch_time, lastOut: sorted.length > 1 ? lastPunch.punch_time : null,
    effectiveMinutes, expectedMinutes, overtimeMinutes: Math.max(0, effectiveMinutes - expectedMinutes),
    lateMinutes, isHalfDay: Boolean(dayRule.isHalfDay) };
}

module.exports = { timeStringToMinutes, getDayKey, evaluateDayAttendance };
