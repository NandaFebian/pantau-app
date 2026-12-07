import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { ExternalLink, LogOut, Menu as MenuIcon, Moon, Sun, X } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { useStats } from '@/lib/queries';
import { cn, initials } from '@/lib/format';
import { ALL_NAV, NAV } from './nav';

function useTheme() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    if (theme === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    localStorage.setItem('dvr_theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))] as const;
}

function WitaClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const time = now.toLocaleTimeString('id-ID', { timeZone: 'Asia/Makassar', hour12: false }).replace(/\./g, ':');
  const date = now.toLocaleDateString('id-ID', { timeZone: 'Asia/Makassar', weekday: 'short', day: '2-digit', month: 'short' });
  return (
    <div className="hidden items-baseline gap-2 font-mono sm:flex" title="Waktu server acuan (WITA)">
      <span className="text-[11px] tracking-wider text-muted uppercase">{date}</span>
      <span className="text-[13px] font-medium tabular-nums text-ink">{time}</span>
      <span className="text-[10px] tracking-widest text-faint">WITA</span>
    </div>
  );
}

export function AppShell() {
  const { user, perms, logout } = useAuth();
  const { data: stats } = useStats();
  const [theme, toggleTheme] = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const loc = useLocation();

  useEffect(() => setMobileOpen(false), [loc.pathname]);

  const current = ALL_NAV.find((n) => (n.to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(n.to)));
  useEffect(() => {
    document.title = `${current?.title || 'DVR Monitor'} · DVR Monitor`;
  }, [current]);

  const sections = NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.allow || (perms && i.allow(perms))) })).filter((s) => s.items.length);

  return (
    <div className="flex h-full">
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/50 lg:hidden" onClick={() => setMobileOpen(false)} />}

      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-59 flex-col border-r border-line bg-surface transition-transform lg:static lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
          <div className="relative grid size-8 place-items-center rounded-lg border border-line-strong bg-surface-2">
            <span className="size-3 rounded-full border-2 border-ok" />
            <span className="led led-ok led-pulse absolute top-1 right-1 size-1.5!" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] leading-tight font-semibold tracking-tight">DVR Monitor</div>
            <div className="font-mono text-[10.5px] tracking-wide text-muted">{stats ? `${stats.total} DVR · ${stats.totalCameras} CAM` : 'memuat…'}</div>
          </div>
          <button className="grid size-7 cursor-pointer place-items-center rounded-md text-muted hover:bg-surface-2 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Tutup menu">
            <X className="size-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 pb-3">
          {sections.map((s) => (
            <div key={s.label} className="mt-3">
              <div className="eyebrow px-2 pb-1.5 text-[9.5px]! text-faint!">{s.label}</div>
              {s.items.map((it) =>
                it.external ? (
                  <a
                    key={it.to}
                    href={it.to}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Buka di tab baru"
                    className="group relative mb-px flex items-center gap-2.5 rounded-md px-2 py-[7px] text-[13px] text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink"
                  >
                    <it.icon className="size-[15px] text-muted group-hover:text-ink-2" strokeWidth={1.8} />
                    <span className="flex-1">{it.label}</span>
                    <ExternalLink className="size-3 text-faint group-hover:text-muted" aria-label="tab baru" />
                  </a>
                ) : (
                <NavLink
                  key={it.to}
                  to={it.to}
                  end={it.to === '/'}
                  className={({ isActive }) =>
                    cn(
                      'group relative mb-px flex items-center gap-2.5 rounded-md px-2 py-[7px] text-[13px] transition-colors',
                      isActive ? 'bg-surface-3 font-medium text-ink' : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <span className="absolute top-1.5 bottom-1.5 -left-2.5 w-[3px] rounded-r bg-accent" />}
                      <it.icon className={cn('size-[15px]', isActive ? 'text-accent' : 'text-muted group-hover:text-ink-2')} strokeWidth={1.8} />
                      {it.label}
                    </>
                  )}
                </NavLink>
                ),
              )}
            </div>
          ))}
        </nav>

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2.5">
            <div className="grid size-8 place-items-center rounded-full bg-accent-soft font-mono text-[11px] font-semibold text-accent">{initials(user?.full_name)}</div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-medium">{user?.full_name}</div>
              <div className="font-mono text-[10.5px] tracking-wide text-muted uppercase">{user?.role}</div>
            </div>
            <button onClick={logout} title="Keluar" className="grid size-8 cursor-pointer place-items-center rounded-md text-muted hover:bg-bad-soft hover:text-bad">
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface/80 px-4 backdrop-blur lg:px-6">
          <button className="-ml-1 grid size-8 cursor-pointer place-items-center rounded-md text-ink-2 hover:bg-surface-2 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Menu">
            <MenuIcon className="size-[18px]" />
          </button>
          <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">{current?.title}</h1>
          <WitaClock />
          <button
            onClick={toggleTheme}
            title={theme === 'dark' ? 'Mode terang' : 'Mode gelap'}
            className="grid size-8 cursor-pointer place-items-center rounded-md border border-line text-muted hover:border-line-strong hover:text-ink"
          >
            {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>
        </header>
        <main id="content" className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Wrapper konten halaman standar. */
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('mx-auto flex w-full max-w-400 flex-col gap-4 p-4 lg:p-6', className)}>{children}</div>;
}
