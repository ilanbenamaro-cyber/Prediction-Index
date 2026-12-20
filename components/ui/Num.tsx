// components/ui/Num.tsx — a number on screen, always through THE formatter (lib/fmt.mjs), set in the tabular mono
// face. `format` picks the formatter; `opts` are its own options, unchanged. Null or non-finite input renders "—"
// (the formatters' rule), never 0 or NaN. Colour is not this component's job: wrap it when a value carries a kind.
import { fmtNum, fmtUsd, fmtUsdCompact, fmtPct, fmtRate, fmtPp, fmtCents, fmtShares, fmtDec } from '@/lib/fmt.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const FORMATS = {
  num: (v: number | null, o?: any) => fmtNum(v, o),
  usd: (v: number | null, o?: any) => fmtUsd(v, o),
  usdCompact: (v: number | null) => fmtUsdCompact(v),
  pct: (v: number | null, o?: any) => fmtPct(v, o),
  rate: (v: number | null) => fmtRate(v),
  pp: (v: number | null, o?: any) => fmtPp(v, o),
  cents: (v: number | null, o?: any) => fmtCents(v, o),
  shares: (v: number | null) => fmtShares(v),
  dec: (v: number | null, o?: any) => fmtDec(v, typeof o === 'number' ? o : o?.digits),
} as const;

export type NumFormat = keyof typeof FORMATS;

export function Num({
  value,
  format = 'num',
  opts,
  field,
}: {
  value: number | null | undefined;
  format?: NumFormat;
  opts?: Record<string, unknown> | number;
  field?: string;
}) {
  return (
    <span className="num" data-field={field}>
      {FORMATS[format](value ?? null, opts)}
    </span>
  );
}
