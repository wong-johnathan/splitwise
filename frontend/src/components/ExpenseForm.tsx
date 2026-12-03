import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Receipt, AlertCircle } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { receiptApi } from '@/api/receipts';
import ReceiptFilePicker from './ReceiptFilePicker';
import ReceiptAttachments from './ReceiptAttachments';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { toLocalDatetimeString, toUtcIsoString } from '@/lib/utils';
import CategoryPicker from '@/components/CategoryPicker';
import { SUPPORTED_CURRENCIES, formatCurrencyByCode, getCurrencySymbol } from '@/lib/currencies';
import { decimalCents, equalShares, MAX_EXPENSE_AMOUNT, percentageShares, proportionalBasisPoints, reconcileRemainingShare, type SplitMethod } from '@/lib/expense-splits';

interface Member {
  id: number;
  name: string;
}

interface Category {
  id: number;
  name: string;
  color: string;
  icon: string | null;
}

interface Props {
  groupId: number;
  expenseId?: number;
}

const selectClassName = 'flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const methods: { id: SplitMethod; label: string; description: string }[] = [
  { id: 'equal', label: 'Equal', description: 'Divide evenly between everyone selected.' },
  { id: 'percentage', label: 'Percentages', description: 'Set individual percentages; one person automatically receives the remaining percentage.' },
  { id: 'custom', label: 'Exact amounts', description: 'Set individual amounts; one person automatically receives the remaining amount.' },
];

function allocationEntries(ids: readonly number[], units: readonly number[]): Record<number, string> {
  return Object.fromEntries(ids.map((id, i) => [id, (units[i] / 100).toFixed(2)]));
}

interface SavedSplitRow {
  user_id: number;
  amount: unknown;
  percentage?: unknown;
}

/** Explain a legacy mismatch without changing any persisted expense. */
function savedSplitIssue(amount: unknown, currency: string, method: SplitMethod, selectedIds: number[], rows: SavedSplitRow[]): string {
  const total = decimalCents(String(amount));
  const values = rows.map((row) => decimalCents(String(row.amount)));
  const issues: string[] = [];
  if (!selectedIds.length || selectedIds.length !== rows.length) {
    issues.push('Some saved participants are missing or duplicated.');
  }
  const moneyValid = total !== null && total > 0 && values.every((value) => value !== null);
  const savedTotal = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (!moneyValid) issues.push('Some saved amounts are missing or invalid.');
  else if (savedTotal !== total) {
    issues.push(`Saved shares total ${formatCurrencyByCode(savedTotal / 100, currency)}, but the bill is ${formatCurrencyByCode(total / 100, currency)}.`);
  }
  if (method === 'percentage') {
    const points = rows.map((row) => decimalCents(String(row.percentage)));
    const pointsTotal = points.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    const validPoints = points.every((value) => value !== null && value <= 10_000);
    if (!validPoints) issues.push('Some saved percentages are missing or invalid.');
    else if (pointsTotal !== 10_000) issues.push(`Saved percentages total ${(pointsTotal / 100).toFixed(2)}%, not 100.00%.`);
    else if (moneyValid && savedTotal === total && percentageShares(total, points as number[]).some((share, i) => share !== values[i])) {
      issues.push('Saved amounts do not match the cent-accurate percentage calculation.');
    }
  } else if (method === 'equal' && moneyValid && savedTotal === total &&
    equalShares(total, rows.length).some((share, i) => share !== values[i])) {
    issues.push('Saved amounts do not match the equal-split calculation.');
  }
  return issues.join(' ');
}

