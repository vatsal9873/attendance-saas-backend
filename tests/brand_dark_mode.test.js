'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const stylesheetPath = path.join(__dirname, '..', 'public', 'css', 'salary-sathi-modern.css');
const css = fs.readFileSync(stylesheetPath, 'utf8');
const darkBrandRule = css.match(/html\\[data-theme=["']dark["']\\]\\s+\\.sf-brand-name\\s*\\{([^}]*)\\}/i);

assert.ok(darkBrandRule, 'A dark-mode rule must target the Salary Sathi brand name.');
assert.match(darkBrandRule[1], /color\\s*:\\s*#f8fafc\\s*!important/i, 'The brand name must use a high-contrast light color in dark mode.');

console.log('Salary Sathi dark-mode brand contrast regression passed.');
