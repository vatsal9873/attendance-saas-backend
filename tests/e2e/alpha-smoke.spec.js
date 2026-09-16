const { test, expect } = require('@playwright/test');

const email = process.env.E2E_EMAIL || 'elena@workforceclarity.demo';
const password = process.env.E2E_PASSWORD || 'demo1234';
const stamp = Date.now();
const employeeName = `ALPHA PW EMP ${stamp}`;
const biometricPin = String(700000 + (stamp % 299999));
const shiftName = `ALPHA PW SHIFT ${stamp}`;

async function login(page) {
  await page.goto('/login.html');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#submit-btn').click();
  await expect(page).toHaveURL(/dashboard\.html/);
}

function employeeRow(page, name) {
  return page.locator('tbody tr').filter({ hasText: name }).first();
}

function shiftCard(page, name) {
  return page.locator('div.bg-white.border').filter({ hasText: name }).first();
}

test.describe('Alpha smoke regression', () => {
  test('login and core navigation', async ({ page }) => {
    await login(page);
    for (const path of ['dashboard.html','employees.html','shifts.html','devices.html','attendance.html','leave.html','reports.html','payroll.html','settings.html']) {
      await page.goto(`/${path}`);
      await expect(page.locator('body')).toBeVisible();
      await expect(page.locator('body')).not.toContainText('Invalid time value');
    }
  });

  test('employee create, search, shift assignment, duplicate PIN and archive lifecycle', async ({ page }) => {
    await login(page);
    await page.goto('/employees.html');

    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(employeeName);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('Playwright Tester');
    await form.locator('[name="baseSalary"]').fill('25000');
    await form.locator('[name="biometricPin"]').fill(biometricPin);
    await form.getByRole('button', { name: 'Add Employee' }).click();
    await expect(employeeRow(page, employeeName)).toBeVisible();

    await page.locator('#search-input').fill(employeeName);
    await expect(employeeRow(page, employeeName)).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await page.locator('#search-input').fill('');
    await expect(employeeRow(page, employeeName)).toBeVisible();

    await page.goto('/shifts.html');
    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(shiftName);
    for (const day of ['mon','tue','wed','thu','fri','sat','sun']) {
      const box = page.locator(`[data-day="${day}"] .day-working`);
      if (await box.isChecked()) await box.uncheck();
    }
    const monday = page.locator('[data-day="mon"]');
    await monday.locator('.day-working').check();
    await monday.locator('.day-start').fill('09:00');
    await monday.locator('.day-end').fill('18:00');
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.getByText(shiftName, { exact: true })).toBeVisible();

    await page.goto('/employees.html');
    const row = employeeRow(page, employeeName);
    const shiftSelect = row.locator('select').first();
    await shiftSelect.selectOption({ label: shiftName });
    await expect(shiftSelect).toHaveValue(/.+/);
    await page.reload();
    await expect(employeeRow(page, employeeName).locator('select').first()).toHaveValue(/.+/);

    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const duplicateForm = page.locator('#add-form');
    await duplicateForm.locator('[name="name"]').fill(`ALPHA PW DUP PIN ${stamp}`);
    await duplicateForm.locator('[name="department"]').fill('QA');
    await duplicateForm.locator('[name="role"]').fill('Duplicate PIN Test');
    await duplicateForm.locator('[name="baseSalary"]').fill('1000');
    await duplicateForm.locator('[name="biometricPin"]').fill(biometricPin);
    await duplicateForm.getByRole('button', { name: 'Add Employee' }).click();
    await expect(page.locator('#add-error')).toContainText(/already exists/i);
    await page.getByRole('button', { name: 'Cancel' }).click();

    page.once('dialog', dialog => dialog.accept());
    await employeeRow(page, employeeName).getByRole('button', { name: 'Archive' }).click();
    await page.waitForTimeout(300);
    await expect(employeeRow(page, employeeName)).toContainText('Inactive');

    await page.goto('/shifts.html');
    await expect(shiftCard(page, shiftName)).toBeVisible();
    page.once('dialog', dialog => {
      expect(dialog.message()).toMatch(/can't delete/i);
      dialog.accept();
    });
    await shiftCard(page, shiftName).getByRole('button', { name: 'Delete' }).click();
    await expect(shiftCard(page, shiftName)).toBeVisible();
  });

  test('shift validation, overnight UI, duplicate name and delete lifecycle', async ({ page }) => {
    await login(page);
    await page.goto('/shifts.html');
    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(`${shiftName} OVERNIGHT`);

    for (const day of ['mon','tue','wed','thu','fri','sat','sun']) {
      const box = page.locator(`[data-day="${day}"] .day-working`);
      if (await box.isChecked()) await box.uncheck();
    }
    const monday = page.locator('[data-day="mon"]');
    await monday.locator('.day-working').check();
    await monday.locator('.day-start').fill('22:00');
    await monday.locator('.day-end').fill('06:00');
    await expect(monday.locator('.overnight-label')).toBeVisible();
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.getByText(`${shiftName} OVERNIGHT`, { exact: true })).toBeVisible();
    await expect(shiftCard(page, `${shiftName} OVERNIGHT`)).toContainText('Overnight: Mon');

    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(`${shiftName} ZERO`);
    for (const day of ['mon','tue','wed','thu','fri','sat','sun']) {
      const box = page.locator(`[data-day="${day}"] .day-working`);
      if (await box.isChecked()) await box.uncheck();
    }
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.locator('#shift-error')).toHaveText('Select at least one working day.');
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(`${shiftName} OVERNIGHT`);
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.locator('#shift-error')).toContainText(/already exists/i);
    await page.getByRole('button', { name: 'Cancel' }).click();

    const overnightCard = shiftCard(page, `${shiftName} OVERNIGHT`);
    page.once('dialog', dialog => dialog.accept());
    await overnightCard.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(300);
    await expect(shiftCard(page, `${shiftName} OVERNIGHT`)).toHaveCount(0);
  });
});
