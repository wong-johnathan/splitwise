import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const apiUrl = 'http://localhost:4000';
function futureDate(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('manage a recurring expense on mobile without editing its source', async ({ page, request }) => {
  const { token } = await authenticate(undefined, 'Recurring Tester');
  const headers = { Authorization: `Bearer ${token}` };
  const created = await request.post(`${apiUrl}/api/groups`, {
    headers, data: { name: 'Recurring test household', baseCurrency: 'SGD' },
  });
  expect(created.ok()).toBe(true);
  const group = (await created.json()).group;
  try {
    const expense = await request.post(`${apiUrl}/api/expenses`, {
      headers, data: { groupId: group.id, description: 'Monthly broadband', amount: 23.5, splitMethod: 'equal' },
    });
    expect(expense.ok()).toBe(true);
    const expenseId = (await expense.json()).expense.id;

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((value) => localStorage.setItem('token', value), token);
    await page.goto(`/groups/${group.id}`);
    await page.getByRole('button', { name: 'Recurring expenses' }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${group.id}/recurring`));
    await expect(page.getByRole('heading', { name: 'Create a schedule' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Template expense' }).selectOption(String(expenseId));
    await page.getByRole('combobox', { name: 'Repeat' }).selectOption('weekly');
    await page.getByLabel('First expense date').fill(futureDate(30));
    await page.getByRole('button', { name: 'Create schedule' }).click();
    await expect(page.getByText('Active', { exact: true })).toBeVisible();
    await expect(page.getByText('Weekly', { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByRole('button', { name: 'Pause schedule' }).click();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    await page.getByLabel('Resume date').fill(futureDate(45));
    await page.getByRole('button', { name: 'Resume schedule' }).click();
    await expect(page.getByText('Active', { exact: true })).toBeVisible();

    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete schedule' }).click();
    await expect(page.getByText('No recurring expenses yet')).toBeVisible();
    await page.getByRole('link', { name: 'Back to Recurring test household' }).click();
    await expect(page.getByRole('heading', { name: 'Monthly broadband' })).toBeVisible();
  } finally {
    await request.delete(`${apiUrl}/api/groups/${group.id}`, { headers });
  }
});
