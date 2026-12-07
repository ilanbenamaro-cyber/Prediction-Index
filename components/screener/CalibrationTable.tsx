// components/screener/CalibrationTable.tsx — LEDGER-style calibration list (0 radius, mono numbers, colour = meaning).
// Pure presentational server components; no client JS. Every surface carries the label
// "statistical, not guaranteed" (design §6).
import Link from 'next/link';
import { fmtAge, fmtCents, fmtDays, fmtUsd, rowStatus } from '@/lib/screener-format.mjs';
import { CATEGORIES, CONCENTRATION_NOTE, LABEL } from '@/lib/calibration-format.mjs';
import { ScreenerStyles } from '@/components/screener/ScreenerTable';

export interface CalRow {
  id: string; marketId: string; eventId: string | null; question: string; eventTitle: string | null; polymarketUrl: string | null; evUsd: number; side: 'YES' | 'NO';
  ask: number; rate: number | null; lo: number | null; hi: number | null; n: number | null;
  evPerShare: number; sizeUsd: number; daysToEnd: number; ageSec: number | null;
  stale: boolean; tradable: boolean; reason: string | null; category: string; href: string;
}

const TONE: Record<string, string> = { up: 'is-up', warn: 'conf-med', neutral: 'faint' };
const p3 = (v: number | null) => (v == null ? '—' : v.toFixed(3));

export function CalibrationFilters({ values }: { values: Record<string, string | undefined> }) {
  return (
    <form method="get" action="/screener/calibration" className="scr-filters">
      <label className="label">Category
        <select name="category" defaultValue={values.category ?? ''}>
          <option value="">all</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <label className="label">Side
        <select name="side" defaultValue={values.side ?? ''}>
          <option value="">both</option>
          <option value="YES">YES</option>
          <option value="NO">NO</option>
        </select>
      </label>
      <label className="label">Min EV ¢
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
      <label className="label scr-chk" title="Rows whose expected value is under $1 in total are hidden by default">
        <input type="checkbox" name="small" value="1" defaultChecked={values.small === '1'} /> Show under $1
      </label>
      <button type="submit" className="mono">Apply</button>
      <Link href="/screener/calibration" className="faint mono">Reset</Link>
      <ScreenerStyles />
    </form>
  );
}

export function CalibrationTable({ rows, events }: { rows: CalRow[]; events: Map<string, number> }) {
  if (rows.length === 0) {
    return (
      <div className="scr-state">
        <div className="mono">No calibration signals worth trading right now</div>
        <div className="faint mono scr-detail">A row appears only when even the pessimistic end of a live bin&apos;s interval beats the ask plus fees; rows under $1 expected are hidden unless you tick &ldquo;Show under $1&rdquo;.</div>
      </div>
    );
  }
  return (
    <>
      <table className="scr-table" data-field="calibration-table">
        <thead>
          <tr>
            <th>Market</th><th>Buy</th><th className="r">Ask</th><th className="r">Bin resolved</th>
            <th className="r">n</th><th className="r">EV $</th><th className="r">EV/sh</th><th className="r">Size</th>
            <th className="r">Days</th><th className="r">Quote age</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const st = rowStatus(r);
            const shared = r.eventId ? (events.get(r.eventId) ?? 0) : 0;
            return (
              <tr key={r.id} className={r.tradable ? '' : 'scr-untradable'}>
                <td>
                  <Link href={r.href} className="scr-link">{r.question}</Link>
                  {r.polymarketUrl ? <> <a href={r.polymarketUrl} target="_blank" rel="noopener noreferrer" className="faint mono scr-pm" title="Open on Polymarket" data-field="polymarket">↗</a></> : null}
                  {r.eventTitle && r.eventTitle !== r.question ? <div className="faint mono">{r.eventTitle}</div> : null}
                  {shared > 1 ? <span className="faint mono" title={CONCENTRATION_NOTE}> · {shared} rows in event</span> : null}
                </td>
                <td className="mono">{r.side}</td>
                <td className="r mono">{r.ask.toFixed(3)}</td>
                <td className="r mono">{p3(r.rate)} [{p3(r.lo)}–{p3(r.hi)}]</td>
                <td className="r mono">{r.n?.toLocaleString('en-US') ?? '—'}</td>
                <td className={`r mono ${r.evUsd > 0 && r.tradable ? 'is-up' : ''}`} data-field="ev-usd">${r.evUsd.toFixed(2)}</td>
                <td className={`r mono ${r.evPerShare > 0 && r.tradable ? 'is-up' : ''}`}>{fmtCents(r.evPerShare)}</td>
                <td className="r mono">{fmtUsd(r.sizeUsd)}</td>
                <td className="r mono">{fmtDays(r.daysToEnd)}</td>
                <td className="r mono">{fmtAge(r.ageSec)}</td>
                <td className="mono"><span className={TONE[st.tone]} data-field="status">{st.text}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="faint mono scr-detail">{rows.length} signal{rows.length === 1 ? '' : 's'} · {LABEL} · <a href="#method" className="scr-link">method</a></div>
    </>
  );
}

/** Static method note (design §6): the rules in plain words. */
export function MethodNote({ splitDate }: { splitDate: string | null }) {
  return (
    <section id="method" className="scr-note faint mono" data-field="method-note">
      <div className="label">Method · {LABEL}</div>
      <ul>
        <li>History: every resolved Polymarket Yes/No market since 2023-01-01 that traded at least $10,000 and resolved cleanly to 1 or 0.</li>
        <li>Each market is sampled at most once per horizon, at the daily price 2, 7 or 30 days before its end date, and only if it was still open then (no look-ahead).</li>
        <li>Bins: category (from event tags) × price band × horizon. A bin needs 200 markets before and 200 after {String(splitDate ?? '2025-07-01').slice(0, 10)}; it goes live only if both halves show the same bias. Otherwise it shows &ldquo;collecting&rdquo; or &ldquo;unconfirmed&rdquo; and no rate.</li>
        <li>A row appears only when the pessimistic end of the bin&apos;s 95% Wilson interval still beats the executable ask plus the taker fee, at least 24 hours before end, on a market that has traded $10,000.</li>
        <li>EV/share uses the bin&apos;s observed rate; size counts only ask levels that keep the edge and stay in the bin&apos;s price band. Past calibration does not guarantee future resolution.</li>
      </ul>
    </section>
  );
}
