const assert=require('assert');
const fs=require('fs');
const path=require('path');
const dashboard=fs.readFileSync(path.join(__dirname,'..','public','dashboard.html'),'utf8');

assert.ok(dashboard.includes("window.setInterval(refreshDashboard, 5000)"),'Dashboard must keep the 5-second live refresh.');
assert.ok(dashboard.includes("if (selectedDashboardDate !== isoToday()) return;"),'Live refresh must not overwrite a historical selected date.');
assert.ok(dashboard.includes("Api.get('/api/v1/dashboard/summary')"),'Live refresh must use the lightweight dashboard summary endpoint.');
assert.ok(!dashboard.includes("try { await load(); } finally { dashboardLoadInFlight = false; }"),'Live refresh must not reload the payroll-heavy selected-date calendar endpoint every 5 seconds.');
assert.ok(dashboard.includes("data-attendance-value"),'Attendance metric values must be patchable without rebuilding the dashboard.');
console.log('Phase 24 dashboard refresh efficiency regression: PASS');
