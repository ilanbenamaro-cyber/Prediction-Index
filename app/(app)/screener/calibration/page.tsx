// app/(app)/screener/calibration/page.tsx — calibration list (phase 2). Server component: reads calibration_current
// via the server-only service-role module. Filters are URL search params applied by a plain GET form (no client JS).
import { readCalibrationScreener } from '@/lib/calibration-read.mjs';
import { calHeader, parseCalParams } from '@/lib/calibration-format.mjs';
import { StaleBanner, ScreenerTabs } from '@/components/screener/ScreenerTable';
import { CalibrationTable, CalibrationFilters, MethodNote, type CalRow } from '@/components/screener/CalibrationTable';

export const dynamic = 'force-dynamic';

type SP = Record<string, string | string[] | undefined>;

export default async function CalibrationScreenerPage({ searchParams }: { searchParams: Promise<SP> }) {
  const raw = await searchParams;
  const sp: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) sp[k] = Array.isArray(v) ? v[0] : v;
  const filters = parseCalParams(sp);

  let result: Awaited<ReturnType<typeof readCalibrationScreener>> | null = null;
  let error: string | null = null;
  try {
    result = await readCalibrationScreener(filters);
  } catch (e) {
    error = e instanceof Error ? e.message : 'unknown error';
  }
  const meta = result?.meta ?? null;

  return (
    <section className="scr">
      <h1 className="scr-h label">Edge screener</h1>
      <ScreenerTabs active="calibration" />
      <div className="scr-label mono" data-field="calibration-header">
        {calHeader({ binsVersion: meta?.version ?? null, marketCount: meta?.marketCount ?? NaN, splitDate: meta?.splitDate ?? null })}
      </div>
      <CalibrationFilters values={sp} />
      {error || !result ? (
        <div className="scr-state" role="alert">
          <div className="is-down mono">Calibration unavailable</div>
          <div className="faint mono scr-detail">{error}</div>
        </div>
      ) : !meta ? (
        <div className="scr-state">
          <div className="mono">Collecting history</div>
          <div className="faint mono scr-detail">No calibration bins have been built yet, so no market can be rated.</div>
        </div>
      ) : (
        <>
          <StaleBanner text={result.banner} />
          <CalibrationTable rows={result.rows as CalRow[]} events={result.events} />
        </>
      )}
      <MethodNote splitDate={meta?.splitDate ?? null} />
    </section>
  );
}
