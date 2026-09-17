const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const compact = value => value.replace(/\s+/g, '');

const auth = read('server/middleware/auth.js');
const tenant = read('server/middleware/tenant_context.js');
const deviceAuth = read('server/middleware/device_auth.js');
const realtime = read('server/services/realtime_service.js');
const schema = read('server/db/schema.sql');
const users = read('server/routes/users_routes.js');
const authRoutes = read('server/routes/auth_routes.js');
const index = read('server/index.js');
const security = read('server/middleware/security.js');
const deviceRoutes = read('server/routes/device_routes.js');
const browserApi = read('public/js/api.js');
const browserShell = read('public/js/shell.js');
const loginPage = read('public/login.html');

assert(auth.includes('JWT_SECRET environment variable is required'));
assert(auth.includes('authVersion'));
assert(auth.includes('auth_version'));
assert(auth.includes('Session has been revoked'));
assert(auth.includes('current.is_active'));
assert(auth.includes('SESSION_COOKIE'));
assert(auth.includes('getCookie'));
assert(tenant.includes('A target tenant is required'));
assert(tenant.includes('isUuid'));
assert(!tenant.includes("req.query.tenantId;\n    if (!overrideTenantId) {\n      req.tenantId = null"));
assert(deviceAuth.includes('crypto.timingSafeEqual'));
assert(deviceAuth.includes('protectedDeviceAuth'));
assert(realtime.includes('authVersion'));
assert(realtime.includes('auth_version'));
assert(realtime.includes('origin: false'));
assert(schema.includes('auth_version INT NOT NULL DEFAULT 0'));
assert(schema.includes('CREATE TABLE IF NOT EXISTS audit_logs'));
assert(users.includes('Only an Owner can create another Owner account'));
assert(users.includes('is_active = FALSE'));
assert(compact(users).includes('auth_version=auth_version+1'));
assert(authRoutes.includes("router.post('/change-password'"));
assert(authRoutes.includes("router.post('/logout'"));
assert(authRoutes.includes('HttpOnly'));
assert(authRoutes.includes('SameSite=Strict'));
assert(compact(authRoutes).includes('auth_version=auth_version+1'));
assert(/express\.json\(\{ limit: '\d+mb' \}\)/.test(index), 'JSON body limit must remain explicitly bounded');
assert(index.includes("express.json({ limit: '5mb' }"), 'Phase 10 document upload limit should be 5mb');
assert(index.includes("app.disable('x-powered-by')"));
assert(index.includes("keyPrefix: 'api'"));
assert(security.includes('Content-Security-Policy'));
assert(security.includes("frame-ancestors 'none'"));
assert(security.includes("default-src 'self'"));
assert(browserApi.includes("credentials: 'same-origin'"));
assert(browserApi.includes('sessionStorage'));
assert(!browserApi.includes("localStorage.setItem('wc_token'"));
assert(!browserApi.includes("localStorage.setItem('wc_user'"));
assert(browserApi.includes("async function loadCurrentUser()"));
assert(browserApi.includes("const res = await fetch('/api/v1/auth/me', { credentials: 'same-origin' })"));
assert(browserApi.includes("if (res.status === 401) throw new Error('Not authenticated')"), 'Login session probe must handle a missing session without redirecting to login');
assert(!compact(browserApi).includes("asyncfunctionloadCurrentUser(){constdata=awaitget('/api/v1/auth/me')"), 'Login session probe must not reuse the redirecting authenticated request helper');
assert(browserShell.includes('loadCurrentUser'));
assert(loginPage.includes('Api.loadCurrentUser()'));
assert(loginPage.includes('credentials: \'same-origin\''));
assert(deviceRoutes.includes('...protectedDeviceAuth'));

for (const file of [
  'server/middleware/auth.js', 'server/middleware/security.js',
  'server/middleware/device_auth.js', 'server/middleware/tenant_context.js',
  'server/routes/auth_routes.js', 'server/routes/users_routes.js',
  'server/routes/device_routes.js', 'server/services/realtime_service.js',
  'server/services/audit_service.js', 'server/index.js',
  'public/js/api.js', 'public/js/shell.js', 'public/login.html'
]) {
  assert(fs.existsSync(path.join(root, file)), `Missing ${file}`);
}

console.log('Phase 4 security regression checks passed.');
