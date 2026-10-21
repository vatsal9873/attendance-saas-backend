const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const routePath = path.join(root, 'server', 'routes', 'search_routes.js');
const source = fs.readFileSync(routePath, 'utf8');
const originalLoad = Module._load;
const tenantId = 'tenant-search-test';
const calls = [];
const handlers = {};
const middleware = [];

const mockRouter = {
  use(...items) { middleware.push(...items); },
  get(route, handler) { handlers[route] = handler; },
};
const verifyToken = function verifyToken() {};
const tenantContext = function tenantContext() {};

async function mockQuery(sql, params) {
  calls.push({ sql, params });
  assert.equal(params[0], tenantId, 'Every search query must be tenant-scoped.');
  assert.match(sql, /tenant_id\s*=\s*\$1/i, 'Every SQL query must include a tenant filter.');
  assert.equal(params[1], '%Alice%', 'Search text must be passed as a SQL parameter.');
  if (sql.includes('FROM daily_attendance')) {
    return { rows: [{ id: 'a1', date: '2026-10-21', status: 'Present', employee_name: 'Alice Example', emp_code: 'EMP-001' }] };
  }
  if (sql.includes('FROM leave_requests')) {
    return { rows: [{ id: 'l1', leave_type: 'Casual Leave', status: 'Pending', start_date: '2026-10-22', end_date: '2026-10-22', employee_name: 'Alice Example', emp_code: 'EMP-001' }] };
  }
  if (sql.includes('FROM devices')) {
    return { rows: [{ id: 'd1', name: 'K90 Gate', serial_number: 'K90-001', device_type: 'Fingerprint', location: 'Main Gate', status: 'online' }] };
  }
  if (sql.includes('FROM branches')) {
    return { rows: [{ id: 'b1', name: 'Alice Office', code: 'AL-01', address: 'Main Road', is_active: true }] };
  }
  if (sql.includes('FROM shifts')) {
    return { rows: [{ id: 's1', name: 'Alice Morning Shift' }] };
  }
  if (sql.includes('FROM employees')) {
    return { rows: [{ id: 'e1', name: 'Alice Example', emp_code: 'EMP-001', department: 'IT', status: 'Active' }] };
  }
  throw new Error('Unexpected search SQL: ' + sql);
}

Module._load = function(request, parent, isMain) {
  if (parent && path.resolve(parent.filename) === path.resolve(routePath)) {
    if (request === 'express') return { Router: () => mockRouter };
    if (request === '../config/database') return { query: mockQuery };
    if (request === '../middleware/auth') return { verifyToken };
    if (request === '../middleware/tenant_context') return { tenantContext };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let router;
try {
  delete require.cache[routePath];
  router = require(routePath);
} finally {
  Module._load = originalLoad;
}

function makeResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function invoke(query) {
  const req = { query: { q: query }, tenantId };
  const res = makeResponse();
  await handlers['/'](req, res);
  return res;
}

async function run() {
  assert.deepEqual(middleware, [verifyToken, tenantContext], 'The route must require authentication and tenant context.');
  assert.equal(typeof router, 'object');

  const short = await invoke('A');
  assert.equal(short.statusCode, 200);
  assert.deepEqual(short.body.results, []);
  assert.equal(calls.length, 0, 'Queries shorter than two characters must not hit the database.');

  const long = await invoke('x'.repeat(81));
  assert.equal(long.statusCode, 400, 'Long queries must be bounded.');
  assert.equal(calls.length, 0);

  const found = await invoke('Alice');
  assert.equal(found.statusCode, 200);
  assert.equal(calls.length, 6, 'Search should query all supported operational sections.');
  assert.deepEqual(new Set(found.body.results.map(item => item.type)), new Set(['employee', 'attendance', 'device', 'branch', 'leave', 'shift']));
  assert.ok(found.body.results.every(item => item.href && item.title && typeof item.subtitle === 'string'));
  assert.ok(found.body.results.some(item => item.type === 'attendance' && item.date === '2026-10-21'));
  assert.ok(found.body.results.every(item => !Object.keys(item).some(key => /salary|pay|biometricPin|bank|aadhaar|pan/i.test(key))), 'Global results must not expose sensitive salary or identity fields.');
  assert.ok(source.includes('router.use(verifyToken, tenantContext)'));
  console.log('Global search API tenant isolation + result privacy regression: PASS');
}

run().catch(err => { console.error(err); process.exitCode = 1; });
