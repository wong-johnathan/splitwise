import request from 'supertest';
import express from 'express';

jest.mock('../../db/pool', () => ({
  query: jest.fn(),
}));

jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.userId = 1;
    next();
  },
  AuthRequest: {},
}));

jest.mock('../../services/balance', () => ({
  simplifyDebts: jest.fn().mockReturnValue([]),
}));

describe('POST /groups/:id/members', () => {
  let app: express.Application;
  let mockQuery: jest.Mock;

  beforeAll(() => {
    mockQuery = require('../../db/pool').query;
    const groupsRouter = require('../groups').default;
    app = express();
    app.use(express.json());
    app.use('/', groupsRouter);
  });

  beforeEach(() => {
    mockQuery.mockReset();
  });

  it('returns 201 with member info for a valid user', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 5 }] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ id: 2, name: 'Alice', email: 'alice@example.com' }] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app).post('/5/members').send({ userId: 2 });

    expect(res.status).toBe(201);
    expect(res.body.member).toMatchObject({
      id: 2,
      name: 'Alice',
      email: 'alice@example.com',
    });
  });

  it('returns 404 when the target user does not exist', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 5 }] })
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app).post('/5/members').send({ userId: 999 });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('User not found');
  });

  it('returns 404 when the group does not exist', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const res = await request(app).post('/999/members').send({ userId: 2 });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Group not found');
  });

  it('returns 403 when requester is not a group member', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 5 }] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app).post('/5/members').send({ userId: 2 });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Not a member of this group');
  });

  it('returns 400 when userId is missing', async () => {
    const res = await request(app).post('/5/members').send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('userId is required');
  });
});

describe('group balances and currency settings', () => {
  let app: express.Application;
  let mockQuery: jest.Mock;

  beforeAll(() => {
    mockQuery = require('../../db/pool').query;
    app = express();
    app.use(express.json());
    app.use('/', require('../groups').default);
  });
  beforeEach(() => mockQuery.mockReset());

  it('uses base balance rather than any individual native currency balance on the dashboard', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Trip', base_currency: 'EUR' }] })
      .mockResolvedValueOnce({ rows: [
        { group_id: 5, user_id: 1, name: 'Alice', currency: 'EUR', net_balance: '10.00', base_balance: '8.50' },
        { group_id: 5, user_id: 1, name: 'Alice', currency: 'USD', net_balance: '-2.00', base_balance: '8.50' },
      ] });
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.groups[0].balance).toBe(8.5);
  });

  it('rejects a base currency change when transactions already exist', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ base_currency: 'EUR', has_transactions: true }] });
    const res = await request(app).put('/5').send({ baseCurrency: 'SGD' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Base currency cannot change');
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it('allows changing the base currency before the first transaction', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{}] })
      .mockResolvedValueOnce({ rows: [{ base_currency: 'EUR', has_transactions: false }] })
      .mockResolvedValueOnce({ rows: [{ id: 5, base_currency: 'SGD' }] });
    const res = await request(app).put('/5').send({ baseCurrency: 'SGD' });
    expect(res.status).toBe(200);
    expect(res.body.group.base_currency).toBe('SGD');
  });
});
