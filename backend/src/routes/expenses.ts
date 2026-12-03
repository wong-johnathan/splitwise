import { Router } from 'express';
import { query, pool } from '../db/pool';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { broadcastToGroup } from '../services/websocket';
import { logActivity } from '../services/activity-log';
import { expensePayers, expenseSplits, positiveMoneyCents, transactionCurrency, TransactionValidationError } from '../services/transaction-amounts';

import { getExpensePayers, writeExpensePayers } from '../services/expense-payers';
import { parseExpectedRevision, checkExpectedRevision, TransactionConflictError } from '../services/transaction-revisions';

const router = Router();
router.use(requireAuth);

// Keep categories tied to the selected group and report a clear validation
// error if a category was deleted since the expense form loaded.
async function expenseCategory(groupId: number, categoryId: unknown): Promise<number | null> {
  if (categoryId == null) return null;
  if (typeof categoryId !== 'number' || !Number.isInteger(categoryId)) {
    throw new TransactionValidationError('Invalid category');
  }
  const result = await query('SELECT id FROM categories WHERE group_id = $1 AND id = $2', [groupId, categoryId]);
  if (result.rows.length === 0) {
    throw new TransactionValidationError('Selected category is no longer available in this group');
  }
  return categoryId;
}

// POST /api/expenses — create expense with splits
router.post('/', async (req: AuthRequest, res) => {
  try {
    const { groupId, description, amount, splitMethod, paidBy, payers, splits, memberIds, date, categoryId, currency, fxRate } = req.body;

    if (!groupId || !description || !amount) {
      return res.status(400).json({ error: 'groupId, description, and amount are required' });
    }

    const numCents = positiveMoneyCents(amount);
    const numAmount = numCents / 100;

    // Fetch group settings and the participant list, then validate the full
    // transaction before writing any rows.
    const memberCheck = await query(
      `SELECT g.base_currency, g.multi_currency FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       WHERE g.id = $1 AND gm.user_id = $2`,
      [groupId, req.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({ error: 'You are not a member of this group' });
    }
    const members = await query('SELECT user_id FROM group_members WHERE group_id = $1 ORDER BY user_id', [groupId]);
    const groupMemberIds = members.rows.map(row => row.user_id);
    const validatedPayers = expensePayers(numCents, groupMemberIds, paidBy ?? req.userId, payers);
    const payerId = validatedPayers[0].userId;
    const method = splitMethod || 'equal';
    const validatedSplits = expenseSplits(numCents, method, groupMemberIds, memberIds, splits);
    const selectedCategory = await expenseCategory(groupId, categoryId);
    const { currency: expenseCurrency, rate, amountInBase } = await transactionCurrency(memberCheck.rows[0], numCents, currency, fxRate);

    const client = await pool.connect();
    let expenseResult;
    let splitsResult;
    let payerRows;
    try {
      await client.query('BEGIN');
      expenseResult = await client.query(
        `INSERT INTO expenses (group_id, paid_by, description, amount, split_method, expense_date, category_id, currency, amount_in_base, fx_rate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [groupId, payerId, description, numAmount, method, date || new Date(), selectedCategory, expenseCurrency, amountInBase, rate]
      );
      const expenseId = expenseResult.rows[0].id;
      await writeExpensePayers(client, expenseId, validatedPayers);
      for (const split of validatedSplits) {
        await client.query(
          'INSERT INTO expense_splits (expense_id, user_id, amount, percentage) VALUES ($1, $2, $3, $4)',
          [expenseId, split.userId, split.amount, split.percentage ?? null]
        );
      }
      splitsResult = await client.query('SELECT * FROM expense_splits WHERE expense_id = $1 ORDER BY id', [expenseId]);
      payerRows = (await getExpensePayers([expenseId], client)).get(expenseId) ?? [];
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    const expenseId = expenseResult.rows[0].id;

    res.status(201).json({
      expense: { ...expenseResult.rows[0], amount: parseFloat(expenseResult.rows[0].amount), payers: payerRows },
      splits: splitsResult.rows,
      payers: payerRows,
    });

    // Broadcast real-time update
    broadcastToGroup(groupId, { type: 'expense_created', data: { expenseId } });

    // Log activity
    const splitDesc = method === 'equal'
      ? `split equally among ${Array.isArray(memberIds) ? memberIds.length : 'all'}`
      : method === 'custom' ? 'split custom' : 'split by percentage';
    logActivity({
      groupId, actorId: req.userId!, actionType: 'created', entityType: 'expense',
      entityId: expenseId,
      description: `created "${description}" (${expenseCurrency} ${numAmount.toFixed(2)}, ${splitDesc})`,
      metadata: { description, amount: numAmount, splitMethod, paidBy: payerId, payers: validatedPayers },
    }).catch(console.error);
  } catch (err) {
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Create expense error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/expenses?groupId=X — list expenses + payments (full transaction history)
router.get('/', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.query.groupId as string);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'groupId query parameter is required' });
    }

    const membership = await query(
      'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
      [groupId, req.userId]
    );
    if (membership.rows.length === 0) {
      return res.status(403).json({ error: 'Not a member of this group' });
    }

    // Fetch expenses with splits and category info
    const expenseResult = await query(
      `SELECT e.*, u.name AS paid_by_name, u.email AS paid_by_email,
              c.id AS category_id, c.name AS category_name, c.color AS category_color, c.icon AS category_icon
       FROM expenses e
       JOIN users u ON u.id = e.paid_by
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.group_id = $1
       ORDER BY e.expense_date DESC, e.created_at DESC`,
      [groupId]
    );

    const payersByExpense = await getExpensePayers(expenseResult.rows.map(expense => expense.id));
    const expenses = await Promise.all(
      expenseResult.rows.map(async (expense) => {
        const splitsResult = await query(
          `SELECT es.*, u.name, u.email
           FROM expense_splits es
           JOIN users u ON u.id = es.user_id
           WHERE es.expense_id = $1
           ORDER BY es.id`,
          [expense.id]
        );
        return {
          ...expense,
          type: 'expense',
          amount: parseFloat(expense.amount),
          payers: payersByExpense.get(expense.id) ?? [],
          splits: splitsResult.rows.map((s: any) => ({
            ...s,
            amount: parseFloat(s.amount),
          })),
        };
      })
    );

    // Fetch payments (settle-ups) as transaction history too
    const paymentResult = await query(
      `SELECT p.*, fu.name AS from_name, tu.name AS to_name
       FROM payments p
       JOIN users fu ON fu.id = p.from_user
       JOIN users tu ON tu.id = p.to_user
       WHERE p.group_id = $1
       ORDER BY p.date DESC, p.created_at DESC`,
      [groupId]
    );

    const payments = paymentResult.rows.map((p: any) => ({
      id: p.id,
      revision: p.revision,
      group_id: p.group_id,
      type: 'payment',
      description: `${p.from_name} paid ${p.to_name}`,
      paid_by: p.from_user,
      paid_by_name: p.from_name,
      amount: parseFloat(p.amount),
      currency: p.currency,
      amount_in_base: p.amount_in_base,
      fx_rate: p.fx_rate,
      expense_date: p.date,
      created_at: p.created_at,
      note: p.note,
      from_user: p.from_user,
      to_user: p.to_user,
      splits: [
        { user_id: p.from_user, name: p.from_name, amount: -parseFloat(p.amount) },
        { user_id: p.to_user, name: p.to_name, amount: parseFloat(p.amount) },
      ],
    }));

    // Merge and sort by date (newest first)
    const all = [...expenses, ...payments].sort((a, b) => {
      const dateA = new Date(a.expense_date || a.created_at).getTime();
      const dateB = new Date(b.expense_date || b.created_at).getTime();
      if (dateA !== dateB) return dateB - dateA;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });

    res.json({ expenses: all });
  } catch (err) {
    console.error('List expenses error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/expenses/:id — get a single expense with splits
router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const expenseId = parseInt(req.params.id);
    if (isNaN(expenseId)) {
      return res.status(400).json({ error: 'Invalid expense ID' });
    }

    const result = await query(
      `SELECT e.*, u.name AS paid_by_name,
              c.id AS category_id, c.name AS category_name, c.color AS category_color, c.icon AS category_icon
       FROM expenses e
       JOIN users u ON u.id = e.paid_by
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.id = $1`,
      [expenseId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found' });
    }

    const expense = result.rows[0];

    // Verify user is a group member
    const memberCheck = await query(
      'SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2',
      [expense.group_id, req.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    const splitsResult = await query(
      `SELECT es.*, u.name, u.email
       FROM expense_splits es
       JOIN users u ON u.id = es.user_id
       WHERE es.expense_id = $1
       ORDER BY es.id`,
      [expenseId]
    );

    const payerRows = (await getExpensePayers([expenseId])).get(expenseId) ?? [];
    res.json({
      expense: { ...expense, amount: parseFloat(expense.amount), payers: payerRows },
      payers: payerRows,
      splits: splitsResult.rows.map((s: any) => ({
        ...s,
        amount: parseFloat(s.amount),
      })),
    });
  } catch (err) {
    console.error('Get expense error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/expenses/:id — update an expense (group members only)
router.put('/:id', async (req: AuthRequest, res) => {
  try {
    const expenseId = parseInt(req.params.id);
    if (isNaN(expenseId)) {
      return res.status(400).json({ error: 'Invalid expense ID' });
    }

    const { description, amount, paidBy, payers, splitMethod, splits, memberIds, date, categoryId, currency, fxRate } = req.body;
    const expectedRevision = parseExpectedRevision(req.body.expectedRevision);

    if (!description || !amount) {
      return res.status(400).json({ error: 'description and amount are required' });
    }

    const numCents = positiveMoneyCents(amount);
    const numAmount = numCents / 100;

    // Verify expense exists and user is a group member
    const existing = await query(
      `SELECT e.*, gm.user_id AS member_check, g.base_currency, g.multi_currency
       FROM expenses e
       JOIN groups g ON g.id = e.group_id
       JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = $2
       WHERE e.id = $1`,
      [expenseId, req.userId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found or not authorized' });
    }

    const observedRevision = existing.rows[0].revision;
    checkExpectedRevision('expense', expectedRevision, observedRevision);
    const groupId = existing.rows[0].group_id;
    const expenseDate = date || existing.rows[0].expense_date;
    const method = splitMethod || 'equal';
    const members = await query('SELECT user_id FROM group_members WHERE group_id = $1 ORDER BY user_id', [groupId]);
    const groupMemberIds = members.rows.map(row => row.user_id);
    const oldPayers = (await getExpensePayers([expenseId])).get(expenseId) ?? [];
    let requestedPayers = payers;
    if (requestedPayers === undefined && oldPayers.length > 1) {
      if (positiveMoneyCents(existing.rows[0].amount) !== numCents ||
          (paidBy != null && paidBy !== existing.rows[0].paid_by)) {
        throw new TransactionValidationError('Specify payer amounts when changing a multi-payer expense');
      }
      requestedPayers = oldPayers.map(payer => ({ userId: payer.user_id, amount: payer.amount }));
    }
    const validatedPayers = expensePayers(numCents, groupMemberIds, paidBy ?? existing.rows[0].paid_by, requestedPayers);
    const payerId = validatedPayers[0].userId;
    const validatedSplits = expenseSplits(numCents, method, groupMemberIds, memberIds, splits);
    const selectedCategory = await expenseCategory(groupId, categoryId);
    const { currency: expenseCurrency, rate, amountInBase } = await transactionCurrency(
      existing.rows[0], numCents, currency, fxRate, existing.rows[0]
    );

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Compare-and-swap while taking the row's write lock. Concurrent updates
      // or deletes cannot replace payers/splits based on an obsolete snapshot,
      // even when an older client omitted expectedRevision.
      const updateResult = await client.query(
        `UPDATE expenses
         SET description = $1, amount = $2, paid_by = $3, split_method = $4, expense_date = $5, category_id = $6,
             currency = $7, amount_in_base = $8, fx_rate = $9, revision = revision + 1
         WHERE id = $10 AND group_id = $11 AND revision = $12 RETURNING *`,
        [description, numAmount, payerId, method, expenseDate, selectedCategory, expenseCurrency, amountInBase, rate, expenseId, groupId, observedRevision]
      );
      if (!updateResult.rows.length) throw new TransactionConflictError('expense');

      // 2. Replace payer contributions and splits in the same transaction
      await client.query('DELETE FROM expense_payers WHERE expense_id = $1', [expenseId]);
      await writeExpensePayers(client, expenseId, validatedPayers);
      await client.query('DELETE FROM expense_splits WHERE expense_id = $1', [expenseId]);

      // 3. Insert validated splits
      for (const split of validatedSplits) {
        await client.query(
          'INSERT INTO expense_splits (expense_id, user_id, amount, percentage) VALUES ($1, $2, $3, $4)',
          [expenseId, split.userId, split.amount, split.percentage ?? null]
        );
      }

      // Fetch updated splits and contributors before committing.
      const splitsResult = await client.query(
        `SELECT es.*, u.name, u.email
         FROM expense_splits es
         JOIN users u ON u.id = es.user_id
         WHERE es.expense_id = $1
         ORDER BY es.id`,
        [expenseId]
      );

      const payerRows = (await getExpensePayers([expenseId], client)).get(expenseId) ?? [];
      await client.query('COMMIT');

      res.json({
        expense: { ...updateResult.rows[0], amount: parseFloat(updateResult.rows[0].amount), payers: payerRows },
        payers: payerRows,
        splits: splitsResult.rows.map((s: any) => ({ ...s, amount: parseFloat(s.amount) })),
      });

      // Broadcast real-time update
      broadcastToGroup(groupId, { type: 'expense_updated', data: { expenseId } });

      // Log activity
      const oldExpense = existing.rows[0];
      const oldAmount = parseFloat(oldExpense.amount);
      const descParts: string[] = [];
      if (oldExpense.description !== description) descParts.push(`"${oldExpense.description}" → "${description}"`);
      if (Math.abs(oldAmount - numAmount) > 0.001) descParts.push(`${oldExpense.currency} ${oldAmount.toFixed(2)} → ${expenseCurrency} ${numAmount.toFixed(2)}`);
      const name = description || oldExpense.description;
      const updateDesc = descParts.length > 0
        ? `updated "${name}" (${descParts.join(', ')})`
        : `updated "${name}"`;
      logActivity({
        groupId, actorId: req.userId!, actionType: 'updated', entityType: 'expense',
        entityId: expenseId,
        description: updateDesc,
        metadata: {
          old: { description: oldExpense.description, amount: oldAmount, splitMethod: oldExpense.split_method, paidBy: oldExpense.paid_by, payers: oldPayers },
          new: { description, amount: numAmount, splitMethod, paidBy: payerId, payers: validatedPayers },
        },
      }).catch(console.error);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    if (err instanceof TransactionConflictError) return res.status(409).json({ error: err.message });
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Update expense error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/expenses/:id — delete an expense (any group member can delete)
router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const expenseId = parseInt(req.params.id);
    if (isNaN(expenseId)) {
      return res.status(400).json({ error: 'Invalid expense ID' });
    }

    const expectedRevision = parseExpectedRevision(req.query.expectedRevision, true);

    // Fetch expense data for group membership check and activity logging
    const expenseData = await query(
      'SELECT e.*, gm.user_id AS member_check FROM expenses e JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = $2 WHERE e.id = $1',
      [expenseId, req.userId]
    );
    if (expenseData.rows.length === 0) {
      return res.status(404).json({ error: 'Expense not found or not authorized' });
    }
    const expense = expenseData.rows[0];
    const groupId = expense.group_id;
    checkExpectedRevision('expense', expectedRevision, expense.revision);

    const result = await query(
      'DELETE FROM expenses WHERE id = $1 AND group_id = $2 AND revision = $3 RETURNING id',
      [expenseId, groupId, expense.revision]
    );

    if (result.rows.length === 0) throw new TransactionConflictError('expense');

    res.json({ message: 'Expense deleted' });

    // Broadcast real-time update
    broadcastToGroup(groupId, { type: 'expense_deleted', data: { expenseId } });

    // Log activity
    const expAmount = parseFloat(expense.amount);
    logActivity({
      groupId: expense.group_id, actorId: req.userId!, actionType: 'deleted',
      entityType: 'expense', entityId: expenseId,
      description: `deleted "${expense.description}" (${expense.currency} ${expAmount.toFixed(2)})`,
      metadata: { description: expense.description, amount: expAmount },
    }).catch(console.error);
  } catch (err) {
    if (err instanceof TransactionConflictError) return res.status(409).json({ error: err.message });
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Delete expense error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
