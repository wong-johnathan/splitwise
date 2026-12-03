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
      .mockResolvedValueOnce({ rows: [{ user_id: 1, amount: '0.01' }, { user_id: 2, amount: '0.00' }] })
      .mockResolvedValueOnce({ rows: [] });
    const release = jest.fn();
    mockConnect.mockResolvedValue({ query: clientQuery, release });
    const res = await request(app).post('/').send({
      groupId: 5, description: 'Dinner', amount: 0.01, splitMethod: 'equal',
    });
    expect(res.status).toBe(201);
    expect(clientQuery.mock.calls[0]).toEqual(['BEGIN']);
    expect(clientQuery.mock.calls[1][1].slice(7)).toEqual(['EUR', 0.01, 1]);
    expect(clientQuery.mock.calls[2][1]).toEqual([10, 1, 0.01, null]);
    expect(clientQuery.mock.calls[3][1]).toEqual([10, 2, 0, null]);
    expect(clientQuery.mock.calls[5]).toEqual(['COMMIT']);
    expect(release).toHaveBeenCalled();
  });
});
