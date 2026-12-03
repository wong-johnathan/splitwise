import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const backend = 'http://localhost:4000';
const frontend = 'http://localhost:5173';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

test('group collaborators see live activity and saved changes without sharing their draft', async ({ browser, request }) => {
  const alice = await authenticate(undefined, 'Presence Alice');
  const bob = await authenticate(undefined, 'Presence Bob');
  const response = await request.post(`${backend}/api/groups`, {
    headers: auth(alice.token), data: { name: 'Live collaboration trip', baseCurrency: 'SGD', memberIds: [bob.user.id] },
  });
  expect(response.ok()).toBeTruthy();
  const { group } = await response.json();
  const aliceContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const bobContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await aliceContext.addInitScript(token => localStorage.setItem('token', token), alice.token);
  await bobContext.addInitScript(token => localStorage.setItem('token', token), bob.token);
  const alicePage = await aliceContext.newPage();
  const bobPage = await bobContext.newPage();
  const groupUrl = `${frontend}/groups/${group.id}`;
  const alicePresence = alicePage.getByRole('region', { name: 'Live group presence' });
  const bobPresence = bobPage.getByRole('region', { name: 'Live group presence' });
  try {
    await Promise.all([alicePage.goto(groupUrl), bobPage.goto(groupUrl)]);
    await expect(alicePresence).toContainText('Presence Bob');
    await expect(bobPresence).toContainText('Presence Alice');
    // A second tab for the same signed-in person must not inflate the roster.
    const anotherAliceTab = await aliceContext.newPage();
    await anotherAliceTab.goto(groupUrl);
    await expect(anotherAliceTab.getByRole('region', { name: 'Live group presence' })).toContainText('Presence Bob');
    await expect(bobPresence).toContainText(/2 online/i);
    await anotherAliceTab.close();
    await expect(bobPresence).toContainText('Presence Alice');
    // Opening the expense form shares only an activity label, not its draft.
    await bobPage.getByRole('button', { name: 'Add Expense', exact: true }).first().click();
    await expect(alicePresence).toContainText(/Adding expense/i);
    await bobPage.getByLabel(/Description/i).fill('Live train tickets');
    await bobPage.getByLabel(/Amount \(SGD\)/i).fill('20.00');
    await expect(alicePage.getByText('Live train tickets', { exact: true })).toHaveCount(0);
    await bobPage.getByRole('button', { name: 'Add Expense', exact: true }).click();
    const aliceExpense = alicePage.getByRole('article').filter({ hasText: 'Live train tickets' });
    await expect(aliceExpense).toBeVisible();
    await expect(aliceExpense).toContainText('S$20.00');
    await expect(bobPage.getByRole('article').filter({ hasText: 'Live train tickets' })).toBeVisible();

    // Both clients can open the record, but later saves cannot overwrite a newer edit.
    await aliceExpense.getByRole('button', { name: 'Edit expense' }).click();
    await bobPage.getByRole('article').filter({ hasText: 'Live train tickets' }).getByRole('button', { name: 'Edit expense' }).click();
    await expect(alicePresence).toContainText(/Editing expense/i);
    await expect(bobPresence).toContainText('Presence Alice');
    await bobPage.getByLabel(/Description/i).fill('Unsaved Bob draft');
    await alicePage.getByLabel(/Description/i).fill('Committed train tickets');
    await alicePage.getByRole('button', { name: 'Save Changes' }).click();
    await expect(alicePage.getByRole('article').filter({ hasText: 'Committed train tickets' })).toBeVisible();
    await expect(bobPage.getByLabel(/Description/i)).toHaveValue('Unsaved Bob draft');
    await expect(bobPage.getByRole('button', { name: 'Save Changes' })).toBeDisabled();

    // Return to the ledger, see deletion activity even while confirmation is open.
    await bobPage.goto(groupUrl);
    const bobExpense = bobPage.getByRole('article').filter({ hasText: 'Committed train tickets' });
    await bobExpense.getByRole('button', { name: 'Delete expense' }).click();
    await expect(alicePresence).toContainText(/Removing expense/i);
    await expect(alicePage.getByRole('article').filter({ hasText: 'Committed train tickets' })).toContainText('Presence Bob is deleting this expense');
    const confirm = bobPage.getByRole('dialog');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: /Delete expense|Confirm delete|Delete permanently/i }).click();
    await expect(alicePage.getByRole('article').filter({ hasText: 'Committed train tickets' })).toHaveCount(0);
    await expect(bobPage.getByRole('article').filter({ hasText: 'Committed train tickets' })).toHaveCount(0);
    await bobContext.close();
    await expect(alicePresence).not.toContainText('Presence Bob');
    expect(await alicePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await aliceContext.close();
    await bobContext.close().catch(() => {});
    await request.delete(`${backend}/api/groups/${group.id}`, { headers: auth(alice.token) });
  }
});

