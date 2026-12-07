'use client';
// components/shell/NavLinks.tsx — the five primary destinations, highlighted for the current route. Used by
// the top bar (pills) and, on narrow screens, the bottom bar (same links, different styling).
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export const NAV = [
  { href: '/', label: 'Opportunities', match: (p: string) => p === '/' || p.startsWith('/edge') || p.startsWith('/calibration') },
  { href: '/markets', label: 'Markets', match: (p: string) => p.startsWith('/markets') },
  { href: '/watchlist', label: 'Watchlist', match: (p: string) => p.startsWith('/watchlist') },
  { href: '/track-record', label: 'Track record', match: (p: string) => p.startsWith('/track-record') },
  { href: '/how-it-works', label: 'How it works', match: (p: string) => p.startsWith('/how-it-works') },
] as const;

// phone bottom bar labels
const SHORT: Record<string, string> = { 'How it works': 'Method', 'Track record': 'Record' };

export function NavLinks({ className, short = false }: { className: string; short?: boolean }) {
  const path = usePathname() ?? '/';
  return (
    <nav className={className} aria-label="Primary">
      {NAV.map((n) => (
        <Link key={n.href} href={n.href} className={n.match(path) ? 'is-active' : undefined}
          aria-current={n.match(path) ? 'page' : undefined}>
          {short ? (SHORT[n.label] ?? n.label) : n.label}
        </Link>
      ))}
    </nav>
  );
}
