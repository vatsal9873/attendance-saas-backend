const { test, expect } = require('@playwright/test');

const email = process.env.E2E_EMAIL || 'elena@workforceclarity.demo';
const password = process.env.E2E_PASSWORD || 'demo1234';
const alphaName = `ALPHA PW ${Date.now()}`;

async function login(page) {
  await page.goto('/login.html');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#submit-btn').click();
  await expect(page).toHaveURL(/dashboard\.html/);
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

  test('shift validation, overnight UI and create/edit/delete lifecycle', async ({ page }) => {
    await login(page);
    await page.goto('/shifts.html');
    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(alphaName);

    // Disable all days, then enable Monday only.
    for (const day of ['mon','tue','wed','thu','fri','sat','sun']) {
      const row = page.locator(`[data-day="${day}"]`);
      const box = row.locator('.day-working');
      if (await box.isChecked()) await box.uncheck();
    }
    const monday = page.locator('[data-day="mon"]');
    await monday.locator('.day-working').check();
    await monday.locator('.day-start').fill('22:00');
    await monday.locator('.day-end').fill('06:00');
    await expect(monday.locator('.overnight-label')).toBeVisible();

    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.getByText(alphaName, { exact: true })).toBeVisible();
    const card = page.locator('div.bg-white.border', { hasText: alphaName }).first();
    await expect(card).toContainText('Overnight: Mon');

    await card.getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#modal-title')).toHaveText('Edit Shift');
    await page.locator('#shift-name').fill(`${alphaName} EDITED`);
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.getByText(`${alphaName} EDITED`, { exact: true })).toBeVisible();

    // Zero-working-day validation.
    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(`${alphaName} ZERO`);
    for (const day of ['mon','tue','wed','thu','fri','sat','sun']) {
      const box = page.locator(`[data-day="${day}"] .day-working`);
      if (await box.isChecked()) await box.uncheck();
    }
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.locator('#shift-error')).toHaveText('Select at least one working day.');
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Duplicate validation.
    await page.getByRole('button', { name: '+ Create Shift' }).click();
    await page.locator('#shift-name').fill(`${alphaName} EDITED`);
    await page.getByRole('button', { name: 'Save Shift' }).click();
    await expect(page.locator('#shift-error')).toContainText(/already exists/i);
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Delete the unassigned test shift.
    const editedCard = page.locator('div.bg-white.border', { hasText: `${alphaName} EDITED` }).first();
    await editedCard.getByRole('button', { name: 'Delete' }).click();
    page.once('dialog', dialog => dialog.accept());
    // The click above may have produced the confirmation before the handler in some browsers;
    // reload and verify the test shift is gone rather than deleting anything else.
    await page.reload();
    await expect(page.getByText(`${alphaName} EDITED`, { exact: true })).toHaveCount(0);
  });
});
