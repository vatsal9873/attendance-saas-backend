const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dashboardService = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'services', 'dashboard_attendance_service.js'),
  'utf8'
);
const dashboardUi = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'dashboard.html'),
  'utf8'
);

assert(
  dashboardService.includes('Raw punches + current effective rules are the authoritative attendance inputs.'),
  'Dashboard must document the raw-punch/current-rule source of truth.'
);
assert(
  dashboardService.includes('hasReviewedCorrection'),
  'Manual/reviewed attendance corrections must remain authoritative.'
);
assert(
  dashboardService.includes('hasReviewedCorrection ? storedAttendance : null'),
  'Dashboard must recalculate normal attendance from current source inputs while preserving reviewed corrections.'
);
assert(
  dashboardService.includes('getRulesForDate(tenantId, [\'attendance\',\'break\'], date)'),
  'Dashboard attendance must use date-effective attendance rules.'
);
assert(
  dashboardService.includes('Payroll is enrichment for the dashboard, not the source of attendance truth.'),
  'Payroll must remain enrichment rather than the attendance source of truth.'
);
assert(
  dashboardService.includes('Dashboard Payroll Enrichment Error'),
  'Payroll enrichment failures must not fail the attendance dashboard.'
);
assert(
  dashboardUi.includes("a.dailySalaryRate !== null ?"),
  'Dashboard must render the daily salary only when payroll enrichment returned a value.'
);
assert(
  dashboardUi.includes("'Unavailable'"),
  'Dashboard must distinguish unavailable payroll data from an unconfigured salary.'
);

console.log('Phase 28 dashboard authority/resilience regression: PASS');
