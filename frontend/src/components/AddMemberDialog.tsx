import { useState } from 'react';
import { api, ApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useMemberSearch } from '@/hooks/use-member-search';
import MemberSearchResults from '@/components/MemberSearchResults';

interface AddMemberDialogProps {
  groupId: number;
  existingMemberIds?: number[];
  onClose: () => void;
  onAdded: () => void;
}

export default function AddMemberDialog({ groupId, existingMemberIds = [], onClose, onAdded }: AddMemberDialogProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState<number | null>(null);
  const { status, users, retry } = useMemberSearch(searchQuery);
  const results = users.filter((user) => !existingMemberIds.includes(user.id));
  const isAdding = adding !== null;
  const close = () => { if (!isAdding) onClose(); };

  const handleAdd = async (userId: number) => {
    if (isAdding) return;
    setAdding(userId);
    setAddError('');
    try {
      await api.addGroupMember(groupId, userId);
      onAdded();
      onClose();
    } catch (err) {
      setAddError(err instanceof ApiError ? err.message : 'Couldn’t add this member. Please try again.');
      setAdding(null);
    }
  };

  return (
    <Dialog open onClose={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add Member</DialogTitle>
          <p className="text-sm text-gray-500">Find someone with a SplitEasy account to add to this group.</p>
        </DialogHeader>
        <label htmlFor="add-member-search" className="sr-only">Search by name or email</label>
        <Input
          id="add-member-search"
          type="search"
          placeholder="Search by name or email..."
          value={searchQuery}
          onChange={(e) => { setSearchQuery(e.target.value); setAddError(''); }}
          disabled={isAdding}
          autoFocus
          autoComplete="off"
        />
        {addError && <p role="alert" className="mt-2 text-sm text-red-700">{addError}</p>}
        <div className="mt-3">
          <MemberSearchResults
            status={status}
            results={results}
            onSelect={(user) => handleAdd(user.id)}
            onRetry={retry}
            hasExcludedResults={users.length > 0}
            disabled={isAdding}
            addingId={adding}
          />
        </div>
        <div className="mt-4 flex justify-end">
          <Button variant="outline" onClick={close} disabled={isAdding}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
