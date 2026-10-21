const express = require('express');
const path = require('path');
const http = require('http');
const realtime = require('./services/realtime_service');
const { camelizeKeys } = require('./utils/camelize');
const dbConfig = require('./config/database');
const { seed } = require('./db/seed_saas');
const { securityHeaders, rateLimit } = require('./middleware/security');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;
realtime.init(server);
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeaders);
app.use(express.json({ limit: '5mb' }));

// Lightweight health endpoint for external uptime monitors and Render checks.
app.get('/health', (req, res) => {
  res.status(200).type('text/plain').send('OK');
});

// eSSL/ZKTeco-style ADMS terminals send plain-text HTTP requests to the
// /iclock endpoints, so this parser must run before the API JSON contract.
app.use(
  '/iclock',
  rateLimit({ windowMs: 60 * 1000, max: 1200, keyPrefix: 'adms' }),
  express.text({ type: ['text/plain', 'text/*', 'application/octet-stream'], limit: '2mb' }),
  require('./routes/adms_routes')
);

app.use('/api/v1', rateLimit({ windowMs: 60 * 1000, max: 300, keyPrefix: 'api' }));
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});
// Public domain entry point: open the sign-in page instead of serving index.html.
app.get('/', (req, res) => res.redirect(302, '/login.html'));

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/api/v1', (req, res, next) => { const originalJson = res.json.bind(res); res.json = body => originalJson(camelizeKeys(body)); next(); });
app.use('/api/v1/search', require('./routes/search_routes'));

app.use('/api/v1/auth', require('./routes/auth_routes'));
app.use('/api/v1/saas', require('./routes/saas_routes'));
app.use('/api/v1/devices', require('./routes/device_routes'));
app.use('/api/v1/employees', require('./routes/employee_routes'));
app.use('/api/v1/shifts', require('./routes/shift_routes'));
app.use('/api/v1/attendance', require('./routes/attendance_routes'));
app.use('/api/v1/calendar', require('./routes/calendar_routes'));
app.use('/api/v1/leave', require('./routes/leave_routes'));
app.use('/api/v1/rules', require('./routes/rules_routes'));
app.use('/api/v1/payroll', require('./routes/payroll_routes'));
app.use('/api/v1/reports', require('./routes/reports_routes'));
app.use('/api/v1/dashboard', require('./routes/dashboard_routes'));
app.use('/api/v1/company', require('./routes/company_routes'));
app.use('/api/v1/subscription', require('./routes/subscription_routes'));
app.use('/api/v1/branches', require('./routes/branch_routes'));
app.use('/api/v1/users', require('./routes/users_routes'));

async function startServer() {
  try {
    await dbConfig.migrate();
    if (dbConfig.isInMemory) {
      // The seed itself is guarded; local pg-mem startup must explicitly opt in.
      if (process.env.ALLOW_DESTRUCTIVE_SEED === 'true') await seed();
    }
    server.listen(PORT, () => {
      console.log('Staffivo backend running at http://localhost:' + PORT);
      console.log('[SaaS Engine] Multi-Tenant PostgreSQL & WebSocket server active.');
    });
  } catch (err) {
    console.error('[SaaS Engine] Database initialization error:', err);
    process.exitCode = 1;
  }
}
startServer();
