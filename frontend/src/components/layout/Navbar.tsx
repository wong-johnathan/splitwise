import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Link, useLocation } from 'react-router-dom';
import { LogOut, Wallet } from 'lucide-react';

export default function Navbar() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const initials = user?.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';

  return (
    <nav aria-label="Main navigation" className="border-b border-slate-200 bg-white sticky top-0 z-10 safe-top">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3">
        <Link
          to="/dashboard"
          aria-current={pathname === '/dashboard' ? 'page' : undefined}
          className="flex items-center gap-2 shrink-0 rounded-lg font-bold text-base sm:text-lg tracking-tight text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <span className="h-8 w-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center">
            <Wallet className="h-5 w-5" aria-hidden="true" />
          </span>
          SplitEasy
        </Link>
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          {user && (
            <div className="flex items-center gap-2 min-w-0" title={user.name}>
              <span aria-hidden="true" className="w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 text-xs font-semibold text-slate-700 shrink-0">
                {initials}
              </span>
              <span className="sr-only sm:not-sr-only sm:block text-sm text-slate-600 truncate max-w-[160px] lg:max-w-[200px]">
                {user.name}
              </span>
            </div>
          )}
          <Button variant="outline" size="sm" className="h-10 text-xs sm:text-sm gap-1.5 px-2 sm:px-3" onClick={logout}>
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign Out
          </Button>
        </div>
      </div>
    </nav>
  );
}
