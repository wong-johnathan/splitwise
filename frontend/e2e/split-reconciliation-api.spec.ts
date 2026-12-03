import { test, expect } from '@playwright/test';
import { authenticate } from './helpers';

const api = 'http://localhost:4000/api';

test('only fully reconciled exact and percentage splits are persisted on create or edit', async ({ request }) => {
  const users = await Promise.all([
    authenticate(undefined, 'Split Owner'),
    authenticate(undefined, 'Split Member A'),
    authenticate(undefined, 'Split Member B'),
  ]);
  const memberIds = users.map(({ user }) => user.id);
  const headers = { Authorization: `Bearer ${users[0].token}` };
  const createdGroup = await request.post(`${api}/groups`, {
    headers, data: { name: 'Split total regression', baseCurrency: 'SGD', memberIds: memberIds.slice(1) },
  });
  expect(createdGroup.status()).toBe(201);
  const { group } = await createdGroup.json();

  try {
    const base = { groupId: group.id, description: 'Reconciled split', amount: 10.01, memberIds };
    const invalidAllocations = [
      {
        splitMethod: 'custom',
        splits: [{ userId: memberIds[0], amount: 3.34 }, { userId: memberIds[1], amount: 3.33 }, { userId: memberIds[2], amount: 3.33 }],
      },
      {
        splitMethod: 'custom',
        splits: [{ userId: memberIds[0], amount: 3.34 }, { userId: memberIds[1], amount: 3.34 }, { userId: memberIds[2], amount: 3.34 }],
      },
      {
        splitMethod: 'percentage',
        splits: memberIds.map((userId, i) => ({ userId, amount: i === 0 ? 3.35 : 3.33, percentage: 33.33 })),
      },
      {
        splitMethod: 'percentage',
        splits: memberIds.map((userId, i) => ({ userId, amount: i === 1 ? 3.33 : 3.34, percentage: i === 2 ? 33.35 : 33.33 })),
      },
      {
        splitMethod: 'custom',
        splits: [{ userId: memberIds[0], amount: 10.01 }], // total valid, selected-person set is not
      },
    ];
    for (const allocation of invalidAllocations) {
      const result = await request.post(`${api}/expenses`, { headers, data: { ...base, ...allocation } });
      expect(result.status()).toBe(400);
    }
    const empty = await request.get(`${api}/expenses?groupId=${group.id}`, { headers });
    expect((await empty.json()).expenses).toEqual([]);

    const percentages = [33.33, 33.33, 33.34];
    // A single cent belongs to the participant with the largest remainder;
    // the other selected participants retain explicit zero-cent rows.
    const createdExpense = await request.post(`${api}/expenses`, {
      headers, data: {
        ...base, amount: 0.01, splitMethod: 'percentage',
        splits: memberIds.map((userId, i) => ({ userId, percentage: percentages[i], amount: i === 2 ? 0.01 : 0 })),
      },
    });
    expect(createdExpense.status()).toBe(201);
    const { expense } = await createdExpense.json();
    async function getExpense() {
      const response = await request.get(`${api}/expenses/${expense.id}`, { headers });
      expect(response.ok()).toBeTruthy();
      return response.json();
    }
    const original = await getExpense();
    expect(original.splits.map((split: any) => [split.user_id, Number(split.amount), Number(split.percentage)]))
      .toEqual(memberIds.map((id, i) => [id, i === 2 ? 0.01 : 0, percentages[i]]));
    for (const allocation of invalidAllocations) {
      const result = await request.put(`${api}/expenses/${expense.id}`, { headers, data: { ...base, ...allocation } });
      expect(result.status()).toBe(400);
    }
    const unchanged = await getExpense();
    expect(unchanged.expense.amount).toBe(0.01);
    expect(unchanged.splits).toEqual(original.splits);

    const exactAmounts = [2.50, 3.33, 4.18];
    const corrected = await request.put(`${api}/expenses/${expense.id}`, {
      headers, data: {
        ...base, splitMethod: 'custom',
        splits: memberIds.map((userId, i) => ({ userId, amount: exactAmounts[i] })),
      },
    });
    expect(corrected.status()).toBe(200);
    expect((await getExpense()).splits.map((split: any) => Number(split.amount))).toEqual(exactAmounts);

    // Remainder ties are deterministic: first row and largest fraction
    // receive one extra cent. Total remains exactly SGD 10.01.
    const roundedAmounts = [3.34, 3.33, 3.34];
    const reconciled = await request.put(`${api}/expenses/${expense.id}`, {
      headers, data: {
        ...base, splitMethod: 'percentage',
        splits: memberIds.map((userId, i) => ({ userId, amount: roundedAmounts[i], percentage: percentages[i] })),
      },
    });
    expect(reconciled.status()).toBe(200);
    const persisted = await getExpense();
    expect(persisted.expense.amount).toBe(10.01);
    expect(persisted.splits.map((split: any) => [Number(split.amount), Number(split.percentage)]))
      .toEqual(roundedAmounts.map((amount, i) => [amount, percentages[i]]));
  } finally {
    await request.delete(`${api}/groups/${group.id}`, { headers });
  }
});
