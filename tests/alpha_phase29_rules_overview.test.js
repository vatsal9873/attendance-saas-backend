const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rulesPage = read('public/rules.html');
const configPage = read('public/rule-config.html');
const rulesRoute = read('server/routes/rules_routes.js');
const authRoute = read('server/routes/auth_routes.js');

assert.ok(rulesPage.includes("String(me && me.role || '').trim().toLowerCase()"), 'Rules page normalizes the session role');
assert.ok(rulesPage.includes("role !== 'owner'"), 'Rules access check accepts the backend lowercase owner role');
assert.ok(configPage.includes("String(me.role||'').trim().toLowerCase()!=='owner'"), 'Rule editor normalizes the session role too');
assert.ok(authRoute.includes("res.json({user:userRes.rows[0]})"), 'The /auth/me contract returns the database user role, which is lowercase');
assert.ok(rulesPage.includes('Company rulebook overview'), 'Rules page identifies the central overview');
assert.ok(rulesPage.includes('Expand all') && rulesPage.includes('Collapse all'), 'Overview can expand or collapse every policy section');
assert.ok(rulesPage.includes('renderSettingGrid(fields, rule.settings || {})'), 'Every field in a rule is rendered with its saved value');
assert.ok(rulesPage.includes('All saved settings'), 'Expanded company rules expose all saved settings');
assert.ok(rulesPage.includes('renderShiftOverview()'), 'Shift policy schedules are included in the overview');
assert.ok(rulesPage.includes('config.start ||'), 'Shift overview displays saved start and end times');
assert.ok(rulesPage.includes('grace_period_minutes'), 'Shift overview displays the configured grace period');
assert.ok(rulesPage.includes('renderHolidayOverview()'), 'Holiday policy is included in the overview');
assert.ok(rulesPage.includes('holiday.branch_name'), 'Holiday overview displays the branch scope');
assert.ok(rulesPage.includes('holiday.overtime_enabled'), 'Holiday overview displays overtime treatment');
assert.ok(rulesPage.includes('renderLeaveOverview()'), 'Leave types are included in the overview');
assert.ok(rulesPage.includes('policy.annualAllowance'), 'Leave overview displays the annual allowance');
assert.ok(rulesPage.includes('policy.requiresApproval'), 'Leave overview displays approval behavior');
assert.ok(rulesPage.includes('policy.carryForward'), 'Leave overview displays carry-forward rules');
assert.ok(rulesPage.includes('rule-config.html?rule='), 'Each company rule retains its edit path');
assert.ok(rulesPage.includes('shift-policies.html') && rulesPage.includes('holiday-calendar.html') && rulesPage.includes('leave-types.html'), 'Each additional policy group links to its existing management page');
for (const ruleKey of ['attendance', 'overtime', 'salary', 'break', 'compliance']) {
  assert.ok(rulesRoute.includes("key:'" + ruleKey + "'"), 'Backend still defines ' + ruleKey + ' policy fields');
}

const extractInlineScripts = html =>
  [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
for (const [pageName, html] of [['Rules', rulesPage], ['Rule config', configPage]]) {
  const scripts = extractInlineScripts(html);
  assert.ok(scripts.length > 0, pageName + ' page contains an inline script');
  for (let index = 0; index < scripts.length; index++) {
    assert.doesNotThrow(() => new Function(scripts[index]), pageName + ' inline script ' + (index + 1) + ' parses');
  }
}

console.log('Phase 29 Rules overview and Owner-role regression tests passed.');
