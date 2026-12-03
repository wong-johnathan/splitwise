import { useState, useId, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface Props {
  title: string;
  storageKey: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

export default function CollapsibleCard({
  title,
  storageKey,
  defaultOpen = true,
  children,
  className,
}: Props) {
  const storageKeyFull = `collapsed_${storageKey}`;
  const contentId = useId();

  const [open, setOpen] = useState(() => {
    if (typeof window === 'undefined') return defaultOpen;
    const stored = localStorage.getItem(storageKeyFull);
    if (stored === null) return defaultOpen;
    return stored !== 'true';
  });

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      localStorage.setItem(storageKeyFull, String(!next));
      return next;
    });
  };

  return (
    <Card className={cn('mb-6', className)}>
      <CardHeader className="p-0">
        <CardTitle className="text-lg">
          <button type="button" onClick={toggle} aria-expanded={open} aria-controls={open ? contentId : undefined}
            className="w-full flex items-center justify-between gap-3 rounded-lg text-left select-none px-4 sm:px-6 py-4 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {title}
            <ChevronDown size={18} aria-hidden="true" className={`shrink-0 text-slate-500 transition-transform ${open ? '' : '-rotate-90'}`} />
          </button>
        </CardTitle>
      </CardHeader>
      {open && <CardContent id={contentId} className="px-4 sm:px-6 pt-0">{children}</CardContent>}
    </Card>
  );
}
