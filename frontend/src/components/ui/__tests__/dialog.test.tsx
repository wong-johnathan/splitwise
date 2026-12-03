import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Dialog, DialogContent, DialogTitle } from '../dialog';

function Fixture() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <DialogContent>
          <DialogTitle>Example dialog</DialogTitle>
          <input aria-label="Search" />
          <button onClick={() => setOpen(false)}>Done</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe('Dialog', () => {
  it('labels the modal, moves focus inside, loops focus and restores it when closed', () => {
    render(<Fixture />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Example dialog' })).toHaveAttribute('aria-modal', 'true');
    const first = screen.getByRole('textbox', { name: 'Search' });
    const last = screen.getByRole('button', { name: 'Done' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
