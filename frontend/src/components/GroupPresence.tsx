import type { ConnectionStatus, GroupActivity, PresenceMember } from '@/hooks/use-realtime';

const ACTIVITY_LABELS: Record<GroupActivity['kind'], string> = {
  viewing: 'Viewing group',
  adding_expense: 'Adding expense',
  editing_expense: 'Editing expense',
  deleting_expense: 'Removing expense',
  recording_payment: 'Recording settlement',
  editing_payment: 'Editing settlement',
  deleting_payment: 'Removing settlement',
};

export function activityLabel(activity: GroupActivity) {
  return ACTIVITY_LABELS[activity.kind];
}

interface GroupPresenceProps {
  connectionStatus: ConnectionStatus;
  onlineMembers: PresenceMember[];
  currentUserId?: number;
}

function getInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('') || '?';
}

/** A live, ephemeral roster. It shows only presence and activity labels, not drafts. */
export function GroupPresence({ connectionStatus, onlineMembers, currentUserId }: GroupPresenceProps) {
  const connected = connectionStatus === 'connected';
  const statusText = connected ? `${onlineMembers.length} online`
    : connectionStatus === 'connecting' ? 'Connecting to live updates…' : 'Live updates offline';
  const dotColor = connected ? 'bg-emerald-600' : connectionStatus === 'connecting' ? 'bg-amber-500' : 'bg-slate-400';
  const overflow = connected && onlineMembers.length > 6;

  return (
    <section aria-label="Live group presence" className="min-w-0 rounded-lg border bg-card px-3 py-2.5">
      <div className="flex items-center gap-2 flex-wrap text-xs sm:text-sm">
        <span className={`h-2 w-2 rounded-full shrink-0 ${dotColor}`} aria-hidden="true" />
        <span className="font-medium text-slate-700" aria-live="polite">{statusText}</span>
        {overflow && <span className="ml-auto text-slate-500">Scroll to see everyone</span>}
        {!connected && (
          <span className="text-slate-500">
            {connectionStatus === 'offline' ? 'Live changes may be delayed.' : 'Waiting for the group connection.'}
          </span>
        )}
      </div>

      {connected && onlineMembers.length > 0 && (
        <ul
          aria-label="Online group members"
          className={`mt-2 flex flex-wrap gap-1.5 ${overflow ? 'max-h-40 overflow-y-auto pr-1' : ''}`}
          tabIndex={overflow ? 0 : undefined}
        >
          {onlineMembers.map(member => {
            const labels = [...new Set(member.activities.map(activityLabel))];
            return (
              <li key={member.userId} className="flex max-w-full min-w-0 items-center gap-2 rounded-md border bg-slate-50 py-1.5 px-2">
                <span aria-hidden="true" className="h-7 w-7 shrink-0 rounded-full bg-slate-100 flex items-center justify-center text-xs font-semibold text-slate-700">
                  {getInitials(member.name)}
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900 break-words line-clamp-2" title={member.name}>
                    {member.name}{member.userId === currentUserId && ' (you)'}
                  </p>
                  <p className="text-xs text-slate-500 break-words">{labels.length ? labels.join(' · ') : 'Online'}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default GroupPresence;
