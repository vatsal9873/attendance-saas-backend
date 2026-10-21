const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const attendance = fs.readFileSync(path.join(root, 'public', 'attendance.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'salary-sathi-modern.css'), 'utf8');

assert.ok(attendance.includes('class="attendance-page-header'), 'Attendance heading should use the responsive page header.');
assert.ok(attendance.includes('class="attendance-header-actions"'), 'Date and export controls should be grouped in one responsive action area.');
assert.ok(attendance.includes('class="attendance-date-input'), 'Date selector should use responsive width styling.');
assert.ok(attendance.includes('class="attendance-export-btn'), 'CSV/PDF export buttons should share consistent button sizing.');
assert.ok(attendance.includes('id="attendance-csv-btn"') && attendance.includes('onclick="exportAttendanceCsv()"'), 'CSV export handler and ID must remain unchanged.');
assert.ok(attendance.includes('id="attendance-pdf-btn"') && attendance.includes('onclick="exportAttendancePdf()"'), 'PDF export handler and ID must remain unchanged.');
assert.ok(css.includes('.attendance-header-actions{'), 'Desktop header actions must be explicitly laid out.');
assert.ok(css.includes('@media(max-width:760px)'), 'Mobile header actions must switch to a responsive layout.');
assert.ok(css.includes('.attendance-page-heading{flex:0 1 auto;width:100%;height:auto;min-height:0}'), 'Mobile heading must not retain the desktop flex-basis and create a large vertical gap.');
assert.ok(css.includes('grid-template-columns:minmax(0,1fr) minmax(0,1fr)'), 'Mobile export buttons must share an equal-width row.');
assert.ok(css.includes('grid-column:1 / -1'), 'The date picker must take its own full-width mobile row.');
assert.ok(css.includes('html[data-theme="dark"] .attendance-export-btn'), 'Export controls should remain visible in dark mode.');
console.log('Attendance mobile date/export layout regression: PASS');
