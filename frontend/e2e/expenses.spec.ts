import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

test('create and edit an expense with cent-accurate splits on mobile', async ({ page, request }) => {
  const { token, user } = await authenticate(undefined, 'Expense Tester');
  const companion = await authenticate(undefined, 'Travel Companion');
  const response = await request.post('http://localhost:4000/api/groups', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: 'Expense Test Trip', baseCurrency: 'EUR', memberIds: [companion.user.id] },
  });
  expect(response.ok()).toBeTruthy();
  const { group } = await response.json();
  await page.addInitScript((t) => localStorage.setItem('token', t), token);
  await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/groups/${group.id}/expenses/new`);
  await page.getByLabel(/description/i).fill('Dinner');
  await page.getByLabel(/amount \(EUR\)/i).fill('10.01');
  await expect(page.getByLabel(/paid by/i)).toHaveValue(String(user.id));
  await page.getByRole('button', { name: 'Percentages' }).click();
  await page.getByLabel('Expense Tester percentage').fill('50');
  await expect(page.getByText('50.00% remaining')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
  await page.getByLabel('Travel Companion percentage').fill('50');
  await expect(page.getByText('Expense fully allocated')).toBeVisible();
  const preview = page.getByRole('region', { name: 'Split preview' });
  await expect(preview.getByText('€5.01', { exact: true })).toBeVisible();
  await expect(preview.getByText('€5.00', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole('button', { name: 'Add Expense' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  const dinner = page.getByRole('article').filter({ hasText: 'Dinner' });
  await expect(dinner).toContainText('€10.01');
  await expect(dinner).toContainText('€5.01');
  await expect(dinner).toContainText('€5.00');
  await dinner.getByRole('button', { name: 'Edit expense' }).click();

  await expect(page.getByLabel(/description/i)).toHaveValue('Dinner');
  await page.getByRole('button', { name: 'Exact amounts' }).click();
  await page.getByRole('checkbox', { name: /travel companion/i }).uncheck();
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  await page.getByLabel('Expense Tester amount').fill('10.01');
  await page.getByLabel(/description/i).fill('Dinner and dessert');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  const edited = page.getByRole('article').filter({ hasText: 'Dinner and dessert' });
  await expect(edited).toContainText('Expense Tester: €10.01');
  await expect(edited).not.toContainText('Travel Companion:');
});