export default function ExpenseForm({ groupId, expenseId }: Props) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const receiptNotice = typeof location.state?.receiptNotice === 'string' ? location.state.receiptNotice : '';
  const isEdit = expenseId !== undefined;
  const title = isEdit ? 'Edit Expense' : 'Add Expense';
  const groupUrl = Number.isInteger(groupId) && groupId > 0 ? `/groups/${groupId}` : '/dashboard';

  const [members, setMembers] = useState<Member[]>([]);
  const [groupName, setGroupName] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [paidBy, setPaidBy] = useState<number | ''>('');
  const [payerMode, setPayerMode] = useState<'single' | 'multiple'>('single');
  const [payerAmounts, setPayerAmounts] = useState<Record<number, string>>({});
  const [payerOrder, setPayerOrder] = useState<number[]>([]);
  const [hasMultipleDraft, setHasMultipleDraft] = useState(false);
  const [stagedReceipts, setStagedReceipts] = useState<File[]>([]);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [attachmentPending, setAttachmentPending] = useState(false);
  const [splitMethod, setSplitMethod] = useState<SplitMethod>('equal');
  const [checkedMembers, setCheckedMembers] = useState<Set<number>>(new Set());
  const [customSplits, setCustomSplits] = useState<Record<number, string>>({});
  const [percentSplits, setPercentSplits] = useState<Record<number, string>>({});
  const [remainingMemberId, setRemainingMemberId] = useState<number | null>(null);
  const [seedCustomOnAmount, setSeedCustomOnAmount] = useState(false);
  const [legacyIssue, setLegacyIssue] = useState('');
  const [date, setDate] = useState(() => toLocalDatetimeString(new Date()));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submissionPending = useRef(false);

  const [categories, setCategories] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState<number | ''>('');
  const [baseCurrency, setBaseCurrency] = useState('SGD');
  const [isMultiCurrency, setIsMultiCurrency] = useState(false);
  const [currency, setCurrency] = useState('SGD');
  const [historicalRate, setHistoricalRate] = useState<{ currency: string; rate: number } | null>(null);
  const [rateResult, setRateResult] = useState<{ base: string; currency: string; rate: number | null } | null>(null);
  const [rateAttempt, setRateAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    if (!Number.isInteger(groupId) || groupId <= 0 || (isEdit && (!Number.isInteger(expenseId) || expenseId! <= 0))) {
      setLoading(false);
      setLoadError('This expense page has an invalid address.');
      return;
    }

    Promise.all([api.getGroup(groupId), api.getCategories(groupId), isEdit ? api.getExpense(expenseId!) : Promise.resolve(null)])
      .then(([groupData, catData, expenseData]) => {
        if (!active) return;
        const ms: Member[] = groupData.members;
        const base = groupData.group.base_currency || 'SGD';
        setMembers(ms);
        setGroupName(groupData.group.name);
        setCategories(catData.categories);
        setBaseCurrency(base);
        setIsMultiCurrency(Boolean(groupData.group.multi_currency));

        if (expenseData) {
          const exp = expenseData.expense;
          if (Number(exp.group_id) !== groupId) throw new Error('Expense is not in this group.');
          setDescription(exp.description);
          setAmount(String(exp.amount));
          const savedPayers: { user_id: number; amount: number }[] = expenseData.payers || exp.payers || [];
          setPaidBy(savedPayers[0]?.user_id ?? exp.paid_by);
          setPayerMode(savedPayers.length > 1 ? 'multiple' : 'single');
          setHasMultipleDraft(savedPayers.length > 1);
          setPayerAmounts(Object.fromEntries(savedPayers.map((payer) => [payer.user_id, String(payer.amount)])));
          setPayerOrder(savedPayers.map((payer) => payer.user_id));
          setSplitMethod(exp.split_method || 'equal');
          setCategoryId(exp.category_id || '');
          if (exp.expense_date) setDate(toLocalDatetimeString(new Date(exp.expense_date)));
          const originalCurrency = exp.currency || base;
          const originalRate = Number(exp.fx_rate);
          setCurrency(originalCurrency);
          setHistoricalRate(originalRate > 0 && Number.isFinite(originalRate) ? { currency: originalCurrency, rate: originalRate } : null);
          // Keep saved split order so an unrelated edit does not move a
          // leftover cent from one participant to another.
          const memberIds = new Set(ms.map((member) => member.id));
          const savedIds = [...new Set<number>(expenseData.splits.map((s) => s.user_id).filter((id) => memberIds.has(id)))];
          setCheckedMembers(new Set(savedIds));
          setRemainingMemberId(savedIds[savedIds.length - 1] ?? null);
          setSeedCustomOnAmount(false);
          setCustomSplits(Object.fromEntries(expenseData.splits.map((s) => [s.user_id, String(s.amount)])));
          const savedPercentages = Object.fromEntries(expenseData.splits.filter((s) => s.percentage != null).map((s) => [s.user_id, String(s.percentage)]));
          // Older percentage records may have saved only monetary shares. If
          // those are all valid, seed a proportional proposal for explicit review.
          const savedAmounts = savedIds.map((memberId) => decimalCents(String(expenseData.splits.find((row) => row.user_id === memberId)?.amount)));
          if (exp.split_method === 'percentage' && Object.keys(savedPercentages).length === 0 &&
            savedAmounts.every((value) => value !== null)) {
            setPercentSplits(allocationEntries(savedIds, proportionalBasisPoints(savedAmounts as number[])));
          } else setPercentSplits(savedPercentages);
          setLegacyIssue(savedSplitIssue(exp.amount, originalCurrency, exp.split_method || 'equal', savedIds, expenseData.splits));
        } else {
          setCurrency(base);
          setPaidBy(ms.find((member) => member.id === user?.id)?.id ?? ms[0]?.id ?? '');
          setCheckedMembers(new Set(ms.map((member) => member.id)));
          setRemainingMemberId(ms[ms.length - 1]?.id ?? null);
        }
      })
      .catch(() => {
        if (active) setLoadError(`We couldn't load ${isEdit ? 'this expense' : 'the group'}. Check your connection and try again.`);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [groupId, expenseId, isEdit, loadAttempt, user?.id]);

  // Preserve the historical rate when editing in the original currency. On
  // currency changes, never display or submit a stale rate for another pair.
  const originalRate = historicalRate?.currency === currency ? historicalRate.rate : null;
  const needsRate = !loading && currency !== baseCurrency && originalRate === null;
  useEffect(() => {
    if (!needsRate) return;
    let active = true;
    setRateResult(null);
    api.getCurrencies(baseCurrency)
      .then((data) => {
        if (!active) return;
        const found = Number(data.currencies.find((c) => c.code === currency)?.rate);
        const inverted = 1 / found;
        // FX rates are persisted with six decimal places.
        const rate = Math.round(inverted * 1_000_000) / 1_000_000;
        setRateResult({ base: baseCurrency, currency, rate: found > 0 && Number.isFinite(rate) && rate > 0 ? rate : null });
      })
      .catch(() => {
        if (active) setRateResult({ base: baseCurrency, currency, rate: null });
      });
    return () => { active = false; };
  }, [needsRate, currency, baseCurrency, rateAttempt]);

  const currentResult = rateResult?.base === baseCurrency && rateResult.currency === currency ? rateResult : null;
  const fxRate = currency === baseCurrency ? 1 : originalRate || currentResult?.rate || null;
  const rateLoading = needsRate && !currentResult;
  // Also show the currency selector when editing an older foreign expense in a
  // group whose multi-currency setting has since been turned off.
  const showCurrency = isMultiCurrency || currency !== baseCurrency || (historicalRate !== null && historicalRate.currency !== baseCurrency);

  const memberById = new Map(members.map((member) => [member.id, member]));
  const selected = [...checkedMembers].flatMap((id) => {
    const member = memberById.get(id);
    return member ? [member] : [];
  });
  const amountCents = decimalCents(amount);
  const validAmount = amountCents !== null && amountCents > 0;
  const totalCents = validAmount ? amountCents : 0;
  const selectedIds = selected.map((member) => member.id);
  const activeAllocation = splitMethod === 'percentage' ? percentSplits : customSplits;
  const reconciliation = reconcileRemainingShare(
    selectedIds,
    activeAllocation,
    remainingMemberId,
    splitMethod === 'percentage' ? 10_000 : validAmount ? totalCents : null,
    splitMethod === 'percentage' ? 10_000 : undefined,
  );
  const percentPoints = splitMethod === 'percentage' ? reconciliation.values.map((value) => value ?? 0) : [];
  const validSplit = selected.length > 0 && (splitMethod === 'equal' || reconciliation.issue === null);
  const validDate = date !== '' && Number.isFinite(new Date(date).getTime());
  const payerMemberIds = [...new Set([...payerOrder, ...members.map((member) => member.id)])].filter((id) => memberById.has(id));
  const contributions = payerMemberIds.map((id) => ({ userId: id, cents: decimalCents(payerAmounts[id] || '0') }));
  const positiveContributions = contributions.filter((contribution) => (contribution.cents || 0) > 0);
  const payerTotal = contributions.reduce((sum, contribution) => sum + (contribution.cents || 0), 0);
  const validContributionValues = contributions.every((contribution) => contribution.cents !== null);
  const validPayer = payerMode === 'single' ? members.some((member) => member.id === paidBy)
    : positiveContributions.length >= 2 && validContributionValues && payerTotal === totalCents;
  const payers = payerMode === 'single'
    ? [{ userId: Number(paidBy), amount: totalCents / 100 }]
    : positiveContributions.map((contribution) => ({ userId: contribution.userId, amount: contribution.cents! / 100 }));
  const payerIds = new Set(payers.map((payer) => payer.userId));
  const canSubmit = description.trim() !== '' && validAmount && validPayer && validDate && validSplit && fxRate !== null && !attachmentBusy && !attachmentPending && !legacyIssue;
  const shares = splitMethod === 'equal' ? equalShares(totalCents, selected.length)
    : splitMethod === 'custom' ? reconciliation.values.map((value) => value ?? 0)
    : validSplit ? percentageShares(totalCents, percentPoints) : selected.map(() => 0);
  const formatMoney = (cents: number, code = currency) => formatCurrencyByCode(cents / 100, code);

  // The automatic share is derived, not an editable allocation. Snapshot it
  // before changing recipients so the previous automatic share stays intact.
  const snapshotAllocation = (): Record<number, string> => Object.fromEntries(selectedIds.map((id, i) => {
    const value = reconciliation.values[i];
    return [id, id === reconciliation.remainingMemberId
      ? (value === null ? '' : (value / 100).toFixed(2))
      : activeAllocation[id] ?? ''];
  }));

  const setActiveAllocation = (values: Record<number, string>) => {
    if (splitMethod === 'percentage') setPercentSplits(values);
    else if (splitMethod === 'custom') setCustomSplits(values);
  };

  const changeSelection = (next: Set<number>) => {
    const nextIds = [...next].filter((id) => memberById.has(id));
    if (splitMethod !== 'equal') {
      if (selectedIds.length === 0) {
        setActiveAllocation(allocationEntries(nextIds, equalShares(splitMethod === 'percentage' ? 10_000 : totalCents, nextIds.length)));
        if (splitMethod === 'custom') setSeedCustomOnAmount(!validAmount);
      } else {
        const existing = snapshotAllocation();
        // Re-including a participant must not revive an old hidden allocation.
        setActiveAllocation(Object.fromEntries(nextIds.map((id) => [id, selectedIds.includes(id) ? existing[id] : '0.00'])));
      }
    }
    setRemainingMemberId(reconciliation.remainingMemberId !== null && next.has(reconciliation.remainingMemberId)
      ? reconciliation.remainingMemberId : nextIds[nextIds.length - 1] ?? null);
    setCheckedMembers(new Set(nextIds));
  };

  const toggleMember = (memberId: number) => {
    const next = new Set(checkedMembers);
    if (next.has(memberId)) next.delete(memberId);
    else next.add(memberId);
    changeSelection(next);
  };

  const changeRemainingMember = (memberId: number) => {
    if (!selectedIds.includes(memberId) || memberId === reconciliation.remainingMemberId) return;
    setActiveAllocation(snapshotAllocation());
    setRemainingMemberId(memberId);
  };

  const changeSplitMethod = (nextMethod: SplitMethod) => {
    if (nextMethod === splitMethod) return;
    if (nextMethod === 'custom') {
      const initial = validAmount && validSplit ? shares : equalShares(totalCents, selected.length);
      setCustomSplits(allocationEntries(selectedIds, initial));
      setSeedCustomOnAmount(!validAmount);
    } else {
      setSeedCustomOnAmount(false);
      if (nextMethod === 'percentage') {
        // Equal means even percentages, rather than percentages distorted by
        // previous cent rounding (especially when splitting tiny bills).
        const initial = splitMethod === 'custom' && validAmount && validSplit
          ? proportionalBasisPoints(shares) : equalShares(10_000, selected.length);
        setPercentSplits(allocationEntries(selectedIds, initial));
      }
    }
    setRemainingMemberId(reconciliation.remainingMemberId);
    setSplitMethod(nextMethod);
  };

  const changeAmount = (value: string) => {
    setAmount(value);
    const cents = decimalCents(value);
    if (splitMethod === 'custom' && seedCustomOnAmount && cents !== null && cents > 0 && selectedIds.length > 0) {
      setCustomSplits(allocationEntries(selectedIds, equalShares(cents, selectedIds.length)));
      setSeedCustomOnAmount(false);
    }
  };

  const changeManualShare = (memberId: number, value: string) => {
    if (memberId === reconciliation.remainingMemberId) return;
    setActiveAllocation({ ...activeAllocation, [memberId]: value });
    if (splitMethod === 'custom') setSeedCustomOnAmount(false);
  };

  const divideEvenly = () => {
    setActiveAllocation(allocationEntries(selectedIds,
      equalShares(splitMethod === 'percentage' ? 10_000 : totalCents, selectedIds.length)));
    setSeedCustomOnAmount(false);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || submissionPending.current) return;
    setError('');
    submissionPending.current = true;
    setSubmitting(true);
    try {
      const payload = {
        description: description.trim(),
        amount: totalCents / 100,
        splitMethod,
        paidBy: payers[0].userId,
        payers,
        memberIds: selected.map((member) => member.id),
        date: toUtcIsoString(date),
        categoryId: categoryId || undefined,
        currency,
        fxRate,
        splits: splitMethod === 'equal' ? undefined : selected.map((member, i) => ({
          userId: member.id,
          amount: shares[i] / 100,
          ...(splitMethod === 'percentage' ? { percentage: (percentPoints[i] || 0) / 100 } : {}),
        })),
      };
      if (isEdit) {
        await api.updateExpense(expenseId!, payload);
      } else {
        // Create the ledger entry exactly once. Receipt failures must never
        // leave a form that can create a second copy on retry.
        const created = await api.createExpense({ groupId, ...payload });
        const newExpenseId = Number(created.expense.id);
        if (stagedReceipts.length > 0 && Number.isInteger(newExpenseId) && newExpenseId > 0) {
          const failed: string[] = [];
          for (const file of stagedReceipts) {
            try { await receiptApi.upload(newExpenseId, file); }
            catch { failed.push(file.name); }
          }
          if (failed.length > 0) {
            navigate(`${groupUrl}/expenses/${newExpenseId}/edit`, {
              replace: true,
              state: { receiptNotice: `Expense saved, but these receipts could not be uploaded: ${failed.join(', ')}. Select them again below to retry; the expense has already been recorded.` },
            });
            return;
          }
        }
      }
      navigate(groupUrl);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to ${isEdit ? 'update' : 'create'} expense. Please try again.`);
    } finally {
      submissionPending.current = false;
      setSubmitting(false);
    }
  };

  let splitMessage = '';
  if (selected.length === 0) splitMessage = 'Select at least one person.';
  else if (!validAmount) splitMessage = 'Enter the total expense amount to preview shares.';
  else if (splitMethod !== 'equal' && reconciliation.issue === 'invalid') {
    splitMessage = splitMethod === 'percentage'
      ? 'Enter percentages from 0 to 100 with up to 2 decimal places.'
      : 'Enter non-negative amounts with up to 2 decimal places. Use 0 if a person owes nothing.';
  } else if (splitMethod !== 'equal' && reconciliation.issue === 'overallocated') {
    splitMessage = splitMethod === 'percentage'
      ? `${((reconciliation.fixedTotal - 10_000) / 100).toFixed(2)}% over 100%. Reduce a fixed percentage to calculate the remaining share.`
      : `${formatMoney(reconciliation.fixedTotal - totalCents)} over the expense. Reduce a fixed amount to calculate the remaining share.`;
  } else splitMessage = 'Expense fully allocated';

  const splitComplete = validAmount && validSplit;
  let payerMessage = 'Payment fully accounted for';
  if (!validAmount) payerMessage = 'Enter the expense amount first.';
  else if (!validContributionValues) payerMessage = 'Use non-negative amounts with up to 2 decimal places.';
  else if (payerTotal < totalCents) payerMessage = `${formatMoney(totalCents - payerTotal)} remaining to account for`;
  else if (payerTotal > totalCents) payerMessage = `${formatMoney(payerTotal - totalCents)} over the expense amount`;
  else if (positiveContributions.length < 2) payerMessage = 'Enter amounts for at least two payers, or choose one person.';


  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="max-w-2xl mx-auto px-3 sm:px-4 py-5 sm:py-8">
        <Link to={groupUrl} className="inline-flex items-center gap-2 mb-4 text-sm font-medium text-slate-600 hover:text-slate-900">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to group
        </Link>
        {loading ? <div role="status" aria-label="Loading expense form"><LoadingSpinner className="min-h-[60vh]" /></div> : loadError ? (
          <Card>
            <CardContent className="p-6 space-y-4">
              <p role="alert" className="text-sm text-red-700">{loadError}</p>
              <Button onClick={() => setLoadAttempt((i) => i + 1)}>Try again</Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader className="p-4 sm:p-6 border-b">
              <div className="flex gap-3 items-center">
                <span className="shrink-0 bg-slate-100 text-slate-700 rounded-xl p-3"><Receipt className="w-5 h-5" aria-hidden="true" /></span>
                <div className="min-w-0">
                  <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                  <CardDescription className="break-words">{groupName} · {baseCurrency} base currency</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-4 sm:p-6">
              <form onSubmit={handleSubmit} className="space-y-5">
                {receiptNotice && <p role="status" className="p-3 rounded-md bg-amber-50 border border-amber-200 text-sm text-amber-900 break-words">{receiptNotice}</p>}
                {error && <div role="alert" className="p-3 text-sm text-red-700 bg-red-50 rounded-md border border-red-200">{error}</div>}
                <fieldset disabled={submitting} className="min-w-0 space-y-5">
                  <div className="space-y-2">
                    <Label htmlFor="expense-description">Description *</Label>
                    <Input id="expense-description" placeholder="e.g. Dinner at beach club" value={description} onChange={(e) => setDescription(e.target.value)} required
                      aria-invalid={description.length > 0 && description.trim() === ''}
                      aria-describedby={description.length > 0 && description.trim() === '' ? 'expense-description-error' : undefined} />
                    {description.length > 0 && description.trim() === '' && <p id="expense-description-error" className="text-sm text-red-700">Enter a description, not just spaces.</p>}
                  </div>
                  <div className={showCurrency ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
                    <div className="space-y-2 min-w-0">
                      <Label htmlFor="expense-amount">Amount ({currency}) *</Label>
                      <div className="relative">
                        <span className="absolute inset-y-0 left-3 flex items-center text-sm font-medium text-slate-500" aria-hidden="true">{getCurrencySymbol(currency)}</span>
                        <Input id="expense-amount" className="pl-12 text-lg tabular-nums font-medium h-12" type="number" inputMode="decimal" step="0.01" min="0.01" max={MAX_EXPENSE_AMOUNT} placeholder="0.00"
                          value={amount} onChange={(e) => changeAmount(e.target.value)} required aria-invalid={amount !== '' && !validAmount} aria-describedby={amount !== '' && !validAmount ? 'expense-amount-error' : undefined} />
                      </div>
                      {amount !== '' && !validAmount && <p id="expense-amount-error" className="text-sm text-red-700">Enter a positive amount with up to 2 decimal places.</p>}
                    </div>
                    {showCurrency && (
                      <div className="space-y-2 min-w-0">
                        <Label htmlFor="expense-currency">Currency</Label>
                        <select id="expense-currency" className={`${selectClassName} h-12`} value={currency}
                          onChange={(e) => { setRateResult(null); setCurrency(e.target.value); }}>
                          {SUPPORTED_CURRENCIES.filter((c) => isMultiCurrency || c.code === baseCurrency || c.code === historicalRate?.currency).map((c) => (
                            <option key={c.code} value={c.code}>{c.code} — {c.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                  {showCurrency && currency !== baseCurrency && (
                    <div role="status" className="text-sm rounded-md border bg-slate-50 p-3">
                      {fxRate !== null ? (
                        <><p className="text-slate-600">{originalRate ? 'Saved exchange rate' : 'Exchange rate'}: 1 {currency} = {fxRate.toFixed(6)} {baseCurrency}</p>
                          {validAmount && <p className="font-medium mt-1">≈ {formatMoney(Math.round(totalCents * fxRate), baseCurrency)} {baseCurrency}</p>}</>
                      ) : rateLoading ? 'Loading exchange rate…' : (
                        <div className="text-red-700 flex flex-wrap items-center justify-between gap-2">
                          <span>Exchange rate unavailable for {currency}. Choose another currency or try again.</span>
                          <Button type="button" size="sm" variant="outline" onClick={() => { setRateResult(null); setRateAttempt((i) => i + 1); }}>Retry rate</Button>
                        </div>
                      )}
                    </div>
                  )}
                  <CategoryPicker categories={categories} selectedId={categoryId} onSelect={setCategoryId} />
                  <section aria-label="Who paid" className="space-y-3">
                    {members.length > 1 && (
                      <>
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <h2 className="text-sm font-medium">Who paid?</h2>
                          <div role="group" aria-label="Payer mode" className="inline-flex gap-1.5">
                            <Button type="button" size="sm" variant={payerMode === 'single' ? 'default' : 'outline'} aria-pressed={payerMode === 'single'}
                              onClick={() => {
                                if (payerMode === 'multiple' && positiveContributions.length > 0) setPaidBy(positiveContributions[0].userId);
                                setPayerMode('single');
                              }}>One person</Button>
                            <Button type="button" size="sm" variant={payerMode === 'multiple' ? 'default' : 'outline'} aria-pressed={payerMode === 'multiple'}
                              onClick={() => {
                                if (payerMode === 'single' && !hasMultipleDraft) {
                                  setHasMultipleDraft(true);
                                  setPayerOrder(paidBy ? [paidBy] : []);
                                  setPayerAmounts(paidBy && validAmount ? { [paidBy]: (totalCents / 100).toFixed(2) } : {});
                                }
                                setPayerMode('multiple');
                              }}>Multiple people</Button>
                          </div>
                        </div>
                        {payerMode === 'multiple' && (
                          <section aria-label="Payment contributions" className="border rounded-lg bg-slate-50 p-3 space-y-3">
                            <div><h3 className="text-sm font-semibold">Payment contributions</h3>
                              <p className="text-xs text-slate-500 mt-1">Enter how much each person actually paid. Leave non-payers blank.</p></div>
                            {members.map((member) => (
                              <div key={member.id} className="flex items-center gap-2 text-sm">
                                <Label className="flex-1 min-w-0 break-words font-normal" htmlFor={`payer-amount-${member.id}`}>{member.name}<span className="sr-only"> paid amount</span></Label>
                                <span className="text-slate-500 shrink-0" aria-hidden="true">{getCurrencySymbol(currency)}</span>
                                <Input id={`payer-amount-${member.id}`} type="number" inputMode="decimal" step="0.01" min="0" max={MAX_EXPENSE_AMOUNT}
                                  className="w-28 h-10 text-right tabular-nums" placeholder="0.00" value={payerAmounts[member.id] || ''}
                                  aria-invalid={decimalCents(payerAmounts[member.id] || '0') === null}
                                  onChange={(event) => setPayerAmounts((previous) => ({ ...previous, [member.id]: event.target.value }))} />
                              </div>
                            ))}
                            <div className="border-t pt-3 space-y-2 text-sm" aria-live="polite">
                              <p className="flex justify-between gap-2 font-semibold"><span>Paid by {positiveContributions.length} people</span><span className="tabular-nums text-right">{formatMoney(payerTotal)} / {formatMoney(totalCents)}</span></p>
                              <p className={`flex items-start gap-1.5 text-xs font-medium ${validPayer && validAmount ? 'text-emerald-700' : 'text-amber-800'}`}>
                                {validPayer && validAmount ? <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}{payerMessage}
                              </p>
                            </div>
                          </section>
                        )}
                      </>
                    )}
                    <div className={payerMode === 'single' ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
                      {payerMode === 'single' && (
                        <div className="space-y-2 min-w-0">
                          <Label htmlFor="expense-payer">Paid by *</Label>
                          <select id="expense-payer" className={selectClassName} value={paidBy}
                            onChange={(e) => setPaidBy(e.target.value ? Number(e.target.value) : '')} required>
                            <option value="">Select who paid…</option>
                            {members.map((member) => <option key={member.id} value={member.id}>{member.name}{member.id === user?.id ? ' (you)' : ''}</option>)}
                          </select>
                        </div>
                      )}
                      <div className="space-y-2 min-w-0">
                        <Label htmlFor="expense-date">Date &amp; time *</Label>
                        <Input id="expense-date" className="min-w-0" type="datetime-local" required value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={!validDate} />
                        <p className={`text-xs ${validDate ? 'text-slate-500' : 'text-red-700'}`}>{validDate ? 'In your local time zone.' : 'Select a valid date and time.'}</p>
                      </div>
                    </div>
                  </section>
                  <section aria-labelledby="split-heading" className="border-t pt-5 space-y-4">
                    <div>
                      <h2 id="split-heading" className="text-base font-semibold">Split this expense</h2>
                      <p className="text-sm text-slate-500">Choose who shares the cost and how much each person owes.</p>
                    </div>
                    <fieldset className="min-w-0 space-y-2">
                      <legend className="text-sm font-medium">Split among</legend>
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-xs text-slate-500">{selected.length} of {members.length} selected</span>
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" type="button" onClick={() => changeSelection(new Set([...selectedIds, ...members.map((member) => member.id)]))}>Select all</Button>
                          <Button size="sm" variant="ghost" type="button" onClick={() => changeSelection(new Set())}>Clear</Button>
                        </div>
                      </div>
                      <div className="border rounded-lg divide-y overflow-hidden">
                        {members.map((member) => (
                          <label key={member.id} className="flex items-center gap-3 py-3 px-3 text-sm cursor-pointer hover:bg-slate-50 min-h-11">
                            <input type="checkbox" checked={checkedMembers.has(member.id)} onChange={() => toggleMember(member.id)} className="h-4 w-4 shrink-0 rounded" />
                            <span className="flex-1 min-w-0 break-words">{member.name}{member.id === user?.id ? ' (you)' : ''}</span>
                            {payerIds.has(member.id) && <span className="text-xs rounded-full border bg-slate-100 text-slate-700 px-2 py-1 shrink-0">Paid</span>}
                          </label>
                        ))}
                        {members.length === 0 && <p className="p-3 text-sm text-red-700">This group has no members.</p>}
                      </div>
                    </fieldset>
                    <div className="space-y-2">
                      <span id="split-method-label" className="text-sm font-medium">Split method</span>
                      <div role="group" aria-labelledby="split-method-label" className="grid grid-cols-3 gap-1.5 sm:gap-2">
                        {methods.map((method) => (
                          <Button key={method.id} type="button" variant={splitMethod === method.id ? 'default' : 'outline'}
                            aria-pressed={splitMethod === method.id} onClick={() => changeSplitMethod(method.id)} className="whitespace-normal min-w-0 h-auto min-h-10 px-2 py-2">{method.label}</Button>
                        ))}
                      </div>
                      <p className="text-xs leading-relaxed text-slate-500">{methods.find((method) => method.id === splitMethod)?.description}</p>
                    </div>
                    <section aria-label="Split preview" className="border rounded-lg bg-slate-50 p-3 space-y-3">
                      <div className="flex justify-between gap-2 items-center">
                        <h3 className="text-sm font-semibold">Split preview</h3>
                        {selected.length > 0 && splitMethod !== 'equal' && (
                          <Button variant="outline" size="sm" type="button" disabled={splitMethod === 'custom' && !validAmount}
                            onClick={divideEvenly}>Divide evenly</Button>
                        )}
                      </div>
                      {legacyIssue && (
                        <div className="rounded-md border border-amber-300 bg-amber-50 text-amber-900 p-3 space-y-2" role="alert">
                          <p className="text-sm font-semibold">Saved split needs review</p>
                          <p className="text-xs leading-relaxed">{legacyIssue} Review the proposed shares below. The existing expense will not change until you confirm and save it.</p>
                          <Button type="button" size="sm" variant="outline" disabled={!splitComplete} onClick={() => setLegacyIssue('')}>Confirm reviewed split</Button>
                        </div>
                      )}
                      {splitMethod !== 'equal' && selected.length > 0 && (
                        <div className="rounded-md border bg-white p-3 space-y-2">
                          <Label htmlFor="remaining-share-member">Remaining share</Label>
                          <select id="remaining-share-member" className={selectClassName}
                            value={reconciliation.remainingMemberId ?? ''} disabled={selected.length === 1}
                            onChange={(event) => changeRemainingMember(Number(event.target.value))}>
                            {selected.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                          </select>
                          <p id="remaining-share-help" className="text-xs leading-relaxed text-slate-600">This person’s share adjusts automatically so the total equals {splitMethod === 'percentage' ? '100%' : 'the bill'}. Edit the other shares or choose a different person.</p>
                        </div>
                      )}
                      {selected.map((member, i) => (
                        <div key={member.id} className="flex flex-wrap items-center gap-2 text-sm">
                          {splitMethod === 'equal' ? (
                            <span className="flex-1 min-w-[5rem] break-words">{member.name}</span>
                          ) : (
                            <div className="flex-1 min-w-[5rem] break-words">
                              <Label htmlFor={`split-${member.id}`} className="font-normal">{member.name}<span className="sr-only"> {splitMethod === 'percentage' ? 'percentage' : 'amount'}</span></Label>
                              {member.id === reconciliation.remainingMemberId && <p className="text-xs text-slate-600 mt-0.5 font-medium">Auto · remaining share</p>}
                            </div>
                          )}
                          {splitMethod === 'percentage' && (
                            <div className="flex items-center gap-1">
                              <Input id={`split-${member.id}`} type="number" inputMode="decimal" step="0.01" min="0" max="100"
                                placeholder={member.id === reconciliation.remainingMemberId ? '—' : '0.00'}
                                readOnly={member.id === reconciliation.remainingMemberId}
                                aria-describedby={member.id === reconciliation.remainingMemberId ? 'remaining-share-help' : undefined}
                                aria-invalid={reconciliation.invalidMemberIds.includes(member.id)}
                                className={`w-20 h-10 tabular-nums text-right ${member.id === reconciliation.remainingMemberId ? 'bg-slate-100' : ''}`}
                                value={member.id === reconciliation.remainingMemberId
                                  ? (reconciliation.values[i] === null ? '' : (reconciliation.values[i]! / 100).toFixed(2))
                                  : percentSplits[member.id] ?? ''}
                                onChange={(e) => changeManualShare(member.id, e.target.value)} />
                              <span className="text-slate-500">%</span>
                            </div>
                          )}
                          {splitMethod === 'custom' ? (
                            <div className="flex items-center gap-1">
                              <span className="text-slate-500" aria-hidden="true">{getCurrencySymbol(currency)}</span>
                              <Input id={`split-${member.id}`} type="number" inputMode="decimal" step="0.01" min="0" max={MAX_EXPENSE_AMOUNT}
                                placeholder={member.id === reconciliation.remainingMemberId ? '—' : '0.00'}
                                readOnly={member.id === reconciliation.remainingMemberId}
                                aria-describedby={member.id === reconciliation.remainingMemberId ? 'remaining-share-help' : undefined}
                                aria-invalid={reconciliation.invalidMemberIds.includes(member.id)}
                                className={`w-28 h-10 tabular-nums text-right ${member.id === reconciliation.remainingMemberId ? 'bg-slate-100' : ''}`}
                                value={member.id === reconciliation.remainingMemberId
                                  ? (reconciliation.values[i] === null ? '' : (reconciliation.values[i]! / 100).toFixed(2))
                                  : customSplits[member.id] ?? ''}
                                onChange={(e) => changeManualShare(member.id, e.target.value)} />
                            </div>
                          ) : <span className="ml-auto min-w-[4rem] text-right tabular-nums font-medium">{validAmount && (splitMethod === 'equal' || validSplit) ? formatMoney(shares[i]) : '—'}</span>}
                        </div>
                      ))}
                      <div className="border-t pt-3 space-y-2 text-sm" aria-live="polite">
                        {splitMethod === 'percentage' && <p className="flex justify-between gap-2 text-slate-600"><span>Percentage total</span><span className="tabular-nums font-medium">{(reconciliation.total / 100).toFixed(2)}%</span></p>}
                        <p className="flex justify-between gap-2 font-semibold"><span>Allocated</span><span className="tabular-nums">{!validAmount || (splitMethod === 'percentage' && !validSplit) ? '—' : formatMoney(shares.reduce((sum, share) => sum + share, 0))} / {validAmount ? formatMoney(totalCents) : '—'}</span></p>
                        <p className={`flex items-start gap-1.5 text-xs font-medium ${splitComplete ? 'text-emerald-700' : validAmount || selected.length === 0 ? 'text-amber-800' : 'text-slate-500'}`}>
                          {splitComplete ? <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />}{splitMessage}
                        </p>
                      </div>
                    </section>
                  </section>
                  {isEdit ? (
                    <ReceiptAttachments expenseId={expenseId!} disabled={submitting} onBusyChange={setAttachmentBusy} onPendingChange={setAttachmentPending} />
                  ) : (
                    <section aria-label="Receipt attachments" className="border-t pt-5 space-y-2">
                      <ReceiptFilePicker files={stagedReceipts} onChange={setStagedReceipts} disabled={submitting} />
                      <p className="text-xs text-slate-500">Receipts upload after the expense is saved and are shared with group members.</p>
                    </section>
                  )}
                  {attachmentPending && <p className="text-xs text-amber-800">Upload or remove the selected receipts before saving expense changes.</p>}
                  <div className="action-row pt-2">
                    <Button type="submit" disabled={!canSubmit || submitting}>{submitting ? (isEdit ? 'Saving…' : 'Adding…') : (isEdit ? 'Save Changes' : 'Add Expense')}</Button>
                    <Button type="button" variant="outline" disabled={attachmentBusy} onClick={() => navigate(groupUrl)}>Cancel</Button>
                  </div>
                </fieldset>
              </form>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
