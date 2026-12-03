import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, CalendarDays, Clock3, Pause, Play, Plus, Repeat2, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { recurringApi, type RecurringSchedule, type RecurrenceFrequency } from '@/api/recurring';
import { useGroupRealtime } from '@/hooks/use-realtime';
import Navbar from '@/components/layout/Navbar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingSpinner } from '@/components/ui/loading';
import { formatCurrencyByCode } from '@/lib/currencies';

interface ParentGroup {
  id: number;
  name: string;
  base_currency?: string;
  multi_currency?: boolean;
  archived_at?: string | null;
}

interface Member { id: number; name: string }
interface TemplateExpense {
  id: number;
  type?: string;
  description: string;
  amount: number;
  amount_in_base?: number | string;
  fx_rate?: number | string;
  currency?: string;
  expense_date?: string;
  paid_by: number;
  paid_by_name?: string;
  payers?: { user_id: number; amount: number }[];
  splits: { user_id: number; amount: number }[];
}

const frequencyLabels: Record<RecurrenceFrequency, string> = {
  weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly',
};
const today = () => new Date().toISOString().slice(0, 10);
const followingDay = (date: string) => {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
};
const readableDate = (date: string) => new Date(date.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});
const showError = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status < 500 ? error.message : fallback;

const dateInputClass = 'h-11 w-full min-w-0';
const selectClass = 'block w-full min-w-0 h-11 px-3 rounded-md border border-input bg-white text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

