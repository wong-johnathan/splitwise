import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
import { useAuth } from '@/hooks/use-auth';
import { useGroupRealtime } from '@/hooks/use-realtime';
import GroupPresence from '@/components/GroupPresence';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { cn, formatDateTime, toLocalDatetimeString, toUtcIsoString } from '@/lib/utils';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import {
  basePaymentAmount, formatPaymentAmount, MAX_PAYMENT_AMOUNT, parsePaymentAmount, rateToBase,
  roundPaymentAmount, validPaymentDate,
} from '@/lib/settlement';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, CheckCircle2, ChevronRight, Pencil, Trash2 } from 'lucide-react';

interface Debt {
  fromUser: number;
  fromUserName: string;
  toUser: number;
  toUserName: string;
  amount: number;
}

interface Payment {
  id: number;
  revision: number;
  from_user: number;
  from_name: string;
  to_user: number;
  to_name: string;
  amount: number;
  currency?: string;
  note: string | null;
  date: string;
  created_at: string;
}

interface SettlementData {
  groupName: string;
  baseCurrency: string;
  multiCurrency: boolean;
  debts: Debt[];
  payments: Payment[];
}

function sameDebt(a: Debt | null, b: Debt) {
  return a?.fromUser === b.fromUser && a?.toUser === b.toUser;
}

function hasPaymentRevision(payment: Payment) {
  return Number.isInteger(payment.revision) && payment.revision > 0;
}

