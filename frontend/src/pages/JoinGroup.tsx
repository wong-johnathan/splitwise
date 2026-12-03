import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, UsersRound } from 'lucide-react';
import { ApiError } from '@/api/client';
import { groupFeaturesApi, type InvitePreview } from '@/api/group-features';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import Navbar from '@/components/layout/Navbar';
import { useAuth } from '@/hooks/use-auth';
import { formatDateTime } from '@/lib/utils';

export default function JoinGroup() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const validToken = /^[A-Za-z0-9_-]{43}$/.test(token);

  useEffect(() => {
    let active = true;
    setPreview(null);
    setError('');
    setInvalid(false);
    if (!validToken) {
      setError('This invitation is invalid. Ask the group owner for a new link.');
      setInvalid(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    groupFeaturesApi.previewInvite(token)
      .then((result) => { if (active) setPreview(result); })
      .catch((err) => {
        if (!active) return;
        setInvalid(err instanceof ApiError && err.status === 404);
        setError(err instanceof ApiError ? err.message : 'Could not load this invitation. Please try again.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, validToken, attempt]);

  const join = async () => {
    if (!preview || joining) return;
    if (preview.alreadyMember) { navigate(`/groups/${preview.groupId}`, { replace: true }); return; }
    setJoining(true);
    setError('');
    try {
      const result = await groupFeaturesApi.joinGroup(token);
      navigate(`/groups/${result.groupId}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) { setInvalid(true); setPreview(null); }
      setError(err instanceof ApiError ? err.message : 'Could not join the group. Please try again.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main className="mx-auto max-w-md px-4 py-10">
        <Card className="rounded-2xl">
          <CardHeader className="text-center">
            <span className="mx-auto mb-2 grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 text-primary" aria-hidden="true"><UsersRound className="w-7 h-7"/></span>
            <CardTitle>Group invitation</CardTitle>
            <CardDescription>Join a group on SplitEasy to share expenses and track balances.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-center" aria-busy={loading || joining}>
            {loading ? <p role="status" className="text-sm text-slate-600">Checking invitation…</p> : (
              <>
                {preview && <div className="rounded-xl border bg-slate-50 p-4">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-500">You’re invited to</p>
                  <h2 className="mt-1 font-semibold text-lg break-words text-slate-900">{preview.groupName}</h2>
                  <p className="mt-2 text-xs text-slate-600">{preview.alreadyMember ? 'You’re already a member of this group.' : `Invite valid until ${formatDateTime(preview.expiresAt)}.`}</p>
                </div>}
                {error && <p role="alert" className="rounded-lg border bg-red-50 text-red-700 p-3 text-sm">{error}</p>}
                {preview && <>
                  {!preview.alreadyMember && <p className="text-sm text-slate-600">You'll join as <strong>{user?.name ?? 'your signed-in account'}</strong>.</p>}
                  <Button className="w-full" onClick={join} disabled={joining}>{joining ? 'Joining…' : preview.alreadyMember ? 'Open group' : 'Join group'}</Button>
                </>}
                {error && !invalid && !preview && <Button className="w-full" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>}
                <Link to="/dashboard" className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"><ArrowLeft className="w-4 h-4" aria-hidden="true" />Back to groups</Link>
              </>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
