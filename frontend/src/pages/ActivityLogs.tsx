import { useParams, Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { ArrowLeft, Search, ReceiptText, ArrowRightLeft } from 'lucide-react';
import { api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { LoadingSpinner } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime, formatRelativeTime } from '@/lib/utils';

interface ActivityLog {
  id: number;
  actor_name: string;
  action_type: 'created' | 'updated' | 'deleted';
  entity_type: 'expense' | 'payment';
  description: string;
  created_at: string;
}

const LOG_LIMIT = 200;
const actionStyles = {
  created: 'bg-green-100 text-green-800',
  updated: 'bg-blue-100 text-blue-800',
  deleted: 'bg-red-100 text-red-800',
};

export default function ActivityLogsPage() {
  const { groupId } = useParams<{ groupId: string }>();
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [groupName, setGroupName] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('all');
  const [entity, setEntity] = useState('all');

  const gid = Number(groupId);
  const validId = Number.isSafeInteger(gid) && gid > 0;

  useEffect(() => {
    if (!validId) return;
    let active = true;
    setLoading(true);
    setError('');
    setGroupName('');
    setLogs([]);
    Promise.all([
      api.getActivityLogs(gid, LOG_LIMIT),
      api.getGroup(gid),
    ])
      .then(([logData, groupData]) => {
        if (!active) return;
        setLogs(logData.activityLogs);
        setGroupName(groupData.group.name);
      })
      .catch(() => {
        if (active) setError('Couldn’t load group activity. Please try again.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [gid, validId, attempt]);

  const query = search.trim().toLowerCase();
  const hasFilters = !!query || action !== 'all' || entity !== 'all';
  const visibleLogs = logs.filter((log) => (
    (action === 'all' || log.action_type === action) &&
    (entity === 'all' || log.entity_type === entity) &&
    (!query || `${log.actor_name} ${log.description} ${log.action_type} ${log.entity_type}`.toLowerCase().includes(query))
  ));
  const clearFilters = () => { setSearch(''); setAction('all'); setEntity('all'); };

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="max-w-4xl mx-auto px-3 sm:px-4 py-4 sm:py-6">
        <Link to={validId ? `/groups/${gid}` : '/dashboard'} className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 mb-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" /> <span className="break-words">Back to {validId ? groupName || 'group' : 'groups'}</span>
        </Link>
        <header className="mb-5">
          <h1 className="text-xl sm:text-2xl font-bold">Activity Log</h1>
          <p className="mt-1 text-sm text-gray-600">See who added, changed or removed expenses and payments.</p>
        </header>
        {!validId ? (
          <Card><CardContent className="py-8"><p role="alert" className="text-sm text-red-700">This group link is invalid.</p></CardContent></Card>
        ) : loading ? (
          <LoadingSpinner className="min-h-[40vh]" />
        ) : error ? (
          <Card>
            <CardContent className="py-8 text-center space-y-3">
              <p role="alert" className="text-sm text-red-700">{error}</p>
              <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader className="p-4 sm:p-6 space-y-3">
              <div>
                <CardTitle className="text-lg">Recent changes</CardTitle>
                {logs.length === LOG_LIMIT && <p className="mt-1 text-xs text-gray-500">Showing the latest {LOG_LIMIT} changes.</p>}
              </div>
              {logs.length > 0 && (
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="h-4 w-4 text-gray-400 absolute left-3 top-3" aria-hidden="true" />
                    <Input type="search" aria-label="Search activity" className="pl-9" placeholder="Search a person or change..." value={search} onChange={(e) => setSearch(e.target.value)} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-xs text-gray-600 font-medium space-y-1">
                      <span>Action</span>
                      <select className="block w-full rounded-md border border-input h-10 px-2 text-sm bg-background text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={action} onChange={(e) => setAction(e.target.value)}>
                        <option value="all">All actions</option>
                        <option value="created">Created</option>
                        <option value="updated">Updated</option>
                        <option value="deleted">Deleted</option>
                      </select>
                    </label>
                    <label className="block text-xs text-gray-600 font-medium space-y-1">
                      <span>Type</span>
                      <select className="block w-full rounded-md border border-input h-10 px-2 text-sm bg-background text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={entity} onChange={(e) => setEntity(e.target.value)}>
                        <option value="all">All types</option>
                        <option value="expense">Expenses</option>
                        <option value="payment">Payments</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-gray-600" aria-live="polite">Showing {visibleLogs.length} of {logs.length} changes</p>
                    {hasFilters && <Button type="button" size="sm" variant="ghost" className="text-primary" onClick={clearFilters}>Clear filters</Button>}
                  </div>
                </div>
              )}
            </CardHeader>
            <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
              {logs.length === 0 ? (
                <EmptyState title="No activity yet" description="Actions like creating, editing, or deleting expenses and payments will appear here." />
              ) : visibleLogs.length === 0 ? (
                <EmptyState title="No matching activity" description="Try changing your filters or searching for another person or change." />
              ) : (
                <ul className="divide-y divide-gray-100" aria-label="Activity changes">
                  {visibleLogs.map((log) => {
                    const Icon = log.entity_type === 'payment' ? ArrowRightLeft : ReceiptText;
                    return (
                      <li key={log.id} className="flex items-start gap-3 py-4 first:pt-0 last:pb-0">
                        <div className="w-9 h-9 rounded-lg grid place-items-center bg-gray-100 shrink-0 text-gray-500" aria-hidden="true"><Icon className="w-4 h-4" /></div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap gap-x-2 gap-y-1 items-center mb-1">
                            <span className={`text-xs font-medium px-2 py-0.5 rounded capitalize ${actionStyles[log.action_type] || 'bg-gray-100 text-gray-700'}`}>{log.action_type}</span>
                            <span className="text-xs text-gray-600 capitalize">{log.entity_type}</span>
                          </div>
                          <p className="text-sm break-words"><strong>{log.actor_name}</strong> {log.description}</p>
                          <time dateTime={log.created_at} title={formatDateTime(log.created_at)} className="block mt-1 text-xs text-gray-600">
                            {formatRelativeTime(log.created_at)} · {formatDateTime(log.created_at)}
                          </time>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
