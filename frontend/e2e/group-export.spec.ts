import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { authenticate } from './helpers';

test('export group transactions and view a shareable settlement summary', async ({ page, request }) => {
  const { token, user } = await authenticate(undefined, 'Export Owner');
  const { user: companion } = await authenticate(undefined, 'Export Friend');
  const headers = { Authorization: `Bearer ${token}` };
  const res = await request.post('http://localhost:4000/api/groups', { headers, data: {
    name: 'Export trip', baseCurrency: 'SGD', memberIds: [companion.id],
  }});
  expect(res.ok()).toBeTruthy();
  const { group } = await res.json();
  try {
    const exp = await request.post('http://localhost:4000/api/expenses', { headers, data: {
      groupId: group.id, description: 'Dinner, shared', amount: 20, paidBy: user.id, memberIds: [user.id, companion.id], splitMethod: 'equal', currency: 'SGD', fxRate: 1,
    }});
    expect(exp.ok()).toBeTruthy();
    await page.addInitScript(t => localStorage.setItem('token', t), token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByRole('heading', { name: 'Transaction History' })).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^Export-trip-transactions-.*\.csv$/);
    const path = await download.path();
    const contents = await readFile(path!, 'utf-8');
    expect(contents).toContain('"Dinner, shared"');
    expect(contents).toContain('"SGD",20.00,"SGD",20.00');
    expect(contents).toContain('"Export Owner: 20.00 SGD"');
    expect(contents).toContain('"Export Owner: 10.00 SGD; Export Friend: 10.00 SGD"');
    await page.getByRole('button', { name: 'Settlement summary' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settlement summary' });
    await expect(dialog.getByRole('textbox', { name: 'Settlement summary text' })).toHaveValue(/Export Friend → Export Owner: 10.00 SGD/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await request.delete(`http://localhost:4000/api/groups/${group.id}`, { headers });
  }
});
