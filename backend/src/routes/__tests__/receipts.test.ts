import express from 'express';
import request from 'supertest';

const mockQuery = jest.fn();
const mockClient = { query: jest.fn(), release: jest.fn() };

jest.mock('../../db/pool', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  pool: { connect: async () => mockClient },
}));
jest.mock('../../middleware/auth', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'Unauthorized' });
    req.userId = 9;
    next();
  },
}));

import receiptsRouter from '../receipts';

const app = express();
app.use(express.json());
app.use('/api/receipts', receiptsRouter);

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const metadata = { id: 12, expense_id: 3, filename: 'Dinner.png', content_type: 'image/png', size_bytes: png.length, uploaded_at: '2026-12-03', uploaded_by: 9 };
const authenticated = { Authorization: 'Bearer test-token' };

describe('receipt routes', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockClient.query.mockReset();
    mockClient.release.mockReset();
  });

  it('requires authentication', async () => {
    const response = await request(app).get('/api/receipts/expense/3');
    expect(response.status).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('lists only receipt metadata and returns an empty array for an authorized expense with no receipts', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [metadata] }).mockResolvedValueOnce({ rows: [{ id: null }] });
    const response = await request(app).get('/api/receipts/expense/3').set(authenticated);
    expect(response.status).toBe(200);
    expect(response.body.receipts).toEqual([metadata]);
    expect(mockQuery.mock.calls[0][1]).toEqual([3, 9]);
    expect((await request(app).get('/api/receipts/expense/3').set(authenticated)).body.receipts).toEqual([]);
  });

  it('does not expose receipt metadata or bytes outside the group', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect((await request(app).get('/api/receipts/expense/3').set(authenticated)).status).toBe(404);
    expect((await request(app).get('/api/receipts/12').set(authenticated)).status).toBe(404);
    expect((await request(app).delete('/api/receipts/12').set(authenticated)).status).toBe(404);
    for (const [, params] of mockQuery.mock.calls) expect(params[1]).toBe(9);
  });

  it('uploads a valid receipt using an authorized, locked expense and sanitizes its name', async () => {
    mockClient.query.mockResolvedValueOnce({ rows: [] }) // begin
      .mockResolvedValueOnce({ rows: [{ id: 3 }] })
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [metadata] })
      .mockResolvedValueOnce({ rows: [] }); // commit
    const response = await request(app).post('/api/receipts/expense/3').set(authenticated)
      .set('Content-Type', 'image/png').set('X-Receipt-Filename', encodeURIComponent('../Dinner.png'))
      .send(png);
    expect(response.status).toBe(201);
    expect(response.body.receipt).toEqual(metadata);
    expect(mockClient.query.mock.calls[1][1]).toEqual([3, 9]);
    expect(mockClient.query.mock.calls[3][1]).toEqual([3, 9, 'Dinner.png', 'image/png', png.length, png]);
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported types, mismatched image signatures, oversized files and invalid filenames before writes', async () => {
    const upload = (contentType: string, filename: string, body: Buffer) => request(app)
      .post('/api/receipts/expense/3').set(authenticated)
      .set('Content-Type', contentType).set('X-Receipt-Filename', filename).send(body);
    expect((await upload('text/plain', 'receipt.txt', Buffer.from('text'))).status).toBe(415);
    expect((await upload('image/png', 'receipt.png', Buffer.from('not png'))).status).toBe(400);
    expect((await upload('image/png', '%ZZ', png)).status).toBe(400);
    expect((await upload('application/pdf', 'receipt.pdf', Buffer.alloc(5 * 1024 * 1024 + 1))).status).toBe(413);
    expect(mockClient.query).not.toHaveBeenCalled();
  });

  it('does not let a non-member add a receipt and enforces five receipts per expense', async () => {
    const upload = () => request(app).post('/api/receipts/expense/3').set(authenticated)
      .set('X-Receipt-Filename', 'receipt.png').set('Content-Type', 'image/png').send(png);
    mockClient.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    expect((await upload()).status).toBe(404);
    mockClient.query.mockReset();
    mockClient.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ id: 3 }] })
      .mockResolvedValueOnce({ rows: [{ count: '5' }] }).mockResolvedValueOnce({ rows: [] });
    expect((await upload()).status).toBe(409);
    expect(mockClient.query).toHaveBeenCalledTimes(4);
  });

  it('downloads private bytes as an attachment, not inline content, and deletes only a permitted receipt', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ ...metadata, content: png }] });
    const response = await request(app).get('/api/receipts/12').set(authenticated);
    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toMatch(/^attachment;.*Dinner.png/);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.body).toEqual(png);
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 12 }] });
    expect((await request(app).delete('/api/receipts/12').set(authenticated)).status).toBe(200);
  });
});