function ScheduleCard({
  schedule, members, readOnly, busy, onUpdate, onDelete,
}: {
  schedule: RecurringSchedule;
  members: Member[];
  readOnly: boolean;
  busy: boolean;
  onUpdate: (data: { active?: boolean; nextDate?: string }) => Promise<boolean>;
  onDelete: () => void;
}) {
  const minimumDate = schedule.last_generated_date && schedule.last_generated_date >= today()
    ? followingDay(schedule.last_generated_date) : today();
  const initialDate = schedule.next_date >= minimumDate ? schedule.next_date : minimumDate;
  const [draftDate, setDraftDate] = useState(initialDate);
  const [editingDate, setEditingDate] = useState(false);
  useEffect(() => { setDraftDate(initialDate); }, [initialDate]);
  const nameFor = (userId: number) => members.find(member => member.id === userId)?.name || 'Former member';

  const submitDate = async (event: FormEvent) => {
    event.preventDefault();
    if (!draftDate || draftDate < minimumDate) return;
    const success = await onUpdate(schedule.active ? { nextDate: draftDate } : { active: true, nextDate: draftDate });
    if (success) setEditingDate(false);
  };

  return (
    <Card className="p-4 sm:p-5 min-w-0">
      <div className="flex flex-wrap justify-between gap-3 items-start">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-semibold text-base break-words min-w-0">{schedule.description}</h3>
            <span className={`rounded-full text-xs font-semibold px-2 py-1 ${
              schedule.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
            }`}>{schedule.active ? 'Active' : 'Paused'}</span>
          </div>
          <p className="text-sm text-slate-500 mt-1 flex items-center gap-1.5"><Repeat2 size={15} aria-hidden="true" /> {frequencyLabels[schedule.frequency]}</p>
        </div>
        <div className="text-right max-w-[48%] break-words">
          <p className="font-bold text-lg">{formatCurrencyByCode(schedule.amount, schedule.currency)}</p>
          <p className="text-xs text-slate-500">{schedule.currency} per occurrence</p>
        </div>
      </div>

      <div className="mt-4 rounded-md bg-slate-50 p-3 space-y-2">
        <p className="text-sm flex gap-2 items-start">
          <CalendarDays size={17} className="shrink-0 text-slate-500" aria-hidden="true" />
          <span>{schedule.active ? 'Next run' : 'Planned next date'}: <strong>{readableDate(schedule.next_date)}</strong></span>
        </p>
        {schedule.last_generated_date && (
          <p className="text-xs text-slate-500">Last generated: {readableDate(schedule.last_generated_date)}</p>
        )}
        <p className="text-xs text-slate-500">
          {schedule.payers.length} payer{schedule.payers.length === 1 ? '' : 's'} · {schedule.splits.length} participant{schedule.splits.length === 1 ? '' : 's'}
        </p>
      </div>

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-slate-600 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded py-1">Template shares</summary>
        <div className="space-y-3 mt-2">
          <div>
            <h4 className="text-xs font-medium text-slate-500 mb-1">Paid by</h4>
            {schedule.payers.map(payer => (
              <div key={payer.userId} className="flex justify-between gap-2 py-1 text-sm">
                <span className="min-w-0 break-words">{nameFor(payer.userId)}</span>
                <span className="font-medium break-words text-right">{formatCurrencyByCode(payer.amount, schedule.currency)}</span>
              </div>
            ))}
          </div>
          <div>
            <h4 className="text-xs font-medium text-slate-500 mb-1">Split among</h4>
            {schedule.splits.map(split => (
              <div key={split.userId} className="flex justify-between gap-2 py-1 text-sm">
                <span className="min-w-0 break-words">{nameFor(split.userId)}</span>
                <span className="font-medium break-words text-right">{formatCurrencyByCode(split.amount, schedule.currency)}</span>
              </div>
            ))}
          </div>
        </div>
      </details>
      {schedule.currency !== schedule.base_currency && (
        <p className="text-xs mt-3 rounded-md bg-amber-50 text-amber-900 p-2.5">
          Fixed recorded rate: 1 {schedule.currency} = {schedule.fx_rate} {schedule.base_currency}. Each copy records {formatCurrencyByCode(schedule.amount_in_base, schedule.base_currency)} in the base ledger, not a live conversion.
        </p>
      )}
      {schedule.last_error && (
        <p className="text-sm mt-3 rounded-md bg-amber-50 border border-amber-200 text-amber-900 p-2.5">{schedule.last_error}</p>
      )}
      {!schedule.source_expense_id && (
        <p className="text-xs mt-2 text-slate-500">The original expense was deleted; this saved template is unchanged.</p>
      )}

      {!readOnly && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          {(!schedule.active || editingDate) && (
            <form onSubmit={submitDate} className="flex flex-wrap items-end gap-2 mb-3">
              <label className="text-xs font-medium text-slate-600 flex-1 min-w-[150px] space-y-1">
                <span>{schedule.active ? 'New next date' : 'Resume date'}</span>
                <Input type="date" className={dateInputClass} required value={draftDate} min={minimumDate} disabled={busy} onChange={event => setDraftDate(event.target.value)} />
              </label>
              <Button type="submit" disabled={busy || !draftDate || draftDate < minimumDate} className="gap-1.5 h-11">
                {schedule.active ? 'Save date' : <><Play size={15} aria-hidden="true" /> Resume schedule</>}
              </Button>
              {schedule.active && <Button type="button" variant="ghost" size="sm" onClick={() => setEditingDate(false)}>Cancel</Button>}
              {!schedule.active && <p className="text-xs text-slate-500 w-full">Resume from this date. Occurrences missed while paused are skipped.</p>}
            </form>
          )}
          <div className="flex flex-wrap gap-2 items-center">
            {schedule.active && (
              <>
                <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={busy} onClick={() => { void onUpdate({ active: false }); }}>
                  <Pause size={15} aria-hidden="true" /> Pause schedule
                </Button>
                {!editingDate && (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEditingDate(true)}>Change date</Button>
                )}
              </>
            )}
            <Button type="button" variant="ghost" size="sm" className="text-red-700 hover:text-red-800 hover:bg-red-50 gap-1.5 ml-auto" disabled={busy} onClick={onDelete}>
              <Trash2 size={15} aria-hidden="true" /> Delete schedule
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

export default function RecurringExpenses() {
  const { groupId: rawGroupId } = useParams<{ groupId: string }>();
  const groupId = Number(rawGroupId);
  const validGroup = Number.isSafeInteger(groupId) && groupId > 0;
  const [group, setGroup] = useState<ParentGroup | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [templates, setTemplates] = useState<TemplateExpense[]>([]);
  const [schedules, setSchedules] = useState<RecurringSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyKey, setBusyKey] = useState<number | 'new' | null>(null);
  const [expenseId, setExpenseId] = useState('');
  const [frequency, setFrequency] = useState<RecurrenceFrequency>('monthly');
  const [nextDate, setNextDate] = useState(followingDay(today()));
  const loadVersion = useRef(0);

  const loadData = useCallback(async () => {
    if (!validGroup) return;
    const version = ++loadVersion.current;
    setLoadError('');
    try {
      const [groupData, expensesData, scheduleData] = await Promise.all([
        api.getGroup(groupId), api.getExpenses(groupId), recurringApi.getSchedules(groupId),
      ]);
      if (version !== loadVersion.current) return;
      setGroup(groupData.group);
      setMembers(groupData.members);
      setTemplates(expensesData.expenses.filter(expense => expense.type !== 'payment'));
      setSchedules(scheduleData.schedules);
    } catch (error) {
      if (version === loadVersion.current) setLoadError(showError(error, 'Could not load recurring expenses. Please try again.'));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [groupId, validGroup]);

  useEffect(() => {
    setLoading(true);
    setGroup(null);
    setExpenseId('');
    setFrequency('monthly');
    setNextDate(followingDay(today()));
    setActionError('');
    setNotice('');
    void loadData();
    return () => { ++loadVersion.current; };
  }, [loadData]);

  useGroupRealtime(
    validGroup ? groupId : undefined,
    localStorage.getItem('token') || undefined,
    loadData,
  );

  const baseCurrency = group?.base_currency || 'SGD';
  const readOnly = Boolean(group?.archived_at);
  const selected = templates.find(template => String(template.id) === expenseId);
  const selectedCurrency = selected?.currency || baseCurrency;
  const foreignDisabled = selectedCurrency !== baseCurrency && group?.multi_currency === false;
  const missingConversion = Boolean(selected && selectedCurrency !== baseCurrency &&
    (!Number.isFinite(Number(selected.fx_rate)) || Number(selected.fx_rate) <= 0 ||
     selected.amount_in_base == null || !Number.isFinite(Number(selected.amount_in_base))));

  const replaceSchedule = (updated: RecurringSchedule) => {
    setSchedules(previous => {
      const next = [...previous.filter(schedule => schedule.id !== updated.id), updated];
      return next.sort((a, b) => Number(b.active) - Number(a.active) || a.next_date.localeCompare(b.next_date) || a.id - b.id);
    });
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || readOnly || foreignDisabled || missingConversion || !nextDate || nextDate < today()) return;
    setBusyKey('new'); setActionError(''); setNotice('');
    try {
      const { schedule } = await recurringApi.createSchedule({ groupId, expenseId: selected.id, frequency, nextDate });
      replaceSchedule(schedule);
      setExpenseId('');
      setNotice('Schedule created. Future copies will appear in the group transaction history.');
    } catch (error) {
      setActionError(showError(error, 'Could not create this schedule. Please try again.'));
    } finally {
      setBusyKey(null);
    }
  };

  const update = async (id: number, data: { active?: boolean; nextDate?: string }) => {
    setBusyKey(id); setActionError(''); setNotice('');
    try {
      const { schedule } = await recurringApi.updateSchedule(id, data);
      replaceSchedule(schedule);
      setNotice(data.active === false ? 'Schedule paused.' : data.active === true ? 'Schedule resumed.' : 'Next run date updated.');
      return true;
    } catch (error) {
      setActionError(showError(error, 'Could not update this schedule. Please try again.'));
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const remove = async (id: number) => {
    if (!window.confirm('Delete this recurring schedule? Existing expenses will remain unchanged.')) return;
    setBusyKey(id); setActionError(''); setNotice('');
    try {
      await recurringApi.deleteSchedule(id);
      setSchedules(previous => previous.filter(schedule => schedule.id !== id));
      setNotice('Schedule deleted. Existing expenses are unchanged.');
    } catch (error) {
      setActionError(showError(error, 'Could not delete this schedule. Please try again.'));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
        <Link to={validGroup ? `/groups/${groupId}` : '/dashboard'} className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded mb-4">
          <ArrowLeft size={16} aria-hidden="true" /> Back to {group?.name || (validGroup ? 'group' : 'groups')}
        </Link>
        <header className="flex items-start gap-3 mb-5">
          <div className="bg-slate-100 rounded-xl p-3 text-slate-700 shrink-0"><CalendarClock size={24} aria-hidden="true" /></div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Recurring expenses</h1>
            <p className="text-sm text-slate-600 mt-1">Automatically record repeat expenses like rent, subscriptions, and monthly bills.</p>
          </div>
        </header>

        {!validGroup ? (
          <Card><CardContent className="p-6"><p role="alert" className="text-red-700">This group link is invalid.</p></CardContent></Card>
        ) : loading ? (
          <div role="status" aria-label="Loading schedules"><LoadingSpinner className="min-h-[40vh]" /></div>
        ) : !group ? (
          <Card><CardContent className="p-6 text-center space-y-3">
            <p role="alert" className="text-red-700">{loadError || 'Could not load this group.'}</p>
            <Button variant="outline" onClick={() => { setLoading(true); void loadData(); }}>Try again</Button>
          </CardContent></Card>
        ) : (
          <>
            {readOnly && <p className="rounded-md mb-4 bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">Archived groups do not generate recurring expenses. Restore the group and resume schedules when you are ready.</p>}
            {loadError && (
              <div role="alert" className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap gap-2 justify-between items-center">
                <span>{loadError} The information shown may be out of date.</span><Button variant="outline" size="sm" onClick={loadData}>Try again</Button>
              </div>
            )}
            <div className="grid lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-5 items-start">
              <section className="min-w-0" aria-labelledby="schedule-heading">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <h2 id="schedule-heading" className="text-lg font-semibold">Schedules</h2>
                  <span className="text-xs text-slate-500">{schedules.filter(schedule => schedule.active).length} active · {schedules.filter(schedule => !schedule.active).length} paused</span>
                </div>
                {schedules.length === 0 ? (
                  <Card><CardContent className="p-6 sm:p-8 text-center">
                    <div className="rounded-full bg-slate-100 w-12 h-12 grid place-items-center mx-auto text-slate-600 mb-3"><Repeat2 size={24} aria-hidden="true" /></div>
                    <p className="font-semibold text-slate-800">No recurring expenses yet</p>
                    <p className="text-sm text-slate-500 mt-1">Use an existing expense to create your first schedule.</p>
                  </CardContent></Card>
                ) : (
                  <div className="space-y-3">
                    {schedules.map(schedule => (
                      <ScheduleCard key={schedule.id} schedule={schedule} members={members} readOnly={readOnly} busy={busyKey !== null}
                        onUpdate={data => update(schedule.id, data)} onDelete={() => { void remove(schedule.id); }} />
                    ))}
                  </div>
                )}
              </section>

              <div className="min-w-0 space-y-4">
                {!readOnly && (
                  <Card>
                    <CardHeader className="p-4 sm:p-5 pb-3 sm:pb-3">
                      <CardTitle className="text-lg">Create a schedule</CardTitle>
                      <p className="text-sm text-slate-500">Save a snapshot of an existing expense so its amount, payers, and shares repeat exactly.</p>
                    </CardHeader>
                    <CardContent className="p-4 sm:p-5 pt-0 sm:pt-0">
                      {templates.length === 0 ? (
                        <div className="space-y-3 rounded-md bg-slate-50 p-3">
                          <p className="text-sm text-slate-600">Add an expense to the group before creating a schedule.</p>
                          <Link to={`/groups/${groupId}/expenses/new`} className="text-sm font-semibold underline underline-offset-2">Add an expense</Link>
                        </div>
                      ) : (
                        <form onSubmit={create} className="space-y-4">
                          <label className="block text-sm font-medium space-y-1.5">
                            <span>Template expense</span>
                            <select className={selectClass} value={expenseId} required disabled={busyKey !== null} onChange={event => setExpenseId(event.target.value)}>
                              <option value="">Select an expense</option>
                              {templates.map(template => (
                                <option key={template.id} value={template.id}>
                                  {template.description} — {formatCurrencyByCode(template.amount, template.currency || baseCurrency)}{template.expense_date ? ` · ${readableDate(template.expense_date)}` : ''}
                                </option>
                              ))}
                            </select>
                          </label>
                          {selected && (
                            <div className="rounded-md border bg-slate-50 p-3 text-sm">
                              <div className="flex items-start gap-2 justify-between">
                                <span className="font-semibold break-words min-w-0">{selected.description}</span>
                                <span className="font-semibold text-right break-words max-w-[45%]">{formatCurrencyByCode(selected.amount, selectedCurrency)}</span>
                              </div>
                              <p className="text-xs mt-1 text-slate-600">
                                {(selected.payers?.length || 1)} payer{(selected.payers?.length || 1) > 1 ? 's' : ''} · {selected.splits.length} participant{selected.splits.length === 1 ? '' : 's'}
                              </p>
                              {selectedCurrency !== baseCurrency && !missingConversion && (
                                <p className="mt-2 text-xs rounded-md bg-amber-50 text-amber-900 p-2">
                                  Fixed recorded rate: 1 {selectedCurrency} = {Number(selected.fx_rate)} {baseCurrency}. Every copy will use this rate rather than the live exchange rate.
                                </p>
                              )}
                              {missingConversion && <p role="alert" className="mt-2 text-xs text-red-700">The saved conversion is unavailable. Choose a different template.</p>}
                              {foreignDisabled && <p role="alert" className="mt-2 text-xs text-red-700">Enable multi-currency in group settings to schedule this expense.</p>}
                            </div>
                          )}
                          <label className="block text-sm font-medium space-y-1.5">
                            <span>Repeat</span>
                            <select className={selectClass} value={frequency} disabled={busyKey !== null} onChange={event => setFrequency(event.target.value as RecurrenceFrequency)}>
                              {Object.entries(frequencyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                          </label>
                          <label className="block text-sm font-medium space-y-1.5">
                            <span>First expense date</span>
                            <Input type="date" className={dateInputClass} required min={today()} value={nextDate} disabled={busyKey !== null} onChange={event => setNextDate(event.target.value)} />
                          </label>
                          {frequency !== 'weekly' && <p className="text-xs text-slate-500">If a date is missing from a shorter month, the expense is recorded on its last day.</p>}
                          <Button type="submit" className="w-full h-11 gap-1.5" disabled={!selected || foreignDisabled || missingConversion || !nextDate || nextDate < today() || busyKey !== null}>
                            <Plus size={17} aria-hidden="true" /> {busyKey === 'new' ? 'Creating...' : 'Create schedule'}
                          </Button>
                        </form>
                      )}
                    </CardContent>
                  </Card>
                )}
                <Card className="p-4 bg-white">
                  <div className="flex gap-2.5 items-start">
                    <Clock3 size={19} className="text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h2 className="text-sm font-semibold mb-2">How it works</h2>
                      <ul className="text-xs text-slate-500 space-y-2 list-disc pl-3">
                        <li>Copies appear automatically in transaction history on the scheduled UTC date. No money is transferred.</li>
                        <li>Editing or deleting the source expense does not change the saved template.</li>
                        <li>If the service is offline, active schedules catch up when it returns. Paused schedules skip missed dates when resumed.</li>
                        <li>Deleting a schedule stops future copies; existing expenses remain in the ledger.</li>
                      </ul>
                    </div>
                  </div>
                </Card>
              </div>
            </div>
            {notice && <div role="status" className="mt-4 rounded-md p-3 bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">{notice}</div>}
            {actionError && <div role="alert" className="fixed bottom-4 left-3 right-3 z-30 max-w-lg mx-auto rounded-lg p-3 bg-red-50 border border-red-200 text-sm text-red-800 shadow-lg flex items-center justify-between gap-3">
              <span>{actionError}</span><Button variant="outline" size="sm" onClick={() => setActionError('')}>Dismiss</Button>
            </div>}
          </>
        )}
      </main>
    </div>
  );
}
