import express from 'express';
import request from 'supertest';
import { pool, query } from '../../db/pool';
import remindersRouter from '../reminders';

jest.mock('../../db/pool', () => ({
  query: jest.fn(),
  pool: { connect: jest.fn() },
}));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
}));

const app = express().use(express.json()).use('/api/reminders', remindersRouter);
const db = query as jest.Mock;
const connect = pool.connect as jest.Mock;
const tx = jest.fn();
const release = jest.fn();
const endpoint = '/api/reminders';

function rows(...values: any[]) { return { rows: values }; }

beforeEach(() => {
  jest.resetAllMocks();
  connect.mockResolvedValue({ query: tx, release });
});

describe('payment reminder inbox and consent', () => {
  it('defaults to opt-out and returns the unread count', async () => {
    db.mockImplementation((sql: string) => {
      if (sql.includes('COUNT(*)')) return Promise.resolve(rows({ unread_count: '0' }));
      return Promise.resolve(rows());
    });
    const result = await request(app).get(endpoint);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ enabled: false, unreadCount: 0, reminders: [] });
    expect(db.mock.calls.every(call => call[1][0] === 1)).toBe(true);
  });

  it('requires explicit boolean preference changes', async () => {
    expect((await request(app).put(endpoint + '/preferences').send({ enabled: 'true' })).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
    db.mockResolvedValue(rows({ enabled: true }));
    const result = await request(app).put(endpoint + '/preferences').send({ enabled: true });
    expect(result.status).toBe(200);
    expect(result.body.enabled).toBe(true);
    expect(db.mock.calls[0][1]).toEqual([1, true]);
  });

  it('returns unread count independently for the navigation badge', async () => {
    db.mockResolvedValue(rows({ unread_count: '3' }));
    const result = await request(app).get(endpoint + '/unread-count');
    expect(result.body).toEqual({ unreadCount: 3 });
    expect(db.mock.calls[0][1]).toEqual([1]);
  });

  it('marks a received reminder read and returns the updated count', async () => {
    db.mockResolvedValueOnce(rows({ read_at: '2026-12-03T01:00:00Z' })).mockResolvedValueOnce(rows({ unread_count: 2 }));
    const result = await request(app).put(endpoint + '/7/read');
    expect(result.body).toEqual({ readAt: '2026-12-03T01:00:00Z', unreadCount: 2 });
    expect(db.mock.calls[0][1]).toEqual([7, 1]);
  });

  it('marks all received reminders read', async () => {
    db.mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows({ unread_count: 0 }));
    const result = await request(app).put(endpoint + '/read-all');
    expect(result.body).toEqual({ unreadCount: 0 });
    expect(db.mock.calls[0][1]).toEqual([1]);
  });
});

describe('sending in-app reminders', () => {
  it('requires two distinct group participants', async () => {
    expect((await request(app).post(endpoint).send({ groupId: 7, recipientId: 1 })).status).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  function arrangeSend(debt = true, enabled = true, throttled = false) {
    tx.mockImplementation((sql: string) => {
      if (sql.includes('FROM groups g')) return Promise.resolve(rows({ base_currency: 'EUR' }));
      if (sql.includes('split_shares AS')) return Promise.resolve(rows(
        { user_id: 1, base_balance: debt ? '17.25' : '0.00' },
        { user_id: 2, base_balance: debt ? '-17.25' : '0.00' },
      ));
      if (sql.includes('FROM reminder_preferences')) return Promise.resolve(rows({ enabled }));
      if (sql.includes('FROM payment_reminders')) return Promise.resolve(throttled ? rows({ id: 95 }) : rows());
      if (sql.includes('INSERT INTO payment_reminders')) return Promise.resolve(rows({ id: 87, amount: '17.25', currency: 'EUR', sent_at: '2026-12-03T01:00:00Z' }));
      return Promise.resolve(rows());
    });
  }

  it('uses current authoritative debt and group currency, not client supplied amount', async () => {
    arrangeSend();
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2, amount: 1000, currency: 'USD' });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({ reminder: { id: 87, amount: 17.25, currency: 'EUR' } });
    const insert = tx.mock.calls.find(call => call[0].includes('INSERT INTO payment_reminders'));
    expect(insert?.[1]).toEqual([7, 1, 2, 17.25, 'EUR']);
    expect(tx).toHaveBeenCalledWith('COMMIT');
    expect(release).toHaveBeenCalled();
  });

  it('does not send when there is no outstanding suggested payment', async () => {
    arrangeSend(false);
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2 });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/no longer.*outstanding/i);
    expect(tx).toHaveBeenCalledWith('ROLLBACK');
  });

  it('does not send to members who have not opted in', async () => {
    arrangeSend(true, false);
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2 });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/not enabled/i);
    expect(tx.mock.calls.some(call => call[0].includes('INSERT INTO payment_reminders'))).toBe(false);
  });

  it('throttles repeat reminder requests for a recipient', async () => {
    arrangeSend(true, true, true);
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2 });
    expect(result.status).toBe(429);
    expect(result.body.error).toMatch(/24 hours/i);
    expect(tx.mock.calls.some(call => call[0].includes('INSERT INTO payment_reminders'))).toBe(false);
  });

  it('does not send reminders for archived groups', async () => {
    tx.mockImplementation((sql: string) => Promise.resolve(
      sql.includes('FROM groups g') ? rows({ base_currency: 'EUR', archived_at: '2026-12-02T00:00:00Z' }) : rows(),
    ));
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2 });
    expect(result.status).toBe(409);
    expect(result.body.error).toMatch(/archived/i);
    expect(tx).toHaveBeenCalledWith('ROLLBACK');
  });

  it('only allows reminders within a shared group', async () => {
    tx.mockResolvedValue(rows());
    const result = await request(app).post(endpoint).send({ groupId: 7, recipientId: 2 });
    expect(result.status).toBe(403);
    expect(tx).toHaveBeenCalledWith('ROLLBACK');
  });
});
