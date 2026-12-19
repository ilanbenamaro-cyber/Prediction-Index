'use client';
// components/zones/PriceAge.tsx — "as of N min ago" beside a price a user may act on (PR 4.6, DQ P1-8). The label is
// lib/format-detail.mjs priceAgeLabel over the record's as-of instant; the client only supplies `now` (after mount,
// so SSR and hydration agree) and re-reads it every 30 s. A final (resolved) record's prices are settled, not live
// quotes, so it renders nothing.

import { useEffect, useState } from 'react';
import { priceAgeLabel } from '@/lib/format-detail.mjs';

export function PriceAge({ asOf, isFinal = false }: { asOf: string | null | undefined; isFinal?: boolean }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  if (isFinal) return null;
  const label = now == null ? null : priceAgeLabel(asOf ?? null, now);
  return (
    <span className="price-age faint" data-field="price-age" title={asOf ?? undefined} suppressHydrationWarning>
      {label ?? ''}
    </span>
  );
}
