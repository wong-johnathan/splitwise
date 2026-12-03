import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const backend = 'http://localhost:4000';

test('editing an existing exact or percentage split always allocates the entire bill', async ({ page, request }) => {
  const a = await authenticate(undefined, 'Split Alice');
  const b = await authenticate(undefined, 'Split Bob');
  const c = await authenticate(undefined, 'Split Charlie');
  const headers = { Authorization: `Bearer ${a.token}` };
  const response = await request.post(`${backend}/api/groups`, { headers, data: {
    name: 'Split reconciliation trip', baseCurrency: 'SGD', memberIds: [b.user.id, c.user.id],
  }});
  expect(response.ok()).toBeTruthy();
  const { group } = await response.json();
  try {
    const created = await request.post(`${backend}/api/expenses`, { headers, data: {
      groupId: group.id, description: 'Shared bill', amount: 100, paidBy: a.user.id,
      splitMethod: 'custom', memberIds: [a.user.id, b.user.id, c.user.id], currency: 'SGD', fxRate: 1,
      splits: [{ userId: a.user.id, amount: 30 }, { userId: b.user.id, amount: 40 }, { userId: c.user.id, amount: 30 }],
    }});
    expect(created.ok()).toBeTruthy();
    const { expense } = await created.json();
    await page.addInitScript(t => localStorage.setItem('token', t), a.token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/groups/${group.id}/expenses/${expense.id}/edit`);
    const preview = page.getByRole('region', { name: 'Split preview' });
    await expect(preview.getByText('Expense fully allocated')).toBeVisible();
    await expect(page.getByLabel('Remaining share', { exact: true })).toHaveValue(String(c.user.id));
    await page.getByLabel('Split Alice amount').fill('20');
    await expect(page.getByLabel('Split Charlie amount')).toHaveValue(/^40(?:\.00)?$/);
    await expect(page.getByLabel('Split Charlie amount')).toHaveJSProperty('readOnly', true);
    await expect(preview).toContainText('S$100.00 / S$100.00');
    await page.getByLabel('Remaining share', { exact: true }).selectOption(String(b.user.id));
    await page.getByLabel('Split Charlie amount').fill('35');
    await expect(page.getByLabel('Split Bob amount')).toHaveValue(/^45(?:\.00)?$/);
    await page.getByLabel(/Amount \(SGD\)/i).fill('120');
    await expect(page.getByLabel('Split Bob amount')).toHaveValue(/^65(?:\.00)?$/);
    await expect(preview).toContainText('S$120.00 / S$120.00');
    await page.getByLabel('Split Alice amount').fill('100');
    await expect(preview).toContainText(/S\$15\.00.*over/i);
    await expect(page.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    await page.getByLabel('Split Alice amount').fill('25');
    await expect(preview.getByText('Expense fully allocated')).toBeVisible();

    await page.getByRole('button', { name: 'Percentages' }).click();
    await expect(preview.getByText('100.00%', { exact: true })).toBeVisible();
    await page.getByLabel('Remaining share', { exact: true }).selectOption(String(c.user.id));
    await page.getByLabel('Split Alice percentage').fill('33.33');
    await page.getByLabel('Split Bob percentage').fill('33.33');
    await expect(page.getByLabel('Split Charlie percentage')).toHaveValue('33.34');
    await page.getByLabel(/Amount \(SGD\)/i).fill('10.01');
    await expect(preview).toContainText('S$10.01 / S$10.01');
    await expect(preview.getByText('100.00%', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));

    const savedResponse = await request.get(`${backend}/api/expenses/${expense.id}`, { headers });
    expect(savedResponse.ok()).toBeTruthy();
    const saved = await savedResponse.json();
    expect(saved.expense.amount).toBe(10.01);
    expect(saved.expense.split_method).toBe('percentage');
    expect(saved.splits.map((row: any) => Math.round(Number(row.percentage) * 100))).toEqual([3333, 3333, 3334]);
    expect(saved.splits.map((row: any) => Math.round(Number(row.amount) * 100))).toEqual([334, 333, 334]);
    expect(saved.splits.reduce((sum: number, row: any) => sum + Math.round(Number(row.amount) * 100), 0)).toBe(1001);
  } finally {
    await request.delete(`${backend}/api/groups/${group.id}`, { headers });
  }
});
