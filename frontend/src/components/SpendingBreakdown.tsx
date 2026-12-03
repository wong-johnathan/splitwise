import { useState, useMemo } from 'react';
import {
  PieChart, Pie, Cell, Tooltip, ResponsiveContainer,
  BarChart, Bar, XAxis, YAxis, CartesianGrid,
} from 'recharts';
import { EmptyState } from '@/components/ui/empty-state';
import { formatCurrencyByCode } from '@/lib/currencies';

interface Expense {
  id: number;
  type?: string;
  description: string;
  amount: number;
  paid_by: number;
  paid_by_name: string;
  category_name?: string | null;
  category_color?: string | null;
  category_icon?: string | null;
  currency?: string;
  amount_in_base?: number | string | null;
  payers?: { user_id: number; name: string; amount: number; amount_in_base?: number }[];
}

interface Props {
  expenses: Expense[];
  baseCurrency: string;
}

const CHART_COLORS = [
  '#0D9488', '#2563EB', '#8B5CF6', '#EC4899',
  '#D97706', '#059669', '#0891B2', '#64748B',
  '#EA580C', '#4F46E5', '#65A30D', '#9333EA',
];

type ViewMode = 'category' | 'person';
interface ChartItem { name: string; value: number; color: string }

export default function SpendingBreakdown({ expenses, baseCurrency }: Props) {
  const [view, setView] = useState<ViewMode>('category');

  // Settlements only move existing debt around. Never add unlike currencies together:
  // use the stored historical base conversion where one is needed.
  const { realExpenses, missingConversions } = useMemo(() => {
    const included: (Expense & { convertedAmount: number })[] = [];
    let missing = 0;
    for (const expense of expenses) {
      if (expense.type === 'payment') continue;
      const baseAmount = expense.currency && expense.currency !== baseCurrency
        ? expense.amount_in_base == null ? NaN : Number(expense.amount_in_base)
        : expense.amount;
      if (!Number.isFinite(baseAmount)) {
        missing++;
      } else {
        included.push({ ...expense, convertedAmount: baseAmount });
      }
    }
    return { realExpenses: included, missingConversions: missing };
  }, [expenses, baseCurrency]);

  const categoryData = useMemo(() => {
    const map = new Map<string, ChartItem>();
    for (const expense of realExpenses) {
      const name = expense.category_name || 'Uncategorized';
      const existing = map.get(name);
      if (existing) {
        existing.value += expense.convertedAmount;
      } else {
        map.set(name, {
          name,
          value: expense.convertedAmount,
          color: expense.category_color || CHART_COLORS[map.size % CHART_COLORS.length],
        });
      }
    }
    return [...map.values()].sort((a, b) => b.value - a.value);
  }, [realExpenses]);

  const personData = useMemo(() => {
    const map = new Map<number, ChartItem>();
    for (const expense of realExpenses) {
      const contributors = expense.payers?.length ? expense.payers : [{
        user_id: expense.paid_by, name: expense.paid_by_name,
        amount: expense.amount, amount_in_base: expense.convertedAmount,
      }];
      const convertedCents = Math.round(expense.convertedAmount * 100);
      const baseCents = contributors.map(payer => payer.amount_in_base != null
        ? Math.round(payer.amount_in_base * 100)
        : Math.floor(convertedCents * payer.amount / expense.amount));
      // Prefer exact per-payer amounts from the server; reconcile older data's
      // proportional fallback so the chart always sums to the group expense.
      baseCents[0] += convertedCents - baseCents.reduce((sum, amount) => sum + amount, 0);
      contributors.forEach((payer, index) => {
        const existing = map.get(payer.user_id);
        const value = baseCents[index] / 100;
        if (existing) existing.value += value;
        else map.set(payer.user_id, {
          name: payer.name, value, color: CHART_COLORS[map.size % CHART_COLORS.length],
        });
      });
    }
    return [...map.values()].sort((a, b) => b.value - a.value);
  }, [realExpenses]);

  const totalAmount = realExpenses.reduce((sum, expense) => sum + expense.convertedAmount, 0);
  const data = view === 'category' ? categoryData : personData;
  const currency = (amount: number) => formatCurrencyByCode(amount, baseCurrency);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <p className="text-xs font-medium text-slate-500">Total spent in {baseCurrency}</p>
          <p className="text-xl font-bold">{currency(totalAmount)}</p>
          <p className="text-xs text-slate-500">Excludes settlements</p>
        </div>
        <div role="group" aria-label="Spending breakdown view" className="flex rounded-lg bg-slate-100 p-1 gap-0.5 text-sm">
          {([
            ['category', 'By Category'],
            ['person', 'By Person'],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={view === value}
              onClick={() => setView(value)}
              className={`px-3 py-2 rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                view === value ? 'bg-white shadow-sm text-slate-900' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {missingConversions > 0 && (
        <p role="status" className="mb-4 text-sm rounded-md bg-amber-50 border border-amber-200 text-amber-900 p-3">
          {missingConversions === 1
            ? '1 expense excluded because its conversion is unavailable.'
            : `${missingConversions} expenses excluded because their conversions are unavailable.`}
        </p>
      )}

      {data.length === 0 ? (
        <EmptyState title="No spending data to show" />
      ) : (
        <div className="grid md:grid-cols-2 gap-4 items-center">
          <div className="min-w-0" aria-hidden="true">
            {view === 'category' ? (
              <ResponsiveContainer width="100%" height={240}>
                <PieChart>
                  <Pie data={categoryData} cx="50%" cy="50%" innerRadius={50} outerRadius={90} dataKey="value" paddingAngle={2}>
                    {categoryData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.color} />)}
                  </Pie>
                  <Tooltip formatter={(value) => currency(Number(value))} />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <ResponsiveContainer width="100%" height={Math.max(200, personData.length * 38)}>
                <BarChart data={personData} layout="vertical" margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tickFormatter={currency} tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={80} tick={{ fontSize: 12 }} tickFormatter={(value) => value.length > 12 ? `${value.slice(0, 12)}…` : value} />
                  <Tooltip formatter={(value) => currency(Number(value))} />
                  <Bar dataKey="value" radius={[0, 4, 4, 0]}>
                    {personData.map((entry, index) => <Cell key={`bar-${index}`} fill={entry.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <ul className="space-y-2 min-w-0 text-sm" aria-label={view === 'category' ? 'Spending by category' : 'Spending by payer'}>
            {data.map((entry, index) => (
              <li key={index} className="flex items-start gap-2 border-b border-slate-100 py-2">
                <span aria-hidden="true" className="mt-1 inline-block w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: entry.color }} />
                <span className="text-slate-700 flex-1 min-w-0 break-words">{entry.name}</span>
                <span className="font-semibold text-right break-words max-w-[45%]">{currency(entry.value)}</span>
                <span className="text-slate-500 text-xs w-10 shrink-0 text-right">{totalAmount ? Math.round(entry.value / totalAmount * 100) : 0}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