test('transaction revisions reject stale updates and removals on the real database', async ({ request }) => {
  const a = await authenticate(undefined, 'Revision Alice');
  const b = await authenticate(undefined, 'Revision Bob');
  const groupResponse = await request.post(`${backend}/api/groups`, { headers: auth(a.token), data: { name: 'Revision test', memberIds: [b.user.id], baseCurrency: 'SGD' } });
  expect(groupResponse.ok()).toBeTruthy();
  const { group } = await groupResponse.json();
  try {
    const expenseData = { groupId: group.id, description: 'Original', amount: 20, paidBy: a.user.id, memberIds: [a.user.id, b.user.id], currency: 'SGD', fxRate: 1, splitMethod: 'equal' };
    const createdResponse = await request.post(`${backend}/api/expenses`, { headers: auth(a.token), data: expenseData });
    expect(createdResponse.ok()).toBeTruthy();
    const { expense } = await createdResponse.json();
    expect(expense.revision).toBe(1);
    const path = `${backend}/api/expenses/${expense.id}`;
    const first = await request.put(path, { headers: auth(a.token), data: { ...expenseData, description: 'First saved edit', expectedRevision: 1 } });
    expect(first.ok()).toBeTruthy();
    expect((await first.json()).expense.revision).toBe(2);
    const stale = await request.put(path, { headers: auth(b.token), data: { ...expenseData, description: 'Stale edit', expectedRevision: 1 } });
    expect(stale.status()).toBe(409);
    expect((await (await request.get(path, { headers: auth(b.token) })).json()).expense.description).toBe('First saved edit');
    const staleDelete = await request.delete(`${path}?expectedRevision=1`, { headers: auth(b.token) });
    expect(staleDelete.status()).toBe(409);
    expect((await request.get(path, { headers: auth(a.token) })).ok()).toBeTruthy();

    const paymentResponse = await request.post(`${backend}/api/payments`, { headers: auth(b.token), data: { groupId: group.id, fromUser: b.user.id, toUser: a.user.id, amount: 5, currency: 'SGD', fxRate: 1 } });
    expect(paymentResponse.ok()).toBeTruthy();
    const { payment } = await paymentResponse.json();
    expect(payment.revision).toBe(1);
    const paymentPath = `${backend}/api/payments/${payment.id}`;
    const revisedPayment = await request.put(paymentPath, { headers: auth(a.token), data: { amount: 7, note: 'Corrected', expectedRevision: 1 } });
    expect(revisedPayment.ok()).toBeTruthy();
    expect((await revisedPayment.json()).payment.revision).toBe(2);
    expect((await request.put(paymentPath, { headers: auth(b.token), data: { amount: 3, expectedRevision: 1 } })).status()).toBe(409);
    expect((await request.delete(`${paymentPath}?expectedRevision=1`, { headers: auth(b.token) })).status()).toBe(409);
    const payments = await (await request.get(`${backend}/api/payments?groupId=${group.id}`, { headers: auth(a.token) })).json();
    expect(payments.payments.find((p: any) => p.id === payment.id)).toMatchObject({ amount: 7, revision: 2, note: 'Corrected' });
    expect((await request.delete(`${paymentPath}?expectedRevision=2`, { headers: auth(a.token) })).ok()).toBeTruthy();
    expect((await request.delete(`${path}?expectedRevision=2`, { headers: auth(a.token) })).ok()).toBeTruthy();
  } finally {
    await request.delete(`${backend}/api/groups/${group.id}`, { headers: auth(a.token) });
  }
});

test('settlement recording and removing is visible to another open group member', async ({ browser, request }) => {
  const creditor = await authenticate(undefined, 'Live Creditor');
  const debtor = await authenticate(undefined, 'Live Debtor');
  const response = await request.post(`${backend}/api/groups`, { headers: auth(creditor.token), data: { name: 'Live settlement', baseCurrency: 'SGD', memberIds: [debtor.user.id] } });
  expect(response.ok()).toBeTruthy();
  const { group } = await response.json();
  const creditorContext = await browser.newContext();
  const debtorContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await creditorContext.addInitScript(token => localStorage.setItem('token', token), creditor.token);
  await debtorContext.addInitScript(token => localStorage.setItem('token', token), debtor.token);
  const creditorPage = await creditorContext.newPage();
  const debtorPage = await debtorContext.newPage();
  try {
    const expenseResponse = await request.post(`${backend}/api/expenses`, { headers: auth(creditor.token), data: { groupId: group.id, description: 'Shared lunch', amount: 20, paidBy: creditor.user.id, memberIds: [creditor.user.id, debtor.user.id], currency: 'SGD', fxRate: 1, splitMethod: 'equal' } });
    expect(expenseResponse.ok()).toBeTruthy();
    await Promise.all([creditorPage.goto(`${frontend}/groups/${group.id}`), debtorPage.goto(`${frontend}/groups/${group.id}/settle-up`)]);
    const presence = creditorPage.getByRole('region', { name: 'Live group presence' });
    await expect(presence).toContainText('Live Debtor');
    await debtorPage.getByRole('button', { name: /You owe Live Creditor/i }).click();
    await expect(presence).toContainText(/Recording settlement/i);
    await debtorPage.getByLabel('Amount (SGD)').fill('4.00');
    await debtorPage.getByRole('button', { name: 'Record payment' }).click();
    const settlement = creditorPage.getByRole('article').filter({ hasText: 'Live Debtor paid Live Creditor' });
    await expect(settlement).toBeVisible();
    await expect(settlement).toContainText('S$4.00');
    await debtorPage.getByRole('button', { name: /Delete payment from Live Debtor to Live Creditor/i }).click();
    await expect(presence).toContainText(/Removing settlement/i);
    await debtorPage.getByRole('dialog').getByRole('button', { name: /Delete payment|Delete settlement|Confirm delete/i }).click();
    await expect(settlement).toHaveCount(0);
    expect(await debtorPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    await creditorContext.close();
    await debtorContext.close();
    await request.delete(`${backend}/api/groups/${group.id}`, { headers: auth(creditor.token) });
  }
});
