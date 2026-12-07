// app/(app)/screener/page.tsx — edge screener. Server component: reads edges_current via the
// server-only service-role module and renders into <main className="detail">. Filters are URL
// search params applied by a plain GET form (no client JS).
import { readScreener } from '@/lib/screener-read.mjs';
import { parseParams } from '@/lib/screener-format.mjs';
import { ScreenerTable, ScreenerFilters, StaleBanner, ScreenerTabs } from '@/components/screener/ScreenerTable';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export default async function ScreenerPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) sp[k] = Array.isArray(v) ? v[0] : v;
  const filters = parseParams(sp);

  let result: Awaited<ReturnType<typeof readScreener>> | null = null;
  let error: string | null = null;
  try {
    result = await readScreener(filters);
  } catch (e) {
    error = e instanceof Error ? e.message : 'unknown error';
  }

  return (
    <section className="scr">
      <h1 className="scr-h label">Edge screener</h1>
      <ScreenerTabs active="edges" />
      <ScreenerFilters values={sp} />
      {error || !result ? (
        <div className="scr-state" role="alert">
          <div className="is-down mono">Screener unavailable</div>
          <div className="faint mono scr-detail">{error}</div>
        </div>
      ) : (
        <>
          <StaleBanner text={result.banner} />
          <ScreenerTable rows={result.rows} scannedAt={result.scannedAt} />
        </>
      )}
    </section>
  );
}
