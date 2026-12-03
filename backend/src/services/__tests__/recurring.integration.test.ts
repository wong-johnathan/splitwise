import type { Pool } from 'pg';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { randomUUID } from 'crypto';

// Requires an explicitly supplied, migrated disposable PostgreSQL database.
// The worker is scoped to the test group and all fixture rows are removed.
const testDatabaseUrl = process.env.RECURRING_TEST_DATABASE_URL;
(testDatabaseUrl ? describe : describe.skip)('recurring expense PostgreSQL integration', () => {
  let database: Pool;
  let app: express.Express;
  let runRecurringExpenses: (date?: string, groupId?: number) => Promise<number>;
  let groupId: number;
  let sourceId: number;
  let alice: number;
  let bob: number;
  let outsider: number;
  const users: number[] = [];
  const secret = 'recurring-integration-test-only';
  const auth = (userId: number) => `Bearer ${jwt.sign({ userId }, secret)}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl!;
    process.env.JWT_SECRET = secret;
    database = require('../../db/pool').pool;
    runRecurringExpenses = require('../recurring').runRecurringExpenses;
    app = express();
    app.use(express.json());
    app.use('/recurring', require('../../routes/recurring').default);

    const suffix = randomUUID();
    const result = await database.query(
      "INSERT INTO users (email, name) VALUES ($1,'Alice'),($2,'Bob'),($3,'Not a member') RETURNING id",
      [`alice-${suffix}@test.invalid`, `bob-${suffix}@test.invalid`, `outsider-${suffix}@test.invalid`],
    );
    users.push(...result.rows.map(row => row.id));
    [alice, bob, outsider] = users;
    groupId = (await database.query(
      "INSERT INTO groups (name, created_by, base_currency, multi_currency) VALUES ('Recurring integration', $1, 'SGD', TRUE) RETURNING id",
      [alice],
    )).rows[0].id;
    await database.query('INSERT INTO group_members (group_id,user_id) VALUES ($1,$2),($1,$3)', [groupId, alice, bob]);
    sourceId = (await database.query(
      `INSERT INTO expenses (
         group_id, paid_by, description, amount, currency, amount_in_base, fx_rate, split_method, expense_date
       ) VALUES ($1,$2,'Subscription',10.01,'USD',13.52,1.35,'custom','2026-01-01T00:00:00Z') RETURNING id`,
      [groupId, alice],
    )).rows[0].id;
    await database.query(
      'INSERT INTO expense_splits (expense_id,user_id,amount) VALUES ($1,$2,4.01),($1,$3,6.00)', [sourceId, alice, bob],
    );
    await database.query(
      'INSERT INTO expense_payers (expense_id,user_id,amount) VALUES ($1,$2,8.01),($1,$3,2.00)', [sourceId, alice, bob],
    );
  });

  afterAll(async () => {
    if (!database) return;
    if (groupId) await database.query('DELETE FROM groups WHERE id = $1', [groupId]);
    if (users.length) await database.query('DELETE FROM users WHERE id = ANY($1::int[])', [users]);
    await database.end();
  });

  it('snapshots, safely generates once with concurrent workers, catches up clamped dates, and manages schedules', async () => {
    const template = { groupId, expenseId: sourceId, frequency: 'monthly', nextDate: '2090-01-31' };
    const create = () => request(app).post('/recurring').set('Authorization', auth(alice));
    expect((await create().send({ ...template, nextDate: '2090-02-31' })).status).toBe(400);
    const created = await create().send(template);
    expect(created.status).toBe(201);
    const schedule = created.body.schedule;
    expect(schedule).toMatchObject({
      description: 'Subscription', amount: 10.01, amount_in_base: 13.52, currency: 'USD', base_currency: 'SGD',
      frequency: 'monthly', next_date: '2090-01-31', active: true,
      payers: [{ userId: alice, amount: 8.01 }, { userId: bob, amount: 2 }],
      splits: [{ userId: alice, amount: 4.01, percentage: null }, { userId: bob, amount: 6, percentage: null }],
    });
    const endpoint = `/recurring/${schedule.id}`;
    expect((await request(app).get(`/recurring?groupId=${groupId}`).set('Authorization', auth(bob))).body.schedules).toHaveLength(1);
    expect((await request(app).get(`/recurring?groupId=${groupId}`).set('Authorization', auth(outsider))).status).toBe(404);

    // The source may be edited or removed without mutating the saved template.
    await database.query("UPDATE expenses SET description='Changed' WHERE id=$1", [sourceId]);
    await database.query('DELETE FROM expenses WHERE id=$1', [sourceId]);

    const concurrent = await Promise.all([
      runRecurringExpenses('2090-01-31', groupId),
      runRecurringExpenses('2090-01-31', groupId),
    ]);
    expect(concurrent.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await runRecurringExpenses('2090-01-31', groupId)).toBe(0);
    let generated = (await database.query(
      `SELECT e.id,e.description,e.amount,e.currency,e.amount_in_base,e.fx_rate,
              o.scheduled_date::text AS occurrence_date
       FROM recurring_expense_occurrences o JOIN expenses e ON e.id=o.expense_id
       WHERE o.schedule_id=$1 ORDER BY o.scheduled_date`, [schedule.id],
    )).rows;
    expect(generated).toEqual([expect.objectContaining({
      description: 'Subscription', amount: '10.01', amount_in_base: '13.52', fx_rate: '1.350000', currency: 'USD',
      occurrence_date: '2090-01-31',
    })]);
    const createdId = generated[0].id;
    expect((await database.query('SELECT user_id,amount FROM expense_payers WHERE expense_id=$1 ORDER BY id', [createdId])).rows)
      .toEqual([{ user_id: alice, amount: '8.01' }, { user_id: bob, amount: '2.00' }]);
    expect((await database.query('SELECT user_id,amount FROM expense_splits WHERE expense_id=$1 ORDER BY id', [createdId])).rows)
      .toEqual([{ user_id: alice, amount: '4.01' }, { user_id: bob, amount: '6.00' }]);

    expect(await runRecurringExpenses('2090-03-31', groupId)).toBe(2);
    expect((await database.query('SELECT scheduled_date::text AS date FROM recurring_expense_occurrences WHERE schedule_id=$1 ORDER BY scheduled_date', [schedule.id])).rows)
      .toEqual([{ date:'2090-01-31' }, { date:'2090-02-28' }, { date:'2090-03-31' }]);
    const cursor = (await request(app).get(`/recurring?groupId=${groupId}`).set('Authorization', auth(bob))).body.schedules[0];
    expect(cursor).toMatchObject({ next_date:'2090-04-30', last_generated_date:'2090-03-31',source_expense_id:null });

    // A concurrent archive guard stops generation even if an old schedule is
    // still active. Normal archiving also pauses it at the group route.
    await database.query('UPDATE groups SET archived_at=NOW() WHERE id=$1', [groupId]);
    expect(await runRecurringExpenses('2090-04-30', groupId)).toBe(0);
    await database.query('UPDATE groups SET archived_at=NULL WHERE id=$1', [groupId]);
    const pause = await request(app).patch(endpoint).set('Authorization', auth(bob)).send({ active:false });
    expect(pause.body.schedule.active).toBe(false);
    expect(await runRecurringExpenses('2090-07-31', groupId)).toBe(0);
    const resume = await request(app).patch(endpoint).set('Authorization', auth(bob)).send({ active:true,nextDate:'2090-08-15' });
    expect(resume.status).toBe(200);
    expect(resume.body.schedule).toMatchObject({ active:true,next_date:'2090-08-15' });
    expect(await runRecurringExpenses('2090-08-14', groupId)).toBe(0);
    expect(await runRecurringExpenses('2090-08-15', groupId)).toBe(1);

    const remove = await request(app).delete(endpoint).set('Authorization', auth(alice));
    expect(remove.status).toBe(200);
    expect(await runRecurringExpenses('2090-12-31', groupId)).toBe(0);
    generated = (await database.query('SELECT id FROM expenses WHERE group_id=$1', [groupId])).rows;
    expect(generated).toHaveLength(4); // Removing the schedule is not a ledger deletion.
  }, 30000);
});
