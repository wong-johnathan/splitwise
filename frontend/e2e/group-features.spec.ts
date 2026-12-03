import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const apiBase = 'http://localhost:4000';

test('invite a signed-in friend, archive the group and restore it without losing the ledger', async ({ page, browser, request }) => {
  const owner = await authenticate(undefined, 'Invite QA Owner');
  const guest = await authenticate(undefined, 'Invite QA Guest');
  const name = `Invite QA ${Date.now()}`;
  const headers = { Authorization: `Bearer ${owner.token}` };
  const create = await request.post(`${apiBase}/api/groups`, { headers, data: { name, baseCurrency: 'SGD' } });
  expect(create.ok()).toBeTruthy();
  const { group } = await create.json();
  const guestContext = await browser.newContext();
  try {
    await page.addInitScript((token) => localStorage.setItem('token', token), owner.token);
    await page.goto(`/groups/${group.id}`);
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Group Settings' }).click();
    await page.getByRole('button', { name: 'Create invite link' }).click();
    const input = page.getByRole('textbox', { name: 'Invite link' });
    await expect(input).toBeVisible();
    const invite = await input.inputValue();
    const joinPath = new URL(invite).pathname;
    expect(joinPath).toMatch(/^\/join\/[A-Za-z0-9_-]{43}$/);

    await guestContext.addInitScript((token) => localStorage.setItem('token', token), guest.token);
    const guestPage = await guestContext.newPage();
    await guestPage.goto(`http://localhost:5173${joinPath}`);
    await expect(guestPage.getByText(name, { exact: true })).toBeVisible();
    await guestPage.getByRole('button', { name: 'Join group' }).click();
    await expect(guestPage).toHaveURL(new RegExp(`/groups/${group.id}$`));
    await expect(guestPage.getByRole('heading', { name, exact: true })).toBeVisible();

    const expense = await request.post(`${apiBase}/api/expenses`, {
      headers,
      data: { groupId: group.id, description: 'Shared lunch', amount: 42, paidBy: owner.user.id, splitMethod: 'equal', memberIds: [owner.user.id, guest.user.id], currency: 'SGD', fxRate: 1 },
    });
    expect(expense.ok()).toBeTruthy();
    await page.reload();
    await page.getByRole('button', { name: 'Archive group', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm archive' }).click();
    await expect(page.getByRole('button', { name: 'Restore group' })).toBeVisible();
    await expect(page.getByText('Shared lunch', { exact: true })).toBeVisible();

    await page.goto('/dashboard');
    await expect(page.getByText(/active and archived groups/)).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveCount(0);
    await page.getByRole('button', { name: /^Archived/ }).click();
    const archivedGroup = page.getByRole('link', { name: new RegExp(name) });
    await expect(archivedGroup).toBeVisible();
    await archivedGroup.click();
    await expect(page.getByText('Shared lunch', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Restore group' }).click();
    await expect(page.getByRole('button', { name: 'Create invite link' })).toBeVisible();
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible();

    await guestPage.goto(`http://localhost:5173${joinPath}`);
    await expect(guestPage.getByRole('alert')).toHaveText(/invalid, expired or revoked/i);
  } finally {
    await guestContext.close();
    await request.delete(`${apiBase}/api/groups/${group.id}`, { headers });
  }
});
