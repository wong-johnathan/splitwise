import express from 'express';
import request from 'supertest';
import { query, pool } from '../../db/pool';
import expensesRouter from '../expenses';

jest.mock('../../db/pool', () => ({ query: jest.fn(), pool: { connect: jest.fn() } }));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
}));
jest.mock('../../services/websocket', () => ({ broadcastToGroup: jest.fn() }));
jest.mock('../../services/activity-log', () => ({ logActivity: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services/exchange-rate', () => ({ getRate: jest.fn() }));

const invalidSplits = [
  {
    label: 'custom split one cent under total', splitMethod: 'custom',
    splits: [{ userId: 1, amount: 4.99 }, { userId: 2, amount: 5 }],
    error: 'Split amounts must add up',
  },
  {
    label: 'custom split one cent over total', splitMethod: 'custom',
    splits: [{ userId: 1, amount: 5.01 }, { userId: 2, amount: 5 }],
    error: 'Split amounts must add up',
  },
  {
    label: 'percentage total 99.99%', splitMethod: 'percentage',
    splits: [{ userId: 1, amount: 5, percentage: 50 }, { userId: 2, amount: 5, percentage: 49.99 }],
    error: 'Percentages must add up',
  },
  {
    label: 'percentage total 100.01%', splitMethod: 'percentage',
    splits: [{ userId: 1, amount: 5, percentage: 50 }, { userId: 2, amount: 5, percentage: 50.01 }],
    error: 'Percentages must add up',
  },
  {
    label: 'percentages at 100% but amounts over total', splitMethod: 'percentage',
    splits: [{ userId: 1, amount: 5.01, percentage: 50 }, { userId: 2, amount: 5, percentage: 50 }],
    error: 'Split amounts must add up',
  },
  {
    label: 'balanced amounts that disagree with percentages', splitMethod: 'percentage',
    splits: [{ userId: 1, amount: 5, percentage: 40 }, { userId: 2, amount: 5, percentage: 60 }],
    error: 'Split amounts must match',
  },
  {
    label: 'custom split sub-cent precision', splitMethod: 'custom',
    splits: [{ userId: 1, amount: 5.00000001 }, { userId: 2, amount: 5 }],
    error: 'at most two decimal places',
  },
  {
    label: 'participant mismatch with selected member IDs', splitMethod: 'custom',
    splits: [{ userId: 1, amount: 10 }],
    error: 'Split rows must match',
  },
];

describe('expense creation', () => {
  const mockQuery = query as jest.Mock;
  const mockConnect = pool.connect as unknown as jest.Mock;
  const app = express().use(express.json()).use('/', expensesRouter);

  beforeEach(() => {
    mockQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ base_currency: 'EUR', multi_currency: false }] })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }] });
    mockConnect.mockReset();
  });

  it('rejects an unallocated custom split before inserting a partial expense', async () => {
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10, splitMethod: 'custom',
      splits: [{ userId: 1, amount: 9.99 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Split amounts must add up');
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it.each(invalidSplits)('rejects $label before inserting any expense rows', async ({ splitMethod, splits, error }) => {
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10, splitMethod, splits, memberIds: [1, 2],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(error);
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('creates a percentage split with every cent allocated and persisted in tie order', async () => {
    const splits = [
      { user_id: 1, amount: '5.01', percentage: '50' },
      { user_id: 2, amount: '5.00', percentage: '50' },
    ];
    const clientQuery = jest.fn().mockImplementation(async (sql: string, _params?: any[]) => {
      if (sql.includes('INSERT INTO expenses')) return { rows: [{ id: 10, amount: '10.01', currency: 'EUR' }] };
      if (sql.includes('FROM converted_payers cp')) return {
        rows: [{ expense_id: 10, user_id: 1, name: 'Alice', amount: '10.01', base_amount: '10.01' }],
      };
      if (sql.startsWith('SELECT * FROM expense_splits')) return { rows: splits };
      return { rows: [] };
    });
    mockConnect.mockResolvedValue({ query: clientQuery, release: jest.fn() });
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10.01, splitMethod: 'percentage', memberIds: [1, 2],
      splits: [{ userId: 1, amount: 5.01, percentage: 50 }, { userId: 2, amount: 5, percentage: 50 }],
    });
    expect(res.status).toBe(201);
    const inserted = clientQuery.mock.calls.filter(c => c[0].startsWith('INSERT INTO expense_splits'));
    expect(inserted.map(c => c[1])).toEqual([[10, 1, 5.01, 50], [10, 2, 5, 50]]);
    expect(res.body.splits).toEqual(splits);
    expect(clientQuery.mock.calls.at(-1)).toEqual(['COMMIT']);
  });

  it('returns useful feedback when the selected category is no longer available', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10, categoryId: 7,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Selected category is no longer available');
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('commits expense and all splits together in the actual group currency', async () => {
    const clientQuery = jest.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 10, amount: '0.01', currency: 'EUR' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ user_id: 1, amount: '0.01' }, { user_id: 2, amount: '0.00' }] })
      .mockResolvedValueOnce({ rows: [{ expense_id: 10, user_id: 1, name: 'Alice', amount: '0.01', base_amount: '0.01' }] })
      .mockResolvedValueOnce({ rows: [] });
    const release = jest.fn();
    mockConnect.mockResolvedValue({ query: clientQuery, release });
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 0.01, splitMethod: 'equal',
    });
    expect(res.status).toBe(201);
    expect(clientQuery.mock.calls[0]).toEqual(['BEGIN']);
    expect(clientQuery.mock.calls[1][1].slice(7)).toEqual(['EUR', 0.01, 1]);
    expect(clientQuery.mock.calls[2][1]).toEqual([10, 1, 0.01]);
    expect(clientQuery.mock.calls[3][1]).toEqual([10, 1, 0.01, null]);
    expect(clientQuery.mock.calls[4][1]).toEqual([10, 2, 0, null]);
    expect(clientQuery.mock.calls[7]).toEqual(['COMMIT']);
    expect(res.body.payers).toEqual([{ user_id: 1, name: 'Alice', amount: 0.01, amount_in_base: 0.01 }]);
    expect(release).toHaveBeenCalled();
  });
  it('rejects mismatched payer contributions before writing the expense', async () => {
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10,
      payers: [{ userId: 1, amount: 2 }, { userId: 2, amount: 7 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Payer amounts must add up');
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('records contributors in supplied order and returns names and native/base amounts', async () => {
    const payerRows = [
      { expense_id: 10, user_id: 2, name: 'Bob', amount: '6.00', base_amount: '6.00' },
      { expense_id: 10, user_id: 1, name: 'Alice', amount: '4.00', base_amount: '4.00' },
    ];
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 10, amount: '10.00', currency: 'EUR', paid_by: 2 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: payerRows });
    mockConnect.mockResolvedValue({ query: clientQuery, release: jest.fn() });
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 10,
      payers: [{ userId: 2, amount: 6 }, { userId: 1, amount: 4 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.expense.paid_by).toBe(2);
    expect(res.body.payers).toEqual([
      { user_id: 2, name: 'Bob', amount: 6, amount_in_base: 6 },
      { user_id: 1, name: 'Alice', amount: 4, amount_in_base: 4 },
    ]);
    expect(clientQuery.mock.calls[1][1][1]).toBe(2);
    expect(clientQuery.mock.calls[2][1]).toEqual([10, 2, 6]);
    expect(clientQuery.mock.calls[3][1]).toEqual([10, 1, 4]);
    expect(clientQuery.mock.calls[8]).toEqual(['COMMIT']);
  });
});

describe('expense updates and reads', () => {
  const mockQuery = query as jest.Mock;
  const mockConnect = pool.connect as unknown as jest.Mock;
  const app = express().use(express.json()).use('/', expensesRouter);
  const existing = {
    id: 10, group_id: 5, description: 'Dinner', paid_by: 1, amount: '10.00',
    currency: 'EUR', amount_in_base: '10.00', fx_rate: '1', base_currency: 'EUR',
    multi_currency: false, expense_date: '2026-12-03', split_method: 'equal',
  };
  const oldPayerRows = [
    { expense_id: 10, user_id: 1, name: 'Alice', amount: '6', base_amount: '6' },
    { expense_id: 10, user_id: 2, name: 'Bob', amount: '4', base_amount: '4' },
  ];

  beforeEach(() => { mockQuery.mockReset(); mockConnect.mockReset(); });

  function mockExistingPayers() {
    mockQuery
      .mockResolvedValueOnce({ rows: [existing] })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }] })
      .mockResolvedValueOnce({ rows: oldPayerRows });
  }

  function mockUpdateTransaction(payerRows: typeof oldPayerRows) {
    const clientQuery = jest.fn().mockImplementation(async (sql: string, _params?: any[]) => {
      if (sql.includes('UPDATE expenses')) return { rows: [{ ...existing, description: 'Edited' }] };
      if (sql.includes('FROM expense_splits es') && !sql.includes('converted_payers')) return { rows: [] };
      if (sql.includes('FROM converted_payers cp')) return { rows: payerRows };
      return { rows: [] };
    });
    mockConnect.mockResolvedValue({ query: clientQuery, release: jest.fn() });
    return clientQuery;
  }

  it('preserves contributions for a compatible edit without a payers field', async () => {
    mockExistingPayers();
    const clientQuery = mockUpdateTransaction(oldPayerRows);
    const res = await request(app).put('/10').send({ description: 'Edited', amount: 10, paidBy: 1 });
    expect(res.status).toBe(200);
    expect(res.body.payers.map((p: any) => p.amount)).toEqual([6, 4]);
    const inserted = clientQuery.mock.calls.filter(c => c[0].startsWith('INSERT INTO expense_payers'));
    expect(inserted.map(c => c[1])).toEqual([[10, 1, 6], [10, 2, 4]]);
  });

  it.each(invalidSplits)('rejects $label on edit without replacing stored amounts', async ({ splitMethod, splits, error }) => {
    mockExistingPayers();
    const res = await request(app).put('/10').send({
      description: 'Edited', amount: 10, splitMethod, splits, memberIds: [1, 2],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain(error);
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('replaces custom / percentage split rows only with a complete, valid cent allocation', async () => {
    mockExistingPayers();
    const clientQuery = mockUpdateTransaction(oldPayerRows);
    const res = await request(app).put('/10').send({
      description: 'Edited', amount: 10, splitMethod: 'percentage', memberIds: [1, 2],
      splits: [
        { userId: 1, amount: 3.33, percentage: 33.33 },
        { userId: 2, amount: 6.67, percentage: 66.67 },
      ],
    });
    expect(res.status).toBe(200);
    expect(clientQuery.mock.calls.find(c => c[0].startsWith('DELETE FROM expense_splits'))?.[1]).toEqual([10]);
    const inserted = clientQuery.mock.calls.filter(c => c[0].startsWith('INSERT INTO expense_splits'));
    expect(inserted.map(c => c[1])).toEqual([[10, 1, 3.33, 33.33], [10, 2, 6.67, 66.67]]);
    expect(clientQuery.mock.calls.at(-1)).toEqual(['COMMIT']);
  });

  it('requires explicit new payer amounts before changing a multi-payer expense total', async () => {
    mockExistingPayers();
    const res = await request(app).put('/10').send({ description: 'Edited', amount: 12 });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Specify payer amounts');
    expect(mockConnect).not.toHaveBeenCalled();
  });

  it('atomically replaces a multi-payer expense with an explicitly selected single payer', async () => {
    mockExistingPayers();
    const clientQuery = mockUpdateTransaction([{ ...oldPayerRows[1], amount: '10', base_amount: '10' }]);
    const res = await request(app).put('/10').send({
      description: 'Edited', amount: 10, payers: [{ userId: 2, amount: 10 }],
    });
    expect(res.status).toBe(200);
    const deleted = clientQuery.mock.calls.find(c => c[0].startsWith('DELETE FROM expense_payers'));
    expect(deleted?.[1]).toEqual([10]);
    const inserted = clientQuery.mock.calls.filter(c => c[0].startsWith('INSERT INTO expense_payers'));
    expect(inserted.map(c => c[1])).toEqual([[10, 2, 10]]);
    const updated = clientQuery.mock.calls.find(c => c[0].startsWith('UPDATE expenses'));
    expect(updated?.[1]?.[2]).toBe(2);
    expect(clientQuery.mock.calls.at(-1)).toEqual(['COMMIT']);
  });

  it('returns explicit contributions from a single expense read', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [existing] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: oldPayerRows });
    const res = await request(app).get('/10');
    expect(res.status).toBe(200);
    expect(res.body.payers).toEqual(res.body.expense.payers);
    expect(res.body.expense.payers.map((p: any) => [p.name, p.amount])).toEqual([['Alice', 6], ['Bob', 4]]);
  });

  it('returns contributors with each listed expense for group members', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [existing] })
      .mockResolvedValueOnce({ rows: oldPayerRows })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/').query({ groupId: 5 });
    expect(res.status).toBe(200);
    expect(res.body.expenses[0].payers.map((p: any) => [p.name, p.amount])).toEqual([['Alice', 6], ['Bob', 4]]);
  });
});
