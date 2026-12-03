import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';

const mockClientQuery = jest.fn();
const mockRelease = jest.fn();
const mockQuery = jest.fn();
jest.mock('../../db/pool', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { connect: async () => ({ query: mockClientQuery, release: mockRelease }) },
}));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 1; next(); },
}));

const token = 'a'.repeat(43);
const expiresAt = '2026-12-10T12:00:00.000Z';
const ok = (rows: any[] = []) => ({ rows });
let app: express.Application;

beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/', require('../group-features').default);
});
beforeEach(() => {
  mockClientQuery.mockReset();
  mockQuery.mockReset();
  mockRelease.mockClear();
});

describe('Group invitations', () => {
  it('returns the active expiration to the group owner without exposing the token', async () => {
    mockQuery.mockResolvedValue(ok([{ expires_at: expiresAt }]));
    const res = await request(app).get('/5/invite');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ expiresAt });
    expect(mockQuery).toHaveBeenCalledWith(expect.any(String), [5, 1]);
  });

  it('issues a random 7-day token and stores only its hash', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ id: 5, archived_at: null }])).mockResolvedValueOnce(ok([{ expires_at: expiresAt }])).mockResolvedValueOnce(ok());
    const res = await request(app).post('/5/invite');
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.expiresAt).toBe(expiresAt);
    const hash = createHash('sha256').update(res.body.token).digest('hex');
    expect(mockClientQuery.mock.calls[2][1]).toEqual([5, hash]);
    expect(mockClientQuery.mock.calls[2][0]).toContain("INTERVAL '7 days'");
    expect(mockRelease).toHaveBeenCalled();
  });

  it('invites someone only for an active group', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ id: 5, archived_at: '2026-12-02T12:00:00Z' }])).mockResolvedValueOnce(ok());
    const res = await request(app).post('/5/invite');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/restore/i);
    expect(mockClientQuery.mock.calls).toHaveLength(3);
  });

  it('returns the group name and membership status for an unexpired invite', async () => {
    mockQuery.mockResolvedValue(ok([{ group_id: 5, group_name: 'Bali', expires_at: expiresAt, already_member: false }]));
    const res = await request(app).get(`/invite/${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ groupId: 5, groupName: 'Bali', expiresAt, alreadyMember: false });
  });

  it('explains when an invitation is no longer available', async () => {
    mockQuery.mockResolvedValue(ok());
    const res = await request(app).get(`/invite/${token}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/expired|revoked/i);
  });

  it('adds membership once and returns the joined group', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ group_id: 5 }])).mockResolvedValueOnce(ok([{ id: 5, archived_at: null }])).mockResolvedValueOnce(ok([{ group_id: 5 }])).mockResolvedValueOnce(ok([{ user_id: 1 }])).mockResolvedValueOnce(ok());
    const res = await request(app).post(`/invite/${token}/join`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ groupId: 5, joined: true });
    expect(mockClientQuery.mock.calls[4][1]).toEqual([5, 1]);
    expect(mockClientQuery.mock.calls[4][0]).toContain('ON CONFLICT DO NOTHING');
  });

  it('revokes an active link for the group owner', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ id: 5, archived_at: null }])).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const res = await request(app).delete('/5/invite');
    expect(res.status).toBe(200);
    expect(mockClientQuery.mock.calls[2][0]).toContain('DELETE FROM group_invites');
  });
});

describe('Archive group', () => {
  it('keeps group history, sets archived timestamp, revokes invite and pauses recurring expenses', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ id: 5, archived_at: null }])).mockResolvedValueOnce(ok([{ archived_at: '2026-12-03T12:00:00Z' }])).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const res = await request(app).put('/5/archive').send({ archived: true });
    expect(res.status).toBe(200);
    expect(res.body.archivedAt).toBe('2026-12-03T12:00:00Z');
    expect(mockClientQuery.mock.calls[2][0]).toContain('UPDATE groups');
    expect(mockClientQuery.mock.calls[3][0]).toContain('DELETE FROM group_invites');
    expect(mockClientQuery.mock.calls[4][0]).toContain('UPDATE recurring_expenses SET active = FALSE');
    expect(mockClientQuery.mock.calls[1][1]).toEqual([5, 1]);
  });

  it('restores a group without deleting historical records', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok([{ id: 5, archived_at: '2026-12-03T12:00:00Z' }])).mockResolvedValueOnce(ok([{ archived_at: null }])).mockResolvedValueOnce(ok());
    const res = await request(app).put('/5/archive').send({ archived: false });
    expect(res.status).toBe(200);
    expect(res.body.archivedAt).toBeNull();
    expect(mockClientQuery.mock.calls).toHaveLength(4);
  });

  it('requires group ownership for group-wide organization changes', async () => {
    mockClientQuery.mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok()).mockResolvedValueOnce(ok());
    const res = await request(app).put('/5/archive').send({ archived: true });
    expect(res.status).toBe(403);
    expect(mockClientQuery.mock.calls).toHaveLength(3);
  });
});
