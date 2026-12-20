// components/ui/Tabs.tsx — link tabs for switching a view whose state is in the URL (?range=, ?view=). Each tab is a
// link inside a labelled <nav>, the current one marked aria-current="page" and underlined in --info; no client JS, so
// the server renders the chosen view. (A JS tablist with arrow-key roving is not needed while every view is a URL.)
import Link from 'next/link';
import type { ReactNode } from 'react';

export function Tabs({ label, tabs, field }: { label: string; tabs: Array<{ label: ReactNode; href: string; current: boolean }>; field?: string }) {
  return (
    <nav className="tabs" aria-label={label} data-field={field ?? 'tabs'}>
      {tabs.map((t, i) => (
        <Link key={i} href={t.href} className={`tab${t.current ? ' is-current' : ''}`} aria-current={t.current ? 'page' : undefined} scroll={false}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
