import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { remindersApi } from '@/api/reminders';
import { ApiError } from '@/api/client';
import ReminderControls from '../ReminderControls';

vi.mock('@/api/reminders', () => ({ remindersApi: { send: vi.fn() } }));
const props = { groupId: 8, recipientId: 3, recipientName: 'Bob' };
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe('Payment reminder control', () => {
  it('requires a deliberate send and confirms the in-app reminder', async () => {
    vi.mocked(remindersApi.send).mockResolvedValue({
      reminder: { id: 1, amount: 15, currency: 'SGD', sentAt: '2026-12-03T01:00:00Z' },
    });
    render(<ReminderControls {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remind Bob' }));
    expect(remindersApi.send).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/in-app/i);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send reminder' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Reminder sent');
    expect(remindersApi.send).toHaveBeenCalledWith(8, 3);
  });

  it('shows recipient opt-out or cooldown failures without pretending the reminder was sent', async () => {
    vi.mocked(remindersApi.send).mockRejectedValue(new ApiError('This member has not enabled in-app payment reminders', 409));
    render(<ReminderControls {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remind Bob' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Send reminder' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('not enabled');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
