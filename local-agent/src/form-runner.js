const fs = require('fs');
const path = require('path');
const { DEFAULT_PAGES } = require('./qa-runner');

const MAX_FIELDS_PER_PAGE = 30;
const ACTION_DELAY_MS = 900;
const FILL_DELAY_MS = 350;

function safeName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function pause(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

function cssEscape(value) {
  return String(value).replace(/([\\"'#.:\[\],= >+~*()])/g, '\\$1');
}

function attachDiagnostics(page) {
  const consoleErrors = [], pageErrors = [], failedRequests = [], badResponses = [];
  const onConsole = msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); };
  const onPageError = err => pageErrors.push(String(err?.message || err));
  const onRequestFailed = request => failedRequests.push({ url: request.url(), method: request.method(), error: request.failure()?.errorText || 'unknown' });
  const onResponse = response => { if (response.status() >= 500) badResponses.push({ url: response.url(), status: response.status() }); };
  page.on('console', onConsole); page.on('pageerror', onPageError); page.on('requestfailed', onRequestFailed); page.on('response', onResponse);
  return { consoleErrors, pageErrors, failedRequests, badResponses, detach() {
    page.off('console', onConsole); page.off('pageerror', onPageError); page.off('requestfailed', onRequestFailed); page.off('response', onResponse);
  }};
}

async function settle(page) {
  await page.locator('body').waitFor({ state: 'visible', timeout: 10000 });
  await pause(ACTION_DELAY_MS);
}

async function login(page, baseUrl, email, password) {
  await page.goto(`${baseUrl}/login.html`, { waitUntil: 'domcontentloaded' });
  await settle(page);
  if (!page.url().endsWith('/login.html')) return;
  await page.locator('input[type="email"]').first().fill(email);
  await pause(FILL_DELAY_MS);
  await page.locator('input[type="password"]').first().fill(password);
  await pause(FILL_DELAY_MS);
  await page.getByText('Log In', { exact: true }).first().click();
  await page.waitForURL(url => !url.pathname.endsWith('/login.html'), { timeout: 15000 });
  await settle(page);
}

async function fieldInventory(page) {
  return page.locator('input,select,textarea').evaluateAll(elements => elements.map((el, index) => ({
    index, tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || null,
    name: el.getAttribute('name') || null, id: el.id || null,
    placeholder: el.getAttribute('placeholder') || null, ariaLabel: el.getAttribute('aria-label') || null,
    value: el.value || '', required: !!el.required, disabled: !!el.disabled, readOnly: !!el.readOnly,
    visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length),
    options: el.tagName.toLowerCase() === 'select' ? Array.from(el.options).map(o => ({ value: o.value, text: o.textContent.trim(), disabled: o.disabled })).slice(0, 30) : []
  })));
}

function benignValue(field) {
  if (field.tag === 'textarea') return 'ALPHA QA — not submitted';
  if (field.type === 'email') return 'qa.invalid@example.test';
  if (field.type === 'number') return '1';
  if (field.type === 'tel') return '9999999999';
  if (field.type === 'url') return 'https://example.test';
  if (field.type === 'date') return '2026-09-15';
  if (field.type === 'month') return '2026-09';
  if (field.type === 'time') return '09:00';
  if (field.type === 'search' || field.type === 'text' || !field.type) return 'ALPHA QA';
  return null;
}

function selectorFor(field) {
  if (field.id) return `#${cssEscape(field.id)}`;
  if (field.name) return `${field.tag}[name="${field.name.replace(/"/g, '\\"')}"]`;
  return `${field.tag}`;
}

async function runForms({ page, baseUrl, email, password, artifactDir, pages = DEFAULT_PAGES }) {
  fs.mkdirSync(artifactDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const diagnostics = attachDiagnostics(page);
  const results = [];
  try {
    await login(page, baseUrl, email, password);
    for (const [name, route] of pages) {
      const result = { name, route, status: 'PASS', fields: [], skipped: [] };
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await settle(page);
        const fields = await fieldInventory(page);
        const usable = fields.filter(f => f.visible && !f.disabled && !f.readOnly && (f.tag === 'select' || benignValue(f) !== null));
        for (const field of usable.slice(0, MAX_FIELDS_PER_PAGE)) {
          try {
            await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 20000 });
            await settle(page);
            const loc = page.locator(selectorFor(field)).first();
            if (!(await loc.count())) throw new Error('Field not found after reload');
            await loc.scrollIntoViewIfNeeded();
            if (field.tag === 'select') {
              const options = await loc.locator('option').evaluateAll(opts => opts.map(o => ({ value: o.value, disabled: o.disabled })).filter(o => !o.disabled && o.value !== ''));
              if (!options.length) { result.skipped.push({ field, reason: 'No selectable option' }); continue; }
              await loc.selectOption(options[0].value);
              await pause(FILL_DELAY_MS);
              const selected = await loc.inputValue();
              const screenshot = path.join(artifactDir, `${safeName(name)}-${field.index}-select.png`);
              await page.screenshot({ path: screenshot, fullPage: true });
              result.fields.push({ field, action: 'selectWithoutSubmit', status: selected === options[0].value ? 'PASS' : 'FAIL', selected, screenshot });
            } else if (field.type === 'checkbox' || field.type === 'radio') {
              result.skipped.push({ field, reason: 'Checkbox/radio skipped to avoid changing state' });
              continue;
            } else {
              const value = benignValue(field);
              await loc.fill(value);
              await pause(FILL_DELAY_MS);
              const actual = await loc.inputValue();
              const screenshot = path.join(artifactDir, `${safeName(name)}-${field.index}-fill.png`);
              await page.screenshot({ path: screenshot, fullPage: true });
              result.fields.push({ field, action: 'fillWithoutSubmit', status: actual === value ? 'PASS' : 'FAIL', value, actual, screenshot });
            }
            await pause(ACTION_DELAY_MS);
          } catch (error) {
            const screenshot = path.join(artifactDir, `${safeName(name)}-${field.index}-failure.png`);
            try { await page.screenshot({ path: screenshot, fullPage: true }); } catch (_) {}
            result.fields.push({ field, status: 'FAIL', error: error.message, screenshot });
          }
        }
        result.skipped.push(...fields.filter(f => !f.visible || f.disabled || f.readOnly || f.type === 'checkbox' || f.type === 'radio').map(field => ({ field, reason: field.disabled ? 'Disabled' : field.readOnly ? 'Read-only' : !field.visible ? 'Hidden' : 'Checkbox/radio skipped to avoid changing state' })));
        if (usable.length > MAX_FIELDS_PER_PAGE) result.skipped.push({ count: usable.length - MAX_FIELDS_PER_PAGE, reason: `Field safety cap of ${MAX_FIELDS_PER_PAGE} reached` });
      } catch (error) { result.status = 'FAIL'; result.error = error.message; }
      if (result.fields.some(f => f.status === 'FAIL')) result.status = 'FAIL';
      results.push(result);
    }
  } finally { diagnostics.detach(); }
  const finishedAt = new Date().toISOString();
  const report = {
    startedAt, finishedAt,
    pagesPassed: results.filter(r => r.status === 'PASS').length,
    pagesFailed: results.filter(r => r.status === 'FAIL').length,
    fieldsPassed: results.reduce((n, r) => n + r.fields.filter(f => f.status === 'PASS').length, 0),
    fieldsFailed: results.reduce((n, r) => n + r.fields.filter(f => f.status === 'FAIL').length, 0),
    results,
    diagnostics: { consoleErrors: diagnostics.consoleErrors, pageErrors: diagnostics.pageErrors, failedRequests: diagnostics.failedRequests, badResponses: diagnostics.badResponses }
  };
  fs.writeFileSync(path.join(artifactDir, 'forms-report.json'), JSON.stringify(report, null, 2));
  return report;
}

module.exports = { runForms };
