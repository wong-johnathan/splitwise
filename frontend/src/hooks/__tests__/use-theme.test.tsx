import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { ThemeProvider, THEME_STORAGE_KEY } from '../use-theme';
import ThemeControl from '@/components/layout/ThemeControl';

let matchesDark: boolean;
let mediaListener: ((event: MediaQueryListEvent) => void) | undefined;

function setSystemDark(matches: boolean) {
  matchesDark = matches;
  act(() => mediaListener?.({ matches } as MediaQueryListEvent));
}

function renderControl() {
  return render(<ThemeProvider><ThemeControl /></ThemeProvider>);
}

describe('Appearance setting', () => {
  beforeEach(() => {
    matchesDark = false;
    mediaListener = undefined;
    localStorage.clear();
    document.documentElement.classList.remove('dark');
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      get matches() { return matchesDark; },
      addEventListener: (_: string, callback: (event: MediaQueryListEvent) => void) => { mediaListener = callback; },
      removeEventListener: () => { mediaListener = undefined; },
    })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove('dark');
    localStorage.clear();
  });

  it('follows system appearance by default and reacts to system changes', () => {
    renderControl();
    expect(screen.getByRole('combobox', { name: 'Appearance' })).toHaveValue('system');
    expect(document.documentElement).not.toHaveClass('dark');
    setSystemDark(true);
    expect(document.documentElement).toHaveClass('dark');
    setSystemDark(false);
    expect(document.documentElement).not.toHaveClass('dark');
  });

  it('stores light/dark choices and ignores system changes until System is selected', () => {
    renderControl();
    const appearance = screen.getByRole('combobox', { name: 'Appearance' });
    fireEvent.change(appearance, { target: { value: 'dark' } });
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');
    setSystemDark(false);
    expect(document.documentElement).toHaveClass('dark');
    fireEvent.change(appearance, { target: { value: 'light' } });
    expect(document.documentElement).not.toHaveClass('dark');
    setSystemDark(true);
    expect(document.documentElement).not.toHaveClass('dark');
    fireEvent.change(appearance, { target: { value: 'system' } });
    expect(document.documentElement).toHaveClass('dark');
  });

  it('restores a saved preference and responds to storage updates from another tab', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    renderControl();
    expect(document.documentElement).toHaveClass('dark');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'light' })));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(screen.getByRole('combobox', { name: 'Appearance' })).toHaveValue('light');
  });
});
