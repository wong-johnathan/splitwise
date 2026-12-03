import { describe, expect, it } from 'vitest';
import { buildTransactionCsv, buildSettlementSummary, groupExportFilename } from '../group-export';

const base = { id: 1, description: 'Dinner, "shared"\nReceipt', amount: 12.34, currency: 'USD', amount_in_base: '16.50', fx_rate: '1.337115', paid_by_name: 'Alice', paid_by: 1, expense_date: '2026-12-01T10:00:00Z', created_at: '2026-12-02T10:00:00Z', category_name: '=FOOD()', splits: [{user_id:1,name:'Alice',amount:6.17},{user_id:2,name:'Bob',amount:6.17}], payers: [{user_id:1,name:'Alice',amount:2.34},{user_id:2,name:'Bob',amount:10}] };

describe('group export', () => {
  it('exports all native and converted expense information, multi-payer contributions, and separate settlements', () => {
    const csv = buildTransactionCsv([base, { ...base, id: 2, type: 'payment', description: 'Bob paid Alice', paid_by: 2, paid_by_name: 'Bob', to_user: 1, amount: 5, currency: 'SGD', amount_in_base: 5, fx_rate: 1, splits: [{user_id:1,name:'Alice',amount:5}], note:'Bank transfer' }], 'SGD');
    expect(csv).toContain('"Expense","1","2026-12-01T10:00:00.000Z"');
    expect(csv).toContain('"Dinner, ""shared""\nReceipt"');
    expect(csv).toContain('"\'=FOOD()"');
    expect(csv).toContain('"USD",12.34,"SGD",16.50,1.337115');
    expect(csv).toContain('"Alice: 2.34 USD; Bob: 10.00 USD"');
    expect(csv).toContain('"Alice: 6.17 USD; Bob: 6.17 USD"');
    expect(csv).toContain('"Settlement","2"');
    expect(csv).toContain('"Bob","Alice","Bank transfer"');
  });
  it('does not invent missing conversions or interpret spreadsheet formulas', () => {
    const csv = buildTransactionCsv([{ ...base, description:'  +unsafe()', amount_in_base: null, fx_rate:undefined }], 'SGD');
    expect(csv).toContain('"\'  +unsafe()"');
    expect(csv).toContain('"USD",12.34,"SGD",,');
  });
  it('builds a portable settlement summary and filename', () => {
    const summary = buildSettlementSummary('Tokyo getaway', 'JPY', [{fromUserName:'Bob',toUserName:'Alice',amount:1800.5}]);
    expect(summary).toContain('Bob → Alice: 1,800.50 JPY');
    expect(buildSettlementSummary('Trip','EUR',[])).toContain('No outstanding debts');
    expect(groupExportFilename('Trip / weekend', new Date('2026-12-03T00:00:00Z'))).toBe('Trip-weekend-transactions-2026-12-03.csv');
  });
});
