// components/ui/AsOf.tsx — the "as of" stamp beside a number a user may act on (D44): a <time> with the machine
// instant in dateTime and THE date-time standard from lib/fmt.mjs ("as of Dec 17, 14:47 UTC"). A missing or
// unparseable instant says "as of —", never the render time. Server-rendered; the live "N min ago" version that
// re-reads the clock is components/zones/PriceAge.
import { fmtDateTime, DASH } from '@/lib/fmt.mjs';

export function AsOf({ at, field, prefix = 'as of' }: { at: string | null | undefined; field?: string; prefix?: string }) {
  const ms = Date.parse(at ?? '');
  const ok = Number.isFinite(ms);
  return (
    <span className="as-of" data-field={field ?? 'as-of'}>
      {prefix} {ok ? <time dateTime={new Date(ms).toISOString()}>{fmtDateTime(ms)}</time> : DASH}
    </span>
  );
}
