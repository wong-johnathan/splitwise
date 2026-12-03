import { Client } from 'pg';
import { GROUP_BALANCES_SQL, getGroupBalances } from '../group-balances';
import { query } from '../../db/pool';
import { expensePayerCTEs } from '../expense-payers';

jest.mock('../../db/pool', () => ({ query: jest.fn() }));

describe('group balance results', () => {
  it('returns each member once in base currency and keeps native currency balances separate', async () => {
    const mockQuery = query as jest.Mock;
    mockQuery.mockResolvedValue({
      rows: [
        { group_id: 1, user_id: 1, name: 'Alice', currency: 'EUR', net_balance: '8.00', base_balance: '7.50' },
        { group_id: 1, user_id: 1, name: 'Alice', currency: 'USD', net_balance: '-1.00', base_balance: '7.50' },
        { group_id: 1, user_id: 2, name: 'Bob', currency: 'EUR', net_balance: '-8.00', base_balance: '-7.50' },
        { group_id: 2, user_id: 1, name: 'Alice', currency: 'SGD', net_balance: '0', base_balance: '0' },
      ],
    });
    const groups = await getGroupBalances([1, 2]);
    expect(mockQuery).toHaveBeenCalledWith(GROUP_BALANCES_SQL, [[1, 2], null]);
    expect(groups.get(1)?.balances).toEqual([
      { userId: 1, name: 'Alice', balance: 7.5 },
      { userId: 2, name: 'Bob', balance: -7.5 },
    ]);
    expect(groups.get(1)?.perCurrencyBalances).toHaveLength(3);
    expect(groups.get(2)?.balances[0].balance).toBe(0);
  });
});

// Run the actual SQL against isolated temporary tables when a PostgreSQL test
// connection is supplied. No real group/transaction data is modified.
const testDatabaseUrl = process.env.GROUP_BALANCE_TEST_DATABASE_URL;
(testDatabaseUrl ? describe : describe.skip)('group balance SQL integration', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query(`
      CREATE TEMP TABLE groups (id int, base_currency text);
      CREATE TEMP TABLE users (id int, name text);
      CREATE TEMP TABLE group_members (group_id int, user_id int);
      CREATE TEMP TABLE expenses (id int, group_id int, paid_by int, currency text, amount numeric, amount_in_base numeric);
      CREATE TEMP TABLE expense_splits (id int, expense_id int, user_id int, amount numeric);
      CREATE TEMP TABLE expense_payers (id int, expense_id int, user_id int, amount numeric);
      CREATE TEMP TABLE payments (group_id int, from_user int, to_user int, currency text, amount numeric, amount_in_base numeric);
      INSERT INTO groups VALUES (1, 'EUR'), (2, 'SGD'), (3, 'EUR'), (4, 'EUR');
      INSERT INTO users VALUES (1, 'Alice'), (2, 'Bob'), (3, 'Charlie'), (4, 'Dana');
      INSERT INTO group_members VALUES (1,1), (1,2), (1,3), (1,4), (2,2), (3,1), (3,2), (3,3), (4,1), (4,2);
      INSERT INTO expenses VALUES (1, 1, 1, 'SGD', 100, 70), (2, 1, 2, 'USD', 3.01, 2),
        (3, 3, 1, 'USD', 10.01, 8.01), (4, 4, 2, 'USD', 0.03, 0.01);
      INSERT INTO expense_splits VALUES (1,1,2,50), (2,1,3,50), (3,2,1,1.01), (4,2,2,1), (5,2,3,1),
        (6,3,1,3.33), (7,3,2,3.34), (8,3,3,3.34), (9,4,1,0.01), (10,4,2,0.02);
      INSERT INTO expense_payers VALUES (1,3,1,6.01), (2,3,2,4), (3,4,2,0.02), (4,4,1,0.01);
      INSERT INTO payments VALUES (1, 3, 1, 'EUR', 10, 10);
    `);
  });

  afterAll(async () => { if (client) await client.end(); });

  it('accounts for currencies paid by others, settlement-only currencies, FX pennies and idle members', async () => {
    const { rows } = await client.query(GROUP_BALANCES_SQL, [[1, 2], null]);
    const entry = (groupId: number, userId: number, currency: string) =>
      rows.find(r => r.group_id === groupId && r.user_id === userId && r.currency === currency);
    expect(Number(entry(1, 1, 'SGD').net_balance)).toBe(100);
    expect(Number(entry(1, 2, 'SGD').net_balance)).toBe(-50);
    expect(Number(entry(1, 3, 'USD').net_balance)).toBe(-1);
    expect(Number(entry(1, 3, 'EUR').net_balance)).toBe(10);
    expect(Number(entry(1, 1, 'EUR').base_balance)).toBe(59.32);
    expect(Number(entry(1, 2, 'USD').base_balance)).toBe(-33.66);
    expect(Number(entry(1, 3, 'SGD').base_balance)).toBe(-25.66);
    expect(Number(entry(1, 4, 'EUR').base_balance)).toBe(0);
    expect(Number(entry(2, 2, 'SGD').base_balance)).toBe(0);
    const { rows: dashboardRows } = await client.query(GROUP_BALANCES_SQL, [[1, 2], 2]);
    expect(dashboardRows.every(r => r.user_id === 2)).toBe(true);
    expect(Number(dashboardRows.find(r => r.group_id === 1).base_balance)).toBe(-33.66);
  });
  it('credits each payer once and reconciles all native and converted cents', async () => {
    const { rows } = await client.query(GROUP_BALANCES_SQL, [[3, 4], null]);
    const multiPayerBalances = rows.filter(row => row.group_id === 3);
    expect(multiPayerBalances.map(row => [row.user_id, Number(row.net_balance), Number(row.base_balance)]))
      .toEqual([[1, 2.68, 2.14], [2, 0.66, 0.53], [3, -3.34, -2.67]]);
    expect(multiPayerBalances.reduce((total, row) => total + Math.round(Number(row.base_balance) * 100), 0)).toBe(0);
    // When each member paid exactly their own split, differing payer row order
    // cannot introduce an artificial one-cent debt.
    expect(rows.filter(row => row.group_id === 4).every(row => Number(row.base_balance) === 0)).toBe(true);
    const { rows: payerRows } = await client.query(
      `WITH ${expensePayerCTEs('e.id = $1')} SELECT user_id, amount, base_amount FROM converted_payers ORDER BY payer_id`,
      [3]
    );
    expect(payerRows.map(row => [row.user_id, Number(row.amount), Number(row.base_amount)]))
      .toEqual([[1, 6.01, 4.81], [2, 4, 3.2]]);
  });
});
