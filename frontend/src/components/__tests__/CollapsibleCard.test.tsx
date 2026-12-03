import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import CollapsibleCard from '../CollapsibleCard';

describe('CollapsibleCard', () => {
  it('exposes a button control with expanded state and persists its choice', () => {
    localStorage.removeItem('collapsed-test-details');
    localStorage.removeItem('collapsed_test-details');
    const { unmount } = render(<CollapsibleCard title="Details" storageKey="test-details"><p>Private details</p></CollapsibleCard>);
    const toggle = screen.getByRole('button', { name: 'Details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Private details')).not.toBeInTheDocument();
    unmount();
    render(<CollapsibleCard title="Details" storageKey="test-details"><p>Private details</p></CollapsibleCard>);
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'false');
  });
});
