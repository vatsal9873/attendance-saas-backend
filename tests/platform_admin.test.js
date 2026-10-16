const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'platform-admin.html'), 'utf8');
const shell = fs.readFileSync(path.join(root, 'public', 'js', 'shell.js'), 'utf8');
const login = fs.readFileSync(path.join(root, 'public', 'login.html'), 'utf8');
const saas = fs.readFileSync(path.join(root, 'server', 'routes', 'saas_routes.js'), 'utf8');

const scripts = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)].map(match => match[1]);
const inline = scripts[scripts.length - 1];
assert.ok(inline, 'Platform Admin inline script exists');
assert.doesNotThrow(() => new Function(inline), 'Platform Admin inline JavaScript parses');
assert.ok(html.includes("Api.get('/api/v1/saas/tenants')"), 'Platform Admin loads tenant data through the protected API');
assert.ok(html.includes('/reset-owner-password'), 'Platform Admin calls the owner recovery endpoint');
assert.ok(html.includes('UI.escapeHtml('), 'Tenant/owner display text is escaped before rendering');
assert.ok(shell.includes("superAdminOnly: true"), 'Platform Admin navigation is explicitly role restricted');
assert.ok(shell.includes("activeRole === 'superadmin'"), 'Navigation checks the normalized SuperAdmin role');
assert.ok(login.includes("'platform-admin.html'"), 'SuperAdmin login is routed to Platform Admin');
assert.ok(saas.includes('router.use(verifyToken, requireSuperAdmin)'), 'All SaaS administration endpoints require SuperAdmin authorization');
assert.ok(saas.includes("router.post('/tenants/:id/reset-owner-password'"), 'Owner recovery endpoint exists');
assert.ok(saas.includes("role='owner' AND is_active=TRUE"), 'Recovery is limited to an active tenant owner');
assert.ok(saas.includes('auth_version=auth_version+1'), 'Recovery invalidates existing owner sessions');

console.log('Platform Admin owner-recovery checks passed.');
