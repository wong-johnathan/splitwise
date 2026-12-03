import { Link, useNavigate, useParams } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { api, ApiError } from '@/api/client';
import { useAuth } from '@/hooks/use-auth';
import { useGroupRealtime, type GroupActivity, type PresenceMember } from '@/hooks/use-realtime';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDate } from '@/lib/utils';
import { formatCurrencyByCode, SUPPORTED_CURRENCIES } from '@/lib/currencies';
import { ArrowLeft, ArrowLeftRight, Pencil, Plus, Search, Trash2, UserPlus, Wallet, Download, Paperclip, Repeat, Copy } from 'lucide-react';
import AddMemberDialog from '@/components/AddMemberDialog';
import ActivityFeed from '@/components/ActivityFeed';
import SpendingBreakdown from '@/components/SpendingBreakdown';
import CollapsibleCard from '@/components/CollapsibleCard';
import ReceiptAttachments from '@/components/ReceiptAttachments';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { buildSettlementSummary, downloadGroupCsv } from '@/lib/group-export';
import GroupFeatures from '@/components/GroupFeatures';
import ReminderControls from '@/components/ReminderControls';
import GroupPresence from '@/components/GroupPresence';

interface Transaction {
  id: number;
  revision: number;
  type?: string;
  description: string;
  amount: number;
  paid_by: number;
  paid_by_name: string;
  split_method?: string;
  expense_date: string;
  created_at: string;
  note?: string;
  category_id?: number;
  category_name?: string;
  category_color?: string;
  category_icon?: string;
  currency?: string;
  amount_in_base?: number | string;
  fx_rate?: number | string;
  to_user?: number;
  payers?: { user_id: number; name: string; amount: number; amount_in_base?: number }[];
  splits: {
    id: number;
    user_id: number;
    amount: number;
    name: string;
    settled: boolean;
  }[];
}

interface Member {
  id: number;
  name: string;
  email: string;
}

interface Balance {
  userId: number;
  name: string;
  balance: number;
}

interface CurrencyBalance extends Balance {
  currency: string;
}

interface Debt {
  fromUser: number;
  fromUserName: string;
  toUser: number;
  toUserName: string;
  amount: number;
}

interface Group {
  id: number;
  name: string;
  description?: string;
  created_by: number;
  base_currency?: string;
  multi_currency?: boolean;
  archived_at?: string | null;
}

type TransactionFilter = 'all' | 'expense' | 'payment';
const PAGE_SIZE = 10;

const transactionKey = (transaction: Transaction) =>
  `${transaction.type === 'payment' ? 'payment' : 'expense'}-${transaction.id}`;

const getErrorMessage = (error: unknown, fallback: string) =>
  error instanceof ApiError && error.status < 500 ? error.message : fallback;

function namesWithVerb(members: PresenceMember[]): string {
  if (members.length === 1) return `${members[0].name} is`;
  if (members.length === 2) return `${members[0].name} and ${members[1].name} are`;
  return `${members[0].name}, ${members[1].name} and ${members.length - 2} other${members.length > 3 ? 's' : ''} are`;
}

function getTransactionCollaborators(transaction: Transaction, onlineMembers: PresenceMember[], currentUserId?: number) {
  const payment = transaction.type === 'payment';
  const otherMembers = onlineMembers.filter(member => member.userId !== currentUserId);
  const matching = (kind: GroupActivity['kind']) => otherMembers.filter(member =>
    member.activities.some(activity => activity.kind === kind && activity.transactionId === transaction.id));
  return {
    editing: matching(payment ? 'editing_payment' : 'editing_expense'),
    deleting: matching(payment ? 'deleting_payment' : 'deleting_expense'),
  };
}

function TransactionPresence({ transaction, onlineMembers, currentUserId }: {
  transaction: Transaction; onlineMembers: PresenceMember[]; currentUserId?: number;
}) {
  const { editing, deleting } = getTransactionCollaborators(transaction, onlineMembers, currentUserId);
  const label = transaction.type === 'payment' ? 'settlement' : 'expense';
  if (editing.length === 0 && deleting.length === 0) return null;
  return (
    <div className="mt-2.5 space-y-1.5 text-xs">
      {editing.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-md bg-blue-50 border border-blue-100 px-2 py-1.5 text-blue-800">
          <Pencil size={14} aria-hidden="true" className="shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">{namesWithVerb(editing)} editing this {label}</span>
        </div>
      )}
      {deleting.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-md bg-amber-50 border border-amber-100 px-2 py-1.5 text-amber-900">
          <Trash2 size={14} aria-hidden="true" className="shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">{namesWithVerb(deleting)} deleting this {label}</span>
        </div>
      )}
    </div>
  );
}

