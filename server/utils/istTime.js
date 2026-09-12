// This backend runs on servers set to UTC (Render, like most cloud hosts, defaults to
// UTC) — but the business, its shift times ("09:00"-"18:00"), and its employees all
// operate in India Standard Time. Anywhere the code needs "what date/hour is it right
// now" for attendance purposes, it must go through these helpers instead of the plain
// UTC-based Date methods (getUTCHours, toISOString, etc.), which are IST-blind and were
// producing a ~5.5 hour skew (and, near midnight IST, a wrong calendar day too).

const IST_TIMEZONE = 'Asia/Kolkata';

// Returns { year, month, day, hour, minute } as they actually are in IST for a given
// instant, using Intl (works correctly regardless of the server process's own TZ).
function getISTParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: IST_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (type) => parts.find(p => p.type === type).value;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')) % 24, // Intl can return "24" for midnight hour with hour12:false
    minute: Number(get('minute')),
  };
}

// "YYYY-MM-DD" for the given instant, as that date actually is in IST.
function getISTDateStr(date = new Date()) {
  const { year, month, day } = getISTParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Minutes since IST midnight for the given instant — the correct basis for comparing
// against a shift's "09:00"-style start/end time, which are IST wall-clock values.
function getISTMinutesOfDay(date = new Date()) {
  const { hour, minute } = getISTParts(date);
  return hour * 60 + minute;
}

// Day-of-week key ('sun'..'sat') as it actually is in IST for the given instant/date.
function getISTDayKey(date = new Date()) {
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const { year, month, day } = getISTParts(date);
  // Construct a UTC-anchored date from the IST calendar date to safely read back the
  // weekday without any further timezone shifting.
  return days[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

// "YYYY-MM" for the given instant, in IST — used wherever a "this month" default applies.
function getISTMonthStr(date = new Date()) {
  const { year, month } = getISTParts(date);
  return `${year}-${String(month).padStart(2, '0')}`;
}

// "HH:MM" as that instant actually reads in IST — for display purposes. Explicit rather
// than relying on the server process's TZ env var, so this is correct even if that's
// ever unset or misconfigured on whatever host this runs on.
function formatISTTime(date) {
  if (!date) return null;
  const { hour, minute } = getISTParts(new Date(date));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

module.exports = { getISTParts, getISTDateStr, getISTMinutesOfDay, getISTDayKey, getISTMonthStr, formatISTTime, IST_TIMEZONE };
