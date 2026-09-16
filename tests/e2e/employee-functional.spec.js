const { test, expect } = require('@playwright/test');

const email = process.env.E2E_EMAIL || 'elena@workforceclarity.demo';
const password = process.env.E2E_PASSWORD || 'demo1234';

async function login(page) {
  await page.goto('/login.html');
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('#submit-btn').click();
  await expect(page).toHaveURL(/dashboard\.html/);
}

function row(page, name) {
  return page.locator('tbody tr').filter({ hasText: name }).first();
}

function uniquePin(prefix) {
  const seed = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;
  return seed.slice(-10);
}

test.describe('Employee functional validation', () => {
  test('required fields prevent submission', async ({ page }) => {
    await login(page);
    await page.goto('/employees.html');
    const before = await page.locator('tbody tr').count();

    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const form = page.locator('#add-form');
    await form.locator('[name="name"]').fill('ALPHA REQUIRED FIELD TEST');
    await form.getByRole('button', { name: 'Add Employee' }).click();

    await expect(form.locator('[name="department"]')).toBeFocused();
    await expect(page.locator('#add-modal')).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(before);
  });

  test('valid employee can be created and archived', async ({ page }) => {
    const stamp = Date.now();
    const name = `ALPHA EMP CREATE ${stamp}`;
    const pin = uniquePin('71');

    await login(page);
    await page.goto('/employees.html');
    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(name);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('Functional Tester');
    await form.locator('[name="baseSalary"]').fill('25000');
    await form.locator('[name="email"]').fill(`alpha.${stamp}@example.test`);
    await form.locator('[name="phone"]').fill('9999999999');
    await form.locator('[name="biometricPin"]').fill(pin);
    await form.getByRole('button', { name: 'Add Employee' }).click();

    await expect(row(page, name)).toBeVisible({ timeout: 10000 });
    await expect(row(page, name)).toContainText('QA');

    page.once('dialog', dialog => dialog.accept());
    await row(page, name).getByRole('button', { name: 'Archive' }).click();
    await expect(row(page, name)).toContainText('Inactive');
  });

  test('invalid optional email is rejected without creating employee', async ({ page }) => {
    const stamp = Date.now();
    const name = `ALPHA INVALID EMAIL ${stamp}`;

    await login(page);
    await page.goto('/employees.html');
    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(name);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('Validation Tester');
    await form.locator('[name="baseSalary"]').fill('1000');
    await form.locator('[name="email"]').fill('not-an-email');
    await form.getByRole('button', { name: 'Add Employee' }).click();

    await expect(form.locator('[name="email"]')).toBeFocused();
    await expect(page.locator('#add-modal')).toBeVisible();
    await expect(row(page, name)).toHaveCount(0);
  });

  test('negative salary is rejected by browser validation', async ({ page }) => {
    const stamp = Date.now();
    const name = `ALPHA NEGATIVE SALARY ${stamp}`;

    await login(page);
    await page.goto('/employees.html');
    await page.getByRole('button', { name: '+ Add Employee' }).click();
    const form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(name);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('Validation Tester');
    await form.locator('[name="baseSalary"]').fill('-1');
    await form.getByRole('button', { name: 'Add Employee' }).click();

    await expect(form.locator('[name="baseSalary"]')).toBeFocused();
    await expect(page.locator('#add-modal')).toBeVisible();
    await expect(row(page, name)).toHaveCount(0);
  });

  test('duplicate biometric PIN is rejected', async ({ page }) => {
    const stamp = Date.now();
    const firstName = `ALPHA PIN OWNER ${stamp}`;
    const secondName = `ALPHA PIN DUPLICATE ${stamp}`;
    const pin = uniquePin('72');

    await login(page);
    await page.goto('/employees.html');

    await page.getByRole('button', { name: '+ Add Employee' }).click();
    let form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(firstName);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('PIN Owner');
    await form.locator('[name="baseSalary"]').fill('1000');
    await form.locator('[name="biometricPin"]').fill(pin);
    await form.getByRole('button', { name: 'Add Employee' }).click();
    await expect(row(page, firstName)).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: '+ Add Employee' }).click();
    form = page.locator('#add-form');
    await form.locator('[name="name"]').fill(secondName);
    await form.locator('[name="department"]').fill('QA');
    await form.locator('[name="role"]').fill('PIN Duplicate');
    await form.locator('[name="baseSalary"]').fill('1000');
    await form.locator('[name="biometricPin"]').fill(pin);
    await form.getByRole('button', { name: 'Add Employee' }).click();
    await expect(page.locator('#add-error')).toContainText(/already exists/i);
    await expect(row(page, secondName)).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();

    page.once('dialog', dialog => dialog.accept());
    await row(page, firstName).getByRole('button', { name: 'Archive' }).click();
    await expect(row(page, firstName)).toContainText('Inactive');
  });
});
