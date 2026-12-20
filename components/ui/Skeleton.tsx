// components/ui/Skeleton.tsx — placeholder bars while something loads. One status region names the work for screen
// readers ("Loading opportunities"); the bars are decorative. The shimmer stops under prefers-reduced-motion.
import { SrOnly } from './SrOnly';

export function Skeleton({ label, lines = 3, field }: { label: string; lines?: number; field?: string }) {
  return (
    <div className="skeleton" role="status" aria-live="polite" data-field={field ?? 'skeleton'}>
      <SrOnly>{label}</SrOnly>
      {Array.from({ length: Math.max(1, lines) }, (_, i) => (
        <span key={i} className="skeleton-bar" aria-hidden="true" style={{ width: `${[92, 76, 58, 84, 66][i % 5]}%` }} />
      ))}
    </div>
  );
}
