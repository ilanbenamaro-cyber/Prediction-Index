// components/screener/CalibrationPanel.tsx — one market's calibration (design §6). Server component, no client JS.
// Only a live bin shows numbers; collecting / unconfirmed show status and n. The asks are DISPLAY ONLY (fetched at
// render, labelled with their time, never written); no ask -> "no executable ask", never a number.
import Link from 'next/link';
import { LOG_CADENCE_NOTE } from '@/lib/edge-format.mjs';
import { BAND_LABELS, HORIZON_LABELS, LABEL, fmtBinsAsOf, panelModel } from '@/lib/calibration-format.mjs';
import { fmtCents, polymarketUrl } from '@/lib/screener-format.mjs';
import { ScreenerStyles } from '@/components/screener/ScreenerStyles';

type Side = { side: 'YES' | 'NO'; ask: number | null; band: number | null; binKey: string | null; bin: any };
export interface CalMarketData {
  market: { id: string; question: string | null; endDate: string | null; closed: boolean; volume: number; slug: string | null };
  eventSlug: string | null; eventTitle: string | null;
  category: string; yesNo: boolean; daysToEnd: number | null; horizon: string | null;
  sides: Side[]; booksAt: string | null; booksError: string | null; /* a safeError ref, never error text */
  binsMeta: { version: string; marketCount: number; splitDate: string | null; builtAt?: string | null } | null;
  current: any[]; events: { seq: number; kind: string; reason: string | null; at: string; books_sha256: string | null }[];
  olderOmitted?: boolean;
}

const p3 = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(3));
const POS: Record<string, string> = {
  below_interval: 'ask below the interval', above_interval: 'ask above the interval', inside_interval: 'ask inside the interval',
};
const STATUS: Record<string, string> = {
  live: 'live', collecting: 'collecting — fewer than 200 markets in a half', unconfirmed: 'unconfirmed — bias not repeated out of sample', no_bin: 'no bin',
};

export function CalibrationPanel({ d }: { d: CalMarketData }) {
  const why = !d.yesNo ? 'Not a Yes/No market: calibration does not rate it.'
    : d.market.closed ? 'This market is closed.'
    : !d.horizon ? 'Outside the calibrated horizons (end date must be 0–60 days away).'
    : null;
  return (
    <section className="scr" data-zone="calibration-market">
      <ScreenerStyles />
      <div className="faint mono"><Link href="/?type=statistical" className="scr-link">← Opportunities</Link></div>
      <h1 className="scr-h">{d.market.question ?? d.market.id}</h1>
      {polymarketUrl(d.eventSlug, d.market.slug) ? (
        <div className="mono scr-detail"><a className="scr-link" href={polymarketUrl(d.eventSlug, d.market.slug)!} target="_blank" rel="noopener noreferrer" data-field="polymarket">Open on Polymarket ↗</a></div>
      ) : null}
      <div className="scr-label mono" data-field="calibration-label">CALIBRATION · {LABEL} · {d.category}
        {d.horizon ? ` · ${HORIZON_LABELS[d.horizon as keyof typeof HORIZON_LABELS]}` : ''}
        {d.binsMeta ? ` · bins v${d.binsMeta.version}` : ' · no bins yet'}</div>
      {d.binsMeta ? <div className="faint mono scr-detail" data-field="bins-as-of">bins as of {fmtBinsAsOf(d.binsMeta.builtAt) ?? 'unknown'}</div> : null}
      {why ? <div className="scr-state mono">{why}</div> : (
        <table className="scr-table" data-field="calibration-panel">
          <thead><tr><th>Side</th><th className="r">Ask now</th><th title="Bins are by the YES price; a NO ask of p sits in the band of 1 − p">YES-price band</th><th>Bin status</th><th className="r">n</th><th className="r">Resolved</th><th>Ask vs bin</th></tr></thead>
          <tbody>
            {d.sides.map((s) => {
              const pm = panelModel({ bin: s.bin, side: s.side, ask: s.ask }) as ReturnType<typeof panelModel> & { position?: string | null };
              return (
                <tr key={s.side}>
                  <td className="mono">{s.side}</td>
                  <td className="r mono">{s.ask == null ? 'no executable ask' : s.ask.toFixed(3)}</td>
                  <td className="mono">{s.band == null ? '—' : BAND_LABELS[s.band]}</td>
                  <td className="mono" data-field="bin-status">{STATUS[pm.status] ?? pm.status}</td>
                  <td className="r mono">{pm.n?.toLocaleString('en-US') ?? '—'}</td>
                  <td className="r mono">{pm.rate == null ? '—' : `${p3(pm.rate)} [${p3(pm.lo)}–${p3(pm.hi)}]`}</td>
                  <td className="mono">{pm.position ? POS[pm.position] : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="faint mono scr-detail">
        {d.booksError ? `Live asks unavailable right now (ref ${d.booksError}).` : d.booksAt ? `Asks fetched ${d.booksAt.replace('T', ' ').slice(0, 19)} UTC — display only, not recorded.` : 'No books fetched.'}
      </div>
      <h2 className="label scr-note">On the list now</h2>
      {d.current.length === 0 ? <div className="faint mono">Not on the calibration list.</div> : (
        <ul className="mono">
          {d.current.map((s) => <li key={s.id}>{s.side} at {s.ask.toFixed(3)} · EV {fmtCents(s.evPerShare)}/sh · {s.shares} sh · bins v{s.binsVersion}{s.binsBuiltAt ? ` as of ${fmtBinsAsOf(s.binsBuiltAt)}` : ''}{s.missingAtLastScan ? <span className="faint" data-field="missing"> · missing at last scan: not tradable now</span> : null}</li>)}
        </ul>
      )}
      <h2 className="label scr-note">Signal log</h2>
      {d.events.length === 0 ? <div className="faint mono">No recorded signals for this market.</div> : (
        <table className="scr-table"><tbody>
          {d.events.map((e) => (
            <tr key={e.seq}><td className="mono">{e.at.replace('T', ' ').slice(0, 19)}</td><td className="mono">{e.kind}{e.reason ? ` (${e.reason})` : ''}</td><td className="faint mono">books {e.books_sha256?.slice(0, 12) ?? '—'}</td></tr>
          ))}
        </tbody></table>
      )}
      {d.olderOmitted && <div className="faint mono scr-detail" data-field="older-omitted">Latest 200 events shown; older events omitted.</div>}
      {d.events.length > 0 && <div className="faint mono scr-detail" data-field="log-cadence">{LOG_CADENCE_NOTE}</div>}
      <div className="faint mono scr-detail"><Link href="/how-it-works" className="scr-link">How calibration works</Link></div>
    </section>
  );
}
