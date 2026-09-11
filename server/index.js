const express = require('express');
const path = require('path');
const http = require('http');
const realtime = require('./services/realtime_service');
const { camelizeKeys } = require('./utils/camelize');
const dbConfig = require('./config/database');
const { seed } = require('./db/seed_saas');

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

// Initialize Socket.io real-time broadcasting
realtime.init(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// Every /api/v1/* response gets its Postgres snake_case columns converted to the
// camelCase the frontend expects — applied once here rather than in every route file.
app.use('/api/v1', (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => originalJson(camelizeKeys(body));
  next();
});

// ---------- MULTI-TENANT SAAS V1 API ----------
app.use('/api/v1/auth', require('./routes/auth_routes'));
app.use('/api/v1/saas', require('./routes/saas_routes'));
app.use('/api/v1/devices', require('./routes/device_routes'));
app.use('/api/v1/employees', require('./routes/employee_routes'));
app.use('/api/v1/shifts', require('./routes/shift_routes'));
app.use('/api/v1/attendance', require('./routes/attendance_routes'));
app.use('/api/v1/leave', require('./routes/leave_routes'));
app.use('/api/v1/payroll', require('./routes/payroll_routes'));
app.use('/api/v1/reports', require('./routes/reports_routes'));
app.use('/api/v1/dashboard', require('./routes/dashboard_routes'));
app.use('/api/v1/company', require('./routes/company_routes'));
app.use('/api/v1/users', require('./routes/users_routes'));

server.listen(PORT, async () => {
  console.log(`Workforce Clarity backend running at http://localhost:${PORT}`);
  try {
    await dbConfig.migrate();
    // isInMemory is only known for certain AFTER migrate() has forced a connection —
    // accessed live here (not destructured earlier) so it reflects the real state.
    if (dbConfig.isInMemory) {
      await seed();
    }
    console.log('[SaaS Engine] Multi-Tenant PostgreSQL & WebSocket server active.');
  } catch (err) {
    console.error('[SaaS Engine] Database initialization error:', err);
  }
});
