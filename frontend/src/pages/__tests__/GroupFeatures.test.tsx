import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupFeaturesApi } from '@/api/group-features';
import { ApiError } from '@/api/client';
import GroupFeatures from '@/components/GroupFeatures';
import JoinGroup from '../JoinGroup';
import Login from '../Login';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';

vi.mock('@/api/group-features', () => ({ groupFeaturesApi: {
  getInviteStatus: vi.fn(), createInvite: vi.fn(), revokeInvite: vi.fn(), previewInvite: vi.fn(), joinGroup: vi.fn(), setArchived: vi.fn(),
} }));
vi.mock('@/components/layout/Navbar', () => ({ default: () => null }));
let signedIn = true;
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: signedIn ? { id: 1, name: 'Me' } : null, loading: false, googleLogin: async () => { signedIn = true; } }) }));
vi.mock('@react-oauth/google', () => ({ GoogleLogin: ({ onSuccess }: any) => <button onClick={() => onSuccess({credential: 'demo'})}>Sign in with Google</button> }));
const token = 'A'.repeat(43);
const expiresAt = '2099-12-10T12:00:00.000Z';
const initialProps = () => ({ groupId: 1, isOwner: true, archivedAt: null, onChanged: vi.fn() });

function renderJoin() {
  render(<MemoryRouter initialEntries={[`/join/${token}`]}><Routes>
    <Route path='/join/:token' element={<ProtectedRoute><JoinGroup /></ProtectedRoute>} />
    <Route path='/login' element={<Login />} />
    <Route path='/groups/:id' element={<p>Group opened</p>} />
    <Route path='/dashboard' element={<p>Dashboard</p>} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  signedIn = true;
  vi.mocked(groupFeaturesApi.getInviteStatus).mockResolvedValue({ expiresAt: null });
  vi.mocked(groupFeaturesApi.previewInvite).mockResolvedValue({ groupId: 1, groupName: 'Bali trip', alreadyMember: false, expiresAt });
});

describe('Group features controls', () => {
  it('lets the owner generate and copy a seven-day link', async () => {
    vi.mocked(groupFeaturesApi.createInvite).mockResolvedValue({ token, expiresAt });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<GroupFeatures {...initialProps()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create invite link' }));
    const linkInput = await screen.findByRole('textbox', { name: 'Invite link' });
    expect(linkInput).toHaveValue(`${window.location.origin}/join/${token}`);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/join/${token}`));
    expect(screen.getByRole('status')).toHaveTextContent('Link copied');
  });

  it('lets the owner revoke a link but does not display the original token after reload', async () => {
    vi.mocked(groupFeaturesApi.getInviteStatus).mockResolvedValue({ expiresAt });
    vi.mocked(groupFeaturesApi.revokeInvite).mockResolvedValue({ expiresAt: null });
    render(<GroupFeatures {...initialProps()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke link' }));
    expect(screen.queryByRole('textbox', { name: 'Invite link' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke invitation' }));
    expect(await screen.findByRole('button', { name: 'Create invite link' })).toBeVisible();
    expect(groupFeaturesApi.revokeInvite).toHaveBeenCalledWith(1);
  });

  it('allows owner to archive and explains that data and balances are preserved', async () => {
    vi.mocked(groupFeaturesApi.setArchived).mockResolvedValue({ archivedAt: '2026-12-03T12:00:00Z' });
    const p = initialProps();
    render(<GroupFeatures {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Archive group' }));
    expect(screen.getByText(/Existing expenses, payments and balances stay intact/i)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm archive' }));
    expect(await screen.findByRole('button', { name: 'Restore group' })).toBeVisible();
    expect(p.onChanged).toHaveBeenCalledOnce();
  });

  it('does not offer group-wide changes to ordinary members', () => {
    render(<GroupFeatures {...initialProps()} isOwner={false} />);
    expect(screen.queryByRole('button', { name: 'Archive group' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create invite link' })).not.toBeInTheDocument();
    expect(groupFeaturesApi.getInviteStatus).not.toHaveBeenCalled();
  });
});

describe('Join a group from an invite link', () => {
  it('previews the group and confirms membership before joining', async () => {
    vi.mocked(groupFeaturesApi.joinGroup).mockResolvedValue({ groupId: 1, joined: true });
    renderJoin();
    expect(await screen.findByText('Bali trip')).toBeVisible();
    expect(groupFeaturesApi.joinGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByText('Group opened')).toBeVisible();
    expect(groupFeaturesApi.joinGroup).toHaveBeenCalledWith(token);
  });

  it('returns to the invitation after Google sign-in', async () => {
    signedIn = false;
    renderJoin();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
    expect(await screen.findByText('Bali trip')).toBeVisible();
    expect(groupFeaturesApi.previewInvite).toHaveBeenCalledWith(token);
  });

  it('explains expired or revoked invitations and offers a route back', async () => {
    vi.mocked(groupFeaturesApi.previewInvite).mockRejectedValue(new ApiError('This invitation is invalid, expired or revoked.', 404));
    renderJoin();
    expect(await screen.findByRole('alert')).toHaveTextContent(/expired or revoked/i);
    expect(screen.getByRole('link', { name: 'Back to groups' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Join group' })).not.toBeInTheDocument();
  });

  it('opens the group directly if already joined', async () => {
    vi.mocked(groupFeaturesApi.previewInvite).mockResolvedValue({ groupId: 1, groupName: 'Bali trip', alreadyMember: true, expiresAt });
    renderJoin();
    fireEvent.click(await screen.findByRole('button', { name: 'Open group' }));
    expect(await screen.findByText('Group opened')).toBeVisible();
    expect(groupFeaturesApi.joinGroup).not.toHaveBeenCalled();
  });
});
