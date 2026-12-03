import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle, Archive, ArrowDownLeft, ArrowUpRight, ChevronRight, Plus, Search, Users, Wallet,
} from 'lucide-react';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { formatCurrencyByCode } from '@/lib/currencies';

interface GroupSummary {
  id: number;
  name: string;
  description?: string;
  member_count: string;
  base_currency: string;
  balance: number;
  archived_at?: string | null;
}

const filters = [
  { value: 'all', label: 'All groups' },
  { value: 'owe', label: 'You owe' },
  { value: 'owed', label: "You're owed" },
  { value: 'settled', label: 'Settled' },
] as const;

type BalanceFilter = (typeof filters)[number]['value'];

// Sum in cents to avoid floating-point residue (e.g. a false unsettled balance after payment).
function balanceInCents(group: GroupSummary) {
  return Math.round(group.balance * 100);
}

function formatBalance(cents: number, currency: string) {
  return formatCurrencyByCode(Math.abs(cents) / 100, currency);
}

function BalanceOverview({ groups }: { groups: GroupSummary[] }) {
  const currencyTotals = new Map<string, { owed: number; owe: number }>();
  for (const group of groups) {
    const currency = group.base_currency || 'SGD';
    const totals = currencyTotals.get(currency) || { owed: 0, owe: 0 };
    const balance = balanceInCents(group);
    if (balance > 0) totals.owed += balance;
    if (balance < 0) totals.owe -= balance;
    currencyTotals.set(currency, totals);
  }

  return (
    <section aria-labelledby="balance-overview" className="mb-6 sm:mb-8">
      <div className="flex items-center gap-2 mb-1">
        <Wallet className="h-5 w-5 text-slate-500" aria-hidden="true" />
        <h2 id="balance-overview" className="font-semibold text-lg text-slate-900">Balance overview</h2>
      </div>
      <p className="text-sm text-slate-500 mb-3">
        {groups.some(group => group.archived_at)
          ? 'Your net balances across active and archived groups, by currency.'
          : 'Your net balances across groups, by currency.'}
      </p>
      <div className={`grid gap-3 ${currencyTotals.size > 1 ? 'md:grid-cols-2' : ''}`}>
        {currencyTotals.size === 0 ? (
          <Card>
            <CardContent className="p-4 text-sm text-slate-600">Your balances will appear here when you create a group.</CardContent>
          </Card>
        ) : (
          Array.from(currencyTotals.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([currency, { owed, owe }]) => {
            const net = owed - owe;
            return (
              <section aria-label={`${currency} balances`} key={currency} className="overflow-hidden rounded-xl border bg-white shadow-sm">
                <div className="flex items-center justify-between gap-2 border-b bg-slate-100/70 px-4 py-2.5">
                  <h3 className="text-xs font-semibold tracking-wide text-slate-600">{currency}</h3>
                  <span className="text-xs text-slate-500">Base currency</span>
                </div>
                <dl className="grid grid-cols-3">
                  <div className="min-w-0 border-r px-2.5 py-3 sm:px-3 sm:py-4 lg:p-5">
                    <dt className="flex items-center gap-1.5 text-xs lg:text-sm text-slate-600">
                      <ArrowDownLeft className="hidden sm:block h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                      You're owed
                    </dt>
                    <dd className="mt-1 text-base sm:text-xl lg:text-2xl font-semibold tabular-nums break-words text-emerald-700">
                      {formatBalance(owed, currency)}
                    </dd>
                  </div>
                  <div className="min-w-0 px-2.5 py-3 sm:px-3 sm:py-4 lg:p-5">
                    <dt className="flex items-center gap-1.5 text-xs lg:text-sm text-slate-600">
                      <ArrowUpRight className="hidden sm:block h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
                      You owe
                    </dt>
                    <dd className="mt-1 text-base sm:text-xl lg:text-2xl font-semibold tabular-nums break-words text-red-700">
                      {formatBalance(owe, currency)}
                    </dd>
                  </div>
                  <div className="min-w-0 border-l bg-slate-50 px-2.5 py-3 sm:px-3 sm:py-4 lg:p-5">
                    <dt className="text-xs lg:text-sm text-slate-600">Net balance</dt>
                    <dd className={`mt-1 text-base sm:text-xl lg:text-2xl font-bold tabular-nums break-words ${net > 0 ? 'text-emerald-700' : net < 0 ? 'text-red-700' : 'text-slate-900'}`}>
                      <span>{formatBalance(net, currency)}</span>
                      <span className="block text-xs font-normal text-slate-500 mt-0.5">
                        {net > 0 ? 'In your favor' : net < 0 ? 'To pay overall' : 'Even overall'}
                      </span>
                    </dd>
                  </div>
                </dl>
              </section>
            );
          })
        )}
      </div>
    </section>
  );
}

