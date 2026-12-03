import { request } from './client';

export interface InvitePreview {
  groupId: number;
  groupName: string;
  expiresAt: string;
  alreadyMember: boolean;
}
interface InviteStatus { expiresAt: string | null }
const base = '/api/group-features';
export const groupFeaturesApi = {
  getInviteStatus: (groupId: number) => request<InviteStatus>(`${base}/${groupId}/invite`),
  createInvite: (groupId: number) => request<{ token: string; expiresAt: string }>(`${base}/${groupId}/invite`, { method: 'POST' }),
  revokeInvite: (groupId: number) => request<InviteStatus>(`${base}/${groupId}/invite`, { method: 'DELETE' }),
  previewInvite: (token: string) => request<InvitePreview>(`${base}/invite/${encodeURIComponent(token)}`),
  joinGroup: (token: string) => request<{ groupId: number; joined: boolean }>(`${base}/invite/${encodeURIComponent(token)}/join`, { method: 'POST' }),
  setArchived: (groupId: number, archived: boolean) => request<{ archivedAt: string | null }>(`${base}/${groupId}/archive`, { method: 'PUT', body: JSON.stringify({ archived }) }),
};
