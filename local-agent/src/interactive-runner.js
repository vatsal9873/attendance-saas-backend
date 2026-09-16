const fs = require('fs');
const path = require('path');
const { DEFAULT_PAGES } = require('./qa-runner');

const MUTATING_WORDS = /\b(add|create|save|submit|update|edit|delete|remove|approve|reject|assign|unassign|import|export|logout|log out|cancel|confirm|reset|change password|disable|enable)\b/i;
const SAFE_ROLES = new Set(['button', 'link', 'tab', 'a']);

function safeName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function attachDiagnostics(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const onConsole = msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); };
  const onPageError = err => pageErrors.push(String(err?.message || err));
  const onRequestFailed = request => failedRequests.push({ url: request.url(), method: request.method(), error: request.failure()?.errorText || 'unknown' });
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);
  return { consoleErrors, pageErrors, failedRequests, detach() {
    page.off('console', onConsole); page.off('pageerror', onPageError); page.off('requestfailed', onRequestFailed);
  }};
}

async function login(page, baseUrl, email, password) {
  await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });

  // The browser context may already have a valid session from a previous QA run.
  // If /login.html redirects to a protected page, reuse that authenticated session.
  if (!page.url().endsWith('/login.html')) return;

  const emailInput = page.locator('input[type="email"]').first();
  const passwordInput = page.locator('input[type="password"]').first();
  await emailInput.waitFor({ state: 'visible', timeout: 15000 });
  await passwordInput.waitFor({ state: 'visible', timeout: 15000 });
  await emailInput.fill(email);
  await passwordInput.fill(password);
  await page.getByText('Log In', { exact: true }).first().click();
  await page.waitForURL(url => !url.pathname.endsWith('/login.html'), { timeout: 15000 });
}

async function inventory(page) {
  return page.locator('a,button,input,select,textarea,[role="button"],[role="tab"]').evaluateAll(elements => elements.map((el, index) => ({
    index,
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || el.tagName.toLowerCase(),
    text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 160),
    type: el.getAttribute('type') || null,
    href: el.getAttribute('href') || null,
    disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
    visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  })));
}

async function runInteractive({ page, baseUrl, email, password, artifactDir, pages = DEFAULT_PAGES }) {
  fs.mkdirSync(artifactDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const diagnostics = attachDiagnostics(page);
  const results = [];
  const inventories = [];

  try {
    await login(page, baseUrl, email, password);
    results.push({ name: 'Login', status: 'PASS', url: page.url() });

    for (const [name, route] of pages) {
      const pageResult = { name, route, status: 'PASS', interactions: [], skipped: [] };
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.locator('body').waitFor({ state: 'visible', timeout: 10000 });
        const items = await inventory(page);
        inventories.push({ name, route, items });

        // Reload before each safe interaction so one click cannot hide the next control.
        const candidates = items.filter(item => item.visible && !item.disabled && SAFE_ROLES.has(item.role) && item.text && !MUTATING_WORDS.test(item.text));
        const unique = [];
        const seen = new Set();
        for (const item of candidates) {
          const key = `${item.role}|${item.text}|${item.href || ''}`;
          if (!seen.has(key)) { seen.add(key); unique.push(item); }
        }

        for (let i = 0; i < unique.length; i++) {
          const item = unique[i];
          try {
            await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const locator = page.locator('a,button,[role="button"],[role="tab"]').filter({ hasText: item.text }).first();
            if (!(await locator.count())) {
              pageResult.skipped.push({ item, reason: 'Control not found after reload' });
              continue;
            }
            await locator.scrollIntoViewIfNeeded();
            const beforeUrl = page.url();
            await locator.click({ timeout: 5000 });
            await page.waitForTimeout(300);
            const screenshot = path.join(artifactDir, `${safeName(name)}-${i + 1}-${safeName(item.text)}.png`);
            await page.screenshot({ path: screenshot, fullPage: true });
            pageResult.interactions.push({ item, status: 'PASS', beforeUrl, afterUrl: page.url(), screenshot });
          } catch (error) {
            const screenshot = path.join(artifactDir, `${safeName(name)}-${i + 1}-failure.png`);
            try { await page.screenshot({ path: screenshot, fullPage: true }); } catch (_) {}
            pageResult.interactions.push({ item, status: 'FAIL', error: error.message, screenshot });
          }
        }

        pageResult.skipped.push(...items.filter(item => item.visible && (!item.text || !SAFE_ROLES.has(item.role) || MUTATING_WORDS.test(item.text) || item.disabled)).map(item => ({
          item, reason: item.disabled ? 'Disabled' : MUTATING_WORDS.test(item.text || '') ? 'Potentially mutating/destructive' : 'Not a clickable safe control'
        })));
        const screenshot = path.join(artifactDir, `${safeName(name)}-overview.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        pageResult.screenshot = screenshot;
      } catch (error) {
        pageResult.status = 'FAIL';
        pageResult.error = error.message;
        const screenshot = path.join(artifactDir, `${safeName(name)}-failure.png`);
        try { await page.screenshot({ path: screenshot, fullPage: true }); } catch (_) {}
        pageResult.screenshot = screenshot;
      }
      results.push(pageResult);
    }
  } finally {
    diagnostics.detach();
  }

  const finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(artifactDir, 'inventory.json'), JSON.stringify(inventories, null, 2));
  return {
    startedAt,
    finishedAt,
    pagesPassed: results.filter(r => r.status === 'PASS').length,
    pagesFailed: results.filter(r => r.status === 'FAIL').length,
    interactionsPassed: results.reduce((n, r) => n + r.interactions.filter(i => i.status === 'PASS').length, 0),
    interactionsFailed: results.reduce((n, r) => n + r.interactions.filter(i => i.status === 'FAIL').length, 0),
    results,
    inventoryFile: path.join(artifactDir, 'inventory.json'),
    diagnostics: { consoleErrors: diagnostics.consoleErrors, pageErrors: diagnostics.pageErrors, failedRequests: diagnostics.failedRequests }
  };
}

module.exports = { runInteractive };
