import { useState } from 'react';
import { Bell, CheckCircle2 } from 'lucide-react';
import { remindersApi } from '@/api/reminders';
import { ApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface ReminderControlsProps {
  groupId: number;
  recipientId: number;
  recipientName: string;
}

/** Display alongside a suggested payment owed to the signed-in person. */
export default function ReminderControls({ groupId, recipientId, recipientName }: ReminderControlsProps) {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const close = () => {
    if (!submitting) {
      setOpen(false);
      setError('');
    }
  };

  const send = async () => {
    if (submitting || sent) return;
    setSubmitting(true);
    setError('');
    try {
      await remindersApi.send(groupId, recipientId);
      setSent(true);
      setOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send reminder. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1 min-w-0">
      {sent ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <CheckCircle2 size={14} aria-hidden="true" /> Reminder sent
        </span>
      ) : (
        <Button
          type="button" variant="outline" size="sm"
          onClick={() => { setError(''); setOpen(true); }}
          aria-label={`Remind ${recipientName}`}
          className="gap-1.5 text-xs"
        >
          <Bell size={14} aria-hidden="true" /> Remind
        </Button>
      )}
      <Dialog open={open} onClose={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remind {recipientName}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-600 break-words">
            Send an in-app payment reminder based on the current suggested payment in this group.
            {recipientName} will receive it in their SplitEasy inbox only if they opted in.
            No email or external message will be sent.
          </p>
          <p className="mt-3 text-xs text-slate-500">One reminder per member and group every 24 hours.</p>
          {error && <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={submitting} onClick={close}>Cancel</Button>
            <Button type="button" disabled={submitting} onClick={send} className="gap-1.5">
              <Bell size={16} aria-hidden="true" /> {submitting ? 'Sending…' : 'Send reminder'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
