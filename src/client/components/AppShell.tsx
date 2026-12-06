import { branding } from '@branding';
import { useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Building2,
  FileText,
  History,
  LayoutList,
  LogOut,
  RefreshCw,
  Tags,
  Upload,
  Users,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { NavLink, Outlet } from 'react-router';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { canManageUsers, endSession, useMe } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface NavItem {
  to: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const groups: { label: string; items: NavItem[] }[] = [
  {
    label: 'Master data',
    items: [
      { to: '/listings', label: 'Campaign Listings', icon: LayoutList },
      { to: '/catalog', label: 'ASIN catalog', icon: BookOpen },
      { to: '/accounts', label: 'Accounts', icon: Building2 },
      { to: '/brands', label: 'Brands', icon: Tags },
      { to: '/sync', label: 'Sheet sync', icon: RefreshCw },
    ],
  },
  {
    label: 'Reporting',
    items: [
      { to: '/periods', label: 'Imports', icon: Upload },
      { to: '/reports', label: 'Reports', icon: FileText },
      { to: '/history', label: 'History', icon: History },
    ],
  },
];

/** Only shown to roles that can manage users, so the "Admin" heading never sits over an empty or shared group. */
const adminGroup = { label: 'Admin', items: [{ to: '/users', label: 'Users', icon: Users }] };

const roleLabel = { sysad: 'Sysad', admin: 'Admin', user: 'User' } as const;

export function AppShell() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = canManageUsers(me) ? [...groups, adminGroup] : groups;

  /** Show the login page at once and drop every cached response, then end the server session. */
  async function signOut() {
    endSession(qc);
    try {
      await api.post('/auth/logout');
    } catch {
      toast.error('Signed out here, but the server didn’t confirm it', {
        description: 'Close this browser window to be sure the session ends.',
      });
    }
  }

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <aside className="sticky top-0 flex h-dvh w-[220px] shrink-0 flex-col border-r bg-chrome max-lg:w-14">
        <div className="flex items-center gap-2.5 px-4 pt-4 pb-5 max-lg:justify-center max-lg:px-0">
          <img src="/favicon.svg" alt="" width={28} height={28} className="size-7" />
          <div className="leading-tight max-lg:sr-only">
            <div className="text-sm font-semibold">PPC Report Generator</div>
            <div className="text-xs text-muted-foreground">{branding.agencyName}</div>
          </div>
        </div>
        <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-2">
          {nav.map((g) => (
            <div key={g.label}>
              <div className="px-2 pb-1 text-2xs font-medium text-muted-foreground max-lg:sr-only">{g.label}</div>
              <ul className="space-y-0.5">
                {g.items.map(({ to, label, icon: Icon }) => (
                  <li key={to}>
                    <NavLink
                      to={to}
                      title={label}
                      className={({ isActive }) =>
                        cn(
                          'flex h-8 items-center gap-2.5 rounded-md px-2 text-sm max-lg:justify-center text-foreground/80 transition-colors duration-150 hover:bg-accent hover:text-foreground',
                          isActive && 'bg-card font-medium text-foreground shadow-[0_1px_2px_oklch(0_0_0/0.06)] ring-1 ring-border',
                        )
                      }
                    >
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate max-lg:sr-only">{label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="border-t p-3 max-lg:px-2">
          <div className="truncate text-sm font-medium max-lg:sr-only" title={me.email}>
            {me.name ?? me.email}
          </div>
          <div className="flex items-center justify-between gap-2 max-lg:justify-center">
            <span className="truncate text-xs text-muted-foreground max-lg:sr-only">
              {roleLabel[me.role]} · {me.email}
            </span>
            <button
              type="button"
              onClick={signOut}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>
      <main id="main" className="min-w-0 flex-1 px-8 pt-7 pb-12 max-md:px-4">
        <Outlet />
      </main>
    </div>
  );
}
