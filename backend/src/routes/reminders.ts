import { Router } from 'express';
import type { PoolClient } from 'pg';
import { pool, query } from '../db/pool';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { simplifyDebts } from '../services/balance';
import { GROUP_BALANCES_SQL } from '../services/group-balances';

const router = Router();
router.use(requireAuth);

const INBOX_LIMIT = 100;
const COOLDOWN_HOURS = 24;

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

// Keep count, list, and read operations scoped to the recipient's current groups.
const RECIPIENT_GROUP_EXISTS = `
  EXISTS (
    SELECT 1 FROM group_members gm
    WHERE gm.group_id = r.group_id AND gm.user_id = r.recipient_id
  )
`;

async function unreadCount(userId: number) {
  const result = await query(
    `SELECT COUNT(*) AS unread_count FROM payment_reminders r
     WHERE r.recipient_id = $1 AND r.read_at IS NULL AND ${RECIPIENT_GROUP_EXISTS}`,
    [userId],
  );
  return Number(result.rows[0]?.unread_count || 0);
}

router.get('/unread-count', async (req: AuthRequest, res) => {
  try {
    res.json({ unreadCount: await unreadCount(req.userId!) });
  } catch (error) {
    console.error('Read reminder count:', error);
    res.status(500).json({ error: 'Could not load reminder count' });
  }
});

router.get('/', async (req: AuthRequest, res) => {
  try {
    const [preference, inbox, count] = await Promise.all([
      query('SELECT enabled FROM reminder_preferences WHERE user_id = $1', [req.userId]),
      query(
        `SELECT r.id, r.group_id, g.name AS group_name, u.name AS sender_name,
                r.amount, r.currency, r.sent_at, r.read_at
         FROM payment_reminders r
         JOIN groups g ON g.id = r.group_id
         JOIN users u ON u.id = r.sender_id
         WHERE r.recipient_id = $1 AND ${RECIPIENT_GROUP_EXISTS}
         ORDER BY (r.read_at IS NULL) DESC, r.sent_at DESC, r.id DESC LIMIT $2`,
        [req.userId, INBOX_LIMIT],
      ),
      unreadCount(req.userId!),
    ]);
    res.json({
      enabled: preference.rows[0]?.enabled === true,
      unreadCount: count,
      reminders: inbox.rows.map(row => ({
        id: row.id,
        groupId: row.group_id,
        groupName: row.group_name,
        senderName: row.sender_name,
        amount: Number(row.amount),
        currency: row.currency,
        sentAt: row.sent_at,
        readAt: row.read_at,
      })),
    });
  } catch (error) {
    console.error('Read reminder inbox:', error);
    res.status(500).json({ error: 'Could not load reminders' });
  }
});

router.put('/preferences', async (req: AuthRequest, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'Choose whether to enable in-app reminders' });
  }
  try {
    const result = await query(
      `INSERT INTO reminder_preferences (user_id, enabled) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()
       RETURNING enabled`,
      [req.userId, enabled],
    );
    res.json({ enabled: result.rows[0].enabled });
  } catch (error) {
    console.error('Change reminder preference:', error);
    res.status(500).json({ error: 'Could not update reminder preferences' });
  }
});

router.put('/read-all', async (req: AuthRequest, res) => {
  try {
    await query(
      `UPDATE payment_reminders r SET read_at = NOW()
       WHERE r.recipient_id = $1 AND r.read_at IS NULL AND ${RECIPIENT_GROUP_EXISTS}`,
      [req.userId],
    );
    res.json({ unreadCount: await unreadCount(req.userId!) });
  } catch (error) {
    console.error('Mark all reminders read:', error);
    res.status(500).json({ error: 'Could not mark reminders as read' });
  }
});

