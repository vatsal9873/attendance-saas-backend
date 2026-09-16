const fs = require('fs');
const path = require('path');

const DEFAULT_PAGES = [
  ['Dashboard', '/dashboard.html'],
  ['Employees', '/employees.html'],
  ['Shifts', '/shifts.html'],
  ['Devices', '/devices.html'],
  ['Attendance', '/attendance.html'],
  ['Leave', '/leave.html'],
  ['Reports', '/reports.html'],
  ['Payroll', '/payroll.html'],
  ['Settings', '/settings.html']
];

function safeName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function attachDiagnostics(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  const onConsole = msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  };
  const onPageError = err => pageErrors.push(String(err && err.message ? err.message : err));
  const onRequestFailed = request => {
    failedRequests.push({ url: request.url(), method: request.method(), error: request.failure()?.errorText || 'unknown' });
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);

  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    detach() {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
      page.off('requestfailed', onRequestFailed);
    }
  };
}

async function login(page, baseUrl, email, password) {
  await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
  const emailInput = page.locator('input[type="email"]').first();
  const passwordInput = page.locator('input[type="password"]').first();
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await page.getByText('Log In', { exact: true }).first().click();
  await page.waitForURL(url => !url.pathname.endsWith('/login.html'), { timeout: 15000 });
}

async function runSmoke({ page, baseUrl, email, password, artifactDir, pages = DEFAULT_PAGES }) {
  fs.mkdirSync(artifactDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const diagnostics = attachDiagnostics(page);
  const results = [];

  try {
    await login(page, baseUrl, email, password);
    results.push({ name: 'Login', status: 'PASS', url: page.url() });

    for (const [name, route] of pages) {
      const started = Date.now();
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.locator('body').waitFor({ state: 'visible', timeout: 10000 });
        const title = await page.title();
        const text = (await page.locator('body').innerText()).slice(0, 1000);
        const screenshot = path.join(artifactDir, `${safeName(name)}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        results.push({ name, status: 'PASS', url: page.url(), title, ms: Date.now() - started, screenshot, preview: text });
      } catch (error) {
        const screenshot = path.join(artifactDir, `${safeName(name)}-failure.png`);
        try { await page.screenshot({ path: screenshot, fullPage: true }); } catch (_) {}
        results.push({ name, status: 'FAIL', url: page.url(), ms: Date.now() - started, error: error.message, screenshot });
      }
    }
  } finally {
    diagnostics.detach();
  }

  const finishedAt = new Date().toISOString();
  return {
    startedAt,
    finishedAt,
    passed: results.filter(r => r.status === 'PASS').length,
    failed: results.filter(r => r.status === 'FAIL').length,
    results,
    diagnostics: {
      consoleErrors: diagnostics.consoleErrors,
      pageErrors: diagnostics.pageErrors,
      failedRequests: diagnostics.failedRequests
    }
  };
}

module.exports = { runSmoke, DEFAULT_PAGES, attachDiagnostics };
