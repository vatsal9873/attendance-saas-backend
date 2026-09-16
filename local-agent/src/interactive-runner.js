const fs = require('fs');
const path = require('path');
const { DEFAULT_PAGES } = require('./qa-runner');

// Buttons/links matching these words are not safe to click during generic QA.
// Generic QA must never change production/demo data accidentally.
const MUTATING_WORDS = /\b(add|create|save|submit|update|edit|delete|remove|approve|reject|assign|unassign|import|logout|log out|reset|change password|disable|enable|deactivate|archive|restore|revoke|rotate|punch|check in|check out|mark (back )?online|mark (back )?offline|run payroll|apply leave|fix missing|confirm|activate|cancel)\b/i;
const SAFE_ROLES = new Set(['button', 'link', 'tab', 'a']);
const MAX_INTERACTIONS_PER_PAGE = 40;
const ACTION_DELAY_MS = 1000;
const FILL_DELAY_MS = 400;

function safeName(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function pause(ms = ACTION_DELAY_MS) {
  await new Promise(resolve => setTimeout(resolve, ms));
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
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);
  }};
}

async function login(page, baseUrl, email, password) {
  await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
  await pause(ACTION_DELAY_MS);
  if (!page.url().endsWith('/login.html')) return;

  const emailInput = page.locator('input[type="email"]').first();
  const passwordInput = page.locator('input[type="password"]').first();
  await emailInput.waitFor({ state: 'visible', timeout: 15000 });
  await passwordInput.waitFor({ state: 'visible', timeout: 15000 });
  await emailInput.fill(email);
  await pause(FILL_DELAY_MS);
  await passwordInput.fill(password);
  await pause(FILL_DELAY_MS);
  await page.getByText('Log In', { exact: true }).first().click();
  await page.waitForURL(url => !url.pathname.endsWith('/login.html'), { timeout: 15000 });
  await pause(ACTION_DELAY_MS);
}

async function inventory(page) {
  return page.locator('a,button,input,select,textarea,[role="button"],[role="tab"]').evaluateAll(elements => elements.map((el, index) => ({
    index,
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute('role') || el.tagName.toLowerCase(),
    text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 160),
    ariaLabel: el.getAttribute('aria-label') || null,
    type: el.getAttribute('type') || null,
    href: el.getAttribute('href') || null,
    disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
    visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  })));
}

function locatorForItem(page, item) {
  if (item.tag === 'a' && item.href) {
    return page.locator(`a[href="${item.href.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`).first();
  }

  if (item.tag === 'button' || item.role === 'button') {
    if (item.ariaLabel) return page.getByRole('button', { name: item.ariaLabel, exact: true }).first();
    return page.getByRole('button', { name: item.text, exact: false }).first();
  }

  if (item.role === 'tab') {
    if (item.ariaLabel) return page.getByRole('tab', { name: item.ariaLabel, exact: true }).first();
    return page.getByRole('tab', { name: item.text, exact: false }).first();
  }

  return page.getByText(item.text, { exact: false }).first();
}

async function waitForUiToSettle(page) {
  await page.locator('body').waitFor({ state: 'visible', timeout: 10000 });
  await pause(ACTION_DELAY_MS);
}

async function runInteractive({ page, baseUrl, email, password, artifactDir, pages = DEFAULT_PAGES }) {
  fs.mkdirSync(artifactDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const diagnostics = attachDiagnostics(page);
  const results = [];
  const inventories = [];

  try {
    await login(page, baseUrl, email, password);
    results.push({ name: 'Login', status: 'PASS', url: page.url(), interactions: [], skipped: [] });

    for (const [name, route] of pages) {
      const pageResult = { name, route, status: 'PASS', interactions: [], skipped: [] };
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await waitForUiToSettle(page);
        const items = await inventory(page);
        inventories.push({ name, route, items });

        const candidates = items.filter(item =>
          item.visible &&
          !item.disabled &&
          SAFE_ROLES.has(item.role) &&
          item.text &&
          !MUTATING_WORDS.test(item.text)
        );

        const unique = [];
        const seen = new Set();
        for (const item of candidates) {
          const key = `${item.role}|${item.tag}|${item.text}|${item.href || ''}|${item.ariaLabel || ''}`;
          if (!seen.has(key)) {
            seen.add(key);
            unique.push(item);
          }
        }

        const capped = unique.slice(0, MAX_INTERACTIONS_PER_PAGE);
        if (unique.length > MAX_INTERACTIONS_PER_PAGE) {
          pageResult.skipped.push({ count: unique.length - MAX_INTERACTIONS_PER_PAGE, reason: `Interaction safety cap of ${MAX_INTERACTIONS_PER_PAGE} reached` });
        }

        for (let i = 0; i < capped.length; i++) {
          const item = capped[i];
          try {
            await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await waitForUiToSettle(page);
            const locator = locatorForItem(page, item);
            if (!(await locator.count())) {
              pageResult.interactions.push({ item, status: 'FAIL', error: 'Control not found after reload' });
              await pause(ACTION_DELAY_MS);
              continue;
            }
            await locator.scrollIntoViewIfNeeded();
            const beforeUrl = page.url();
            await locator.click({ timeout: 5000 });
            await waitForUiToSettle(page);
            const screenshot = path.join(artifactDir, `${safeName(name)}-${i + 1}-${safeName(item.text)}.png`);
            await page.screenshot({ path: screenshot, fullPage: true });
            pageResult.interactions.push({ item, status: 'PASS', beforeUrl, afterUrl: page.url(), screenshot });
          } catch (error) {
            const screenshot = path.join(artifactDir, `${safeName(name)}-${i + 1}-failure.png`);
            try { await page.screenshot({ path: screenshot, fullPage: true }); } catch (_) {}
            pageResult.interactions.push({ item, status: 'FAIL', error: error.message, screenshot });
          }
          await pause(ACTION_DELAY_MS);
        }

        pageResult.skipped.push(...items.filter(item =>
          item.visible &&
          (!item.text || !SAFE_ROLES.has(item.role) || MUTATING_WORDS.test(item.text) || item.disabled)
        ).map(item => ({
          item,
          reason: item.disabled
            ? 'Disabled'
            : MUTATING_WORDS.test(item.text || '')
              ? 'Potentially mutating/destructive'
              : 'Not a clickable safe control'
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
    interactionsPassed: results.reduce((n, r) => n + (r.interactions || []).filter(i => i.status === 'PASS').length, 0),
    interactionsFailed: results.reduce((n, r) => n + (r.interactions || []).filter(i => i.status === 'FAIL').length, 0),
    results,
    inventoryFile: path.join(artifactDir, 'inventory.json'),
    diagnostics: { consoleErrors: diagnostics.consoleErrors, pageErrors: diagnostics.pageErrors, failedRequests: diagnostics.failedRequests }
  };
}

module.exports = { runInteractive };
