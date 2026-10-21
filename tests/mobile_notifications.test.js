const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const shellSource = fs.readFileSync(path.join(root, 'public', 'js', 'shell.js'), 'utf8');
const styles = fs.readFileSync(path.join(root, 'public', 'css', 'salary-sathi-modern.css'), 'utf8');
const dom = new JSDOM(
  '<!doctype html><html><head></head><body data-page="dashboard"><div id="app-shell"></div></body></html>',
  { url: 'https://salarysathi.co.in/dashboard.html', runScripts: 'outside-only' }
);
const { window } = dom;
window.Api = {
  user: () => ({ name: 'Test Owner', role: 'owner', title: 'Owner', email: 'owner@example.com' }),
  ensureSession: () => Promise.resolve({ name: 'Test Owner', role: 'owner', title: 'Owner', email: 'owner@example.com' }),
  get: async path => {
    assert.equal(path, '/api/v1/dashboard/summary');
    return { recentActivity: [{ employee: 'Example Employee', status: 'Present', firstIn: '09:01' }] };
  }
};
window.UI = { escapeHtml: value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };

async function run() {
  vm.runInContext(shellSource, dom.getInternalVMContext());
  await Promise.resolve();

  const button = window.document.getElementById('notifications-btn');
  const panel = window.document.getElementById('notifications-panel');
  const list = window.document.getElementById('notifications-list');

  assert.ok(button, 'Notification button must render.');
  assert.ok(panel, 'Notification panel must render.');
  assert.equal(button.getAttribute('aria-controls'), 'notifications-panel', 'Button must point to its panel.');
  assert.equal(button.getAttribute('aria-expanded'), 'false', 'Panel starts closed.');
  assert.ok(panel.classList.contains('sf-notifications-panel'), 'Panel must use responsive notification styling.');
  assert.ok(list.classList.contains('sf-notifications-list'), 'Activity list must be independently scrollable.');

  button.click();
  assert.equal(panel.classList.contains('hidden'), false, 'Notification tap must open the panel.');
  assert.equal(button.getAttribute('aria-expanded'), 'true', 'Expanded state must be announced.');

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(list.textContent.includes('Example Employee'), 'Activity must load into the opened notification panel.');
  assert.ok(list.textContent.includes('Present'), 'Activity status must be visible.');

  window.document.getElementById('page-content').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(panel.classList.contains('hidden'), true, 'Outside click must close notifications.');
  assert.equal(button.getAttribute('aria-expanded'), 'false', 'Close state must be announced.');

  assert.ok(styles.includes('position:fixed!important'), 'Mobile panel must avoid being clipped by the button wrapper.');
  assert.ok(styles.includes('width:min(360px,calc(100vw - 16px))!important'), 'Panel width must fit the viewport.');
  assert.ok(styles.includes('max-height:calc(100dvh - 190px)'), 'Activity list must scroll within phone viewport.');
  assert.ok(styles.includes('html[data-theme="dark"] .sf-notifications-panel'), 'Panel must support dark mode.');

  console.log('Mobile notification alignment + behavior regression: PASS');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => dom.window.close());
