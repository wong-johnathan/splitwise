import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import GroupPresence from '../GroupPresence';
import type { PresenceMember } from '@/hooks/use-realtime';

const onlineMembers: PresenceMember[] = [
  { userId: 1, name: 'Alicia Tan', activities: [{ kind: 'viewing' }, { kind: 'adding_expense' }] },
  { userId: 2, name: 'Sam Lee', activities: [
    { kind: 'editing_expense', transactionId: 8 },
    { kind: 'editing_expense', transactionId: 12 },
    { kind: 'deleting_payment', transactionId: 5 },
  ] },
];

describe('GroupPresence', () => {
  it('shows each online member once with human readable activities and identifies the current user', () => {
    render(<GroupPresence connectionStatus="connected" onlineMembers={onlineMembers} currentUserId={1} />);
    const region = screen.getByRole('region', { name: 'Live group presence' });
    expect(within(region).getByText('2 online')).toBeInTheDocument();
    const members = within(region).getAllByRole('listitem');
    expect(members).toHaveLength(2);
    expect(members[0]).toHaveTextContent('Alicia Tan (you)');
    expect(members[0]).toHaveTextContent('Viewing group');
    expect(members[0]).toHaveTextContent('Adding expense');
    expect(members[1]).toHaveTextContent('Sam Lee');
    expect(members[1]).toHaveTextContent('Editing expense');
    expect(members[1]).toHaveTextContent('Removing settlement');
    expect(members[1].textContent?.match(/Editing expense/g)).toHaveLength(1);
  });

  it('explains offline and connecting states without showing a stale roster', () => {
    const { rerender } = render(<GroupPresence connectionStatus="offline" onlineMembers={onlineMembers} currentUserId={1} />);
    expect(screen.getByText('Live updates offline')).toBeInTheDocument();
    expect(screen.queryByText('Alicia Tan')).not.toBeInTheDocument();
    rerender(<GroupPresence connectionStatus="connecting" onlineMembers={onlineMembers} />);
    expect(screen.getByText('Connecting to live updates…')).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    rerender(<GroupPresence connectionStatus="connected" onlineMembers={[]} />);
    expect(screen.getByText('0 online')).toBeInTheDocument();
  });
});
