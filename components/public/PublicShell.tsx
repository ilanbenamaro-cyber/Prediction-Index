// components/public/PublicShell.tsx — the frame of the public pages (ruling R1, plan 6.1): skip link, a slim bar
// (brand → /welcome, How it works, Terms, the record when it is public, Sign in), the page as <main id="main">, the
// disclaimer footer. Server component with no session read, so the pages under it stay static. A member who opens a
// public page sees the same frame; "Sign in" takes them straight back to the app (middleware: signed in + /login → /).
import Link from 'next/link';
import type { ReactNode } from 'react';
import { NAME } from '@/lib/brand.mjs';
import { SkipLink, MAIN_ID } from '@/components/ui/SkipLink';
import { SiteFooter } from './SiteFooter';

export function PublicShell({ children, recordLink = false, current }: { children: ReactNode; recordLink?: boolean; current?: string }) {
  const links = [
    { href: '/how-it-works', label: 'How it works' },
    ...(recordLink ? [{ href: '/track-record', label: 'Track record' }] : []),
    { href: '/terms', label: 'Terms' },
  ];
  return (
    <div className="pub">
      <SkipLink />
      <header className="pub-bar" data-field="public-bar">
        <Link href="/welcome" className="topbar-brand" aria-label={`${NAME} home`}>
          <span className="topbar-mark" aria-hidden="true" />
          <span>{NAME}</span>
        </Link>
        <nav className="pub-nav" aria-label="Site">
          {links.map((l) => (
            <Link key={l.href} href={l.href} aria-current={current === l.href ? 'page' : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <Link href="/login" className="btn btn-neutral pub-signin" data-field="public-sign-in">
          Sign in
        </Link>
      </header>
      <main className="pub-main" id={MAIN_ID} tabIndex={-1} data-zone="page">
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}
