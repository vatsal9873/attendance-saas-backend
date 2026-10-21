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
  ensureSession: () => Promise.resolve({ name: 'Test Owner', role: 'owner', title: 'Owner', email: 'owner@example.com' })
};
window.UI = { escapeHtml: value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };

async function run() {
  vm.runInContext(shellSource, dom.getInternalVMContext());
  await Promise.resolve();

  const button = window.document.getElementById('mobile-menu-btn');
  const nav = window.document.getElementById('mobile-nav');
  const icon = window.document.getElementById('mobile-menu-icon');

  assert.ok(button, 'Mobile menu button must render.');
  assert.ok(nav, 'Mobile navigation panel must render.');
  assert.ok(nav.querySelector('nav.sf-nav[aria-label="Mobile navigation"]'), 'Mobile links must use the shared vertical navigation styles.');
  assert.equal(button.getAttribute('aria-controls'), 'mobile-nav', 'Menu button must reference its controlled panel.');
  assert.equal(button.getAttribute('aria-expanded'), 'false', 'Mobile menu must start closed.');

  button.click();
  assert.equal(nav.classList.contains('hidden'), false, 'Tapping the hamburger must open navigation.');
  assert.equal(button.getAttribute('aria-expanded'), 'true', 'Open state must be exposed to assistive technology.');
  assert.equal(button.getAttribute('aria-label'), 'Close navigation', 'Open button label must describe the close action.');
  assert.equal(icon.textContent, 'close', 'Open menu must show the close icon.');

  const employeeLink = nav.querySelector('a[href="employees.html"]');
  assert.ok(employeeLink, 'Employee navigation link must be present.');
  employeeLink.addEventListener('click', event => event.preventDefault());
  employeeLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert.equal(nav.classList.contains('hidden'), true, 'Choosing a mobile navigation link must close the panel.');
  assert.equal(button.getAttribute('aria-expanded'), 'false', 'Closed state must be exposed after selection.');

  button.click();
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(nav.classList.contains('hidden'), true, 'Escape must close the mobile navigation.');

  button.click();
  window.document.getElementById('page-content').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(nav.classList.contains('hidden'), true, 'Clicking outside the menu must close it.');

  assert.ok(styles.includes('.sf-mobile-nav .sf-nav a{min-height:48px'), 'Mobile links must have comfortable tap targets.');
  assert.ok(styles.includes('max-height:calc(100dvh - 64px)'), 'Mobile navigation must fit and scroll within the visible screen.');
  assert.ok(styles.includes('@media(max-width:360px)'), 'Very narrow screens must receive a compact header layout.');

  console.log('Mobile navigation interaction + responsive layout regression: PASS');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => dom.window.close());
