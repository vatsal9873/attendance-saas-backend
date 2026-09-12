/**
 * Attendance & Shift Calculation Engine
 * Pure business logic mapping raw punches to evaluated daily attendance
 */
const { getISTDayKey, getISTMinutesOfDay } = require('../utils/istTime');

function timeStringToMinutes(timeStr) {
  if (!timeStr) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

function getDayKey(dateObj) {
  return getISTDayKey(dateObj);
}

function evaluateDayAttendance(shift, punches, dateStr) {
  const dateObj = new Date(dateStr + 'T00:00:00Z');
  const dayKey = getDayKey(dateObj);

  const schedule = shift?.schedule || {};
  const dayRule = schedule[dayKey] || { working: false };
  const graceMinutes = shift?.grace_period_minutes || 10;

  // If no punches recorded
  if (!punches || punches.length === 0) {
    if (!dayRule.working) {
      return {
        status: 'Off',
        firstIn: null,
        lastOut: null,
        effectiveMinutes: 0,
        expectedMinutes: 0,
        overtimeMinutes: 0,
        lateMinutes: 0,
        isHalfDay: false
      };
    } else {
      return {
        status: 'Absent',
        firstIn: null,
        lastOut: null,
        effectiveMinutes: 0,
        expectedMinutes: dayRule.start && dayRule.end 
          ? Math.max(0, timeStringToMinutes(dayRule.end) - timeStringToMinutes(dayRule.start))
          : 480,
        overtimeMinutes: 0,
        lateMinutes: 0,
        isHalfDay: Boolean(dayRule.isHalfDay)
      };
    }
  }

  // Punches exist: sort chronologically
  const sorted = [...punches].sort((a, b) => new Date(a.punch_time) - new Date(b.punch_time));
  const firstPunch = sorted[0];
  const lastPunch = sorted.length > 1 ? sorted[sorted.length - 1] : sorted[0];

  const firstInDate = new Date(firstPunch.punch_time);
  const lastOutDate = new Date(lastPunch.punch_time);

  // Minutes since IST midnight — shift start/end times ("09:00" etc.) are IST wall-clock
  // values, so the comparison basis must be IST too, not the server's own UTC clock.
  const punchInMinutes = getISTMinutesOfDay(firstInDate);
  const effectiveMinutes = sorted.length > 1 
    ? Math.max(0, Math.round((lastOutDate.getTime() - firstInDate.getTime()) / (1000 * 60)))
    : 0;

  // If worked on an off day
  if (!dayRule.working) {
    return {
      status: 'Present',
      firstIn: firstPunch.punch_time,
      lastOut: sorted.length > 1 ? lastPunch.punch_time : null,
      effectiveMinutes,
      expectedMinutes: 0,
      overtimeMinutes: effectiveMinutes,
      lateMinutes: 0,
      isHalfDay: false
    };
  }

  // Scheduled working day
  const expectedStart = timeStringToMinutes(dayRule.start || '09:00');
  const expectedEnd = timeStringToMinutes(dayRule.end || '18:00');
  const expectedMinutes = Math.max(0, expectedEnd - expectedStart);

  let lateMinutes = 0;
  let status = 'Present';

  if (punchInMinutes > expectedStart + graceMinutes) {
    lateMinutes = punchInMinutes - expectedStart;
    status = 'Late';
  }

  if (dayRule.isHalfDay) {
    status = 'Half Day';
  }

  const overtimeMinutes = Math.max(0, effectiveMinutes - expectedMinutes);

  return {
    status,
    firstIn: firstPunch.punch_time,
    lastOut: sorted.length > 1 ? lastPunch.punch_time : null,
    effectiveMinutes,
    expectedMinutes,
    overtimeMinutes,
    lateMinutes,
    isHalfDay: Boolean(dayRule.isHalfDay)
  };
}

module.exports = {
  timeStringToMinutes,
  getDayKey,
  evaluateDayAttendance
};
