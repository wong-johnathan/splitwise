import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type Theme } from '@/hooks/use-theme';

const themeOptions = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const;

export default function ThemeControl() {
  const { theme, setTheme } = useTheme();
  const active = themeOptions.find((option) => option.value === theme) ?? themeOptions[0];
  const Icon = active.icon;

  return (
    <label
      className="relative inline-flex h-10 w-10 md:w-auto md:px-3 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm font-medium text-foreground hover:bg-accent focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ring-offset-background"
      title={`Appearance: ${active.label}`}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      <span aria-hidden="true" className="hidden md:inline">{active.label}</span>
      <ChevronDown className="hidden md:block h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      <select
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        aria-label="Appearance"
        value={theme}
        onChange={(event) => setTheme(event.target.value as Theme)}
      >
        {themeOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  );
}
