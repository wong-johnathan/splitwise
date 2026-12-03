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
  await expect(page.getByLabel('Remaining share')).toHaveValue(String(companion.user.id));
  await expect(page.getByLabel('Travel Companion percentage')).toHaveValue('50.00');
  await expect(page.getByLabel('Travel Companion percentage')).toHaveAttribute('readonly', '');
  await page.getByLabel('Expense Tester percentage').fill('60');
  await expect(page.getByLabel('Travel Companion percentage')).toHaveValue('40.00');
  await expect(page.getByRole('button', { name: 'Add Expense' })).toBeEnabled();
  await page.getByLabel('Expense Tester percentage').fill('50');
  await expect(page.getByLabel('Travel Companion percentage')).toHaveValue('50.00');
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
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  await expect(page.getByLabel('Expense Tester amount')).toHaveValue('10.01');
  await expect(page.getByLabel('Expense Tester amount')).toHaveAttribute('readonly', '');
  await page.getByLabel(/description/i).fill('Dinner and dessert');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  const edited = page.getByRole('article').filter({ hasText: 'Dinner and dessert' });
  await expect(edited).toContainText('Expense Tester: €10.01');
  await expect(edited).not.toContainText('Travel Companion:');
});

test('records multiple payers and safely shares downloadable receipt files', async ({ page, request }) => {
  const { token, user } = await authenticate(undefined, 'Receipt Tester');
  const companion = await authenticate(undefined, 'Trip Companion');
  const outsider = await authenticate(undefined, 'Other User');
  const headers = { Authorization: `Bearer ${token}` };
  const response = await request.post('http://localhost:4000/api/groups', {
    headers,
    data: { name: 'Shared Payment Trip', baseCurrency: 'EUR', memberIds: [companion.user.id] },
  });
  expect(response.ok()).toBeTruthy();
  const { group } = await response.json();
  await page.addInitScript((t) => localStorage.setItem('token', t), token);
  await page.setViewportSize({ width: 390, height: 844 });

  // A valid small PNG test image, attached to an isolated test expense.
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFYQAAAAASUVORK5CYII=', 'base64');
  await page.goto(`/groups/${group.id}/expenses/new`);
  await page.getByLabel(/description/i).fill('Shared hotel');
  await page.getByLabel(/amount \(EUR\)/i).fill('40');
  await page.getByRole('button', { name: 'Multiple people' }).click();
  await page.getByLabel('Receipt Tester paid amount').fill('25');
  await expect(page.getByRole('button', { name: 'Add Expense' })).toBeDisabled();
  await page.getByLabel('Trip Companion paid amount').fill('15');
  await expect(page.getByText('Payment fully accounted for')).toBeVisible();
  await page.getByLabel(/add receipts/i).setInputFiles({ name: 'Hotel receipt.png', mimeType: 'image/png', buffer: image });
  await expect(page.getByText('Hotel receipt.png')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Add Expense' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  const hotel = page.getByRole('article').filter({ hasText: 'Shared hotel' });
  await expect(hotel).toBeVisible();

  const expenseResponse = await request.get(`http://localhost:4000/api/expenses?groupId=${group.id}`, { headers });
  const { expenses } = await expenseResponse.json();
  const expense = expenses.find((entry: any) => entry.description === 'Shared hotel');
  expect(expense.payers).toEqual([
    expect.objectContaining({ user_id: user.id, amount: 25 }),
    expect.objectContaining({ user_id: companion.user.id, amount: 15 }),
  ]);
  const listResponse = await request.get(`http://localhost:4000/api/receipts/expense/${expense.id}`, {
    headers: { Authorization: `Bearer ${companion.token}` },
  });
  expect(listResponse.ok()).toBeTruthy();
  const { receipts } = await listResponse.json();
  expect(receipts).toHaveLength(1);
  expect(receipts[0].filename).toBe('Hotel receipt.png');
  expect((await request.get(`http://localhost:4000/api/receipts/${receipts[0].id}`, {
    headers: { Authorization: `Bearer ${outsider.token}` },
  })).status()).toBe(404);

  await hotel.getByRole('button', { name: 'Edit expense' }).click();
  await expect(page.getByLabel('Receipt Tester paid amount')).toHaveValue('25');
  await expect(page.getByLabel('Trip Companion paid amount')).toHaveValue('15');
  await expect(page.getByText('Hotel receipt.png')).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Hotel receipt.png' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Hotel receipt.png');
  const downloaded = await request.get(`http://localhost:4000/api/receipts/${receipts[0].id}`, { headers });
  expect(await downloaded.body()).toEqual(image);
  await page.getByRole('button', { name: 'Delete Hotel receipt.png' }).click();
  await page.getByRole('button', { name: 'Remove receipt' }).click();
  await expect(page.getByText('No receipts attached.')).toBeVisible();
  await page.getByLabel(/description/i).fill('Shared hotel room');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  await expect(page.getByRole('article').filter({ hasText: 'Shared hotel room' })).toBeVisible();
});
