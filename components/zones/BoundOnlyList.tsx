// components/zones/BoundOnlyList.tsx — R8 (methodology 1.19.0): ladder rungs quoted on one side of the book are
// bounds, not midpoints, so they are left out of the curve and listed here as "≤ ask" / "≥ bid". Formats stored
// values only (derived.bound_only).
import { boundText } from '@/lib/bounds-format.mjs';
import type { BoundRung } from './market-record';
import { PriceAge } from './PriceAge';

export function BoundOnlyList({ rungs, asOf = null, isFinal = false }: { rungs: BoundRung[]; asOf?: string | null; isFinal?: boolean }) {
  if (!Array.isArray(rungs) || rungs.length === 0) return null;
  return (
    <section className="detail-section" data-field="bound-only">
      <h2 className="detail-h2">
        One-sided quotes <span className="faint">· bounds, not in the curve</span> <PriceAge asOf={asOf} isFinal={isFinal} />
      </h2>
      <ul className="detail-bounds num">
        {rungs.map((r, i) => (
          <li key={i}>
            <span className="tl">{r.label ?? String(r.threshold)}</span> <span>{boundText(r.bound, r.value)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
