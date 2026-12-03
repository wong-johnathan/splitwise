import { Router } from 'express';
import { query } from '../db/pool';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { broadcastToGroup } from '../services/websocket';
import { logActivity } from '../services/activity-log';
import { positiveMoneyCents, transactionCurrency, TransactionValidationError } from '../services/transaction-amounts';
import { parseExpectedRevision, checkExpectedRevision, TransactionConflictError } from '../services/transaction-revisions';

const router = Router();
router.use(requireAuth);

// POST /api/payments — record a settlement payment
router.post('/', async (req: AuthRequest, res) => {
  try {
    const { groupId, toUser, amount, note, date, fromUser, currency, fxRate } = req.body;

    if (!groupId || !toUser || !amount) {
      return res.status(400).json({ error: 'groupId, toUser, and amount are required' });
    }

    const numCents = positiveMoneyCents(amount);
    const numAmount = numCents / 100;

    // fromUser defaults to current user, but can be set to record someone else paying
    const payer = fromUser || req.userId;

    // Verify both users are group members
    const memberCheck = await query(
      `SELECT g.base_currency, g.multi_currency FROM group_members gm
       JOIN groups g ON g.id = gm.group_id
       WHERE gm.group_id = $1 AND gm.user_id IN ($2, $3)
         AND EXISTS (SELECT 1 FROM group_members requester WHERE requester.group_id = g.id AND requester.user_id = $4)
       GROUP BY g.id
       HAVING COUNT(*) = 2`,
      [groupId, payer, toUser, req.userId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(403).json({ error: 'Both users must be group members' });
    }

    // Use provided date or default to now
    const paymentDate = date || new Date().toISOString();
    const { currency: paymentCurrency, rate, amountInBase } = await transactionCurrency(
      memberCheck.rows[0], numCents, currency, fxRate
    );

    const result = await query(
      `INSERT INTO payments (group_id, from_user, to_user, amount, note, date, currency, amount_in_base, fx_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [groupId, payer, toUser, numAmount, note || null, paymentDate, paymentCurrency, amountInBase, rate]
    );

    const payment = result.rows[0];
    payment.amount = parseFloat(payment.amount);

    res.status(201).json({ payment });

    // Broadcast real-time update
    broadcastToGroup(groupId, { type: 'payment_created', data: { paymentId: payment.id } });

    // Log activity
    const payerName = (await query('SELECT name FROM users WHERE id = $1', [payer])).rows[0]?.name || `User #${payer}`;
    const toName = (await query('SELECT name FROM users WHERE id = $1', [toUser])).rows[0]?.name || `User #${toUser}`;
    logActivity({
      groupId, actorId: req.userId!, actionType: 'created', entityType: 'payment',
      entityId: payment.id,
      description: `recorded a settlement (${paymentCurrency} ${numAmount.toFixed(2)}) from ${payerName} to ${toName}`,
      metadata: { fromUser: payer, toUser, amount: numAmount, note: note || null },
    }).catch(console.error);
  } catch (err) {
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Create payment error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/payments?groupId=X — list payment history for a group
router.get('/', async (req: AuthRequest, res) => {
  try {
    const groupId = parseInt(req.query.groupId as string);
    if (isNaN(groupId)) {
      return res.status(400).json({ error: 'groupId query parameter is required' });
    }
    const membership = await query('SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, req.userId]);
    if (!membership.rows.length) return res.status(404).json({ error: 'Group not found' });

    const result = await query(
      `SELECT p.*, fu.name AS from_name, fu.email AS from_email, tu.name AS to_name, tu.email AS to_email
       FROM payments p
       JOIN users fu ON fu.id = p.from_user
       JOIN users tu ON tu.id = p.to_user
       WHERE p.group_id = $1
       ORDER BY p.date DESC, p.created_at DESC`,
      [groupId]
    );

    const payments = result.rows.map((p: any) => ({
      ...p,
      amount: parseFloat(p.amount),
    }));

    res.json({ payments });
  } catch (err) {
    console.error('List payments error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/payments/:id — delete a payment (only involved users can delete)
router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const paymentId = parseInt(req.params.id);
    if (isNaN(paymentId)) {
      return res.status(400).json({ error: 'Invalid payment ID' });
    }

    const expectedRevision = parseExpectedRevision(req.query.expectedRevision, true);
    // Read the current record and logging details from the member's group.
    const paymentData = await query(
      `SELECT p.*, fu.name AS from_name, tu.name AS to_name
       FROM payments p JOIN group_members gm ON gm.group_id = p.group_id AND gm.user_id = $2
       JOIN users fu ON fu.id = p.from_user JOIN users tu ON tu.id = p.to_user
       WHERE p.id = $1`,
      [paymentId, req.userId]
    );
    if (paymentData.rows.length === 0) return res.status(404).json({ error: 'Payment not found' });
    const payment = paymentData.rows[0];
    const groupId = payment.group_id;
    checkExpectedRevision('payment', expectedRevision, payment.revision);

    const result = await query(
      'DELETE FROM payments WHERE id = $1 AND group_id = $2 AND revision = $3 RETURNING id',
      [paymentId, groupId, payment.revision]
    );

    if (!result.rows.length) throw new TransactionConflictError('payment');

    res.json({ message: 'Payment deleted' });

    // Broadcast real-time update
    broadcastToGroup(groupId, { type: 'payment_deleted', data: { paymentId } });

    // Log activity
    logActivity({
      groupId: payment.group_id, actorId: req.userId!, actionType: 'deleted',
      entityType: 'payment', entityId: paymentId,
      description: `deleted a settlement (${payment.currency} ${parseFloat(payment.amount).toFixed(2)}) from ${payment.from_name} to ${payment.to_name}`,
      metadata: { fromUser: payment.from_user, toUser: payment.to_user, amount: parseFloat(payment.amount) },
    }).catch(console.error);
  } catch (err) {
    if (err instanceof TransactionConflictError) return res.status(409).json({ error: err.message });
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Delete payment error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/payments/:id — update a payment (amount, note, date)
router.put('/:id', async (req: AuthRequest, res) => {
  try {
    const paymentId = parseInt(req.params.id);
    if (isNaN(paymentId)) {
      return res.status(400).json({ error: 'Invalid payment ID' });
    }

    const { amount, note, date, currency, fxRate } = req.body;
    const expectedRevision = parseExpectedRevision(req.body.expectedRevision);

    // Verify payment exists and user is involved
    const existing = await query(
      `SELECT p.*, fu.name AS from_name, tu.name AS to_name, g.base_currency, g.multi_currency
       FROM payments p
       JOIN groups g ON g.id = p.group_id
       JOIN group_members gm ON gm.group_id = p.group_id AND gm.user_id = $2
       JOIN users fu ON fu.id = p.from_user
       JOIN users tu ON tu.id = p.to_user
       WHERE p.id = $1`,
      [paymentId, req.userId]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    const payment = existing.rows[0];
    const groupId = payment.group_id;
    checkExpectedRevision('payment', expectedRevision, payment.revision);

    const numCents = positiveMoneyCents(amount ?? payment.amount);
    const numAmount = numCents / 100;
    const updatedNote = note !== undefined ? (note || null) : payment.note;
    const updatedDate = date || payment.date;
    const { currency: paymentCurrency, rate, amountInBase } = await transactionCurrency(
      payment, numCents, currency, fxRate, payment
    );

    const result = await query(
      `UPDATE payments SET amount = $1, note = $2, date = $3, currency = $4, amount_in_base = $5, fx_rate = $6, revision = revision + 1
       WHERE id = $7 AND group_id = $8 AND revision = $9 RETURNING *`,
      [numAmount, updatedNote, updatedDate, paymentCurrency, amountInBase, rate, paymentId, groupId, payment.revision]
    );
    if (!result.rows.length) throw new TransactionConflictError('payment');

    const updated = result.rows[0];
    updated.amount = parseFloat(updated.amount);

    res.json({ payment: updated });

    // Broadcast real-time update
    broadcastToGroup(payment.group_id, { type: 'payment_updated', data: { paymentId } });

    // Log activity
    const oldAmount = parseFloat(payment.amount);
    const descParts: string[] = [];
    if (Math.abs(oldAmount - numAmount) > 0.001) descParts.push(`amount ${payment.currency} ${oldAmount.toFixed(2)} → ${paymentCurrency} ${numAmount.toFixed(2)}`);
    const fromTo = `from ${payment.from_name} to ${payment.to_name}`;
    const updateDesc = descParts.length > 0
      ? `updated settlement ${fromTo} (${descParts.join(', ')})`
      : `updated settlement ${fromTo}`;
    logActivity({
      groupId: payment.group_id, actorId: req.userId!, actionType: 'updated',
      entityType: 'payment', entityId: paymentId,
      description: updateDesc,
      metadata: { old: { amount: parseFloat(payment.amount) }, new: { amount: numAmount } },
    }).catch(console.error);
  } catch (err) {
    if (err instanceof TransactionConflictError) return res.status(409).json({ error: err.message });
    if (err instanceof TransactionValidationError) return res.status(400).json({ error: err.message });
    console.error('Update payment error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
