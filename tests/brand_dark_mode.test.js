'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const stylesheetPath = path.join(__dirname, '..', 'public', 'css', 'salary-sathi-modern.css');
const css = fs.readFileSync(stylesheetPath, 'utf8');
const darkBrandRule = 'html[data-theme="dark"] .sf-brand-name{color:#f8fafc!important}';

assert.ok(css.includes('.sf-brand-name{'), 'The shared stylesheet must define the Salary Sathi brand name.');
assert.ok(css.includes(darkBrandRule), 'The Salary Sathi brand name must use a high-contrast light color in dark mode.');

console.log('Salary Sathi dark-mode brand contrast regression passed.');
