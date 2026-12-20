// components/ui/StatTile.tsx — one labelled number: a small label over a monospace value, with an optional quiet
// line under it. The value is neutral text; a caller that needs a kind or loss colour passes it in `value` itself.
import type { ReactNode } from 'react';

export function StatTile({ label, value, sub, field }: { label: ReactNode; value: ReactNode; sub?: ReactNode; field?: string }) {
  return (
    <div className="stat-tile" data-field={field ?? 'stat-tile'}>
      <div className="stat-tile-label">{label}</div>
      <div className="stat-tile-value num">{value}</div>
      {sub && <div className="stat-tile-sub">{sub}</div>}
    </div>
  );
}
