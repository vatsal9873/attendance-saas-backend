const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const shellSource = fs.readFileSync(path.join(root, 'public', 'js', 'shell.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'salary-sathi-modern.css'), 'utf8');
const attendancePage = fs.readFileSync(path.join(root, 'public', 'attendance.html'), 'utf8');
const shiftsPage = fs.readFileSync(path.join(root, 'public', 'shifts.html'), 'utf8');
const calls = [];
const dom = new JSDOM(
  '<!doctype html><html><head></head><body data-page="dashboard"><div id="app-shell"></div></body></html>',
  { url: 'https://salarysathi.co.in/dashboard.html', runScripts: 'outside-only', pretendToBeVisual: true }
);
const { window } = dom;
Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
window.Api = {
  user: () => ({ name: 'Test Owner', role: 'owner', title: 'Owner', email: 'owner@example.com' }),
  ensureSession: () => Promise.resolve({ name: 'Test Owner', role: 'owner', title: 'Owner', email: 'owner@example.com' }),
  get: async endpoint => {
    calls.push(endpoint);
    if (endpoint === '/api/v1/dashboard/summary') return { recentActivity: [] };
    if (endpoint.startsWith('/api/v1/search?')) {
      return { results: [
        { id: 'e1', type: 'employee', title: 'Alice Example', subtitle: 'EMP-001 · IT · Active', href: 'employees.html' },
        { id: 'd1', type: 'device', title: 'Alice Gate', subtitle: 'K90-001 · Fingerprint', href: 'devices.html' },
        { id: 'a1', type: 'attendance', title: 'Alice Example', subtitle: '2026-10-21 · Present', date: '2026-10-21', href: 'attendance.html' }
      ] };
    }
    throw new Error('Unexpected API request: ' + endpoint);
  }
};
window.UI = {
  escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch])
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run() {
  vm.runInContext(shellSource, dom.getInternalVMContext());
  await delay(0);

  const search = window.document.getElementById('global-search');
  const area = window.document.getElementById('global-search-area');
  const results = window.document.getElementById('global-search-results');
  const mobileToggle = window.document.getElementById('mobile-search-toggle');
  assert.ok(search, 'Search must appear even on a page without local search handlers.');
  assert.ok(area && results, 'Global search result panel must render.');
  assert.ok(mobileToggle, 'Compact toolbar must include a mobile search toggle.');
  assert.ok(search.closest('.sf-topbar-row'), 'Search should be integrated into the single toolbar row.');
  assert.equal(search.getAttribute('role'), 'combobox');
  assert.equal(search.getAttribute('aria-controls'), 'global-search-results');
  assert.ok(search.placeholder.includes('Search'), 'Use a concise cross-section placeholder.');
  assert.ok(css.includes('/* Premium compact global search — toolbar-first responsive layout */'), 'Premium toolbar search overrides should be present.');
  assert.ok(css.includes('flex-direction:row!important;'), 'Desktop toolbar should remain a single horizontal row.');
  assert.ok(css.includes('.sf-global-search-area.is-mobile-open{display:block}'), 'Mobile search should expand only when toggled.');
  assert.ok(css.includes('.sf-mobile-search-toggle{display:flex!important;'), 'Mobile toolbar must expose the search toggle.');
  assert.ok(css.includes('.sf-search-group-title'), 'Results should be grouped by section.');
  assert.ok(css.includes('html[data-theme="dark"] .sf-global-search-results'), 'Result panel should support dark mode.');
  assert.equal(area.classList.contains('is-mobile-open'), false, 'Desktop search should not require an open-state toggle.');
  assert.equal(mobileToggle.getAttribute('aria-expanded'), 'false');
  assert.ok(attendancePage.includes("let selectedDate = new URLSearchParams(window.location.search).get('date') || ''"), 'Attendance search result should retain its matching work date.');
  assert.ok(shiftsPage.includes("let shiftSearch = new URLSearchParams(window.location.search).get('globalSearch') || ''"), 'Shift destination should initialize the global search filter.');
  assert.ok(shiftsPage.includes("document.addEventListener('salary-sathi:search'"), 'Shift page should respond to the shared search event.');

  // At mobile widths the search remains collapsed until the toolbar toggle is used.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  window.dispatchEvent(new window.Event('resize'));
  assert.equal(area.classList.contains('is-mobile-open'), false, 'Mobile search should start collapsed.');
  mobileToggle.click();
  assert.equal(area.classList.contains('is-mobile-open'), true, 'Tapping the search icon should expand the mobile search panel.');
  assert.equal(mobileToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(mobileToggle.getAttribute('aria-label'), 'Close search');
  assert.equal(window.document.activeElement, search, 'Opening mobile search should move focus into the input.');

  search.value = 'Alice';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await delay(260);

  assert.ok(calls.includes('/api/v1/search?q=Alice'), 'Typing must query the global search endpoint.');
  assert.equal(results.classList.contains('hidden'), false, 'Matching results should open the dropdown.');
  assert.equal(search.getAttribute('aria-expanded'), 'true');
  assert.ok(results.querySelector('[role="group"][aria-label="Employee"]'), 'Employee results should be grouped.');
  assert.ok(results.querySelector('[role="group"][aria-label="Device"]'), 'Device results should be grouped.');
  assert.ok(results.textContent.includes('Alice Example'));
  const employeeLink = results.querySelector('a[href="/employees.html?globalSearch=Alice"]');
  assert.ok(employeeLink, 'Choosing a global result should preserve its query for the destination page.');
  const attendanceLink = results.querySelector('a[href="/attendance.html?globalSearch=Alice&date=2026-10-21"]');
  assert.ok(attendanceLink, 'Attendance links should preserve the specific work date.');

  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.ok(search.getAttribute('aria-activedescendant'), 'Arrow navigation should expose the selected result.');
  assert.ok(results.querySelector('.sf-search-result.is-active'), 'Arrow navigation should visibly highlight a result.');

  window.document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(results.classList.contains('hidden'), true, 'Clicking outside must dismiss the results.');
  assert.equal(search.getAttribute('aria-expanded'), 'false');
  assert.equal(area.classList.contains('is-mobile-open'), false, 'Clicking outside should collapse the mobile search panel.');
  assert.equal(mobileToggle.getAttribute('aria-expanded'), 'false');

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await delay(230);
  assert.equal(results.classList.contains('hidden'), true, 'Clearing search should close suggestions.');

  mobileToggle.click();
  assert.equal(area.classList.contains('is-mobile-open'), true);
  search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(area.classList.contains('is-mobile-open'), false, 'Escape should collapse an empty mobile search.');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  assert.equal(area.classList.contains('is-mobile-open'), true, 'Ctrl+K should reopen mobile search.');

  console.log('Global search UI compact toolbar/mobile toggle + results + keyboard regression: PASS');
}

run().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => dom.window.close());
