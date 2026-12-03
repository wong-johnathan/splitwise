import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '@/api/client';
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
}

export default function EditSettlement() {
  const { groupId: groupIdParam, paymentId: paymentIdParam } = useParams<{
    groupId: string;
    paymentId: string;
  }>();
  const navigate = useNavigate();
  const groupId = Number(groupIdParam);
  const paymentId = Number(paymentIdParam);

  const [settlement, setSettlement] = useState<Settlement | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    setSettlement(null);
    if (!Number.isInteger(groupId) || !Number.isInteger(paymentId) || groupId <= 0 || paymentId <= 0) {
      setLoadError('Invalid settlement ID.');
      setLoading(false);
      return;
    }
    Promise.all([api.getGroup(groupId), api.getPayments(groupId)])
      .then(([groupData, paymentData]) => {
        if (!active) return;
        const payment = paymentData.payments.find((p) => p.id === paymentId);
        if (!payment) {
          setLoadError('Payment not found.');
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
        });
        setAmount(Number(payment.amount).toFixed(2));
        setNote(payment.note || '');
        setDate(validPaymentDate(originalDate) ? toLocalDatetimeString(new Date(originalDate)) : '');
      })
      .catch((err) => {
        if (active) setLoadError(err instanceof ApiError ? err.message : 'Failed to load payment. Check your connection and try again.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [groupId, paymentId, retry]);

  const numAmount = parsePaymentAmount(amount);
  const baseEquivalent = settlement?.fxRate != null && numAmount !== null
    ? basePaymentAmount(numAmount, settlement.fxRate)
    : null;
  const validConvertedAmount = baseEquivalent !== null && baseEquivalent > 0 && baseEquivalent <= MAX_PAYMENT_AMOUNT;
  const canSubmit = !!settlement && validConvertedAmount && validPaymentDate(date);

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
      });
      navigate(`/groups/${groupId}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update settlement. Please try again.');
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
                {settlement.fxRate === null && (
                  <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    The original exchange rate is missing. This payment cannot be edited safely because its converted value is unknown.
                  </p>
                )}

                <div className="space-y-2">
                  <Label htmlFor="edit-payment-amount">Amount ({settlement.currency})</Label>
                  <Input id="edit-payment-amount" type="number" inputMode="decimal" step="0.01" min="0.01" max={MAX_PAYMENT_AMOUNT} placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required disabled={submitting} />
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
                  <Input id="edit-payment-note" placeholder="e.g. Paid via bank transfer" value={note} onChange={(e) => setNote(e.target.value)} disabled={submitting} />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="edit-payment-date">Settlement date &amp; time</Label>
                  <Input id="edit-payment-date" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} required disabled={submitting} />
                  <p className="text-xs text-gray-600">When the payment was actually made, in your local time.</p>
                </div>

                <div className="flex flex-col gap-2 pt-2 sm:flex-row">
                  <Button type="submit" disabled={submitting || !canSubmit} className="flex-1">{submitting ? 'Saving…' : 'Save changes'}</Button>
                  <Button type="button" variant="outline" disabled={submitting} onClick={() => navigate(`/groups/${groupId}`)}>Cancel</Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
