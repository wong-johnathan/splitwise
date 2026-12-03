import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

test('record and edit a partial settlement and find it in transaction history', async ({ page, request }) => {
  const { token, user } = await authenticate(undefined, 'Settlement Tester');
  const companion = await authenticate(undefined, 'Settlement Companion');
  const headers = { Authorization: `Bearer ${token}` };
  const groupResponse = await request.post('http://localhost:4000/api/groups', {
    headers,
    data: { name: 'Settlement Test Trip', baseCurrency: 'EUR', memberIds: [companion.user.id] },
  });
  expect(groupResponse.ok()).toBeTruthy();
  const { group } = await groupResponse.json();
  const expenseResponse = await request.post('http://localhost:4000/api/expenses', {
    headers,
    data: {
      groupId: group.id,
      description: 'Taxi ride',
      amount: 20,
      paidBy: companion.user.id,
      splitMethod: 'equal',
      memberIds: [user.id, companion.user.id],
      currency: 'EUR',
      fxRate: 1,
    },
  });
  expect(expenseResponse.ok()).toBeTruthy();

  await page.addInitScript((t) => localStorage.setItem('token', t), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/groups/${group.id}/settle-up`);
  await page.getByRole('button', { name: /You owe Settlement Companion.*EUR/ }).click();
  await expect(page.getByLabel('Amount (EUR)')).toHaveValue('10.00');
  await page.getByLabel('Amount (EUR)').fill('4.25');
  await expect(page.getByText('Remaining debt:')).toContainText('€5.75 EUR');
  await page.getByLabel('Note (optional)').fill('Partial bank transfer');
  await page.getByLabel('Settlement date & time').fill('2026-06-09T14:30');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Payment recorded' })).toContainText('Payment recorded');
  await expect(page.getByRole('button', { name: /You owe Settlement Companion.*€5.75 EUR/ })).toBeVisible();
  await expect(page.getByText('Partial bank transfer')).toBeVisible();

  await page.getByRole('link', { name: 'Back to group' }).click();
  await page.getByRole('button', { name: 'Settlements', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: 'Taxi ride' })).toHaveCount(0);
  const settlement = page.getByRole('article').filter({ hasText: 'Partial bank transfer' });
  await expect(settlement).toContainText('€4.25');
  await settlement.getByRole('button', { name: 'Edit settlement' }).click();
  await expect(page.getByLabel('Amount (EUR)')).toHaveValue('4.25');
  await expect(page.getByLabel('Settlement date & time')).toHaveValue('2026-06-09T14:30');
  await page.getByLabel('Amount (EUR)').fill('10');
  await page.getByLabel('Note (optional)').fill('');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  await page.getByRole('button', { name: 'Settle Up', exact: true }).click();
  await expect(page.getByText('All settled up!')).toBeVisible();
  await expect(page.getByText('Partial bank transfer')).toHaveCount(0);
});
