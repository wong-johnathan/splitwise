import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Reminders from '../Reminders';
import { remindersApi, REMINDERS_CHANGED_EVENT } from '@/api/reminders';

vi.mock('@/components/layout/Navbar', () => ({ default: () => <nav>SplitEasy</nav> }));
vi.mock('@/api/reminders', async () => ({
  remindersApi: {
    getInbox: vi.fn(), updatePreference: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn(),
  },
  REMINDERS_CHANGED_EVENT: 'spliteasy:reminders-changed',
  notifyRemindersChanged: () => window.dispatchEvent(new Event('spliteasy:reminders-changed')),
}));

const reminder = {
  id: 5, groupId: 9, groupName: 'Holiday trip', senderName: 'Bob', amount: 30,
  currency: 'EUR', sentAt: '2026-12-03T01:00:00Z', readAt: null,
};

function renderPage() { render(<MemoryRouter><Reminders /></MemoryRouter>); }

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(remindersApi.getInbox).mockResolvedValue({ enabled: false, unreadCount: 1, reminders: [reminder] });
});

afterEach(cleanup);

describe('Reminder inbox', () => {
  it('explains opt-in and only enables reminders after the user chooses to', async () => {
    vi.mocked(remindersApi.updatePreference).mockResolvedValue({ enabled: true });
    renderPage();
    const preference = await screen.findByRole('checkbox', { name: 'Receive in-app payment reminders' });
    expect(preference).not.toBeChecked();
    expect(remindersApi.updatePreference).not.toHaveBeenCalled();
    fireEvent.click(preference);
    await waitFor(() => expect(preference).toBeChecked());
    expect(remindersApi.updatePreference).toHaveBeenCalledWith(true);
    expect(screen.getByText(/No emails or external messages/)).toBeInTheDocument();
  });

  it('shows the sender, amount at send, date, and a link to the group', async () => {
    renderPage();
    const item = await screen.findByRole('listitem');
    expect(item).toHaveTextContent('Bob');
    expect(item).toHaveTextContent('Holiday trip');
    expect(item).toHaveTextContent('€30.00');
    expect(item).toHaveTextContent(/at the time/i);
    expect(within(item).getByRole('link', { name: 'View group' })).toHaveAttribute('href', '/groups/9');
    expect(within(item).getByText('Unread')).toBeInTheDocument();
  });

  it('marks a single notification read and updates the navigation badge', async () => {
    vi.mocked(remindersApi.markRead).mockResolvedValue({ unreadCount: 0, readAt: '2026-12-03T01:00:00Z' });
    const event = vi.fn();
    window.addEventListener(REMINDERS_CHANGED_EVENT, event);
    try {
      renderPage();
      const item = await screen.findByRole('listitem');
      fireEvent.click(within(item).getByRole('button', { name: 'Mark as read' }));
      await waitFor(() => expect(within(item).queryByText('Unread')).not.toBeInTheDocument());
      expect(remindersApi.markRead).toHaveBeenCalledWith(5);
      expect(event).toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled();
    } finally {
      window.removeEventListener(REMINDERS_CHANGED_EVENT, event);
    }
  });

  it('marks all received reminders read without removing their records', async () => {
    vi.mocked(remindersApi.markAllRead).mockResolvedValue({ unreadCount: 0 });
    renderPage();
    await screen.findByRole('listitem');
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled());
    expect(screen.getByRole('listitem')).toBeInTheDocument();
    expect(remindersApi.markAllRead).toHaveBeenCalled();
  });

  it('allows retrying a failed inbox load', async () => {
    vi.mocked(remindersApi.getInbox).mockRejectedValueOnce(new Error('offline'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load reminders');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('listitem')).toBeInTheDocument();
  });
});
