import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowUpRight, Bell, BellOff, Check, RefreshCw } from 'lucide-react';
import { ApiError } from '@/api/client';
import { notifyRemindersChanged, remindersApi, type ReminderInbox } from '@/api/reminders';
import Navbar from '@/components/layout/Navbar';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { LoadingSpinner } from '@/components/ui/loading';
import { formatCurrencyByCode } from '@/lib/currencies';
import { cn, formatDateTime } from '@/lib/utils';

type PendingAction = 'preference' | 'all' | number | null;

export default function Reminders() {
  const [inbox, setInbox] = useState<ReminderInbox | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState<PendingAction>(null);
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    setActionError('');
    setFeedback('');
    remindersApi.getInbox()
      .then(data => { if (active) setInbox(data); })
      .catch(err => {
        if (active) {
          setLoadError(err instanceof ApiError ? err.message : 'Check your connection and try again.');
          setInbox(null);
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry]);

  const updatePreference = async (enabled: boolean) => {
    if (pending !== null) return;
    setPending('preference');
    setActionError('');
    setFeedback('');
    try {
      const result = await remindersApi.updatePreference(enabled);
      setInbox(current => current ? { ...current, enabled: result.enabled } : current);
      setFeedback(result.enabled ? 'In-app reminders enabled.' : 'In-app reminders disabled. You will not receive new reminders.');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not update reminder preferences. Try again.');
    } finally {
      setPending(null);
    }
  };

  const markRead = async (id: number) => {
    if (pending !== null) return;
    setPending(id);
    setActionError('');
    setFeedback('');
    try {
      const { readAt, unreadCount } = await remindersApi.markRead(id);
      setInbox(current => current ? {
        ...current,
        unreadCount,
        reminders: current.reminders.map(reminder => reminder.id === id ? { ...reminder, readAt } : reminder),
      } : current);
      notifyRemindersChanged();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not mark reminder as read. Try again.');
    } finally {
      setPending(null);
    }
  };

  const markAllRead = async () => {
    if (pending !== null) return;
    setPending('all');
    setActionError('');
    setFeedback('');
    try {
      const { unreadCount } = await remindersApi.markAllRead();
      setInbox(current => current ? {
        ...current,
        unreadCount,
        reminders: current.reminders.map(reminder => reminder.readAt ? reminder : { ...reminder, readAt: new Date().toISOString() }),
      } : current);
      notifyRemindersChanged();
      setFeedback('Reminders marked as read.');
      // If a reminder arrived concurrently, reload rather than hide it.
      if (unreadCount > 0) setRetry(value => value + 1);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not mark reminders as read. Try again.');
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-9">
        <header className="mb-6 sm:mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">Payment reminders</h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Keep track of requests to settle outstanding group balances.
          </p>
        </header>
        {loading ? (
          <div role="status"><span className="sr-only">Loading reminders</span><LoadingSpinner className="min-h-[40vh]" /></div>
        ) : loadError ? (
          <Card><CardContent className="p-6 sm:p-8 text-center">
            <div role="alert">
              <AlertCircle size={24} aria-hidden="true" className="mx-auto mb-3 text-slate-500" />
              <h2 className="font-semibold text-slate-900">Could not load reminders</h2>
              <p className="text-sm text-slate-600 mt-1">{loadError}</p>
            </div>
            <Button type="button" variant="outline" className="mt-4" onClick={() => setRetry(value => value + 1)}>Try again</Button>
          </CardContent></Card>
        ) : inbox && (
          <>
            <Card className="mb-6">
              <CardContent className="p-4 sm:p-6">
                <div className="flex items-start gap-3">
                  <span className="shrink-0 rounded-lg bg-slate-100 p-2.5 text-slate-700">
                    {inbox.enabled ? <Bell size={20} aria-hidden="true" /> : <BellOff size={20} aria-hidden="true" />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <h2 className="font-semibold text-slate-900">Reminder preferences</h2>
                    <label className="flex cursor-pointer items-start gap-2.5 mt-3 text-sm font-medium text-slate-900">
                      <input
                        type="checkbox"
                        checked={inbox.enabled}
                        disabled={pending !== null}
                        aria-describedby="reminder-preference-description"
                        onChange={event => updatePreference(event.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
                      />
                      Receive in-app payment reminders
                    </label>
                    <p id="reminder-preference-description" className="text-xs text-slate-600 mt-2 leading-relaxed">
                      Off by default. When enabled, group members with an outstanding payment owed to them can remind you in this inbox, at most once every 24 hours per member and group. No emails or external messages are sent. You can turn this off at any time.
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            {actionError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{actionError}</p>}
            {feedback && <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800"><Check size={16} aria-hidden="true" />{feedback}</p>}

            <section aria-labelledby="inbox-heading">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 id="inbox-heading" className="font-semibold text-xl text-slate-900">Inbox</h2>
                    {inbox.unreadCount > 0 && (
                      <span className="bg-emerald-100 text-emerald-800 text-xs font-medium px-2 py-1 rounded-full">{inbox.unreadCount} unread</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">Your latest 100 reminders, unread first.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={pending !== null} onClick={() => setRetry(value => value + 1)}>
                    <RefreshCw size={14} aria-hidden="true" /> Refresh
                  </Button>
                  <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={pending !== null || inbox.unreadCount === 0} onClick={markAllRead}>
                    <Check size={14} aria-hidden="true" /> {pending === 'all' ? 'Marking…' : 'Mark all as read'}
                  </Button>
                </div>
              </div>
              {inbox.reminders.length === 0 ? (
                <Card><CardContent className="py-10 text-center">
                  <Bell size={30} aria-hidden="true" className="mx-auto mb-3 text-slate-400" />
                  <h3 className="text-base font-semibold text-slate-800">No reminders yet</h3>
                  <p className="mt-1 text-sm text-slate-600">
                    {inbox.enabled ? 'When a group member sends you a reminder, it will appear here.' : 'Enable reminders above if you want to receive payment requests from group members.'}
                  </p>
                </CardContent></Card>
              ) : (
                <ul className="space-y-3" aria-label="Payment reminder inbox">
                  {inbox.reminders.map(reminder => (
                    <li key={reminder.id} className={cn('rounded-lg border bg-white p-4 sm:p-5 shadow-sm', !reminder.readAt ? 'border-emerald-200' : 'border-slate-200')}>
                      <div className="flex items-start gap-3">
                        <span className={cn('shrink-0 rounded-full p-2.5', reminder.readAt ? 'bg-slate-100 text-slate-500' : 'bg-emerald-100 text-emerald-700')}>
                          <Bell size={18} aria-hidden="true" />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap gap-2 items-center">
                            <h3 className="font-semibold text-sm sm:text-base text-slate-900 break-words">{reminder.senderName} sent a payment reminder</h3>
                            {!reminder.readAt && <span className="text-xs font-medium bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">Unread</span>}
                          </div>
                          <p className="mt-1 text-sm font-medium text-slate-700 break-words">{reminder.groupName}</p>
                          <p className="mt-2 text-lg font-semibold tabular-nums text-slate-900 break-words">{formatCurrencyByCode(reminder.amount, reminder.currency)} <span className="text-sm font-medium text-slate-600">{reminder.currency}</span></p>
                          <p className="text-xs text-slate-500 mt-1">Amount at the time of this reminder. Check the group for your current balance.</p>
                          <time className="text-xs text-slate-500 mt-2 block" dateTime={reminder.sentAt}>{formatDateTime(reminder.sentAt)}</time>
                          <div className="flex flex-wrap gap-2 mt-3">
                            <Link className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'gap-1')} to={`/groups/${reminder.groupId}`}>
                              View group <ArrowUpRight size={14} aria-hidden="true" />
                            </Link>
                            {!reminder.readAt && (
                              <Button type="button" variant="ghost" size="sm" className="gap-1" disabled={pending !== null} onClick={() => markRead(reminder.id)}>
                                <Check size={14} aria-hidden="true" /> {pending === reminder.id ? 'Marking…' : 'Mark as read'}
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