router.put('/:id/read', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!validId(id)) return res.status(400).json({ error: 'Invalid reminder ID' });
  try {
    const result = await query(
      `UPDATE payment_reminders r SET read_at = COALESCE(r.read_at, NOW())
       WHERE r.id = $1 AND r.recipient_id = $2 AND ${RECIPIENT_GROUP_EXISTS}
       RETURNING r.read_at`,
      [id, req.userId],
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Reminder not found' });
    res.json({ readAt: result.rows[0].read_at, unreadCount: await unreadCount(req.userId!) });
  } catch (error) {
    console.error('Mark reminder read:', error);
    res.status(500).json({ error: 'Could not mark reminder as read' });
  }
});

class ReminderRequestError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

router.post('/', async (req: AuthRequest, res) => {
  const senderId = req.userId!;
  const { groupId, recipientId } = req.body || {};
  if (!validId(groupId) || !validId(recipientId) || recipientId === senderId) {
    return res.status(400).json({ error: 'Select a group and another member to remind' });
  }

  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const membership = await client.query(
      `SELECT g.base_currency, g.archived_at FROM groups g
       JOIN group_members sender ON sender.group_id = g.id AND sender.user_id = $2
       JOIN group_members recipient ON recipient.group_id = g.id AND recipient.user_id = $3
       WHERE g.id = $1 FOR SHARE OF g, sender, recipient`,
      [groupId, senderId, recipientId],
    );
    if (!membership.rows.length) {
      throw new ReminderRequestError(403, 'Both people must be members of this group');
    }

    if (membership.rows[0].archived_at) {
      throw new ReminderRequestError(409, 'This group is archived. Restore it before sending reminders');
    }

    // Only recipients who explicitly opted in can receive a reminder. A row lock
    // serializes concurrent sends and preference changes, so a rolling cooldown
    // cannot be bypassed by simultaneous requests.
    const preference = await client.query(
      'SELECT enabled FROM reminder_preferences WHERE user_id = $1 FOR UPDATE',
      [recipientId],
    );

    // Use the exact same base-currency ledger and debt simplifier as group details.
    // The ledger can contain multiple native-currency rows per member but repeats
    // their group base balance in each row.
    const ledger = await client.query(GROUP_BALANCES_SQL, [[groupId], null]);
    const balances = new Map<number, number>();
    for (const row of ledger.rows) balances.set(row.user_id, Number(row.base_balance));
    const debt = simplifyDebts(
      [...balances].map(([userId, balance]) => ({ userId, balance })),
    ).find(candidate => candidate.fromUser === recipientId && candidate.toUser === senderId);
    if (!debt || debt.amount <= 0) {
      throw new ReminderRequestError(409, 'There is no longer an outstanding suggested payment from this member to you');
    }
    if (preference.rows[0]?.enabled !== true) {
      throw new ReminderRequestError(409, 'This member has not enabled in-app payment reminders');
    }

    const recent = await client.query(
      `SELECT id FROM payment_reminders
       WHERE group_id = $1 AND sender_id = $2 AND recipient_id = $3
         AND sent_at > NOW() - ($4::int * INTERVAL '1 hour')
       ORDER BY sent_at DESC LIMIT 1`,
      [groupId, senderId, recipientId, COOLDOWN_HOURS],
    );
    if (recent.rows.length) {
      throw new ReminderRequestError(429, 'A reminder was already sent to this member. Please wait 24 hours before sending another');
    }

    const result = await client.query(
      `INSERT INTO payment_reminders (group_id, sender_id, recipient_id, amount, currency)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, amount, currency, sent_at`,
      [groupId, senderId, recipientId, debt.amount, membership.rows[0].base_currency],
    );
    await client.query('COMMIT');
    const reminder = result.rows[0];
    res.status(201).json({
      reminder: {
        id: reminder.id,
        amount: Number(reminder.amount),
        currency: reminder.currency,
        sentAt: reminder.sent_at,
      },
    });
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) { console.error('Rollback reminder transaction:', rollbackError); }
    }
    if (error instanceof ReminderRequestError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Send reminder:', error);
    res.status(500).json({ error: 'Could not send reminder' });
  } finally {
    client?.release();
  }
});

export default router;
