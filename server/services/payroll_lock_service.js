const { query } = require('../config/database');

function dateOnly(value) {
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw Object.assign(new Error('A valid ISO work date is required.'), { statusCode: 400 });
  }
  return text;
}
function monthKey(value) { return dateOnly(value).slice(0, 7); }

async function assertPayrollMonthUnlocked(tenantId, date, executor = query) {
  const month = monthKey(date);
  const result = await executor(
    "SELECT status FROM payroll_runs WHERE tenant_id=$1 AND period_month=$2 AND status='Finalized' LIMIT 1",
    [tenantId, month]
  );
  if (result.rows.length) {
    throw Object.assign(
      new Error(`Payroll for ${month} is finalized and locked. Use a payroll adjustment in an open period for post-finalization changes.`),
      { statusCode: 409, payrollMonth: month }
    );
  }
  return month;
}

async function assertPayrollRangeUnlocked(tenantId, startValue, endValue, executor = query) {
  const start = dateOnly(startValue);
  const end = dateOnly(endValue);
  if (end < start) throw Object.assign(new Error('Invalid date range.'), { statusCode: 400 });
  let cursor = new Date(`${start.slice(0, 7)}-01T12:00:00Z`);
  const finalMonth = end.slice(0, 7);
  while (cursor.toISOString().slice(0, 7) <= finalMonth) {
    await assertPayrollMonthUnlocked(tenantId, cursor.toISOString().slice(0, 10), executor);
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
}

module.exports = { assertPayrollMonthUnlocked, assertPayrollRangeUnlocked, monthKey };
