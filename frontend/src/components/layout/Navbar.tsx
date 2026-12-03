import { useEffect, useState } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Link, useLocation } from 'react-router-dom';
import { Bell, LogOut, Wallet } from 'lucide-react';
import ThemeControl from '@/components/layout/ThemeControl';
import { remindersApi, REMINDERS_CHANGED_EVENT } from '@/api/reminders';

export default function Navbar() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const initials = user?.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';
  const [unreadCount, setUnreadCount] = useState<number | null>(null);
  const userId = user?.id;

  useEffect(() => {
    setUnreadCount(null);
    if (!userId) return;

    let active = true;
    let latestRequest = 0;
    const refresh = () => {
      const requestId = ++latestRequest;
      remindersApi.getUnreadCount()
        .then(({ unreadCount }) => {
          if (active && latestRequest === requestId) setUnreadCount(unreadCount);
        })
        .catch(() => {
          // A missing count shouldn't stop navigation, or masquerade as zero reminders.
          if (active && latestRequest === requestId) setUnreadCount(null);
        });
    };
    const refreshIfVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    const timer = window.setInterval(refreshIfVisible, 60_000);
    window.addEventListener('focus', refresh);
    window.addEventListener(REMINDERS_CHANGED_EVENT, refresh);
    document.addEventListener('visibilitychange', refreshIfVisible);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(REMINDERS_CHANGED_EVENT, refresh);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [userId]);

  return (
    <nav aria-label="Main navigation" className="border-b border-slate-200 bg-white sticky top-0 z-10 safe-top">
      <div className="max-w-5xl mx-auto px-3 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-2">
        <Link
          to="/dashboard"
          aria-current={pathname === '/dashboard' ? 'page' : undefined}
          className="flex items-center gap-1.5 sm:gap-2 shrink-0 rounded-lg font-bold text-base sm:text-lg tracking-tight text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <span className="h-8 w-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center">
            <Wallet className="h-5 w-5" aria-hidden="true" />
          </span>
          SplitEasy
        </Link>
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          {user && (
            <div className="hidden sm:flex items-center gap-2 min-w-0" title={user.name}>
              <span aria-hidden="true" className="w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 text-xs font-semibold text-slate-700 shrink-0">
                {initials}
              </span>
              <span className="sr-only lg:not-sr-only lg:block text-sm text-slate-600 truncate max-w-[160px]">
                {user.name}
              </span>
            </div>
          )}
          <ThemeControl />
          <Link
            to="/reminders"
            aria-current={pathname === '/reminders' ? 'page' : undefined}
            aria-label={unreadCount && unreadCount > 0 ? `Reminders, ${unreadCount} unread` : 'Reminders'}
            title="Reminders"
            className={`relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background transition-colors ${pathname === '/reminders' ? 'bg-accent text-accent-foreground' : 'bg-background text-foreground hover:bg-accent'}`}
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            {!!unreadCount && unreadCount > 0 && (
              <span aria-hidden="true" className="absolute -top-1 -right-1 min-w-[18px] h-[18px] rounded-full bg-red-600 text-white border-2 border-background px-1 flex items-center justify-center text-[10px] leading-none font-semibold tabular-nums">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </Link>
          <Button
            variant="outline"
            size="sm"
            className="h-10 w-10 sm:w-auto shrink-0 text-xs sm:text-sm gap-1.5 px-0 sm:px-3"
            onClick={logout}
            aria-label="Sign Out"
            title="Sign Out"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Sign Out</span>
          </Button>
        </div>
      </div>
    </nav>
  );
}
