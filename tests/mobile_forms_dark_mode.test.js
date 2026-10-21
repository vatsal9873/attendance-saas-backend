const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'salary-sathi-modern.css'), 'utf8');
const leave = fs.readFileSync(path.join(root, 'public', 'leave.html'), 'utf8');
const shifts = fs.readFileSync(path.join(root, 'public', 'shifts.html'), 'utf8');
const dashboard = fs.readFileSync(path.join(root, 'public', 'dashboard.html'), 'utf8');

function run() {
  assert.ok(leave.includes('sf-titlebar leave-titlebar'), 'Leave page must use a responsive title/actions layout.');
  assert.ok(leave.includes('leave-actions'), 'Leave actions must be contained in a responsive action group.');
  assert.ok(leave.includes('sf-primary-btn leave-apply-btn'), 'Apply Leave must use the shared primary button styling.');
  assert.ok(css.includes('.leave-titlebar .leave-actions>*{width:100%;min-width:0;justify-content:center}'), 'On phones, Leave actions must fit the container.');

  assert.ok(shifts.includes('shift-time-field shift-start-field'), 'Shift From time must use the aligned time-field wrapper.');
  assert.ok(shifts.includes('shift-time-label" for="shift-start-'), 'Shift From time must have a visible accessible label.');
  assert.ok(shifts.includes('shift-time-field shift-end-field'), 'Shift To time must use the aligned time-field wrapper.');
  assert.ok(css.includes('grid-template-areas:"day start sep end half"'), 'Desktop shift controls must align in stable columns.');
  assert.ok(css.includes('grid-template-areas:"day day half" "start sep end"'), 'Shift time fields must stack cleanly on phones.');

  assert.ok(dashboard.includes('class="sf-stat-card text-left w-full'), 'Dashboard counts must use the shared stat card.');
  assert.ok(css.includes('html[data-theme="dark"] .sf-stat-card'), 'Dark mode must override the white stat-card surface.');
  assert.ok(css.includes('html[data-theme="dark"] tbody tr{background:var(--sf-surface)!important;color:var(--sf-text)!important}'), 'Dark-mode data rows must not stay white.');
  assert.ok(css.includes('html[data-theme="dark"] .bg-emerald-50'), 'Dark mode must style semantic status surfaces.');
  assert.ok(css.includes('html[data-theme="dark"] .text-amber-700'), 'Dark mode must style semantic text colors.');
  assert.ok(css.includes('html[data-theme="dark"] option{background:#111b2b;color:#e7edf7}'), 'Dropdown options must remain readable in dark mode.');

  console.log('Mobile Leave actions + Shift time alignment + shared dark-mode regression: PASS');
}

run();
