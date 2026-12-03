import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
import { useAuth } from '@/hooks/use-auth';
import { useGroupRealtime } from '@/hooks/use-realtime';
import GroupPresence from '@/components/GroupPresence';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { cn, toLocalDatetimeString, toUtcIsoString } from '@/lib/utils';
import { basePaymentAmount, formatPaymentAmount, MAX_PAYMENT_AMOUNT, parsePaymentAmount, validPaymentDate } from '@/lib/settlement';
import { ArrowLeft } from 'lucide-react';

interface Settlement {
  groupName: string;
  fromName: string;
  toName: string;
  currency: string;
  baseCurrency: string;
  fxRate: number | null;
  originalDate: string;
  revision: number;
}

export default function EditSettlement() {
  const { groupId: groupIdParam, paymentId: paymentIdParam } = useParams<{
    groupId: string;
    paymentId: string;
  }>();
  const navigate = useNavigate();
  const groupId = Number(groupIdParam);
  const paymentId = Number(paymentIdParam);
  const { user } = useAuth();
  const recordKey = `${groupId}/${paymentId}`;

  const [settlement, setSettlement] = useState<Settlement | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [reloading, setReloading] = useState(false);
  const [checkingRevision, setCheckingRevision] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [stale, setStale] = useState<'updated' | 'deleted' | null>(null);
  const loadedRecord = useRef<string | null>(null);
  const changeEpoch = useRef(0);
  const checkGeneration = useRef(0);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const { connectionStatus, onlineMembers } = useGroupRealtime(
    Number.isInteger(groupId) && groupId > 0 ? groupId : undefined,
    localStorage.getItem('token') || undefined,
    event => {
      if (event.type === 'payment_updated' && event.data.paymentId === paymentId) {
        changeEpoch.current += 1;
        checkGeneration.current += 1;
        setCheckingRevision(false);
        setStale(current => current === 'deleted' ? current : 'updated');
      } else if (event.type === 'payment_deleted' && event.data.paymentId === paymentId) {
        changeEpoch.current += 1;
        checkGeneration.current += 1;
        setCheckingRevision(false);
        setStale('deleted');
      } else if (event.type === 'reconnected' && settlement && loadedRecord.current === recordKey) {
        // A transaction might have changed while the socket was disconnected.
        // Compare the revision without replacing any of the user's draft fields.
        const check = ++checkGeneration.current;
        setCheckingRevision(true);
        setSyncError('');
        api.getPayments(groupId)
          .then(data => {
            if (check !== checkGeneration.current) return;
            const payment = data.payments.find(p => p.id === paymentId);
            if (!payment) {
              changeEpoch.current += 1;
              setStale('deleted');
            } else if (payment.revision !== settlement.revision) {
              changeEpoch.current += 1;
              setStale(current => current === 'deleted' ? current : 'updated');
            }
          })
          .catch(() => {
            if (check === checkGeneration.current) setSyncError('Could not check the latest payment after reconnecting. Reload the latest payment before saving.');
          })
          .finally(() => {
            if (check === checkGeneration.current) setCheckingRevision(false);
          });
      }
    },
    settlement && loadedRecord.current === recordKey && stale !== 'deleted'
      ? { kind: 'editing_payment', transactionId: paymentId }
      : { kind: 'viewing' },
  );

  useEffect(() => {
    let active = true;
    const initial = loadedRecord.current !== recordKey;
    const epoch = changeEpoch.current;
    checkGeneration.current += 1;
    setCheckingRevision(false);
    if (initial) {
      setLoading(true);
      setLoadError('');
      setError('');
      setSettlement(null);
      setStale(null);
      setSyncError('');
    } else {
      setReloading(true);
      setError('');
    }

    if (!Number.isInteger(groupId) || !Number.isInteger(paymentId) || groupId <= 0 || paymentId <= 0) {
      setLoadError('Invalid settlement ID.');
      setLoading(false);
      setReloading(false);
      return;
    }
    Promise.all([api.getGroup(groupId), api.getPayments(groupId)])
      .then(([groupData, paymentData]) => {
        if (!active) return;
        const payment = paymentData.payments.find(p => p.id === paymentId);
        if (!payment) {
          if (initial) setLoadError('Payment not found.');
          else setStale('deleted');
          return;
        }
        const baseCurrency = groupData.group.base_currency || 'SGD';
        const currency = payment.currency || baseCurrency;
        const historicalRate = Number(payment.fx_rate);
        const fxRate = currency === baseCurrency ? 1
          : Number.isFinite(historicalRate) && historicalRate > 0 && historicalRate < 1_000_000 ? historicalRate : null;
        const originalDate = payment.date || payment.created_at;
        setSettlement({
          groupName: groupData.group.name,
          fromName: payment.from_name,
          toName: payment.to_name,
          baseCurrency,
          currency,
          fxRate,
          originalDate,
          revision: payment.revision,
        });
        loadedRecord.current = recordKey;
        setAmount(Number(payment.amount).toFixed(2));
        setNote(payment.note || '');
        setDate(validPaymentDate(originalDate) ? toLocalDatetimeString(new Date(originalDate)) : '');
        if (changeEpoch.current === epoch) setStale(null);
        setSyncError('');
      })
      .catch((err) => {
        if (!active) return;
        const message = err instanceof ApiError ? err.message : 'Failed to load payment. Check your connection and try again.';
        if (initial) setLoadError(message);
        else setError(message);
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setReloading(false);
        }
      });
    return () => {
      active = false;
      checkGeneration.current += 1;
    };
  }, [groupId, paymentId, retry]);

  const otherMembers = onlineMembers
    .filter(member => member.userId !== user?.id && member.activities.some(activity =>
      (activity.kind === 'editing_payment' || activity.kind === 'deleting_payment') && activity.transactionId === paymentId))
    .map(member => member.name)
    .join(', ');

  const numAmount = parsePaymentAmount(amount);
  const baseEquivalent = settlement?.fxRate != null && numAmount !== null
    ? basePaymentAmount(numAmount, settlement.fxRate)
    : null;
  const validConvertedAmount = baseEquivalent !== null && baseEquivalent > 0 && baseEquivalent <= MAX_PAYMENT_AMOUNT;
  const canSubmit = !!settlement && loadedRecord.current === recordKey && Number.isInteger(settlement.revision) && settlement.revision > 0 && !stale && !syncError && !checkingRevision && !reloading && validConvertedAmount && validPaymentDate(date);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!settlement || !canSubmit || settlement.fxRate === null || numAmount === null || submitting) return;
    setError('');
    setSubmitting(true);
    try {
      // Keep the original timestamp (including seconds) if its displayed value wasn't changed.
      const paymentDate = validPaymentDate(settlement.originalDate) && date === toLocalDatetimeString(new Date(settlement.originalDate))
        ? new Date(settlement.originalDate).toISOString() : toUtcIsoString(date);
      await api.updatePayment(paymentId, {
        amount: numAmount,
        note: note.trim(),
        date: paymentDate,
        currency: settlement.currency,
        fxRate: settlement.fxRate,
        expectedRevision: settlement.revision,
      });
      navigate(`/groups/${groupId}`);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setStale(current => (err.status === 404 || current === 'deleted') ? 'deleted' : 'updated');
      } else {
        setError(err instanceof ApiError ? err.message : 'Failed to update settlement. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="mx-auto max-w-2xl px-4 py-5 sm:py-8">
        <Link to={`/groups/${groupId}`} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'mb-3 -ml-2 gap-1.5 text-gray-600')}>
          <ArrowLeft size={16} aria-hidden="true" /> Back to group
        </Link>
        <div className="mb-4"><GroupPresence connectionStatus={connectionStatus} onlineMembers={onlineMembers} currentUserId={user?.id} /></div>
        {loading ? <LoadingSpinner className="min-h-[45vh]" /> : loadError ? (
          <Card>
            <CardContent className="space-y-4 py-6" role="alert">
              <h1 className="text-lg font-semibold">Could not load settlement</h1>
              <p className="text-sm text-gray-600">{loadError}</p>
              <Button type="button" onClick={() => setRetry((count) => count + 1)}>Try again</Button>
            </CardContent>
          </Card>
        ) : settlement && (
          <Card>
            <CardHeader>
              <CardTitle className="text-xl">Edit settlement</CardTitle>
              <CardDescription>{settlement.groupName} · {settlement.fromName} paid {settlement.toName}</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
                {otherMembers && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{otherMembers} — also editing or removing this payment. Changes will be checked before you save.</p>}
                {checkingRevision && <p aria-live="polite" className="text-sm text-gray-600">Checking the latest payment after reconnecting…</p>}
                {(stale || syncError) && (
                  <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    {stale === 'deleted' ? (
                      <p>This payment was deleted by another group member. Your draft is kept for reference, but the deleted payment cannot be saved.</p>
                    ) : stale === 'updated' ? (
                      <p>This payment has changed since you opened it. Your draft is kept. Reload the latest payment to review the saved version before editing again; reloading replaces your unsaved fields.</p>
                    ) : (
                      <p>{syncError} Reloading replaces your unsaved fields.</p>
                    )}
                    {stale !== 'deleted' && <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setRetry(value => value + 1)} disabled={submitting || reloading}>{reloading ? 'Reloading…' : 'Reload latest payment'}</Button>}
                  </div>
                )}
                {(!Number.isInteger(settlement.revision) || settlement.revision <= 0) && (
                  <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <p>Could not verify the payment version. Reload its latest version before saving.</p>
                    <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setRetry(value => value + 1)} disabled={submitting || reloading}>{reloading ? 'Reloading…' : 'Reload latest payment'}</Button>
                  </div>
                )}
                {settlement.fxRate === null && (
                  <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    The original exchange rate is missing. This payment cannot be edited safely because its converted value is unknown.
                  </p>
                )}

                <div className="space-y-2">
                  <Label htmlFor="edit-payment-amount">Amount ({settlement.currency})</Label>
                  <Input id="edit-payment-amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={MAX_PAYMENT_AMOUNT} placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required disabled={submitting || reloading} />
                  {amount !== '' && numAmount === null && <p className="text-sm text-red-700">Enter a positive amount with at most two decimal places.</p>}
                  {numAmount !== null && baseEquivalent !== null && !validConvertedAmount && <p className="text-sm text-red-700">The converted amount is outside the allowed payment range.</p>}
                  {settlement.currency !== settlement.baseCurrency && validConvertedAmount && baseEquivalent !== null && (
                    <p aria-live="polite" className="rounded-md border bg-gray-50 p-3 text-sm text-gray-700">
                      Equivalent: <strong>{formatPaymentAmount(baseEquivalent, settlement.baseCurrency)}</strong> using the original exchange rate.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="edit-payment-note">Note (optional)</Label>
                  <Input id="edit-payment-note" placeholder="e.g. Paid via bank transfer" value={note} onChange={(e) => setNote(e.target.value)} disabled={submitting || reloading} />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="edit-payment-date">Settlement date &amp; time</Label>
                  <Input id="edit-payment-date" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} required disabled={submitting || reloading} />
                  <p className="text-xs text-gray-600">When the payment was actually made, in your local time.</p>
                </div>

                <div className="flex flex-col gap-2 pt-2 sm:flex-row">
                  <Button type="submit" disabled={submitting || !canSubmit} className="flex-1">{submitting ? 'Saving…' : 'Save changes'}</Button>
                  <Button type="button" variant="outline" disabled={submitting || reloading} onClick={() => navigate(`/groups/${groupId}`)}>Cancel</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
