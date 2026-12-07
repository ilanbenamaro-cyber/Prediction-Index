// components/screener/ScreenerTable.tsx — LEDGER-style edge table (0 radius, mono numbers,
// colour = meaning). Pure presentational server components; no client JS.
import Link from 'next/link';
import { fmtAge, fmtCents, fmtPct, fmtDays, fmtUsd, rowStatus, SIZE_NOTE } from '@/lib/screener-format.mjs';

const fmtUsd2 = (v: number) => (v > 0 && v < 0.01 ? '<$0.01' : `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}`);

export interface ScreenerRow {
  id: string; family: string; event: string; trade: string; polymarketUrl: string | null; netUsd: number;
  netPerShare: number; annualized: number | null; sizeUsd: number;
  daysToResolution: number | null; ageSec: number | null;
  stale: boolean; tradable: boolean; reason: string | null; href: string;
}

const TONE: Record<string, string> = { up: 'is-up', warn: 'conf-med', neutral: 'faint' };

export function StaleBanner({ text }: { text: string | null }) {
  if (!text) return null;
  return <div className="scr-banner mono" role="alert" data-field="stale-banner">{text}</div>;
}

const fmtScan = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'never');

export function ScreenerFilters({ values }: { values: Record<string, string | undefined> }) {
  return (
    <form method="get" action="/screener" className="scr-filters">
      <label className="label">Family
        <select name="family" defaultValue={values.family ?? ''}>
          <option value="">all</option>
          <option value="deadline">deadline</option>
          <option value="threshold">threshold</option>
          <option value="exclusive">exclusive</option>
        </select>
      </label>
      <label className="label">Min net ¢
        <input name="min" inputMode="decimal" defaultValue={values.min ?? ''} className="mono" />
      </label>
      <label className="label">Min size $
        <input name="size" inputMode="decimal" defaultValue={values.size ?? ''} className="mono" />
      </label>
      <label className="label">Within days
        <input name="days" inputMode="decimal" defaultValue={values.days ?? ''} className="mono" />
      </label>
      <label className="label scr-chk">
        <input type="checkbox" name="all" value="1" defaultChecked={values.all === '1'} /> Show untradable
      </label>
      <label className="label scr-chk" title="Rows that make less than $1 in total are hidden by default">
        <input type="checkbox" name="small" value="1" defaultChecked={values.small === '1'} /> Show under $1
      </label>
      <button type="submit" className="mono">Apply</button>
      <Link href="/screener" className="faint mono">Reset</Link>
      <ScreenerStyles />
    </form>
  );
}

export function ScreenerTable({ rows, scannedAt }: { rows: ScreenerRow[]; scannedAt: string | null }) {
  if (rows.length === 0) {
    return (
      <div className="scr-state">
        <div className="mono">No edges worth trading right now</div>
        <div className="faint mono scr-detail">Edges under $1 total are hidden — tick &ldquo;Show under $1&rdquo; to see them.</div>
        <div className="faint mono scr-detail">Last scan: {fmtScan(scannedAt)}</div>
      </div>
    );
  }
  return (
    <>
      <table className="scr-table">
        <thead>
          <tr>
            <th>Family</th><th>Event</th><th>Trade</th>
            <th className="r">Net $</th><th className="r">Net/sh</th><th className="r">Ann.</th><th className="r">Size</th>
            <th className="r">Days</th><th className="r">Quote age</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const st = rowStatus(r);
            return (
            <tr key={r.id} className={r.tradable ? '' : 'scr-untradable'}>
              <td className="mono">{r.family}</td>
              <td className="scr-event">
                <Link href={r.href} className="scr-link">{r.event}</Link>
                {r.polymarketUrl ? <> <a href={r.polymarketUrl} target="_blank" rel="noopener noreferrer" className="faint mono scr-pm" title="Open on Polymarket" data-field="polymarket">↗</a></> : null}
              </td>
              <td className="mono">{r.trade}</td>
              <td className={`r mono ${r.netUsd > 0 ? (r.tradable ? 'is-up' : '') : 'is-down'}`} data-field="net-usd">{fmtUsd2(r.netUsd)}</td>
              <td className={`r mono ${r.netPerShare > 0 ? (r.tradable ? 'is-up' : '') : 'is-down'}`}>{fmtCents(r.netPerShare)}</td>
              <td className="r mono">{fmtPct(r.annualized)}</td>
              <td className="r mono">{fmtUsd(r.sizeUsd)}</td>
              <td className="r mono">{fmtDays(r.daysToResolution)}</td>
              <td className="r mono">{fmtAge(r.ageSec)}</td>
              <td className="mono"><span className={TONE[st.tone]} data-field="status">{st.text}</span></td>
            </tr>
            );
          })}
        </tbody>
      </table>
      <div className="faint mono scr-detail" data-field="size-note">{SIZE_NOTE}</div>
      <div className="faint mono scr-detail">{rows.length} edge{rows.length === 1 ? '' : 's'} · last scan {fmtScan(scannedAt)}</div>
    </>
  );
}