export default function Dashboard() {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<BalanceFilter>('all');
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    api
      .getGroups()
      .then((res) => {
        if (active) setGroups(res.groups);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [loadAttempt]);

  const activeCount = groups.filter((group) => !group.archived_at).length;
  const archivedCount = groups.length - activeCount;
  const scopedGroups = groups.filter((group) => scope === 'archived' ? !!group.archived_at : !group.archived_at);
  const switchScope = (next: 'active' | 'archived') => {
    setScope(next);
    setFilter('all');
    setSearch('');
  };
  const query = search.trim().toLocaleLowerCase();
  const visibleGroups = scopedGroups.filter((group) => {
    const matchesSearch = !query || [group.name, group.description || ''].some((text) => text.toLocaleLowerCase().includes(query));
    const balance = balanceInCents(group);
    const matchesFilter =
      filter === 'all' ||
      (filter === 'owe' && balance < 0) ||
      (filter === 'owed' && balance > 0) ||
      (filter === 'settled' && balance === 0);
    return matchesSearch && matchesFilter;
  });

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />

      <main className="max-w-5xl mx-auto px-4 sm:px-6 pt-6 pb-10 sm:pt-9">
        <div className="mb-5 sm:mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">Dashboard</h1>
          <p className="text-sm text-slate-600 mt-1">Track your shared expenses and settle up with your groups.</p>
        </div>

        {loading ? (
          <div role="status">
            <span className="sr-only">Loading your groups</span>
            <LoadingSpinner className="min-h-[40vh]" />
          </div>
        ) : error ? (
          <Card>
            <CardContent className="p-6 sm:p-8 text-center">
              <div role="alert">
                <AlertCircle className="h-8 w-8 mx-auto mb-3 text-slate-500" aria-hidden="true" />
                <h2 className="font-semibold text-slate-900">Could not load your groups</h2>
                <p className="text-sm text-slate-600 mt-1">Check your connection and try again.</p>
              </div>
              <Button variant="outline" className="mt-4" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
                Try again
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            <BalanceOverview groups={groups} />

            <section aria-labelledby="your-groups">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div>
                  <h2 id="your-groups" className="text-xl font-bold tracking-tight text-slate-900">Your Groups</h2>
                  <p className="text-sm text-slate-500">
                    {groups.length === 0 ? 'Start sharing expenses with friends.' : `${scopedGroups.length} ${scope} group${scopedGroups.length === 1 ? '' : 's'}`}
                  </p>
                </div>
                <Button onClick={() => navigate('/groups/new')} className="shrink-0 gap-2 h-11">
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  New Group
                </Button>
              </div>

              {groups.length > 0 && (
                <div className="mb-4 flex max-w-full w-fit rounded-lg border bg-slate-100 p-1 gap-1" role="group" aria-label="Group visibility">
                  {([
                    ['active', `Active (${activeCount})`],
                    ['archived', `Archived (${archivedCount})`],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={scope === value}
                      onClick={() => switchScope(value)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${scope === value ? 'bg-white shadow-sm text-slate-900' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      {value === 'archived' && <Archive className="h-4 w-4" aria-hidden="true" />}
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {groups.length === 0 ? (
                <Card>
                  <EmptyState
                    title="No groups yet"
                    description="Create your first group to start splitting expenses with friends!"
                    action={<Button onClick={() => navigate('/groups/new')}>Create Your First Group</Button>}
                  />
                </Card>
              ) : scopedGroups.length === 0 ? (
                <Card>
                  <EmptyState
                    title={scope === 'active' ? 'No active groups' : 'No archived groups'}
                    description={scope === 'active' ? 'Your archived groups are still available to review or settle up.' : 'Groups archived by their owner will appear here.'}
                    action={
                      <Button variant="outline" onClick={() => switchScope(scope === 'active' ? 'archived' : 'active')}>
                        {scope === 'active' ? 'View archived groups' : 'View active groups'}
                      </Button>
                    }
                  />
                </Card>
              ) : (
                <>
                  <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="relative w-full sm:max-w-sm">
                      <Search className="h-4 w-4 text-slate-400 absolute top-1/2 left-3 -translate-y-1/2 pointer-events-none" aria-hidden="true" />
                      <Input
                        type="search"
                        aria-label="Search groups"
                        placeholder="Search by name or description"
                        className="h-11 bg-white pl-9"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5 sm:gap-2" role="group" aria-label="Filter by balance">
                      {filters.map(({ value, label }) => (
                        <Button
                          key={value}
                          variant={filter === value ? 'default' : 'outline'}
                          size="sm"
                          className="rounded-full px-2.5 sm:px-3"
                          aria-pressed={filter === value}
                          onClick={() => setFilter(value)}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>

                  {(query || filter !== 'all') && (
                    <p className="mb-3 text-sm text-slate-600" role="status">
                      Showing {visibleGroups.length} of {scopedGroups.length} {scope} groups
                    </p>
                  )}

                  {visibleGroups.length === 0 ? (
                    <Card>
                      <EmptyState
                        title="No matching groups"
                        description="Try a different search or balance filter."
                        action={
                          <Button variant="outline" onClick={() => { setSearch(''); setFilter('all'); }}>
                            Clear filters
                          </Button>
                        }
                      />
                    </Card>
                  ) : (
                    <ul className="grid gap-3 sm:grid-cols-2">
                      {visibleGroups.map((group) => {
                        const balance = balanceInCents(group);
                        const currency = group.base_currency || 'SGD';
                        return (
                          <li key={group.id} className="min-w-0">
                            <Link
                              to={`/groups/${group.id}`}
                              className="flex flex-col h-full rounded-xl border bg-white p-4 shadow-sm transition hover:border-slate-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 group"
                            >
                              <div className="min-w-0 flex items-start gap-3">
                                <div className="h-10 w-10 rounded-lg bg-slate-100 flex items-center justify-center shrink-0 text-slate-600">
                                  {group.archived_at ? <Archive className="h-5 w-5" aria-hidden="true" /> : <Users className="h-5 w-5" aria-hidden="true" />}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <h3 className="font-semibold text-slate-900 break-words leading-tight">{group.name}</h3>
                                  <p className="text-sm text-slate-500 mt-1">
                                    {group.member_count} member{Number(group.member_count) !== 1 ? 's' : ''}
                                    {group.archived_at && ' · Archived'}
                                  </p>
                                  {group.description && (
                                    <p className="mt-2 line-clamp-2 break-words text-sm text-slate-600">{group.description}</p>
                                  )}
                                </div>
                                <ChevronRight className="h-5 w-5 text-slate-400 shrink-0 group-hover:text-slate-900" aria-hidden="true" />
                              </div>

                              <div className="mt-auto pt-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                                  <span className="rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-600">{currency}</span>
                                  <div className={`text-right min-w-0 ${balance > 0 ? 'text-emerald-700' : balance < 0 ? 'text-red-700' : 'text-slate-600'}`}>
                                    <span className="block text-xs font-medium">
                                      {balance > 0 ? "You're owed" : balance < 0 ? 'You owe' : 'Settled up'}
                                    </span>
                                    <span className="block font-semibold tabular-nums break-words">{formatBalance(balance, currency)}</span>
                                  </div>
                                </div>
                              </div>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