export default function SettleUp() {
  const { id } = useParams<{ id: string }>();
  const groupId = Number(id);
  const { user } = useAuth();
  const userId = user?.id;

  const [data, setData] = useState<SettlementData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const loadedGroup = useRef<number | null>(null);
  const balanceEpoch = useRef(0);
  const [selectedDebt, setSelectedDebt] = useState<Debt | null>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(toLocalDatetimeString(new Date()));
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState('');
  const [deleteCandidate, setDeleteCandidate] = useState<Payment | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteConflicted, setDeleteConflicted] = useState(false);
  const deletingId = deleteCandidate?.id ?? null;
  const [deleteError, setDeleteError] = useState('');

  const baseCurrency = data?.baseCurrency || 'SGD';
  const [settleCurrency, setSettleCurrency] = useState(baseCurrency);
  const [rate, setRate] = useState<number | null>(null);
  const [rateLoading, setRateLoading] = useState(false);
  const [rateError, setRateError] = useState('');
  const [rateRetry, setRateRetry] = useState(0);
  const [targetAmount, setTargetAmount] = useState(0);
  const formHeadingRef = useRef<HTMLHeadingElement>(null);
  const selectedDebtButton = useRef<HTMLButtonElement | null>(null);

  const requestRefresh = () => {
    balanceEpoch.current += 1;
    if (loadedGroup.current === groupId) setRefreshing(true);
    setRefresh(count => count + 1);
  };

  const { connectionStatus, onlineMembers } = useGroupRealtime(
    Number.isInteger(groupId) && groupId > 0 ? groupId : undefined,
    localStorage.getItem('token') || undefined,
    () => requestRefresh(),
    deleteCandidate
      ? { kind: 'deleting_payment', transactionId: deleteCandidate.id }
      : selectedDebt ? { kind: 'recording_payment' } : { kind: 'viewing' },
  );

  // Live refresh never unmounts or resets an active payment draft. Only an
  // explicit choice to select/review/cancel can change its saved snapshot.
  useEffect(() => {
    let active = true;
    const initial = loadedGroup.current !== groupId;
    if (initial) {
      setLoading(true);
      setData(null);
      setLoadError('');
      setRefreshError('');
      setSelectedDebt(null);
      setDeleteCandidate(null);
      setSuccess('');
    } else {
      setRefreshing(true);
      setRefreshError('');
    }
    if (!Number.isInteger(groupId) || groupId <= 0) {
      setLoadError('Invalid group ID.');
      setLoading(false);
      return;
    }

    Promise.all([api.getGroup(groupId), api.getPayments(groupId)])
      .then(([groupData, paymentData]) => {
        if (!active) return;
        const currency = groupData.group.base_currency || 'SGD';
        setData({
          groupName: groupData.group.name,
          baseCurrency: currency,
          multiCurrency: Boolean(groupData.group.multi_currency),
          debts: groupData.debts,
          payments: paymentData.payments,
        });
        loadedGroup.current = groupId;
        if (initial) {
          setSettleCurrency(currency);
          setRate(1);
        }
      })
      .catch((err) => {
        if (!active) return;
        const message = err instanceof ApiError ? err.message : 'Check your connection and try again.';
        if (initial) {
          setData(null);
          setLoadError(message);
        } else {
          setRefreshError(message);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      });

    return () => { active = false; };
  }, [groupId, refresh]);

  const hasSelectedDebt = selectedDebt !== null;
  useEffect(() => {
    if (!hasSelectedDebt || settleCurrency === baseCurrency) return;
    let active = true;
    setRateLoading(true);
    setRateError('');
    setRate(null);
    api.getCurrencies(baseCurrency)
      .then(({ currencies }) => {
        if (!active) return;
        const found = currencies.find((currency) => currency.code === settleCurrency);
        const nextRate = rateToBase(Number(found?.rate));
        if (nextRate === null) {
          setRateError('Exchange rate unavailable for this currency. Choose another currency or retry.');
          return;
        }
        const converted = roundPaymentAmount(targetAmount / nextRate);
        setRate(nextRate);
        setAmount(converted.toFixed(2));
      })
      .catch(() => {
        if (active) setRateError('Exchange rate unavailable. Choose another currency or retry.');
      })
      .finally(() => { if (active) setRateLoading(false); });
    return () => { active = false; };
  }, [hasSelectedDebt, settleCurrency, baseCurrency, targetAmount, rateRetry]);

  useEffect(() => {
    if (selectedDebt) formHeadingRef.current?.focus();
  }, [selectedDebt]);

  const debtsOwedToMe = (data?.debts || []).filter((d) => d.toUser === userId);
  const debtsIOwe = (data?.debts || []).filter((d) => d.fromUser === userId);
  const total = (debts: Debt[]) => debts.reduce((sum, d) => sum + d.amount, 0);

  const paying = selectedDebt?.fromUser === userId;
  const fxRate = settleCurrency === baseCurrency ? 1 : rate;
  const numAmount = parsePaymentAmount(amount);
  const baseEquivalent = fxRate !== null && numAmount !== null
    ? basePaymentAmount(numAmount, fxRate)
    : null;
  const remainder = baseEquivalent !== null && selectedDebt
    ? roundPaymentAmount(selectedDebt.amount - baseEquivalent)
    : null;
  const validConvertedAmount = baseEquivalent !== null && baseEquivalent > 0 && baseEquivalent <= MAX_PAYMENT_AMOUNT;
  const currentDebt = data?.debts.find(debt => sameDebt(selectedDebt, debt));
  const draftStale = selectedDebt !== null && (!currentDebt || Math.round(currentDebt.amount * 100) !== Math.round(selectedDebt.amount * 100));
  const canSubmit = !!selectedDebt && !draftStale && !refreshing && !refreshError && validConvertedAmount && !rateLoading && validPaymentDate(date);
  const latestDelete = data?.payments.find(payment => payment.id === deleteCandidate?.id);
  const deleteStale = deleteCandidate !== null && (deleteConflicted || !hasPaymentRevision(deleteCandidate) || !latestDelete || latestDelete.revision !== deleteCandidate.revision);
  const memberWorkingOnPayment = (paymentId: number) => onlineMembers
    .filter(member => member.userId !== userId && member.activities.some(activity =>
      (activity.kind === 'editing_payment' || activity.kind === 'deleting_payment') && activity.transactionId === paymentId))
    .map(member => member.name)
    .join(', ');

  const reviewLatestDebt = () => {
    if (currentDebt && !refreshing && !refreshError) {
      setSelectedDebt(currentDebt);
      // Keep the entered amount, currency, exchange rate, note and date.
      setError('');
    }
  };

  const selectDebt = (debt: Debt, button: HTMLButtonElement) => {
    if (submitting || deletingId !== null || refreshing || refreshError || selectedDebt) return;
    selectedDebtButton.current = button;
    setSelectedDebt(debt);
    setSettleCurrency(baseCurrency);
    setRate(1);
    setRateError('');
    setRateLoading(false);
    setAmount(debt.amount.toFixed(2));
    setTargetAmount(debt.amount);
    setNote('');
    setDate(toLocalDatetimeString(new Date()));
    setError('');
    setSuccess('');
  };

  const changeCurrency = (nextCurrency: string) => {
    // Keep the current base-equivalent amount if a user switches currencies mid-entry.
    const target = baseEquivalent ?? targetAmount;
    setTargetAmount(target);
    setSettleCurrency(nextCurrency);
    setRateError('');
    setError('');
    if (nextCurrency === baseCurrency) {
      setRate(1);
      setRateLoading(false);
      setAmount(target.toFixed(2));
    } else {
      setRate(null);
      setRateLoading(true);
      setAmount('');
    }
  };

  const cancel = () => {
    setSelectedDebt(null);
    setError('');
    selectedDebtButton.current?.focus();
  };

  const handleSettle = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedDebt || !canSubmit || numAmount === null || fxRate === null || !userId || submitting) return;
    setError('');
    setSubmitting(true);
    try {
      // A socket may have disconnected (or a save may have just happened).
      // Recheck the selected debt against the authoritative ledger before
      // submitting a new settlement; keep the draft when the balance changed.
      const epoch = balanceEpoch.current;
      const newest = await api.getGroup(groupId);
      if (balanceEpoch.current !== epoch) {
        setError('A group update arrived while checking balances. Review the latest balance before recording.');
        requestRefresh();
        return;
      }
      const latest = newest.debts.find((debt: Debt) => sameDebt(selectedDebt, debt));
      setData(current => current ? {
        ...current,
        groupName: newest.group.name,
        baseCurrency: newest.group.base_currency || 'SGD',
        multiCurrency: Boolean(newest.group.multi_currency),
        debts: newest.debts,
      } : current);
      if (!latest || Math.round(latest.amount * 100) !== Math.round(selectedDebt.amount * 100)) {
        requestRefresh();
        return;
      }
      await api.createPayment({
        groupId,
        fromUser: selectedDebt.fromUser,
        toUser: selectedDebt.toUser,
        amount: numAmount,
        note: note.trim() || undefined,
        date: toUtcIsoString(date),
        currency: settleCurrency,
        fxRate,
      });
      setSuccess('Payment recorded. Your balances have been updated.');
      setSelectedDebt(null);
      setAmount('');
      setNote('');
      requestRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to record payment. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const openDelete = (payment: Payment) => {
    if (deleting || submitting || refreshing || refreshError || !hasPaymentRevision(payment)) return;
    setDeleteError('');
    setDeleteConflicted(false);
    setSuccess('');
    setDeleteCandidate(payment);
  };

  const closeDelete = () => {
    if (!deleting) {
      setDeleteCandidate(null);
      setDeleteError('');
      setDeleteConflicted(false);
    }
  };

  const handleDeletePayment = async () => {
    if (!deleteCandidate || deleting || submitting || deleteStale || refreshing || refreshError) return;
    setDeleteError('');
    setDeleting(true);
    try {
      await api.deletePayment(deleteCandidate.id, deleteCandidate.revision);
      setDeleteCandidate(null);
      setSuccess('Payment deleted. Your balances have been updated.');
      requestRefresh();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setDeleteConflicted(true);
        requestRefresh();
      } else {
        setDeleteError(err instanceof ApiError ? err.message : 'Failed to delete settlement. Please try again.');
      }
    } finally {
      setDeleting(false);
    }
  };

  const renderDebt = (debt: Debt) => {
    const isReceiving = debt.toUser === userId;
    const selected = sameDebt(selectedDebt, debt);
    const description = isReceiving ? `${debt.fromUserName} owes you` : `You owe ${debt.toUserName}`;
    return (
      <button
        key={`${debt.fromUser}-${debt.toUser}`}
        type="button"
        aria-pressed={selected}
        onClick={(e) => selectDebt(debt, e.currentTarget)}
        disabled={submitting || deletingId !== null || refreshing || !!refreshError || (!!selectedDebt && !selected)}
        className={cn(
          'flex w-full items-center gap-3 rounded-lg border p-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-50',
          selected ? 'border-primary bg-primary/5' : 'border-gray-200 bg-white hover:bg-gray-50',
        )}
      >
        <span className={cn('shrink-0 rounded-full p-2', isReceiving ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700')}>
          {isReceiving ? <ArrowDownLeft aria-hidden="true" size={18} /> : <ArrowUpRight aria-hidden="true" size={18} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words font-medium text-gray-900">{description}</span>
          <span className={cn('block font-semibold tabular-nums', isReceiving ? 'text-green-700' : 'text-red-700')}>
            {formatPaymentAmount(debt.amount, baseCurrency)}
          </span>
        </span>
        <ChevronRight aria-hidden="true" size={18} className="shrink-0 text-gray-400" />
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="mx-auto max-w-2xl px-4 py-5 sm:py-8">
        <Link to={`/groups/${groupId}`} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'mb-3 -ml-2 gap-1.5 text-gray-600')}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to group
        </Link>
        <header className="mb-6">
          <p className="mb-1 text-sm font-medium text-gray-500">{data?.groupName}</p>
          <h1 className="text-2xl font-bold text-gray-900 sm:text-3xl">Settle up</h1>
          <p className="mt-1.5 text-sm text-gray-600">Record payments made outside SplitEasy. No money is transferred by this app.</p>
          <div className="mt-3"><GroupPresence connectionStatus={connectionStatus} onlineMembers={onlineMembers} currentUserId={userId} /></div>
        </header>

        {success && (
          <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
            <CheckCircle2 size={18} className="shrink-0" aria-hidden="true" /> {success}
          </div>
        )}
        {loading ? <LoadingSpinner className="min-h-[45vh]" /> : loadError ? (
          <Card>
            <CardContent className="space-y-4 py-6" role="alert">
              <h2 className="font-semibold text-gray-900">Could not load settlements</h2>
              <p className="text-sm text-gray-600">{loadError}</p>
              <Button type="button" onClick={() => setRefresh((count) => count + 1)}>Try again</Button>
            </CardContent>
          </Card>
        ) : data && (
          <>
            {refreshing && <p aria-live="polite" className="mb-3 text-sm text-gray-600">Checking latest balances…</p>}
            {refreshError && (
              <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
                <p>Could not refresh the latest balances. Your draft is kept; retry before recording or deleting a payment.</p>
                <Button type="button" variant="outline" size="sm" className="mt-2" onClick={requestRefresh}>Retry refresh</Button>
              </div>
            )}

            <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Card className="border-red-100">
                <CardContent className="p-4">
                  <p className="text-sm font-medium text-gray-600">You owe</p>
                  <p className="mt-1 break-words text-xl font-bold tabular-nums text-red-700">{formatPaymentAmount(total(debtsIOwe), baseCurrency)}</p>
                </CardContent>
              </Card>
              <Card className="border-green-100">
                <CardContent className="p-4">
                  <p className="text-sm font-medium text-gray-600">You are owed</p>
                  <p className="mt-1 break-words text-xl font-bold tabular-nums text-green-700">{formatPaymentAmount(total(debtsOwedToMe), baseCurrency)}</p>
                </CardContent>
              </Card>
            </div>

            <Card className="mb-5">
              <CardHeader>
                <CardTitle className="text-lg">Suggested payments</CardTitle>
                <CardDescription>Choose a balance to record a full or partial payment. All balances are shown in {baseCurrency}.{selectedDebt ? ' Cancel the current draft to choose another payment.' : ''}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-0">
                {debtsIOwe.length > 0 && (
                  <section className="space-y-2" aria-label="Outgoing payments">
                    <h2 className="text-sm font-semibold text-gray-700">Payments to make</h2>
                    {debtsIOwe.map(renderDebt)}
                  </section>
                )}
                {debtsOwedToMe.length > 0 && (
                  <section className="space-y-2" aria-label="Incoming payments">
                    <h2 className="text-sm font-semibold text-gray-700">Payments to receive</h2>
                    {debtsOwedToMe.map(renderDebt)}
                  </section>
                )}
                {debtsIOwe.length === 0 && debtsOwedToMe.length === 0 && (
                  <EmptyState title="All settled up!" description="You don't owe anyone and no one owes you in this group." />
                )}
              </CardContent>
            </Card>

            {selectedDebt && (
              <Card className="mb-5 border-primary/30">
                <CardHeader>
                  <h2 ref={formHeadingRef} tabIndex={-1} className="text-lg font-semibold text-gray-900 focus-visible:outline-primary">
                    {paying ? `Record payment to ${selectedDebt.toUserName}` : `Record payment from ${selectedDebt.fromUserName}`}
                  </h2>
                  <CardDescription>
                    {paying ? `You pay ${selectedDebt.toUserName}` : `${selectedDebt.fromUserName} pays you`}
                    {' · '}Outstanding balance: {formatPaymentAmount(selectedDebt.amount, baseCurrency)}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form onSubmit={handleSettle} className="space-y-4">
                    {error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
                    {draftStale && (
                      <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                        {currentDebt ? (
                          <>
                            <p>This suggested payment has changed. The current balance is <strong>{formatPaymentAmount(currentDebt.amount, baseCurrency)}</strong>. Review it before recording; your entered details are kept.</p>
                            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={reviewLatestDebt} disabled={refreshing || !!refreshError}>Review updated balance</Button>
                          </>
                        ) : (
                          <p>This suggested payment is no longer outstanding. Your draft is kept for reference; cancel it before choosing another payment.</p>
                        )}
                      </div>
                    )}
                    {data.multiCurrency && (
                      <div className="space-y-2">
                        <Label htmlFor="payment-currency">Payment currency</Label>
                        <select id="payment-currency" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={settleCurrency} disabled={submitting} onChange={(e) => changeCurrency(e.target.value)}>
                          {!SUPPORTED_CURRENCIES.some((c) => c.code === baseCurrency) && <option value={baseCurrency}>{baseCurrency}</option>}
                          {SUPPORTED_CURRENCIES.map((currency) => (
                            <option key={currency.code} value={currency.code}>{currency.code} — {currency.name}</option>
                          ))}
                        </select>
                        {rateLoading && <p className="text-xs text-gray-600" role="status">Loading exchange rate…</p>}
                        {rateError && (
                          <div className="space-y-2">
                            <p role="alert" className="text-sm text-red-700">{rateError}</p>
                            <Button type="button" size="sm" variant="outline" onClick={() => { setRateLoading(true); setRateRetry((count) => count + 1); }}>Retry rate</Button>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="space-y-2">
                      <Label htmlFor="payment-amount">Amount ({settleCurrency})</Label>
                      <Input id="payment-amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={MAX_PAYMENT_AMOUNT} required value={amount} onChange={(e) => setAmount(e.target.value)} disabled={submitting || rateLoading || fxRate === null} />
                      {amount !== '' && numAmount === null && <p className="text-sm text-red-700">Enter a positive amount with at most two decimal places.</p>}
                      {numAmount !== null && baseEquivalent !== null && !validConvertedAmount && <p className="text-sm text-red-700">The converted amount is outside the allowed payment range.</p>}
                      {!draftStale && validConvertedAmount && remainder !== null && baseEquivalent !== null && (
                        <div aria-live="polite" className={cn('rounded-md border p-3 text-sm', remainder < 0 ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-gray-200 bg-gray-50 text-gray-700')}>
                          {settleCurrency !== baseCurrency && (
                            <p className="mb-1">Equivalent in {baseCurrency}: <strong>{formatPaymentAmount(baseEquivalent, baseCurrency)}</strong></p>
                          )}
                          {remainder > 0
                            ? <p>Remaining debt: <strong>{formatPaymentAmount(remainder, baseCurrency)}</strong></p>
                            : remainder < 0
                              ? <p>This exceeds the outstanding balance by <strong>{formatPaymentAmount(-remainder, baseCurrency)}</strong> and may create a new balance in the opposite direction.</p>
                              : <p>This payment clears the outstanding balance.</p>}
                        </div>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payment-note">Note (optional)</Label>
                      <Input id="payment-note" placeholder="e.g. Paid via bank transfer" value={note} onChange={(e) => setNote(e.target.value)} disabled={submitting} />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payment-date">Settlement date &amp; time</Label>
                      <Input id="payment-date" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} required disabled={submitting} />
                      <p className="text-xs text-gray-600">When the payment was actually made, in your local time.</p>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button type="submit" disabled={submitting || !canSubmit} className="flex-1">{submitting ? 'Recording…' : 'Record payment'}</Button>
                      <Button type="button" variant="outline" onClick={cancel} disabled={submitting}>Cancel</Button>
                    </div>
                  </form>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Payment history <span className="text-sm font-normal text-gray-500">({data.payments.length})</span></CardTitle>
                <CardDescription>Recorded settlements for this group, most recent first.</CardDescription>
              </CardHeader>
              <CardContent className="pt-0">
                {data.payments.length === 0 ? (
                  <p className="py-4 text-center text-sm text-gray-600">No payments recorded yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {data.payments.map((payment) => {
                      const incoming = payment.to_user === userId;
                      const outgoing = payment.from_user === userId;
                      const from = outgoing ? 'You' : payment.from_name;
                      const to = incoming ? 'you' : payment.to_name;
                      const working = memberWorkingOnPayment(payment.id);
                      const revisionReady = hasPaymentRevision(payment);
                      return (
                        <li key={payment.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm text-gray-900"><strong>{from}</strong> paid <strong>{to}</strong></p>
                            {payment.note && <p className="mt-0.5 break-words text-xs text-gray-600">{payment.note}</p>}
                            <p className="mt-0.5 text-xs text-gray-500">{formatDateTime(payment.date || payment.created_at)}</p>
                            {working && <p className="mt-1 text-xs text-amber-800 break-words">{working} — editing or removing this payment</p>}
                            {!revisionReady && <div className="mt-1 text-xs text-amber-800">Payment version unavailable. <button type="button" className="underline" onClick={requestRefresh} disabled={refreshing}>Refresh payment history</button></div>}
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <span className="font-semibold tabular-nums">{formatPaymentAmount(payment.amount, payment.currency || baseCurrency)}</span>
                            <Link to={`/groups/${groupId}/payments/${payment.id}/edit`} title="Edit payment" aria-label={`Edit payment from ${payment.from_name} to ${payment.to_name}`} className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'text-gray-500')}>
                              <Pencil size={16} aria-hidden="true" />
                            </Link>
                            <Button type="button" variant="ghost" size="icon" title="Delete payment" aria-label={`Delete payment from ${payment.from_name} to ${payment.to_name}`} onClick={() => openDelete(payment)} disabled={deletingId !== null || submitting || refreshing || !!refreshError || !revisionReady} className="text-gray-500 hover:text-red-700">
                              {deletingId === payment.id && deleting ? '…' : <Trash2 size={16} aria-hidden="true" />}
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Dialog open={deleteCandidate !== null} onClose={closeDelete}>
              <DialogContent>
                <DialogHeader><DialogTitle>Delete payment?</DialogTitle></DialogHeader>
                {deleteCandidate && (
                  <>
                    <p className="text-sm text-slate-600 break-words">Delete the {formatPaymentAmount(deleteCandidate.amount, deleteCandidate.currency || baseCurrency)} payment from {deleteCandidate.from_name} to {deleteCandidate.to_name}? This changes the group's balances.</p>
                    {memberWorkingOnPayment(deleteCandidate.id) && <p className="mt-3 text-sm text-amber-800">{memberWorkingOnPayment(deleteCandidate.id)} — editing or removing this payment.</p>}
                  </>
                )}
                {deleteStale && <p role="alert" className="mt-3 rounded-md bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">This payment has changed or been removed. Close this confirmation and review the latest payment history before deleting.</p>}
                {deleteError && <p role="alert" className="mt-3 rounded-md bg-red-50 border border-red-200 p-3 text-sm text-red-800">{deleteError}</p>}
                {(refreshing || refreshError) && <p className="mt-3 text-sm text-gray-600">{refreshing ? 'Checking the latest payment…' : 'Refresh the group before deleting this payment.'}</p>}
                <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button type="button" variant="outline" onClick={closeDelete} disabled={deleting}>Cancel</Button>
                  <Button type="button" variant="destructive" onClick={handleDeletePayment} disabled={deleting || deleteStale || refreshing || !!refreshError}>{deleting ? 'Deleting…' : 'Delete payment'}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </>
        )}
      </main>
    </div>
  );
}
