import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, UsersRound, X } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { SUPPORTED_CURRENCIES } from '@/lib/currencies';
import { useMemberSearch, type SearchUser } from '@/hooks/use-member-search';
import MemberSearchResults from '@/components/MemberSearchResults';

export default function NewGroup() {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [baseCurrency, setBaseCurrency] = useState('SGD');
  const [multiCurrency, setMultiCurrency] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<SearchUser[]>([]);
  const { status, users, retry } = useMemberSearch(memberSearch);
  const memberResults = users.filter((user) => !selectedMembers.some((selected) => selected.id === user.id));
  const navigate = useNavigate();

  const addMember = (user: SearchUser) => {
    setSelectedMembers((prev) => prev.some((selected) => selected.id === user.id) ? prev : [...prev, user]);
    setMemberSearch('');
  };

  const removeMember = (id: number) => {
    setSelectedMembers((prev) => prev.filter((user) => user.id !== id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || loading) return;
    setError('');
    setLoading(true);
    try {
      await api.createGroup({
        name: name.trim(),
        description: description.trim() || undefined,
        memberIds: selectedMembers.map((m) => m.id),
        baseCurrency,
        multiCurrency,
      });
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t create the group. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const memberCount = selectedMembers.length + 1;
  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <main className="max-w-2xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <Button variant="ghost" size="sm" className="mb-3 -ml-2 gap-2 text-gray-600" onClick={() => navigate('/dashboard')} disabled={loading}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to groups
        </Button>
        <Card>
          <CardHeader className="p-4 sm:p-6">
            <CardTitle>Create Group</CardTitle>
            <CardDescription>Start a group to split expenses with friends, roommates, or travel buddies.</CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
            <form onSubmit={handleSubmit} className="space-y-6" aria-busy={loading}>
              {error && <div role="alert" className="p-3 text-sm text-red-700 bg-red-50 rounded-md border border-red-200">{error}</div>}
              <fieldset className="space-y-4" disabled={loading}>
                <legend className="text-xs font-semibold tracking-wide uppercase text-gray-500 mb-3">Group details</legend>
                <div className="space-y-2">
                  <label htmlFor="group-name" className="text-sm font-medium">Group Name *</label>
                  <Input id="group-name" placeholder="e.g. Trip to Bali" value={name} onChange={(e) => setName(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <label htmlFor="group-description" className="text-sm font-medium">Description (optional)</label>
                  <Input id="group-description" placeholder="e.g. Bali trip in June" value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
              </fieldset>
              <fieldset className="space-y-4 border-t pt-4" disabled={loading}>
                <legend className="text-xs font-semibold tracking-wide uppercase text-gray-500 pr-3">Currency settings</legend>
                <div className="space-y-2">
                  <label htmlFor="group-currency" className="text-sm font-medium">Base Currency</label>
                  <select
                    id="group-currency"
                    aria-describedby="group-currency-help"
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={baseCurrency}
                    onChange={(e) => setBaseCurrency(e.target.value)}
                  >
                    {SUPPORTED_CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name} ({c.symbol})</option>)}
                  </select>
                  <p id="group-currency-help" className="text-xs text-gray-500">Balances, spending totals and settlements use this currency. Choose it before recording expenses.</p>
                </div>
                <label className="flex items-start gap-3 rounded-lg border bg-gray-50 p-3 cursor-pointer">
                  <input type="checkbox" role="switch" checked={multiCurrency} onChange={(e) => setMultiCurrency(e.target.checked)} className="peer sr-only" aria-labelledby="group-multi-currency-label" aria-describedby="group-multi-currency-help" />
                  <span aria-hidden="true" className={`relative inline-flex h-6 w-11 mt-0.5 shrink-0 rounded-full transition-colors border-2 border-transparent peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 ${multiCurrency ? 'bg-primary' : 'bg-gray-300'}`}>
                    <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${multiCurrency ? 'translate-x-5' : 'translate-x-0'}`} />
                  </span>
                  <span className="min-w-0">
                    <span id="group-multi-currency-label" className="block text-sm font-medium">Multi-currency expenses</span>
                    <span id="group-multi-currency-help" className="block text-xs text-gray-500 mt-1">Allow bills in different currencies, while keeping the group's balances in {baseCurrency}. Useful for trips abroad.</span>
                  </span>
                </label>
              </fieldset>
              <fieldset className="space-y-3 border-t pt-4" disabled={loading}>
                <legend className="text-xs font-semibold tracking-wide uppercase text-gray-500 pr-3">Group members</legend>
                <div className="flex items-center gap-2">
                  <UsersRound className="w-5 h-5 text-gray-500" aria-hidden="true" />
                  <div>
                    <p className="text-sm font-medium" aria-live="polite">{memberCount} {memberCount === 1 ? 'member' : 'members'} including you</p>
                    <p className="text-xs text-gray-500">You are automatically included. You can add others later.</p>
                  </div>
                </div>
                {selectedMembers.length > 0 && (
                  <ul className="flex flex-wrap gap-2" aria-label="Selected members">
                    {selectedMembers.map((member) => (
                      <li key={member.id} className="flex items-center gap-1 pl-2 bg-gray-100 text-sm rounded-md min-w-0">
                        <Check className="h-3.5 w-3.5 text-green-700 shrink-0" aria-hidden="true" />
                        <span className="break-words min-w-0">{member.name}</span>
                        <button type="button" className="h-9 w-9 shrink-0 grid place-items-center rounded-md hover:bg-gray-200 text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => removeMember(member.id)} aria-label={`Remove ${member.name}`}>
                          <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="space-y-2">
                  <label htmlFor="group-member-search" className="text-sm font-medium">Add Members (optional)</label>
                  <Input id="group-member-search" type="search" placeholder="Search members to add..." value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} autoComplete="off" />
                  <p className="text-xs text-gray-500">Search by name or email to find existing SplitEasy users.</p>
                </div>
                {memberSearch.trim() && <MemberSearchResults status={status} results={memberResults} onSelect={addMember} onRetry={retry} hasExcludedResults={users.length > 0} disabled={loading} />}
              </fieldset>
              <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t">
                <Button type="submit" disabled={loading || !name.trim()}>{loading ? 'Creating...' : 'Create Group'}</Button>
                <Button type="button" variant="outline" onClick={() => navigate('/dashboard')} disabled={loading}>Cancel</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
