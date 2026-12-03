import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import CategoryPicker from '../CategoryPicker';

const categories = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: i === 9 ? 'Travel' : `Category ${i + 1}`, color: '#EFCDF1', icon: null }));

describe('CategoryPicker', () => {
  it('makes the selected category accessible and searches a longer list', () => {
    const onSelect = vi.fn();
    render(<CategoryPicker categories={categories} selectedId={1} onSelect={onSelect} />);
    expect(screen.getByRole('button', { name: 'Category 1' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /more categories/i }));
    const dialog = screen.getByRole('dialog', { name: 'Choose a category' });
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'Search categories' }), { target: { value: 'Travel' } });
    expect(within(dialog).queryByRole('button', { name: 'Category 2' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Travel' }));
    expect(onSelect).toHaveBeenCalledWith(10);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
