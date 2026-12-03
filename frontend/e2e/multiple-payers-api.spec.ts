import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const api = 'http://localhost:4000/api';

test('multiple payers reconcile across expense edits, dashboards and settlements', async ({ request }) => {
  const alice = await authenticate(undefined, 'Multiple Payers Alice');
  const bob = await authenticate(undefined, 'Multiple Payers Bob');
  const charlie = await authenticate(undefined, 'Multiple Payers Charlie');
  const ids = [alice.user.id, bob.user.id, charlie.user.id];
  const headers = { Authorization: `Bearer ${alice.token}` };
  const createGroup = await request.post(`${api}/groups`, {
    headers,
    data: {
      name: 'Multiple Payers API Test', memberIds: ids.slice(1),
      baseCurrency: 'EUR', multiCurrency: true,
    },
  });
  expect(createGroup.status()).toBe(201);
  const { group } = await createGroup.json();

  try {
    // Store a deterministic historical conversion rate so the test is not
    // dependent on live FX services. Payers and charged participants differ.
    const expenseBody = {
      groupId: group.id, description: 'Shared dinner', amount: 10.01,
      currency: 'USD', fxRate: 0.8, splitMethod: 'custom',
      payers: [{ userId: ids[0], amount: 6.01 }, { userId: ids[1], amount: 4 }],
      splits: ids.map((userId, i) => ({ userId, amount: i === 0 ? 3.33 : 3.34 })),
    };
    const createExpense = await request.post(`${api}/expenses`, { headers, data: expenseBody });
    expect(createExpense.status()).toBe(201);
    const created = await createExpense.json();
    const expenseId = created.expense.id;
    expect(created.expense.paid_by).toBe(ids[0]);
    expect(created.payers.map((p: any) => [p.user_id, p.amount, p.amount_in_base])).toEqual([
      [ids[0], 6.01, 4.81], [ids[1], 4, 3.2],
    ]);

    const readExpense = await request.get(`${api}/expenses/${expenseId}`, { headers });
    expect(readExpense.ok()).toBeTruthy();
    expect((await readExpense.json()).expense.payers.map((p: any) => p.name)).toEqual([
      'Multiple Payers Alice', 'Multiple Payers Bob',
    ]);
    const history = await request.get(`${api}/expenses?groupId=${group.id}`, { headers });
    expect(history.ok()).toBeTruthy();
    expect((await history.json()).expenses[0].payers.map((p: any) => p.amount)).toEqual([6.01, 4]);

    const readBalances = async () => {
      const response = await request.get(`${api}/groups/${group.id}`, { headers });
      expect(response.ok()).toBeTruthy();
      const data = await response.json();
      const map = new Map(data.balances.map((b: any) => [b.userId, b.balance]));
      return { balances: ids.map(id => map.get(id)), debts: data.debts };
    };
    expect((await readBalances()).balances).toEqual([2.14, 0.53, -2.67]);

    const dashboard = await request.get(`${api}/groups`, { headers });
    expect(dashboard.ok()).toBeTruthy();
    expect((await dashboard.json()).groups.find((g: any) => g.id === group.id).balance).toBe(2.14);

    const changed = await request.put(`${api}/expenses/${expenseId}`, {
      headers,
      data: {
        ...expenseBody,
        description: 'Shared dinner (updated)',
        payers: [{ userId: ids[0], amount: 5.01 }, { userId: ids[1], amount: 5 }],
      },
    });
    expect(changed.status()).toBe(200);
    expect((await changed.json()).payers.map((p: any) => p.amount)).toEqual([5.01, 5]);
    expect((await readBalances()).balances).toEqual([1.34, 1.33, -2.67]);

    const charlieHeaders = { Authorization: `Bearer ${charlie.token}` };
    for (const [toUser, amount] of [[ids[0], 1.34], [ids[1], 1.33]]) {
      const payment = await request.post(`${api}/payments`, {
        headers: charlieHeaders,
        data: { groupId: group.id, toUser, amount, currency: 'EUR' },
      });
      expect(payment.status()).toBe(201);
    }
    expect(await readBalances()).toEqual({ balances: [0, 0, 0], debts: [] });
  } finally {
    // Delete the disposable group and its related rows after assertions.
    await request.delete(`${api}/groups/${group.id}`, { headers });
  }
});
