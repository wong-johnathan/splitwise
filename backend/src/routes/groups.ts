import { Router } from 'express';
import { query } from '../db/pool';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { simplifyDebts } from '../services/balance';
import { getGroupBalances } from '../services/group-balances';
import { seedDefaultCategories } from './categories';

const router = Router();
router.use(requireAuth);

// POST /api/groups — create a new group
router.post('/', async (req: AuthRequest, res) => {
  try {
    const { name, description, memberIds, baseCurrency, multiCurrency } = req.body;

    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      return res.status(400).json({ error: 'Group name is required' });
    }

    const result = await query(
      'INSERT INTO groups (name, description, created_by, base_currency, multi_currency) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [name.trim(), description || null, req.userId, baseCurrency || 'SGD', multiCurrency || false]
    );

    const groupId = result.rows[0].id;

    // Add creator as member
    await query(
      'INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [groupId, req.userId]
    );

    // Add invited members (if provided)
    if (Array.isArray(memberIds)) {
      const uniqueIds = [...new Set(memberIds.map(Number).filter((id) => id !== req.userId && !isNaN(id)))];
      for (const uid of uniqueIds) {
        await query(
          'INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [groupId, uid]
        );
      }
    }

    // Seed default categories
    await seedDefaultCategories(groupId);

    res.status(201).json({ group: result.rows[0] });
  } catch (err) {
    console.error('Create group error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/groups — list current user's groups
router.get('/', async (req: AuthRequest, res) => {
  try {
    const result = await query(
      `SELECT g.*, 
        (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS member_count,
        u.name AS created_by_name
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       JOIN users u ON u.id = g.created_by
       WHERE gm.user_id = $1
       ORDER BY g.created_at DESC`,
      [req.userId]
    );

    // The dashboard uses the same base-currency ledger as group detail.
    const groupBalances = await getGroupBalances(result.rows.map(group => group.id), req.userId);
    const groupsWithBalance = result.rows.map(group => ({
      ...group,
      balance: groupBalances.get(group.id)?.balances[0]?.balance ?? 0,
    }));

    res.json({ groups: groupsWithBalance });
  } catch (err) {
    console.error('List groups error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/groups/:id — group detail with members, balances, and debts
router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.params.id);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    // Get group
    const groupResult = await query(
      'SELECT g.* FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE g.id = $1 AND gm.user_id = $2',
      [groupId, req.userId]
    );
    if (groupResult.rows.length === 0) {
      return res.status(404).json({ error: 'Group not found' });
    }

    const group = groupResult.rows[0];
    const isMultiCurrency = group.multi_currency;

    // Get members
    const membersResult = await query(
      `SELECT u.id, u.name, u.email, u.avatar_url, gm.joined_at
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = $1
       ORDER BY gm.joined_at ASC`,
      [groupId]
    );

    const groupBalances = (await getGroupBalances([groupId])).get(groupId);
    const balances = groupBalances?.balances ?? [];
    const perCurrencyBalances = isMultiCurrency ? groupBalances?.perCurrencyBalances ?? [] : [];

    // Calculate simplified debts
    const debts = simplifyDebts(
      balances.map((b) => ({ userId: b.userId, balance: b.balance }))
    );

    // Enrich debts with names
    const debtsWithNames = debts.map((d) => {
      const fromUser = membersResult.rows.find((m: any) => m.id === d.fromUser);
      const toUser = membersResult.rows.find((m: any) => m.id === d.toUser);
      return {
        fromUser: d.fromUser,
        fromUserName: fromUser?.name || 'Unknown',
        toUser: d.toUser,
        toUserName: toUser?.name || 'Unknown',
        amount: d.amount,
      };
    });

    res.json({
      group: groupResult.rows[0],
      members: membersResult.rows,
      balances,
      perCurrencyBalances,
      debts: debtsWithNames,
    });
  } catch (err) {
    console.error('Get group error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/groups/:id/members — add a member to a group
router.post('/:id/members', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.params.id);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const { userId } = req.body;
    if (!userId || typeof userId !== 'number') {
      return res.status(400).json({ error: 'userId is required' });
    }

    const groupResult = await query('SELECT id, archived_at FROM groups WHERE id = $1', [groupId]);
    if (groupResult.rows.length === 0) {
      return res.status(404).json({ error: 'Group not found' });
    }

    const memberCheck = await query(
      'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, req.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Not a member of this group' });
    }
    if (groupResult.rows[0].archived_at) {
      return res.status(400).json({ error: 'Restore this group before adding members.' });
    }

    const userResult = await query(
      'SELECT id, name, email FROM users WHERE id = $1',
      [userId]
    );
    if (userResult.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    await query(
      'INSERT INTO group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [groupId, userId]
    );

    res.status(201).json({ member: userResult.rows[0] });
  } catch (err) {
    console.error('Add group member error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/groups/:id — update group settings (any group member)
router.put('/:id', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.params.id);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const { baseCurrency, multiCurrency } = req.body;

    const memberCheck = await query(
      'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, req.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Not a member of this group' });
    }

    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (baseCurrency !== undefined) {
      const existing = await query(
        `SELECT g.base_currency,
                EXISTS(SELECT 1 FROM expenses WHERE group_id = g.id) OR
                EXISTS(SELECT 1 FROM payments WHERE group_id = g.id) AS has_transactions
         FROM groups g WHERE g.id = $1`,
        [groupId]
      );
      if (existing.rows[0]?.has_transactions && baseCurrency !== existing.rows[0].base_currency) {
        return res.status(400).json({ error: 'Base currency cannot change after transactions have been recorded.' });
      }
      updates.push(`base_currency = $${idx++}`);
      values.push(baseCurrency);
    }
    if (multiCurrency !== undefined) {
      updates.push(`multi_currency = $${idx++}`);
      values.push(multiCurrency);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(groupId);
    const result = await query(
      `UPDATE groups SET ${updates.join(', ')} WHERE id = $${idx} RETURNING *`,
      values
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Group not found' });
    }

    res.json({ group: result.rows[0] });
  } catch (err) {
    console.error('Update group error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/groups/:id — delete a group (only creator can delete)
router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.params.id);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'Invalid group ID' });
    }

    const result = await query(
      'DELETE FROM groups WHERE id = $1 AND created_by = $2 RETURNING id',
      [groupId, req.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Group not found or not authorized' });
    }

    res.json({ message: 'Group deleted' });
  } catch (err) {
    console.error('Delete group error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;

