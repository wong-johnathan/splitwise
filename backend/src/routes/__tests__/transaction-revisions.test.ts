import express from 'express';
import request from 'supertest';
import { query, pool } from '../../db/pool';
import expensesRouter from '../expenses';
import paymentsRouter from '../payments';
import { broadcastToGroup } from '../../services/websocket';
import { logActivity } from '../../services/activity-log';

jest.mock('../../db/pool', () => ({ query: jest.fn(), pool: { connect: jest.fn() } }));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
}));
jest.mock('../../services/websocket', () => ({ broadcastToGroup: jest.fn() }));
jest.mock('../../services/activity-log', () => ({ logActivity: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services/exchange-rate', () => ({ getRate: jest.fn() }));

const mockQuery = query as jest.Mock;
const mockConnect = pool.connect as unknown as jest.Mock;
const app = express().use(express.json()).use('/expenses', expensesRouter).use('/payments', paymentsRouter);
const expense = { id: 10, group_id: 5, description: 'Dinner', paid_by: 1, amount: '10.00', currency: 'SGD', amount_in_base: '10.00', fx_rate: '1', base_currency: 'SGD', multi_currency: false, expense_date: '2026-12-03', split_method: 'equal', revision: 3 };
const payment = { id: 11, group_id: 5, amount: '4.00', currency: 'SGD', amount_in_base: '4.00', fx_rate: '1', base_currency: 'SGD', multi_currency: false, from_user: 1, to_user: 2, from_name: 'Alice', to_name: 'Bob', date: '2026-12-03', revision: 2 };
const rows = (value: any[] = []) => ({ rows: value });

beforeEach(() => {
  mockQuery.mockReset(); mockConnect.mockReset(); jest.clearAllMocks();
});

describe('transaction revision conflicts', () => {
  it('rejects a stale expense edit without replacing any payers or splits', async () => {
    mockQuery.mockResolvedValueOnce(rows([expense]));
    const res = await request(app).put('/expenses/10').send({ description: 'Old edit', amount: 10, expectedRevision: 2 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/changed.*refresh/i);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockConnect).not.toHaveBeenCalled();
    expect(broadcastToGroup).not.toHaveBeenCalled();
  });

  it('avoids a lost update if the expense changes between reading and writing', async () => {
    mockQuery.mockResolvedValueOnce(rows([expense])).mockResolvedValueOnce(rows([{ user_id: 1 }, { user_id: 2 }])).mockResolvedValueOnce(rows([{ expense_id: expense.id, user_id: 1, name: 'Alice', amount: '10.00', base_amount: '10.00' }]));
    const clientQuery = jest.fn().mockResolvedValue(rows());
    mockConnect.mockResolvedValue({ query: clientQuery, release: jest.fn() });
    const res = await request(app).put('/expenses/10').send({ description: 'Old edit', amount: 10, expectedRevision: 3 });
    expect(res.status).toBe(409);
    const update = clientQuery.mock.calls.find(c => c[0].includes('UPDATE expenses'));
    expect(update[0]).toContain('revision = revision + 1');
    expect(update[0]).toMatch(/WHERE.*revision\s*=\s*\$\d+/s);
    expect(update[1].slice(-3)).toEqual([expense.id, expense.group_id, expense.revision]);
    expect(clientQuery.mock.calls).toEqual([['BEGIN'], update, ['ROLLBACK']]);
    expect(broadcastToGroup).not.toHaveBeenCalled();
    expect(logActivity).not.toHaveBeenCalled();
  });

  it('rejects a stale expense deletion without changing the ledger', async () => {
    mockQuery.mockResolvedValueOnce(rows([expense]));
    const res = await request(app).delete('/expenses/10').query({ expectedRevision: 2 });
    expect(res.status).toBe(409);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale settlement edit and retains its current values', async () => {
    mockQuery.mockResolvedValueOnce(rows([payment]));
    const res = await request(app).put('/payments/11').send({ amount: 5, expectedRevision: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/changed.*refresh/i);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(broadcastToGroup).not.toHaveBeenCalled();
  });

  it('bumps settlement revision and conditions update on the observed value even for old clients', async () => {
    mockQuery.mockResolvedValueOnce(rows([payment])).mockResolvedValueOnce(rows([{ ...payment, amount: '5.00', revision: 3 }]));
    const res = await request(app).put('/payments/11').send({ amount: 5 });
    expect(res.status).toBe(200);
    expect(res.body.payment.revision).toBe(3);
    const update = mockQuery.mock.calls[1];
    expect(update[0]).toContain('revision = revision + 1');
    expect(update[0]).toMatch(/WHERE.*revision\s*=\s*\$\d+/s);
    expect(update[1].slice(-3)).toEqual([payment.id, payment.group_id, payment.revision]);
  });

  it('does not delete a settlement when another edit won the race', async () => {
    mockQuery.mockResolvedValueOnce(rows([payment])).mockResolvedValueOnce(rows());
    const res = await request(app).delete('/payments/11').query({ expectedRevision: 2 });
    expect(res.status).toBe(409);
    expect(mockQuery.mock.calls[1][0]).toMatch(/DELETE FROM payments.*revision\s*=\s*\$\d+/s);
    expect(mockQuery.mock.calls[1][1]).toEqual([payment.id, payment.group_id, payment.revision]);
    expect(broadcastToGroup).not.toHaveBeenCalled();
    expect(logActivity).not.toHaveBeenCalled();
  });

  it('validates specified revisions instead of treating invalid values as unguarded edits', async () => {
    expect((await request(app).put('/payments/11').send({ amount: 5, expectedRevision: 0 })).status).toBe(400);
    expect((await request(app).delete('/expenses/10').query({ expectedRevision: '1.5' })).status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('includes payment revisions in the merged transaction history', async () => {
    mockQuery.mockResolvedValueOnce(rows([{}])).mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows([payment]));
    const res = await request(app).get('/expenses').query({ groupId: 5 });
    expect(res.status).toBe(200);
    expect(res.body.expenses[0]).toMatchObject({ type: 'payment', revision: 2 });
  });
});
