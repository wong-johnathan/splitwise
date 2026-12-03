import { Router, type Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool, query } from '../db/pool';
import { requireAuth, type AuthRequest } from '../middleware/auth';

const router = Router();
router.use(requireAuth);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

class FeatureError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const invalidInvite = () => new FeatureError(404, 'This invitation is invalid, expired or revoked. Ask the group owner for a new link.');
function groupIdOf(raw: string) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new FeatureError(400, 'Invalid group ID');
  return id;
}
function hashToken(raw: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) throw invalidInvite();
  return createHash('sha256').update(raw).digest('hex');
}
function respondToError(res: Response, error: unknown) {
  if (error instanceof FeatureError) return res.status(error.status).json({ error: error.message });
  console.error('Group features error:', error);
  return res.status(500).json({ error: 'Could not complete this group action. Please try again.' });
}

async function inTransaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Acquire the group row first in every owner mutation to serialize archive,
// rotation, revoke and joining against each other.
async function lockOwnedGroup(client: PoolClient, groupId: number, actorId: number) {
  const result = await client.query(
    'SELECT id, archived_at FROM groups WHERE id = $1 AND created_by = $2 FOR UPDATE',
    [groupId, actorId]
  );
  if (!result.rows.length) throw new FeatureError(403, 'Only the group owner can manage invitations or archive the group.');
  return result.rows[0] as { id: number; archived_at: string | null };
}

// The owner can see if a link is active without recovering the share token.
router.get('/:groupId/invite', async (req: AuthRequest, res) => {
  try {
    const groupId = groupIdOf(req.params.groupId);
    const result = await query(
      `SELECT i.expires_at FROM groups g
       LEFT JOIN group_invites i ON i.group_id = g.id AND i.expires_at > NOW() AND g.archived_at IS NULL
       WHERE g.id = $1 AND g.created_by = $2`,
      [groupId, req.userId]
    );
    if (!result.rows.length) throw new FeatureError(403, 'Only the group owner can manage invitations.');
    return res.json({ expiresAt: result.rows[0].expires_at });
  } catch (error) { return respondToError(res, error); }
});

router.post('/:groupId/invite', async (req: AuthRequest, res) => {
  try {
    const groupId = groupIdOf(req.params.groupId);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = await inTransaction(async (client) => {
      const group = await lockOwnedGroup(client, groupId, req.userId!);
      if (group.archived_at) throw new FeatureError(409, 'Restore this group before creating a new invitation.');
      const result = await client.query(
        `INSERT INTO group_invites (group_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '7 days')
         ON CONFLICT (group_id) DO UPDATE
         SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at, created_at = NOW()
         RETURNING expires_at`,
        [groupId, hashToken(token)]
      );
      return result.rows[0].expires_at;
    });
    return res.status(201).json({ token, expiresAt });
  } catch (error) { return respondToError(res, error); }
});

router.delete('/:groupId/invite', async (req: AuthRequest, res) => {
  try {
    const groupId = groupIdOf(req.params.groupId);
    await inTransaction(async (client) => {
      await lockOwnedGroup(client, groupId, req.userId!);
      await client.query('DELETE FROM group_invites WHERE group_id = $1', [groupId]);
    });
    return res.json({ expiresAt: null });
  } catch (error) { return respondToError(res, error); }
});

// Signed-in recipients can see just the invitation details before opting in.
router.get('/invite/:token', async (req: AuthRequest, res) => {
  try {
    const hashed = hashToken(req.params.token);
    const result = await query(
      `SELECT g.id AS group_id, g.name AS group_name, i.expires_at,
              EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id = g.id AND gm.user_id = $2) AS already_member
       FROM group_invites i JOIN groups g ON g.id = i.group_id
       WHERE i.token_hash = $1 AND i.expires_at > NOW() AND g.archived_at IS NULL`,
      [hashed, req.userId]
    );
    if (!result.rows.length) throw invalidInvite();
    const row = result.rows[0];
    return res.json({ groupId: row.group_id, groupName: row.group_name, expiresAt: row.expires_at, alreadyMember: row.already_member });
  } catch (error) { return respondToError(res, error); }
});

router.post('/invite/:token/join', async (req: AuthRequest, res) => {
  try {
    const hashed = hashToken(req.params.token);
    const result = await inTransaction(async (client) => {
      const initial = await client.query('SELECT group_id FROM group_invites WHERE token_hash = $1', [hashed]);
      if (!initial.rows.length) throw invalidInvite();
      const groupId = Number(initial.rows[0].group_id);
      const group = await client.query('SELECT id, archived_at FROM groups WHERE id = $1 FOR UPDATE', [groupId]);
      if (!group.rows.length || group.rows[0].archived_at) throw invalidInvite();
      // Re-check validity under the group lock after any concurrent owner action.
      const invite = await client.query('SELECT group_id FROM group_invites WHERE token_hash = $1 AND group_id = $2 AND expires_at > NOW()', [hashed, groupId]);
      if (!invite.rows.length) throw invalidInvite();
      const membership = await client.query(
        'INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id',
        [groupId, req.userId]
      );
      return { groupId, joined: membership.rows.length > 0 };
    });
    return res.json(result);
  } catch (error) { return respondToError(res, error); }
});

router.put('/:groupId/archive', async (req: AuthRequest, res) => {
  try {
    const groupId = groupIdOf(req.params.groupId);
    const archived = req.body?.archived;
    if (typeof archived !== 'boolean') throw new FeatureError(400, 'archived must be true or false');
    const archivedAt = await inTransaction(async (client) => {
      await lockOwnedGroup(client, groupId, req.userId!);
      const result = await client.query(
        `UPDATE groups SET archived_at = CASE WHEN $2::boolean THEN COALESCE(archived_at, NOW()) ELSE NULL END
         WHERE id = $1 RETURNING archived_at`,
        [groupId, archived]
      );
      if (archived) {
        await client.query('DELETE FROM group_invites WHERE group_id = $1', [groupId]);
        await client.query(
          `UPDATE recurring_expenses SET active = FALSE, last_error = 'The group was archived; resume when you are ready.', updated_at = NOW()
           WHERE group_id = $1 AND active`, [groupId]
        );
      }
      return result.rows[0].archived_at;
    });
    return res.json({ archivedAt });
  } catch (error) { return respondToError(res, error); }
});

export default router;
