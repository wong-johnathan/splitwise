import request from 'supertest';
import express from 'express';
import categoriesRouter from '../categories';
import { query } from '../../db/pool';

jest.mock('../../db/pool', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
}));

describe('category list membership', () => {
  const app = express().use(express.json()).use('/', categoriesRouter);
  const mockQuery = query as jest.Mock;
  beforeEach(() => mockQuery.mockReset());

  it('returns the group categories for its member', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ id: 5, group_id: 2, name: 'Food' }] });
    const res = await request(app).get('/').query({ groupId: 2 });
    expect(res.status).toBe(200);
    expect(res.body.categories[0].name).toBe('Food');
    expect(mockQuery.mock.calls[0][1]).toEqual([2, 1]);
  });

  it('requires group membership before retrieving the category list', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/').query({ groupId: 2 });
    expect(res.status).toBe(403);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });
});
