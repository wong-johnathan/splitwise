import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { authenticate } from './helpers';

const apiUrl = 'http://localhost:4000';

async function isolatedGroup(request: APIRequestContext) {
  const { token } = await authenticate(undefined, 'Expense FAB Tester');
  const headers = { Authorization: `Bearer ${token}` };
  const created = await request.post(`${apiUrl}/api/groups`, {
    headers,
    data: { name: 'Floating expense action test', baseCurrency: 'SGD' },
  });
  expect(created.ok()).toBeTruthy();
  const { group } = await created.json();
  return { group, headers, token };
}

async function assertNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= window.innerWidth,
  )).toBe(true);
}

for (const viewport of [
  { width: 320, height: 740 },
  { width: 390, height: 844 },
]) {
  test(`mobile ${viewport.width}px keeps exactly one Add Expense action fixed at the bottom right`, async ({ page, request }) => {
    const { group, headers, token } = await isolatedGroup(request);
    try {
      await page.setViewportSize(viewport);
      await page.addInitScript(value => localStorage.setItem('token', value), token);
      await page.goto(`/groups/${group.id}`);

      const fab = page.getByTestId('mobile-add-expense');
      await expect(page.getByText('No transactions yet', { exact: true })).toBeVisible();
      await expect(fab).toBeVisible();
      await expect(page.getByTestId('desktop-add-expense')).toBeHidden();
      // Includes the empty-state CTA if it accidentally becomes visible on mobile.
      await expect(page.getByRole('button', { name: 'Add Expense', exact: true })).toHaveCount(1);
      await assertNoHorizontalOverflow(page);

      // Populate the group so it has a long, scrollable transaction history.
      for (let index = 1; index <= 6; index++) {
        const expense = await request.post(`${apiUrl}/api/expenses`, {
          headers,
          data: {
            groupId: group.id,
            description: `Shared expense number ${index}`,
            amount: 10 + index,
            splitMethod: 'equal',
          },
        });
        expect(expense.ok()).toBeTruthy();
      }
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Shared expense number 6' })).toBeVisible();
      await expect(fab).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add Expense', exact: true })).toHaveCount(1);
      await expect(fab).toHaveCSS('position', 'fixed');
      await assertNoHorizontalOverflow(page);

      const before = await fab.boundingBox();
      expect(before).not.toBeNull();
      const rightInset = viewport.width - (before!.x + before!.width);
      const bottomInset = viewport.height - (before!.y + before!.height);
      expect(rightInset).toBeGreaterThanOrEqual(0);
      expect(rightInset).toBeLessThanOrEqual(48);
      expect(bottomInset).toBeGreaterThanOrEqual(0);
      expect(bottomInset).toBeLessThanOrEqual(64);
      expect(before!.width).toBeGreaterThanOrEqual(44);
      expect(before!.height).toBeGreaterThanOrEqual(44);

      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
      await expect(fab).toBeInViewport();
      const after = await fab.boundingBox();
      expect(after).not.toBeNull();
      expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
      await assertNoHorizontalOverflow(page);

      await fab.click();
      await expect(page).toHaveURL(new RegExp(`/groups/${group.id}/expenses/new$`));
      await expect(page.getByLabel(/Description/i)).toBeVisible();
    } finally {
      await request.delete(`${apiUrl}/api/groups/${group.id}`, { headers });
    }
  });
}

test('desktop retains a normal-flow header Add Expense button', async ({ page, request }) => {
  const { group, headers, token } = await isolatedGroup(request);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(value => localStorage.setItem('token', value), token);
    await page.goto(`/groups/${group.id}`);
    const headerButton = page.getByTestId('desktop-add-expense');
    await expect(headerButton).toBeVisible();
    await expect(headerButton).not.toHaveCSS('position', 'fixed');
    await expect(page.getByTestId('mobile-add-expense')).toBeHidden();
    await assertNoHorizontalOverflow(page);
    await headerButton.click();
    await expect(page).toHaveURL(new RegExp(`/groups/${group.id}/expenses/new$`));
    await expect(page.getByLabel(/Description/i)).toBeVisible();
  } finally {
    await request.delete(`${apiUrl}/api/groups/${group.id}`, { headers });
  }
});
