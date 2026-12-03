import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

test('in-app reminders respect opt-in, cooldown and unread state across group members', async ({ page, browser, request }) => {
  const sender = await authenticate(undefined, 'Reminder Sender');
  const recipient = await authenticate(undefined, 'Reminder Recipient');
  const headers = { Authorization: `Bearer ${sender.token}` };
  const groupResponse = await request.post('http://localhost:4000/api/groups', {
    headers,
    data: { name: 'Reminder Test Group', baseCurrency: 'EUR', memberIds: [recipient.user.id] },
  });
  expect(groupResponse.ok()).toBeTruthy();
  const { group } = await groupResponse.json();
  const expenseResponse = await request.post('http://localhost:4000/api/expenses', {
    headers,
    data: {
      groupId: group.id,
      description: 'Hotel',
      amount: 60,
      paidBy: sender.user.id,
      splitMethod: 'equal',
      memberIds: [sender.user.id, recipient.user.id],
      currency: 'EUR',
      fxRate: 1,
    },
  });
  expect(expenseResponse.ok()).toBeTruthy();

  // A creditor can ask to send a reminder, but receiving them is off by default.
  await page.addInitScript((token) => localStorage.setItem('token', token), sender.token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/groups/${group.id}`);
  await page.getByRole('button', { name: 'Remind Reminder Recipient' }).click();
  const sendDialog = page.getByRole('dialog');
  await sendDialog.getByRole('button', { name: 'Send reminder' }).click();
  await expect(sendDialog.getByRole('alert')).toContainText('not enabled');

  // The recipient explicitly enables reminders via their own account.
  const recipientContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await recipientContext.addInitScript((token) => localStorage.setItem('token', token), recipient.token);
    const inbox = await recipientContext.newPage();
    await inbox.goto('/reminders');
    const preference = inbox.getByRole('checkbox', { name: 'Receive in-app payment reminders' });
    await expect(preference).not.toBeChecked();
    await preference.click();
    await expect(preference).toBeChecked();
    await expect(inbox.getByText('In-app reminders enabled.')).toBeVisible();

    await sendDialog.getByRole('button', { name: 'Send reminder' }).click();
    await expect(page.getByText('Reminder sent', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Repeat requests are throttled after a successful send.
    await page.reload();
    await page.getByRole('button', { name: 'Remind Reminder Recipient' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send reminder' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('24 hours');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

    await inbox.getByRole('button', { name: 'Refresh' }).click();
    const item = inbox.getByRole('listitem');
    await expect(item).toHaveCount(1);
    await expect(item).toContainText('Reminder Sender');
    await expect(item).toContainText('€30.00');
    await expect(item.getByRole('link', { name: 'View group' })).toHaveAttribute('href', `/groups/${group.id}`);
    await expect(item.getByText('Unread', { exact: true })).toBeVisible();
    // Focus-based navigation refresh ensures the badge catches up even when the
    // reminder arrived after the recipient first opened this page.
    await inbox.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(inbox.getByRole('link', { name: 'Reminders, 1 unread' })).toBeVisible();
    expect(await inbox.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await item.getByRole('button', { name: 'Mark as read' }).click();
    await expect(item.getByText('Unread', { exact: true })).toHaveCount(0);
    await expect(inbox.getByRole('link', { name: 'Reminders', exact: true })).toBeVisible();

    await preference.click();
    await expect(preference).not.toBeChecked();
    await expect(inbox.getByText(/You will not receive new reminders/)).toBeVisible();
  } finally {
    await recipientContext.close();
  }
});
