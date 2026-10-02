const assert = require('assert');
const fs = require('fs');
const path = require('path');
const dashboard = fs.readFileSync(path.join(__dirname, '..', 'public', 'dashboard.html'), 'utf8');
assert.ok(dashboard.includes("window.setInterval(refreshDashboard, 5000)"), 'Dashboard must refresh attendance metrics periodically.');
assert.ok(dashboard.includes("if (dashboardLoadInFlight || document.hidden) return;"), 'Dashboard refresh must avoid overlapping/background requests.');
assert.ok(dashboard.includes("const presentToday = todayRes.rows.filter"), 'Dashboard must calculate Present from attendance rows.');
console.log('Phase 22 dashboard live attendance refresh regression: PASS');
