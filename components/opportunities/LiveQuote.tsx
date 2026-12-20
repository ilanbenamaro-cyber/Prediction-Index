'use client';
// components/opportunities/LiveQuote.tsx — client island around an opportunity's Trade link (audit 2026-12 CQ P0-4).
// Receives computedAt and the server's render-time staleness (so SSR and hydration agree and a stale quote never
// flashes a kind-coloured button), re-runs the shared isStale every TICK_MS, and downgrades the link to a quiet
// "View · quote aged" once the quote ages. While a quote is aged and the tab is visible it asks the server for fresh
// data with router.refresh(), at most once a minute for the whole page.
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { TICK_MS, quoteAged, shouldRefresh, type QuoteVariant } from '@/lib/live-quote.mjs';
import { QuoteLink } from './quote-link.mjs';

// Shared by every LiveQuote on the page: the page load counts as the last refresh (its data is fresh).
let lastRefreshMs = typeof window === 'undefined' ? 0 : Date.now();

export function LiveQuote(p: {
  href: string;
  kind: 'guaranteed' | 'statistical';
  tradable: boolean;
  computedAt: string | null;
  stale: boolean;
  variant?: QuoteVariant;
  legs?: number;
  field?: string;
}) {
  const router = useRouter();
  const [stale, setStale] = useState(p.stale);
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      const aged = p.stale || quoteAged(p.computedAt, now);
      setStale(aged);
      if (shouldRefresh({ aged, visible: document.visibilityState === 'visible', lastRefreshMs, nowMs: now })) {
        lastRefreshMs = now;
        router.refresh();
      }
    };
    tick();
    const t = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(t);
  }, [p.computedAt, p.stale, router]);
  return <QuoteLink href={p.href} kind={p.kind} tradable={p.tradable} stale={stale} variant={p.variant} legs={p.legs} field={p.field} />;
}