/** Contradictions | Calibration tabs (phase 2). */
export function ScreenerTabs({ active }: { active: 'edges' | 'calibration' }) {
  return (
    <nav className="scr-tabs mono" aria-label="Screener">
      <Link href="/screener" className={active === 'edges' ? 'scr-tab is-active' : 'scr-tab'} aria-current={active === 'edges' ? 'page' : undefined}>Contradictions</Link>
      <Link href="/screener/calibration" className={active === 'calibration' ? 'scr-tab is-active' : 'scr-tab'} aria-current={active === 'calibration' ? 'page' : undefined}>Calibration</Link>
    </nav>
  );
}

/** Rendered once by each screener page's filters form (always present on the page). */
export function ScreenerStyles() {
  return (
    <style>{`
      .scr { padding: var(--sp-4); }
      .scr-h { margin: 0 0 var(--sp-3); }
      .scr-filters { display:flex; flex-wrap:wrap; align-items:flex-end; gap:var(--sp-3); margin-bottom:var(--sp-4); }
      .scr-filters label { display:flex; flex-direction:column; gap:var(--sp-1); }
      .scr-filters .scr-chk { flex-direction:row; align-items:center; }
      .scr-filters select, .scr-filters input:not([type=checkbox]), .scr-filters button {
        background:var(--bg-card); color:var(--text); border:1px solid var(--border-strong);
        border-radius:var(--radius-sm); padding:var(--sp-1) var(--sp-2); font-size:var(--fs-body); }
      .scr-filters input:not([type=checkbox]) { width:88px; }
      .scr-filters button { cursor:pointer; }
      .scr-table { width:100%; border-collapse:collapse; font-size:var(--fs-body); }
      .scr-table th { text-align:left; font-family:var(--font-mono); font-size:var(--fs-micro);
        text-transform:uppercase; letter-spacing:var(--track-label); color:var(--text-muted);
        font-weight:400; padding:var(--sp-2); border-bottom:1px solid var(--border-strong); }
      .scr-table td { padding:var(--sp-2); border-bottom:1px solid var(--border); vertical-align:top; }
      .scr-table .r { text-align:right; }
      .scr-link { color:var(--text); }
      .scr-link:hover { text-decoration:underline; }
      .scr-pm { text-decoration:none; }
      .scr-event { min-width:16rem; }
      .scr-pm:hover { color:var(--text); }
      .scr-untradable td { color:var(--text-faint); }
      .scr-untradable .scr-link { color:var(--text-faint); }
      .scr-banner { border:1px solid var(--accent-amber); padding:var(--sp-2) var(--sp-3); margin-bottom:var(--sp-3); color:var(--text-muted); }
      .scr-state { padding:var(--sp-8) var(--sp-4); border:1px solid var(--border); }
      .scr-detail { margin-top:var(--sp-2); font-size:var(--fs-tiny); }
      .scr-tabs { display:flex; gap:var(--sp-4); margin:0 0 var(--sp-3); border-bottom:1px solid var(--border); }
      .scr-tab { color:var(--text-muted); padding:var(--sp-1) 0; border-bottom:2px solid transparent; }
      .scr-tab.is-active { color:var(--text); border-bottom-color:var(--text); }
      .scr-label { border:1px solid var(--border-strong); padding:var(--sp-2) var(--sp-3); margin-bottom:var(--sp-3); }
      .scr-note { margin-top:var(--sp-6); max-width:72ch; font-size:var(--fs-tiny); line-height:1.6; }
      .scr-note li { margin-bottom:var(--sp-1); }
    `}</style>
  );
}
