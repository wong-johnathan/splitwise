import { Plus, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { SearchUser } from '@/hooks/use-member-search';

interface Props {
  status: 'idle' | 'searching' | 'success' | 'error';
  results: SearchUser[];
  onSelect: (user: SearchUser) => void;
  onRetry: () => void;
  disabled?: boolean;
  addingId?: number | null;
  hasExcludedResults?: boolean;
}

export default function MemberSearchResults({ status, results, onSelect, onRetry, disabled, addingId, hasExcludedResults }: Props) {
  return (
    <div className="rounded-md border divide-y max-h-52 overflow-y-auto" aria-busy={status === 'searching'}>
      {status === 'idle' && <p className="p-3 text-sm text-gray-500 text-center">Type to search users</p>}
      {status === 'searching' && <p role="status" className="p-3 text-sm text-gray-500 text-center">Searching...</p>}
      {status === 'error' && (
        <div className="p-3 text-center space-y-1">
          <p role="alert" className="text-sm text-red-700">Couldn’t search users. Please try again.</p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={disabled}>Retry search</Button>
        </div>
      )}
      {status === 'success' && (results.length === 0 ? (
        <p role="status" className="p-3 text-sm text-gray-500 text-center">
          {hasExcludedResults ? 'Everyone found is already included' : 'No users found'}
        </p>
      ) : results.map((user) => (
        <button
          key={user.id}
          type="button"
          className="w-full flex items-center gap-3 px-3 py-2.5 hover:bg-gray-50 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 disabled:cursor-not-allowed"
          onClick={() => onSelect(user)}
          disabled={disabled}
        >
          <span aria-hidden="true" className="h-9 w-9 shrink-0 rounded-full bg-gray-100 grid place-items-center text-gray-500"><UserRound className="w-4 h-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium break-words">{user.name}</span>
            <span className="block text-xs text-gray-500 break-words">{user.email}</span>
          </span>
          {addingId === user.id ? <span className="text-xs text-gray-500 shrink-0">Adding...</span> : <Plus aria-hidden="true" className="w-4 h-4 shrink-0 text-primary" />}
        </button>
      )))}
    </div>
  );
}
