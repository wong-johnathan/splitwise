import { useEffect, useState } from 'react';
import { api } from '@/api/client';

export interface SearchUser {
  id: number;
  name: string;
  email: string;
}

type SearchState = {
  query: string;
  attempt: number;
  status: 'idle' | 'searching' | 'success' | 'error';
  users: SearchUser[];
};

/** Debounce live search, and never display results from an obsolete query. */
export function useMemberSearch(rawQuery: string) {
  const query = rawQuery.trim();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SearchState>({ query: '', attempt: 0, status: 'idle', users: [] });

  useEffect(() => {
    if (!query) {
      setState({ query: '', attempt, status: 'idle', users: [] });
      return;
    }
    let active = true;
    setState({ query, attempt, status: 'searching', users: [] });
    const timer = window.setTimeout(async () => {
      try {
        const data = await api.searchUsers(query);
        if (active) setState({ query, attempt, status: 'success', users: data.users });
      } catch {
        if (active) setState({ query, attempt, status: 'error', users: [] });
      }
    }, 300);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, attempt]);

  const current = !query
    ? { status: 'idle' as const, users: [] }
    : state.query === query && state.attempt === attempt
      ? state
      : { status: 'searching' as const, users: [] };
  return { status: current.status, users: current.users, retry: () => setAttempt((value) => value + 1) };
}
