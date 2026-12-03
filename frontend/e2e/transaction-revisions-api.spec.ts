import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const api = 'http://localhost:4000/api';

test('simultaneous group edits use revisions and stale deletes leave the ledger intact', async ({ request }) => {
  const alice = await authenticate(undefined, 'Revision Alice');
  const bob = await authenticate(undefined, 'Revision Bob');
  const headers = [alice, bob].map(user => ({ Authorization: `Bearer ${user.token}` }));
  const [ownerId, memberId] = [alice.user.id, bob.user.id];
  const createdGroup = await request.post(`${api}/groups`, {
    headers: headers[0], data: { name: 'Transaction revisions QA', memberIds: [memberId], baseCurrency: 'SGD' },
  });
  expect(createdGroup.status()).toBe(201);
  const { group } = await createdGroup.json();

  try {
    const expenses = `${api}/expenses`;
    const payments = `${api}/payments`;
    const createdExpense = await request.post(expenses, { headers: headers[0], data: {
      groupId: group.id, description: 'Shared lunch', amount: 10, paidBy: ownerId, memberIds: [ownerId, memberId],
    } });
    expect(createdExpense.status()).toBe(201);
    const { expense } = await createdExpense.json();
    expect(expense.revision).toBe(1);
    const expenseUrl = `${expenses}/${expense.id}`;
    for (const h of headers) {
      const fetched = await request.get(expenseUrl, { headers: h });
      expect((await fetched.json()).expense.revision).toBe(1);
    }

    const expenseEdits = [
      { description: 'Alice edit', amount: 15, payerAmounts: [6, 9], splitAmounts: [7, 8] },
      { description: 'Bob edit', amount: 18, payerAmounts: [8, 10], splitAmounts: [6, 12] },
    ];
    const ids = [ownerId, memberId];
    const changes = await Promise.all(expenseEdits.map((edit, index) => request.put(expenseUrl, {
      headers: headers[index], data: {
        expectedRevision: 1, description: edit.description, amount: edit.amount, splitMethod: 'custom',
        payers: ids.map((userId, i) => ({ userId, amount: edit.payerAmounts[i] })),
        splits: ids.map((userId, i) => ({ userId, amount: edit.splitAmounts[i] })),
      },
    })));
    expect(changes.map(r => r.status()).sort()).toEqual([200, 409]);
    const winner = expenseEdits[changes.findIndex(r => r.ok())];
    const loser = changes.find(r => r.status() === 409)!;
    expect((await loser.json()).error).toMatch(/changed.*refresh/i);
    const afterExpense = await (await request.get(expenseUrl, { headers: headers[0] })).json();
    expect(afterExpense.expense).toMatchObject({ revision: 2, description: winner.description, amount: winner.amount });
    expect(afterExpense.splits.map((split: any) => split.amount)).toEqual(winner.splitAmounts);
    expect(afterExpense.payers.map((payer: any) => payer.amount)).toEqual(winner.payerAmounts);
    const staleExpenseDelete = await request.delete(`${expenseUrl}?expectedRevision=1`, { headers: headers[1] });
    expect(staleExpenseDelete.status()).toBe(409);
    expect((await (await request.get(expenseUrl, { headers: headers[0] })).json()).expense.revision).toBe(2);

    const createdPayment = await request.post(payments, { headers: headers[1], data: { groupId: group.id, toUser: ownerId, amount: 4 } });
    expect(createdPayment.status()).toBe(201);
    const { payment } = await createdPayment.json();
    expect(payment.revision).toBe(1);
    const paymentUrl = `${payments}/${payment.id}`;
    const paymentEdits = [{ amount: 5, note: 'Alice updated' }, { amount: 6, note: 'Bob updated' }];
    const paymentChanges = await Promise.all(paymentEdits.map((data, i) => request.put(paymentUrl, {
      headers: headers[i], data: { ...data, expectedRevision: 1 },
    })));
    expect(paymentChanges.map(r => r.status()).sort()).toEqual([200, 409]);
    const paymentWinner = paymentEdits[paymentChanges.findIndex(r => r.ok())];
    const stalePaymentDelete = await request.delete(`${paymentUrl}?expectedRevision=1`, { headers: headers[0] });
    expect(stalePaymentDelete.status()).toBe(409);
    const paymentList = await (await request.get(`${payments}?groupId=${group.id}`, { headers: headers[0] })).json();
    expect(paymentList.payments.find((p: any) => p.id === payment.id)).toMatchObject({ revision: 2, ...paymentWinner });

    const history = await (await request.get(`${expenses}?groupId=${group.id}`, { headers: headers[0] })).json();
    expect(history.expenses.find((item: any) => item.type === 'expense' && item.id === expense.id).revision).toBe(2);
    expect(history.expenses.find((item: any) => item.type === 'payment' && item.id === payment.id).revision).toBe(2);

    // A legacy client that did not supply a revision can still edit the latest
    // state, and both transaction types advance their revision on every edit.
    const categories = await (await request.get(`${api}/categories?groupId=${group.id}`, { headers: headers[0] })).json();
    const categoryId = categories.categories[0].id;
    const legacyExpense = await request.put(expenseUrl, { headers: headers[0], data: {
      description: 'Legacy compatible edit', amount: winner.amount, splitMethod: 'custom', categoryId,
      splits: ids.map((userId, i) => ({ userId, amount: winner.splitAmounts[i] })),
    } });
    expect(legacyExpense.status()).toBe(200);
    expect((await legacyExpense.json()).expense.revision).toBe(3);
    const legacyPayment = await request.put(paymentUrl, { headers: headers[1], data: { note: 'Legacy payment edit' } });
    expect(legacyPayment.status()).toBe(200);
    expect((await legacyPayment.json()).payment.revision).toBe(3);

    // A normal category deletion also updates expense.category_id via its
    // foreign key, so the database trigger must invalidate stale snapshots.
    expect((await request.delete(`${api}/categories/${categoryId}`, { headers: headers[1] })).status()).toBe(200);
    const afterCategoryRemoval = await (await request.get(expenseUrl, { headers: headers[0] })).json();
    expect(afterCategoryRemoval.expense).toMatchObject({ revision: 4, category_id: null });
    expect((await request.delete(`${expenseUrl}?expectedRevision=3`, { headers: headers[0] })).status()).toBe(409);
    expect((await request.delete(`${expenseUrl}?expectedRevision=4`, { headers: headers[0] })).status()).toBe(200);
    expect((await request.delete(`${paymentUrl}?expectedRevision=3`, { headers: headers[1] })).status()).toBe(200);
    const end = await (await request.get(`${expenses}?groupId=${group.id}`, { headers: headers[0] })).json();
    expect(end.expenses).toHaveLength(0);
  } finally {
    await request.delete(`${api}/groups/${group.id}`, { headers: headers[0] });
  }
});
