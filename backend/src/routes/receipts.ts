import express, { Router, type ErrorRequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { query, pool } from '../db/pool';
import { requireAuth, AuthRequest } from '../middleware/auth';

const router = Router();
router.use(requireAuth);

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_RECEIPTS = 5;
const allowedTypes = ['image/png', 'image/jpeg', 'application/pdf'] as const;
type ReceiptType = (typeof allowedTypes)[number];

const metadata = 'id, expense_id, filename, content_type, size_bytes, uploaded_at, uploaded_by';

router.use((_req, res, next) => {
  // Receipts are private group data; never let intermediaries cache it.
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});

function parseId(value: string): number | null {
  const id = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

function receiptType(value: string | undefined): ReceiptType | null {
  const type = value?.split(';')[0]?.trim().toLowerCase();
  return allowedTypes.find((item) => item === type) ?? null;
}

// The browser's Content-Type alone does not establish the file format.
function matchesSignature(content: Buffer, type: ReceiptType): boolean {
  const signatures: Record<ReceiptType, Buffer> = {
    'image/png': Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    'image/jpeg': Buffer.from([255, 216, 255]),
    'application/pdf': Buffer.from('%PDF-'),
  };
  const signature = signatures[type];
  return content.length > signature.length && content.subarray(0, signature.length).equals(signature);
}

function receiptFilename(header: string | undefined, type: ReceiptType): string | null {
  if (!header) return null;
  let filename: string;
  try {
    filename = decodeURIComponent(header).split(/[\\/]/).pop()!
      .replace(/[\p{C}]/gu, '').trim();
  } catch {
    return null;
  }
  if (!filename || filename === '.' || filename === '..') return null;
  const extension = type === 'image/png' ? '.png' : type === 'image/jpeg' ? '.jpg' : '.pdf';
  const validExtension = type === 'image/jpeg' ? /\.jpe?g$/i : type === 'image/png' ? /\.png$/i : /\.pdf$/i;
  // Normalize extension and bound the basename; never use the name as a path.
  if (!validExtension.test(filename) || Array.from(filename).length > 180) {
    filename = Array.from(filename.replace(/\.[^.]*$/, '') || 'receipt').slice(0, 175).join('') + extension;
  }
  return filename;
}

const notFound = 'Receipt or expense not found';

// List metadata for an expense only if the requester is currently a member.
router.get('/expense/:expenseId', async (req: AuthRequest, res) => {
  const expenseId = parseId(req.params.expenseId);
  if (expenseId === null) return res.status(400).json({ error: 'Invalid expense ID' });
  try {
    const result = await query(
      `SELECT r.id, r.expense_id, r.filename, r.content_type, r.size_bytes, r.uploaded_at, r.uploaded_by
       FROM expenses e
       JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = $2
       LEFT JOIN expense_receipts r ON r.expense_id = e.id
       WHERE e.id = $1 ORDER BY r.uploaded_at, r.id`,
      [expenseId, req.userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: notFound });
    return res.json({ receipts: result.rows.filter((row) => row.id !== null) });
  } catch (error) {
    console.error('List receipts error:', error);
    return res.status(500).json({ error: 'Could not load receipts' });
  }
});

// Store a raw, bounded binary file rather than large base64 JSON bodies.
router.post(
  '/expense/:expenseId',
  express.raw({ type: (req) => receiptType(req.headers['content-type']) !== null, limit: MAX_FILE_SIZE, inflate: false }),
  async (req: AuthRequest, res) => {
    const expenseId = parseId(req.params.expenseId);
    if (expenseId === null) return res.status(400).json({ error: 'Invalid expense ID' });
    const type = receiptType(req.get('Content-Type'));
    if (type === null) return res.status(415).json({ error: 'Only PNG, JPEG and PDF receipts are supported' });
    const filename = receiptFilename(req.get('X-Receipt-Filename'), type);
    if (!filename) return res.status(400).json({ error: 'A valid receipt filename is required' });
    const content = req.body;
    if (!Buffer.isBuffer(content) || !content.length || !matchesSignature(content, type)) {
      return res.status(400).json({ error: 'Receipt does not match its selected file type' });
    }
    if (content.length > MAX_FILE_SIZE) return res.status(413).json({ error: 'Receipt must be 5 MB or smaller' });

    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      // Serialize all attachment uploads to the same expense so the file-count
      // cap is respected even if two people upload concurrently.
      const expense = await client.query(
        `SELECT e.id FROM expenses e
         JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = $2
         WHERE e.id = $1 FOR UPDATE OF e, gm`,
        [expenseId, req.userId],
      );
      if (!expense.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: notFound });
      }
      const count = await client.query('SELECT COUNT(*) AS count FROM expense_receipts WHERE expense_id = $1', [expenseId]);
      if (Number(count.rows[0].count) >= MAX_RECEIPTS) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'An expense can have up to 5 receipts' });
      }
      const result = await client.query(
        `INSERT INTO expense_receipts (expense_id, uploaded_by, filename, content_type, size_bytes, content)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${metadata}`,
        [expenseId, req.userId, filename, type, content.length, content],
      );
      await client.query('COMMIT');
      return res.status(201).json({ receipt: result.rows[0] });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('Upload receipt error:', error);
      return res.status(500).json({ error: 'Could not upload receipt' });
    } finally {
      client?.release();
    }
  },
);

// Always download rather than embedding untrusted document content.
router.get('/:id', async (req: AuthRequest, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: 'Invalid receipt ID' });
  try {
    const result = await query(
      `SELECT r.filename, r.content_type, r.content
       FROM expense_receipts r JOIN expenses e ON e.id = r.expense_id
       JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = $2
       WHERE r.id = $1`,
      [id, req.userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: notFound });
    const receipt = result.rows[0];
    res.attachment(receipt.filename);
    res.set('Content-Type', receipt.content_type);
    return res.send(receipt.content);
  } catch (error) {
    console.error('Download receipt error:', error);
    return res.status(500).json({ error: 'Could not download receipt' });
  }
});

router.delete('/:id', async (req: AuthRequest, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: 'Invalid receipt ID' });
  try {
    const result = await query(
      `DELETE FROM expense_receipts r USING expenses e, group_members gm
       WHERE r.id = $1 AND e.id = r.expense_id AND gm.group_id = e.group_id AND gm.user_id = $2
       RETURNING r.id`,
      [id, req.userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: notFound });
    return res.json({ message: 'Receipt deleted' });
  } catch (error) {
    console.error('Delete receipt error:', error);
    return res.status(500).json({ error: 'Could not delete receipt' });
  }
});

const uploadErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Receipt must be 5 MB or smaller' });
    return;
  }
  if (err?.type === 'encoding.unsupported') {
    res.status(415).json({ error: 'Compressed receipt uploads are not supported' });
    return;
  }
  next(err);
};
router.use(uploadErrorHandler);

export default router;
