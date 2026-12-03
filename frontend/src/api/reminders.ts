import { request } from '@/api/client';

export interface PaymentReminder {
  id: number;
  groupId: number;
  groupName: string;
  senderName: string;
  amount: number;
  currency: string;
  sentAt: string;
  readAt: string | null;
}

export interface ReminderInbox {
  enabled: boolean;
  unreadCount: number;
  reminders: PaymentReminder[];
}

export const REMINDERS_CHANGED_EVENT = 'spliteasy:reminders-changed';

export function notifyRemindersChanged() {
  window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
}

export const remindersApi = {
  getInbox: () => request<ReminderInbox>('/api/reminders'),
  getUnreadCount: () => request<{ unreadCount: number }>('/api/reminders/unread-count'),
  updatePreference: (enabled: boolean) =>
    request<{ enabled: boolean }>('/api/reminders/preferences', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  send: (groupId: number, recipientId: number) =>
    request<{ reminder: { id: number; amount: number; currency: string; sentAt: string } }>('/api/reminders', {
      method: 'POST',
      body: JSON.stringify({ groupId, recipientId }),
    }),
  markRead: (id: number) =>
    request<{ unreadCount: number; readAt: string }>(`/api/reminders/${id}/read`, { method: 'PUT' }),
  markAllRead: () =>
    request<{ unreadCount: number }>('/api/reminders/read-all', { method: 'PUT' }),
};
