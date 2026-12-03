import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SpendingBreakdown from '../SpendingBreakdown';

vi.mock('recharts', async (importOriginal) => {
  const original = await importOriginal<typeof import('recharts')>();
  return { ...original, ResponsiveContainer: () => null };
});

const expenses = [
  {
    id: 1, description: 'Train', amount: 1000, currency: 'JPY', amount_in_base: '10.00',
    paid_by: 1, paid_by_name: 'Alice', category_name: 'Transport',
  },
  {
    id: 2, description: 'Taxi', amount: 5, currency: 'SGD',
    paid_by: 1, paid_by_name: 'Alice', category_name: 'Transport',
  },
  {
    id: 3, description: 'Repayment', amount: 500, currency: 'SGD', amount_in_base: 500,
    paid_by: 2, paid_by_name: 'Bob', type: 'payment',
  },
];

describe('SpendingBreakdown', () => {
  it('shows converted, base-currency expense totals, excluding settlements', () => {
    render(<SpendingBreakdown expenses={expenses} baseCurrency="SGD" />);
    expect(screen.getByText('Total spent in SGD')).toBeInTheDocument();
    const displayedTotals = screen.getAllByText('S$15.00');
    expect(displayedTotals.length).toBeGreaterThan(0);
    expect(screen.getByText('Transport')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'By Person' }));
    expect(screen.getByText('Alice')).toBeInTheDocument();
    expect(screen.queryByText('Bob')).not.toBeInTheDocument();
  });

  it('warns if a foreign expense cannot be converted, rather than adding unlike currencies', () => {
    render(<SpendingBreakdown expenses={[{ ...expenses[0], amount_in_base: undefined }, expenses[1]]} baseCurrency="SGD" />);
    expect(screen.getByText('1 expense excluded because its conversion is unavailable.')).toBeInTheDocument();
    expect(screen.getAllByText('S$5.00').length).toBeGreaterThan(0);
  });

  it('attributes spending to each actual payer using converted contributions', () => {
    render(<SpendingBreakdown expenses={[{ ...expenses[0], payers: [
      { user_id: 1, name: 'Alice', amount: 300, amount_in_base: 3 },
      { user_id: 2, name: 'Bob', amount: 700, amount_in_base: 7 },
    ] }]} baseCurrency="SGD" />);
    fireEvent.click(screen.getByRole('button', { name: 'By Person' }));
    expect(screen.getByText('Alice').closest('li')).toHaveTextContent('S$3.00');
    expect(screen.getByText('Bob').closest('li')).toHaveTextContent('S$7.00');
  });
});
