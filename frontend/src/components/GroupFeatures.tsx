import { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Copy, Link2 } from 'lucide-react';
import { ApiError } from '@/api/client';
import { groupFeaturesApi } from '@/api/group-features';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/utils';

interface Props {
  groupId: number;
  archivedAt?: string | null;
  isOwner: boolean;
  onChanged: () => void;
}
type Action = 'create' | 'replace' | 'revoke' | 'archive' | 'restore';
const confirmation = {
  replace: { title: 'Replace invite link?', description: 'The existing invitation will immediately stop working. Share the new link instead.', label: 'Replace invitation' },
  revoke: { title: 'Revoke invite link?', description: 'Anyone who has not yet joined will need a new invitation. Current members are not affected.', label: 'Revoke invitation' },
  archive: { title: 'Archive this group?', description: 'The group moves to Archived for everyone. Existing expenses, payments and balances stay intact and can still be viewed or settled. Invite links are revoked and recurring expenses are paused. Restore the group at any time; resume recurring expenses manually.', label: 'Confirm archive' },
} as const;

export default function GroupFeatures({ groupId, archivedAt, isOwner, onChanged }: Props) {
  const [currentArchivedAt, setCurrentArchivedAt] = useState(archivedAt ?? null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [inviteLoading, setInviteLoading] = useState(true);
  const [inviteLoadError, setInviteLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<Action | null>(null);
  const [confirm, setConfirm] = useState<keyof typeof confirmation | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const linkInput = useRef<HTMLInputElement>(null);
  const archived = !!currentArchivedAt;
  const activeInvite = expiresAt !== null && new Date(expiresAt).getTime() > Date.now();

  useEffect(() => { setCurrentArchivedAt(archivedAt ?? null); }, [archivedAt, groupId]);
  useEffect(() => {
    setLink('');
    setExpiresAt(null);
    setStatus('');
    setInviteLoadError('');
    if (!isOwner || archived) { setInviteLoading(false); return; }
    let active = true;
    setInviteLoading(true);
    groupFeaturesApi.getInviteStatus(groupId)
      .then((result) => { if (active) setExpiresAt(result.expiresAt); })
      .catch(() => { if (active) setInviteLoadError('Could not check invitation status.'); })
      .finally(() => { if (active) setInviteLoading(false); });
    return () => { active = false; };
  }, [groupId, isOwner, archived, attempt]);

  const runAction = async (action: Action) => {
    if (pending) return;
    setPending(action);
    setError('');
    setStatus('');
    try {
      if (action === 'create' || action === 'replace') {
        const result = await groupFeaturesApi.createInvite(groupId);
        setExpiresAt(result.expiresAt);
        setLink(`${window.location.origin}/join/${result.token}`);
        setStatus('Invite created. Copy the link and share it with the people you want to join.');
      } else if (action === 'revoke') {
        await groupFeaturesApi.revokeInvite(groupId);
        setExpiresAt(null);
        setLink('');
        setStatus('Invite revoked.');
      } else {
        const result = await groupFeaturesApi.setArchived(groupId, action === 'archive');
        setCurrentArchivedAt(result.archivedAt);
        setLink('');
        setExpiresAt(null);
        onChanged();
      }
      setConfirm(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not complete this action. Please try again.');
    } finally {
      setPending(null);
    }
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setStatus('Link copied.');
    } catch {
      linkInput.current?.focus();
      linkInput.current?.select();
      setStatus('Select and copy the link manually.');
    }
  };
  if (!isOwner) {
    return archived ? <p className="text-sm text-slate-600">This group is archived. The group owner can restore it.</p> : null;
  }

  return (
    <div className="space-y-5" aria-busy={pending !== null}>
      {!archived && (
        <section className="rounded-xl border bg-slate-50 p-3 sm:p-4 space-y-3" aria-label="Invite link settings">
          <div className="flex items-start gap-2">
            <Link2 className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h3 className="font-semibold text-sm text-slate-900">Invite by link</h3>
              <p className="text-xs text-slate-600 mt-1">Anyone with an active link can join after signing in. Share privately with people you trust. Links expire after 7 days.</p>
            </div>
          </div>
          {inviteLoading ? <p className="text-sm text-slate-600">Checking invitation…</p> : inviteLoadError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-red-700">{inviteLoadError}</p>
              <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)} disabled={!!pending}>Retry</Button>
            </div>
          ) : !activeInvite ? (
            <Button size="sm" onClick={() => runAction('create')} disabled={!!pending}>{pending === 'create' ? 'Creating…' : 'Create invite link'}</Button>
          ) : (
            <>
              <p className="text-xs text-slate-600">Active until {formatDateTime(expiresAt!)}</p>
              {link ? (
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input ref={linkInput} className="min-w-0 bg-white" aria-label="Invite link" readOnly value={link} onFocus={(e) => e.target.select()} />
                  <Button variant="outline" className="gap-2 shrink-0" onClick={copyLink} disabled={!!pending}><Copy className="w-4 h-4" aria-hidden="true" />Copy link</Button>
                </div>
              ) : <p className="text-xs text-slate-600">For privacy the original link is not stored. Create a replacement if you need a new copy.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => { setError(''); setConfirm('replace'); }} disabled={!!pending}>Replace link</Button>
                <Button variant="outline" size="sm" onClick={() => { setError(''); setConfirm('revoke'); }} disabled={!!pending}>Revoke link</Button>
              </div>
            </>
          )}
        </section>
      )}
      <section className="rounded-xl border bg-slate-50 p-3 sm:p-4 space-y-3" aria-label="Archive settings">
        <div className="flex items-start gap-2">
          {archived ? <ArchiveRestore className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" /> : <Archive className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />}
          <div className="min-w-0">
            <h3 className="font-semibold text-sm text-slate-900">{archived ? 'Archived group' : 'Archive group'}</h3>
            <p className="mt-1 text-xs text-slate-600">{archived ? 'This group is archived for everyone. Restore it to show it among active groups again. Recurring expenses stay paused until resumed.' : 'Move finished groups to Archived for everyone without deleting history or losing balances.'}</p>
          </div>
        </div>
        {archived ? (
          <Button variant="outline" size="sm" disabled={!!pending} onClick={() => runAction('restore')}>{pending === 'restore' ? 'Restoring…' : 'Restore group'}</Button>
        ) : <Button variant="outline" size="sm" disabled={!!pending} onClick={() => { setError(''); setConfirm('archive'); }}>Archive group</Button>}
      </section>
      {status && <p role="status" className="text-sm text-green-800">{status}</p>}
      {error && !confirm && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {confirm && (
        <Dialog open onClose={() => { if (!pending) { setConfirm(null); setError(''); } }}>
          <DialogContent>
            <DialogHeader><DialogTitle>{confirmation[confirm].title}</DialogTitle></DialogHeader>
            <p className="text-sm text-slate-600 leading-relaxed">{confirmation[confirm].description}</p>
            {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-5">
              <Button variant="outline" disabled={!!pending} onClick={() => { setConfirm(null); setError(''); }}>Cancel</Button>
              <Button onClick={() => runAction(confirm)} disabled={!!pending}>{pending ? 'Working…' : confirmation[confirm].label}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
