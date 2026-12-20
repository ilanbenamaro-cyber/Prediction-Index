'use client';
// components/ui/NavLinks.tsx — the five primary destinations with ONE label set (VX P2-1): Opportunities · Markets ·
// Watchlist · Record · Method, the same words in the top bar and the phone bottom bar. The bottom bar adds a 20px icon
// above each label (decorative: the label is the accessible name). The current route gets aria-current="page".
// A client island only because it reads the pathname.
import Link from 'next/link';
import { usePathname } from 'next/navigation';

type Icon = 'opportunities' | 'markets' | 'watchlist' | 'record' | 'method';

export const NAV: ReadonlyArray<{ href: string; label: string; icon: Icon; match: (p: string) => boolean }> = [
  { href: '/', label: 'Opportunities', icon: 'opportunities', match: (p) => p === '/' || p.startsWith('/edge') || p.startsWith('/calibration') },
  { href: '/markets', label: 'Markets', icon: 'markets', match: (p) => p.startsWith('/markets') },
  { href: '/watchlist', label: 'Watchlist', icon: 'watchlist', match: (p) => p.startsWith('/watchlist') },
  { href: '/track-record', label: 'Record', icon: 'record', match: (p) => p.startsWith('/track-record') },
  { href: '/how-it-works', label: 'Method', icon: 'method', match: (p) => p.startsWith('/how-it-works') },
];

// 20×20 stroked glyphs on a 24 grid; currentColor, so they follow the link's text colour.
const PATHS: Record<Icon, string> = {
  opportunities: 'M13 3 5 14h6l-1 7 8-11h-6l1-7Z',
  markets: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  watchlist: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z',
  record: 'M4 5h16M4 12h16M4 19h10M17 17l2 2 3-4',
  method: 'M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2V5ZM4 21a2 2 0 0 1 2-2h12v2H6',
};

function NavIcon({ name }: { name: Icon }) {
  return (
    <svg
      className="nav-icon"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function NavLinks({ variant }: { variant: 'top' | 'bottom' }) {
  const path = usePathname() ?? '/';
  return (
    <nav className={variant === 'top' ? 'topnav' : 'bottombar'} aria-label={variant === 'top' ? 'Primary' : 'Primary (bottom)'} data-field={`nav-${variant}`}>
      {NAV.map((n) => {
        const on = n.match(path);
        return (
          <Link key={n.href} href={n.href} className={on ? 'is-active' : undefined} aria-current={on ? 'page' : undefined}>
            {variant === 'bottom' && <NavIcon name={n.icon} />}
            <span className="nav-label">{n.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