function BalanceLabel({ balance, currency }: { balance: number; currency: string }) {
  return (
    <span className={`font-semibold text-sm text-right ${
      balance > 0 ? 'text-emerald-700' : balance < 0 ? 'text-red-700' : 'text-slate-500'
    }`}>
      {balance > 0 ? 'is owed ' : balance < 0 ? 'owes ' : 'Settled up'}
      {balance !== 0 && formatCurrencyByCode(Math.abs(balance), currency)}
    </span>
  );
}

export default function GroupDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [perCurrencyBalances, setPerCurrencyBalances] = useState<CurrencyBalance[]>([]);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [activityError, setActivityError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showAddMember, setShowAddMember] = useState(false);
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());
  // Keep the revision the user reviewed. Never switch the pending delete to
  // a newer revision just because a live update refreshed the row.
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<TransactionFilter>('all');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [receiptExpense, setReceiptExpense] = useState<Transaction | null>(null);
  const [showSettlementSummary, setShowSettlementSummary] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [summaryCopyError, setSummaryCopyError] = useState(false);

  const groupId = Number(id);
  const userId = user?.id;
  const baseCurrency = group?.base_currency || 'SGD';
  const isMultiCurrency = Boolean(group?.multi_currency);
  const loadVersion = useRef(0);

  const loadData = useCallback(async () => {
    const version = ++loadVersion.current;
    if (!Number.isInteger(groupId) || groupId <= 0) {
      setLoadError({ message: 'This group link is invalid.', notFound: true });
      setLoading(false);
      return;
    }

    setLoadError(null);
    const activityRequest = api.getActivityLogs(groupId)
      .then((data) => {
        if (version !== loadVersion.current) return;
        setActivityLogs(data.activityLogs);
        setActivityError(false);
      })
      .catch(() => {
        if (version === loadVersion.current) setActivityError(true);
      });

    try {
      const [groupData, expenseData] = await Promise.all([api.getGroup(groupId), api.getExpenses(groupId)]);
      if (version !== loadVersion.current) return;
      setGroup(groupData.group);
      setMembers(groupData.members);
      setBalances(groupData.balances);
      setPerCurrencyBalances(groupData.perCurrencyBalances || []);
      setDebts(groupData.debts);
      setTransactions(expenseData.expenses);
    } catch (error) {
      if (version !== loadVersion.current) return;
      const notFound = error instanceof ApiError && error.status === 404;
      setLoadError({
        notFound,
        message: getErrorMessage(error, 'Please check your connection and try again.'),
      });
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
    await activityRequest;
  }, [groupId]);

  const latestDeleteTarget = deleteTarget ? transactions.find(transaction => transactionKey(transaction) === transactionKey(deleteTarget)) : undefined;
  const deleteTargetStale = Boolean(deleteTarget && (!latestDeleteTarget || latestDeleteTarget.revision !== deleteTarget.revision));
  const isDeletingTarget = Boolean(deleteTarget && deletingKeys.has(transactionKey(deleteTarget)));
  const liveActivity = useMemo<GroupActivity>(() => group?.id === groupId && deleteTarget && (!deleteTargetStale || isDeletingTarget)
    ? { kind: deleteTarget.type === 'payment' ? 'deleting_payment' : 'deleting_expense', transactionId: deleteTarget.id }
    : { kind: 'viewing' }, [group?.id, groupId, deleteTarget, deleteTargetStale, isDeletingTarget]);
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : undefined;
  const { connectionStatus, onlineMembers } = useGroupRealtime(groupId, token || undefined, loadData, liveActivity);

  useEffect(() => {
    setLoading(true);
    setGroup(null);
    setActivityLogs([]);
    setActivityError(false);
    setSearch('');
    setFilter('all');
    setSort('newest');
    setVisibleCount(PAGE_SIZE);
    setActionError(null);
    setDeleteTarget(null);
    void loadData();
    return () => { ++loadVersion.current; };
  }, [loadData]);

  const counts = useMemo(() => {
    const paymentCount = transactions.filter((transaction) => transaction.type === 'payment').length;
    return { paymentCount, expenseCount: transactions.length - paymentCount };
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return transactions
      .filter((transaction) => {
        const transactionType = transaction.type === 'payment' ? 'payment' : 'expense';
        if (filter !== 'all' && filter !== transactionType) return false;
        if (!query) return true;
        const fields = [
          transaction.description,
          transaction.paid_by_name,
          transaction.category_name,
          transaction.note,
          transaction.currency || baseCurrency,
          ...(transaction.payers || []).map((payer) => payer.name),
          ...transaction.splits.map((split) => split.name),
        ];
        return fields.some((field) => field?.toLocaleLowerCase().includes(query));
      })
      .sort((a, b) => {
        const difference = new Date(b.expense_date || b.created_at).getTime() -
          new Date(a.expense_date || a.created_at).getTime();
        const createdDifference = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        return (difference || createdDifference) * (sort === 'newest' ? 1 : -1);
      });
  }, [transactions, filter, search, sort, baseCurrency]);

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setSort('newest');
    setVisibleCount(PAGE_SIZE);
  };

  const openDeleteTransaction = (transaction: Transaction) => {
    setActionError(null);
    if (!Number.isSafeInteger(transaction.revision) || transaction.revision <= 0) {
      setActionError('Refresh the group before deleting this record. Its latest revision is not available.');
      void loadData();
      return;
    }
    setDeleteTarget(transaction);
  };

  const closeDeleteTransaction = () => {
    if (!isDeletingTarget) setDeleteTarget(null);
  };

  const confirmDeleteTransaction = async () => {
    const transaction = deleteTarget;
    if (!transaction || deleteTargetStale || isDeletingTarget) return;
    const isPayment = transaction.type === 'payment';
    const key = transactionKey(transaction);
    const label = isPayment ? 'settlement' : 'expense';
    setActionError(null);
    setDeletingKeys((previous) => new Set(previous).add(key));
    try {
      if (isPayment) await api.deletePayment(transaction.id, transaction.revision);
      else await api.deleteExpense(transaction.id, transaction.revision);
      await loadData();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setActionError(`This ${label} changed before it could be deleted. Review the latest group history before trying again.`);
        await loadData();
      } else if (error instanceof ApiError && error.status === 404) {
        setActionError(`This ${label} is no longer available. Review the latest group history.`);
        await loadData();
      } else {
        setActionError(getErrorMessage(error, `Could not delete this ${label}. Please try again.`));
      }
    } finally {
      setDeleteTarget(null);
      setDeletingKeys((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  };

  const handleDeleteGroup = async () => {
    if (!window.confirm(`Delete "${group?.name}" and all its data? This cannot be undone.`)) return;
    setDeletingGroup(true);
    setActionError(null);
    try {
      await api.deleteGroup(groupId);
      navigate('/dashboard');
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not delete this group. Please try again.'));
      setDeletingGroup(false);
    }
  };

  const updateSettings = async (settings: { baseCurrency?: string; multiCurrency?: boolean }) => {
    setSavingSettings(true);
    setActionError(null);
    try {
      await api.updateGroup(groupId, settings);
      await loadData();
    } catch (error) {
      setActionError(getErrorMessage(error, 'Could not save group settings. Please try again.'));
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <div role="status" aria-label="Loading group"><LoadingSpinner className="min-h-[60vh]" /></div>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="min-h-screen bg-slate-50">
        <Navbar />
        <main className="max-w-lg mx-auto p-4">
          <EmptyState
            title={loadError?.notFound ? 'Group not found' : 'Could not load group'}
            description={loadError?.message}
            action={
              <div className="flex justify-center flex-wrap gap-2">
                <Button variant="outline" onClick={() => navigate('/dashboard')}>Back to groups</Button>
                {!loadError?.notFound && (
                  <Button onClick={() => { setLoading(true); void loadData(); }}>Try again</Button>
                )}
              </div>
            }
          />
        </main>
      </div>
    );
  }

  const yourBalance = balances.find((balance) => balance.userId === userId)?.balance;
  const ownBalanceLabel = yourBalance === undefined
    ? 'Balance unavailable'
    : yourBalance > 0 ? 'You are owed' : yourBalance < 0 ? 'You owe' : 'You are settled up';
  const filtersActive = search.trim() !== '' || filter !== 'all' || sort !== 'newest';
  const hasForeignTransactions = transactions.some((transaction) => transaction.currency && transaction.currency !== baseCurrency);

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 sm:py-6">
        <Link to="/dashboard" className="inline-flex text-sm items-center gap-1.5 text-slate-600 hover:text-slate-900 mb-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
          <ArrowLeft size={16} aria-hidden="true" /> All groups
        </Link>

        <header className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 mb-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight break-words min-w-0">{group.name}</h1>
              <span className="rounded-full bg-white border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600">
                {baseCurrency}{isMultiCurrency && ' · Multi-currency'}
              </span>
              {group.archived_at && <span className="rounded-full bg-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700">Archived</span>}
            </div>
            <p className="text-sm text-slate-500">
              {members.length} member{members.length !== 1 ? 's' : ''}
            </p>
            {group.description && <p className="mt-1 text-sm text-slate-600 break-words">{group.description}</p>}
          </div>
          <div className="grid grid-cols-2 sm:flex shrink-0 gap-2">
            <Button className="col-span-2 h-11 gap-1.5" onClick={() => navigate(`/groups/${groupId}/expenses/new`)}>
              <Plus size={18} aria-hidden="true" /> Add Expense
            </Button>
            <Button className="h-11 gap-1.5" variant="outline" onClick={() => navigate(`/groups/${groupId}/settle-up`)}>
              <ArrowLeftRight size={16} aria-hidden="true" /> Settle Up
            </Button>
            <Button className="h-11 gap-1.5" variant="outline" disabled={Boolean(group.archived_at)} onClick={() => setShowAddMember(true)}>
              <UserPlus size={16} aria-hidden="true" /> Add Member
            </Button>
          </div>
        </header>

        <div className="mb-4">
          <GroupPresence connectionStatus={connectionStatus} onlineMembers={onlineMembers} currentUserId={userId} />
        </div>

        <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="Group tools">
          <Button variant="outline" className="gap-1.5" onClick={() => navigate(`/groups/${groupId}/recurring`)}>
            <Repeat size={16} aria-hidden="true" /> Recurring expenses
          </Button>
          <Button variant="outline" className="gap-1.5" disabled={transactions.length === 0 || Boolean(loadError)} onClick={() => downloadGroupCsv(group.name, transactions, baseCurrency)}>
            <Download size={16} aria-hidden="true" /> Export CSV
          </Button>
          <Button variant="outline" className="gap-1.5" disabled={Boolean(loadError)} onClick={() => { setCopiedSummary(false); setSummaryCopyError(false); setShowSettlementSummary(true); }}>
            <Copy size={16} aria-hidden="true" /> Settlement summary
          </Button>
        </div>
        {group.archived_at && <p className="mb-4 text-sm rounded-lg border bg-slate-100 p-3 text-slate-600">This group is archived. Its balance and history are preserved. Restore it in Group Settings to create a new invite or manually resume recurring expenses.</p>}

        {loadError && (
          <div role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 flex flex-wrap gap-2 items-center justify-between text-sm text-amber-900">
            <span>Could not refresh group. The information below may be out of date.</span>
            <Button size="sm" variant="outline" onClick={loadData}>Try again</Button>
          </div>
        )}
        {actionError && (
          <div role="alert" className="fixed bottom-4 left-4 right-4 z-30 max-w-lg mx-auto flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 shadow-lg text-sm text-red-800">
            <span>{actionError}</span>
            <Button variant="outline" size="sm" onClick={() => setActionError(null)}>Dismiss</Button>
          </div>
        )}

        <Card className="mb-6 overflow-hidden">
          <div className="grid sm:grid-cols-3">
            <div className="sm:col-span-2 p-4 sm:p-6 flex gap-3.5 items-start">
              <div className="rounded-xl bg-slate-100 p-3 text-slate-700 shrink-0">
                <Wallet size={22} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-600">Your balance</p>
                <p className={`mt-1 text-3xl font-bold tracking-tight break-words ${
                  (yourBalance ?? 0) > 0 ? 'text-emerald-700' : (yourBalance ?? 0) < 0 ? 'text-red-700' : 'text-slate-900'
                }`}>
                  {yourBalance === undefined ? '—' : formatCurrencyByCode(Math.abs(yourBalance), baseCurrency)}
                </p>
                <p className="text-sm font-medium mt-1 text-slate-600">{ownBalanceLabel}</p>
                {(isMultiCurrency || hasForeignTransactions) && <p className="mt-1 text-xs text-slate-500">Net balance converted to {baseCurrency}</p>}
              </div>
            </div>
            <div className="border-t sm:border-t-0 sm:border-l border-slate-100 p-4 sm:p-6 grid grid-cols-2 gap-3 items-center text-sm">
              <div>
                <p className="text-2xl font-semibold text-slate-900">{counts.expenseCount}</p>
                <p className="text-slate-500">Expenses</p>
              </div>
              <div>
                <p className="text-2xl font-semibold text-slate-900">{counts.paymentCount}</p>
                <p className="text-slate-500">Settlements</p>
              </div>
            </div>
          </div>
        </Card>

        <div className="grid lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] gap-6 items-start">
          {/* Put the main day-to-day task before charts and settings, especially on mobile. */}
          <Card className="min-w-0">
            <CardHeader className="p-4 sm:p-5 pb-3 sm:pb-3">
              <CardTitle className="text-lg">Transaction History</CardTitle>
              <p className="text-sm text-slate-500">Find expenses and settlements by description, person or category.</p>
            </CardHeader>
            <CardContent className="p-4 sm:p-5 pt-0 sm:pt-0">
              {transactions.length === 0 ? (
                <EmptyState
                  title="No transactions yet"
                  description="Add your first expense to start tracking!"
                  action={<Button onClick={() => navigate(`/groups/${groupId}/expenses/new`)}>Add Expense</Button>}
                />
              ) : (
                <>
                  <div className="relative mb-3">
                    <Search size={18} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <Input
                      type="search"
                      aria-label="Search transactions"
                      placeholder="Search transactions..."
                      value={search}
                      onChange={(event) => { setSearch(event.target.value); setVisibleCount(PAGE_SIZE); }}
                      className="pl-10 h-11"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 items-center justify-between mb-3">
                    <div role="group" aria-label="Transaction type" className="inline-flex bg-slate-100 p-1 gap-0.5 rounded-lg">
                      {([
                        ['all', 'All'],
                        ['expense', 'Expenses'],
                        ['payment', 'Settlements'],
                      ] as const).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={filter === value}
                          onClick={() => { setFilter(value); setVisibleCount(PAGE_SIZE); }}
                          className={`rounded-md py-2 px-2.5 text-xs sm:text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            filter === value
                              ? 'bg-white shadow-sm text-slate-900'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <select
                      aria-label="Sort transactions"
                      value={sort}
                      onChange={(event) => {
                        setSort(event.target.value as 'newest' | 'oldest');
                        setVisibleCount(PAGE_SIZE);
                      }}
                      className="text-sm rounded-md border bg-white px-2.5 h-10 text-slate-600"
                    >
                      <option value="newest">Newest first</option>
                      <option value="oldest">Oldest first</option>
                    </select>
                  </div>
                  <div className="flex items-center justify-between gap-2 mb-3 text-xs text-slate-500">
                    <p aria-live="polite">
                      {filteredTransactions.length < transactions.length
                        ? `${filteredTransactions.length} of ${transactions.length} transactions match`
                        : `Showing ${Math.min(visibleCount, transactions.length)} of ${transactions.length} transactions`}
                    </p>
                    {filtersActive && filteredTransactions.length > 0 && (
                      <button type="button" onClick={clearFilters} className="font-medium text-slate-700 underline underline-offset-2 py-1">Clear filters</button>
                    )}
                  </div>
                  {filteredTransactions.length === 0 ? (
                    <EmptyState
                      title="No matching transactions"
                      description="Try another search or clear the filters."
                      action={<Button variant="outline" onClick={clearFilters}>Clear filters</Button>}
                    />
                  ) : (
                    <div className="space-y-2.5">
                      {filteredTransactions.slice(0, visibleCount).map((transaction) => {
                        const key = transactionKey(transaction);
                        const payment = transaction.type === 'payment';
                        const currency = transaction.currency || baseCurrency;
                        const deleting = deletingKeys.has(key);
                        return (
                          <article key={key} className={`rounded-lg border p-3 sm:p-4 ${payment ? 'border-emerald-200 bg-emerald-50/60' : 'bg-white border-slate-200'}`}>
                            <div className="flex justify-between items-start gap-3">
                              <div className="flex-1 min-w-0 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {payment && <span className="text-xs font-semibold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">Settlement</span>}
                                  <h4 className="font-semibold text-sm sm:text-base break-words min-w-0">{transaction.description}</h4>
                                </div>
                                {!payment && (
                                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                    <span className="text-slate-500">{(transaction.payers?.length || 0) > 1 ? `${transaction.payers!.length} people paid` : `Paid by ${transaction.payers?.[0]?.name || transaction.paid_by_name}`}</span>
                                    {transaction.category_name && (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                                        {transaction.category_icon && <span aria-hidden="true">{transaction.category_icon}</span>}
                                        {transaction.category_name}
                                      </span>
                                    )}
                                  </div>
                                )}
                                <p className="text-xs text-slate-500">{formatDate(transaction.expense_date || transaction.created_at)}</p>
                                {transaction.note && <p className="text-sm text-slate-600 break-words">{transaction.note}</p>}
                                {!payment && (transaction.payers?.length || 0) > 1 && (
                                  <ul aria-label="Payer contributions" className="space-y-1 mt-2 text-xs text-slate-600">
                                    {transaction.payers!.map((payer) => <li key={payer.user_id}>{payer.name} paid {formatCurrencyByCode(payer.amount, currency)}</li>)}
                                  </ul>
                                )}
                              </div>
                              <div className="text-right shrink-0 max-w-[45%]">
                                <span className={`block font-bold text-base sm:text-lg break-words ${payment ? 'text-emerald-800' : 'text-slate-900'}`}>
                                  {formatCurrencyByCode(transaction.amount, currency)}
                                </span>
                                {currency !== baseCurrency && transaction.amount_in_base != null && Number.isFinite(Number(transaction.amount_in_base)) && (
                                  <span className="block text-xs text-slate-500 break-words">≈ {formatCurrencyByCode(Number(transaction.amount_in_base), baseCurrency)}</span>
                                )}
                              </div>
                            </div>

                            <TransactionPresence transaction={transaction} onlineMembers={onlineMembers} currentUserId={userId} />

                            <div className="flex flex-wrap items-end justify-between gap-2 mt-2">
                              <div className="flex flex-1 min-w-0 flex-wrap gap-1">
                                {!payment && transaction.splits.map((split) => (
                                  <span key={split.id} className="px-2 py-1 rounded text-xs bg-slate-100 text-slate-700 break-words min-w-0">
                                    {split.name}: {formatCurrencyByCode(split.amount, currency)}
                                  </span>
                                ))}
                              </div>
                              <div className="flex gap-1 ml-auto">
                                {!payment && <button type="button" onClick={() => setReceiptExpense(transaction)} disabled={deleting}
                                  className="h-10 w-10 flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md disabled:opacity-50"
                                  title="View receipts" aria-label="View receipts"><Paperclip size={16} aria-hidden="true" /></button>}
                                <button
                                  type="button"
                                  disabled={deleting}
                                  onClick={() => navigate(`/groups/${groupId}/${payment ? 'payments' : 'expenses'}/${transaction.id}/edit`)}
                                  className="h-10 w-10 flex items-center justify-center text-slate-600 hover:text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md disabled:opacity-50"
                                  title={payment ? 'Edit settlement' : 'Edit expense'}
                                  aria-label={payment ? 'Edit settlement' : 'Edit expense'}
                                >
                                  <Pencil size={16} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeleteTransaction(transaction)}
                                  disabled={deleting}
                                  className="h-10 w-10 flex items-center justify-center text-slate-600 hover:text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md disabled:opacity-50"
                                  title={payment ? 'Delete settlement' : 'Delete expense'}
                                  aria-label={payment ? 'Delete settlement' : 'Delete expense'}
                                >
                                  {deleting ? <span className="text-xs">...</span> : <Trash2 size={16} aria-hidden="true" />}
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                      {visibleCount < filteredTransactions.length && (
                        <Button variant="outline" className="w-full mt-2" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                          Show more transactions ({filteredTransactions.length - visibleCount} remaining)
                        </Button>
                      )}
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          <aside className="min-w-0 space-y-4">
            <CollapsibleCard title={`Balances · ${baseCurrency}`} storageKey="balances" defaultOpen className="!mb-0">
              {balances.length === 0 ? (
                <p className="text-sm text-slate-500">No balances to show.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {balances.map((balance) => (
                    <div key={balance.userId} className="flex justify-between items-start gap-3 py-2.5">
                      <span className="text-sm min-w-0 break-words">
                        {balance.name}
                        {balance.userId === userId && <span className="ml-1 text-xs font-medium text-slate-500">(you)</span>}
                      </span>
                      <BalanceLabel balance={balance.balance} currency={baseCurrency} />
                    </div>
                  ))}
                </div>
              )}
              {isMultiCurrency && perCurrencyBalances.some((balance) => balance.balance !== 0) && (
                <div className="mt-3 pt-3 border-t border-slate-100">
                  <p className="font-medium text-xs text-slate-700">Net movements by currency</p>
                  <p className="text-xs text-slate-500 mb-2">These are not separate debts; use the converted balances above to settle.</p>
                  <div className="space-y-2">
                    {members.map((member) => {
                      const nativeBalances = perCurrencyBalances.filter((balance) => balance.userId === member.id && balance.balance !== 0);
                      if (nativeBalances.length === 0) return null;
                      return (
                        <div key={member.id} className="text-xs">
                          <span className="font-medium">{member.name}</span>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {nativeBalances.map((balance) => (
                              <span key={balance.currency} className="rounded bg-slate-100 px-2 py-1 text-slate-700">
                                {balance.balance > 0 ? '+' : '−'}{formatCurrencyByCode(Math.abs(balance.balance), balance.currency)} {balance.currency}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </CollapsibleCard>

            <CollapsibleCard title="Who Owes Whom" storageKey="debts" defaultOpen className="!mb-0">
              {debts.length === 0 ? (
                <p className="text-sm text-emerald-700 font-medium">No outstanding debts. You're all settled!</p>
              ) : (
                <>
                  <p className="text-xs text-slate-500 mb-3">Simplified payments in {baseCurrency} to settle the group.</p>
                  <div className="space-y-2.5">
                    {debts.map((debt) => (
                      <div key={`${debt.fromUser}-${debt.toUser}`} className="rounded-md bg-slate-50 p-2.5 text-sm break-words">
                        {debt.fromUserName} owes <strong>{formatCurrencyByCode(debt.amount, baseCurrency)}</strong> to {debt.toUserName}
                        {!group.archived_at && debt.toUser === userId && <div className="mt-2"><ReminderControls groupId={groupId} recipientId={debt.fromUser} recipientName={debt.fromUserName} /></div>}
                      </div>
                    ))}
                  </div>
                  <Button variant="outline" className="w-full mt-3" onClick={() => navigate(`/groups/${groupId}/settle-up`)}>Record a payment</Button>
                </>
              )}
            </CollapsibleCard>

            <CollapsibleCard title="Members" storageKey="members" defaultOpen className="!mb-0">
              <div className="flex flex-wrap gap-2">
                {members.map((member) => (
                  <span key={member.id} className="inline-flex items-center px-2.5 py-1 rounded-full bg-slate-100 text-sm break-words min-w-0">
                    {member.name}{member.id === userId && ' (you)'}
                  </span>
                ))}
              </div>
            </CollapsibleCard>

            <CollapsibleCard title="Group Settings" storageKey="group_settings" defaultOpen={false} className="!mb-0">
              <div className="space-y-5">
                <div className="space-y-2">
                  <label htmlFor="base-currency" className="text-sm font-medium">Base Currency</label>
                  <select
                    id="base-currency"
                    className="flex h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:bg-slate-50 disabled:text-slate-500"
                    value={baseCurrency}
                    disabled={savingSettings || transactions.length > 0}
                    onChange={(event) => updateSettings({ baseCurrency: event.target.value })}
                  >
                    {SUPPORTED_CURRENCIES.map((currency) => (
                      <option key={currency.code} value={currency.code}>
                        {currency.code} — {currency.name} ({currency.symbol})
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-slate-500">
                    {transactions.length > 0
                      ? 'The base currency is fixed once transactions exist to preserve historical amounts.'
                      : 'New expenses will use this as the default currency.'}
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isMultiCurrency}
                      aria-labelledby="multi-currency-label"
                      disabled={savingSettings}
                      onClick={() => updateSettings({ multiCurrency: !isMultiCurrency })}
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isMultiCurrency ? 'bg-slate-900' : 'bg-slate-300'}`}
                    >
                      <span className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transform transition-transform ${isMultiCurrency ? 'translate-x-5' : 'translate-x-0'}`} />
                    </button>
                    <span id="multi-currency-label" className="text-sm font-medium">Multi-currency expenses</span>
                  </div>
                  <p className="text-xs text-slate-500">Allow new expenses in currencies other than the base.</p>
                </div>
                {savingSettings && <p role="status" className="text-xs text-slate-500">Saving settings...</p>}
                <GroupFeatures groupId={groupId} archivedAt={group.archived_at} isOwner={group.created_by === userId} onChanged={loadData} />
                {group.created_by === userId && (
                  <div className="border-t border-slate-100 pt-4">
                    <button
                      type="button"
                      onClick={handleDeleteGroup}
                      disabled={deletingGroup}
                      className="text-sm text-red-700 hover:text-red-900 underline underline-offset-2 disabled:opacity-50"
                    >
                      {deletingGroup ? 'Deleting group...' : 'Delete this group and all its data'}
                    </button>
                  </div>
                )}
              </div>
            </CollapsibleCard>
          </aside>
        </div>

        {counts.expenseCount > 0 && (
          <CollapsibleCard title="Spending Breakdown" storageKey="spending_breakdown" defaultOpen={false} className="mt-6">
            <SpendingBreakdown expenses={transactions} baseCurrency={baseCurrency} />
          </CollapsibleCard>
        )}

        <div className="mt-6">
          {activityError ? (
            <Card>
              <CardHeader><CardTitle className="text-lg">Activity Log</CardTitle></CardHeader>
              <CardContent>
                <p className="text-sm text-slate-600 mb-3">Could not load recent activity.</p>
                <Button size="sm" variant="outline" onClick={loadData}>Retry activity log</Button>
              </CardContent>
            </Card>
          ) : (
            <ActivityFeed logs={activityLogs} groupId={groupId} />
          )}
        </div>
      </main>

      {showAddMember && (
        <AddMemberDialog
          groupId={groupId}
          existingMemberIds={members.map((member) => member.id)}
          onClose={() => setShowAddMember(false)}
          onAdded={loadData}
        />
      )}
      {deleteTarget && <Dialog open onClose={closeDeleteTransaction}>
        <DialogContent aria-busy={isDeletingTarget}>
          <DialogHeader>
            <DialogTitle>Delete {deleteTarget.type === 'payment' ? 'settlement' : 'expense'}?</DialogTitle>
          </DialogHeader>
          <div className="rounded-lg border bg-slate-50 p-3 mb-3">
            <p className="font-semibold text-sm break-words">{deleteTarget.description}</p>
            <p className="font-semibold mt-1">{formatCurrencyByCode(deleteTarget.amount, deleteTarget.currency || baseCurrency)}</p>
            <p className="text-xs text-slate-500 mt-1">{formatDate(deleteTarget.expense_date || deleteTarget.created_at)}</p>
          </div>
          <p className="text-sm text-slate-600">This permanently removes the record and updates group balances. This cannot be undone.</p>
          {!isDeletingTarget && deleteTargetStale ? (
            <p role="alert" className="mt-3 rounded-md bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
              This record changed while you were reviewing it or was already removed. Cancel and review the latest group history before deleting.
            </p>
          ) : (
            <TransactionPresence transaction={deleteTarget} onlineMembers={onlineMembers} currentUserId={userId} />
          )}
          <div className="flex flex-wrap gap-2 mt-5 justify-end">
            <Button variant="outline" disabled={isDeletingTarget} onClick={closeDeleteTransaction}>Cancel</Button>
            <Button variant="destructive" disabled={isDeletingTarget || deleteTargetStale} onClick={() => { void confirmDeleteTransaction(); }}>
              {isDeletingTarget ? 'Deleting...' : `Delete ${deleteTarget.type === 'payment' ? 'settlement' : 'expense'}`}
            </Button>
          </div>
        </DialogContent>
      </Dialog>}
      {receiptExpense && <Dialog open onClose={() => setReceiptExpense(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{receiptExpense.description}</DialogTitle></DialogHeader>
          <ReceiptAttachments expenseId={receiptExpense.id} readOnly compact />
          <Button variant="outline" className="mt-4 w-full" onClick={() => setReceiptExpense(null)}>Close</Button>
        </DialogContent>
      </Dialog>}
      <Dialog open={showSettlementSummary} onClose={() => setShowSettlementSummary(false)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Settlement summary</DialogTitle></DialogHeader>
          <p className="text-sm text-slate-600 mb-3">Copy this summary to share yourself. Nothing is sent automatically.</p>
          <Textarea readOnly aria-label="Settlement summary text" rows={8} value={buildSettlementSummary(group.name, baseCurrency, debts)} onFocus={(event) => event.currentTarget.select()} />
          <div className="flex gap-2 mt-3 flex-wrap">
            <Button onClick={async () => {
              try { await navigator.clipboard.writeText(buildSettlementSummary(group.name, baseCurrency, debts)); setCopiedSummary(true); }
              catch { setSummaryCopyError(true); }
            }} className="gap-1.5"><Copy size={16} aria-hidden="true" /> Copy summary</Button>
            <Button variant="outline" onClick={() => setShowSettlementSummary(false)}>Close</Button>
            {copiedSummary && <span role="status" className="text-sm text-emerald-700 self-center">Copied!</span>}
          </div>
          {summaryCopyError && <p role="status" className="mt-2 text-xs text-slate-600">Clipboard unavailable. Select and copy the text manually.</p>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
