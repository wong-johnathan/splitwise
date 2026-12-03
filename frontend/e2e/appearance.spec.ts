import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

test.use({
  viewport: { width: 320, height: 800 },
  colorScheme: 'dark',
  serviceWorkers: 'block',
});

test('mobile appearance follows the system and persists explicit Light and Dark choices', async ({ page }) => {
  const { token } = await authenticate(undefined, 'Appearance Test User');
  await page.addInitScript((value) => localStorage.setItem('token', value), token);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Your Groups' })).toBeVisible();

  const html = page.locator('html');
  const appearance = page.getByRole('combobox', { name: 'Appearance' });
  await expect(appearance).toHaveValue('system');
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(html).toHaveCSS('color-scheme', 'dark');
  const darkBackground = await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Explicit light appearance overrides the dark system and survives a reload.
  await appearance.selectOption('light');
  await expect(html).not.toHaveClass(/\bdark\b/);
  await expect(html).toHaveCSS('color-scheme', 'light');
  expect(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor)).not.toBe(darkBackground);
  await page.reload();
  await expect(appearance).toHaveValue('light');
  await expect(html).toHaveCSS('color-scheme', 'light');

  // Explicit dark appearance overrides the light system, even on other screens.
  await page.emulateMedia({ colorScheme: 'light' });
  await appearance.selectOption('dark');
  await expect(html).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(appearance).toHaveValue('dark');
  await expect(page.locator('body')).toHaveCSS('background-color', darkBackground);
  await page.getByRole('button', { name: 'New Group' }).click();
  await expect(page).toHaveURL(/\/groups\/new$/);
  await expect(appearance).toHaveValue('dark');
  await expect(html).toHaveCSS('color-scheme', 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Returning to System tracks subsequent operating-system changes.
  await appearance.selectOption('system');
  await expect(html).toHaveCSS('color-scheme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveCSS('color-scheme', 'dark');
});
