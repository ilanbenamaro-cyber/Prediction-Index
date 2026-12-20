// components/screener/EdgeDetail.tsx — the edge detail page (mono numbers; colour = meaning per ruling R3: green only
// on the guaranteed net, red on a loss, every state a neutral StateChip). Server component; only EdgeBooksVerify is
// client. The full redesign is PR 5.6.
import Link from 'next/link';
import { polymarketUrl } from '@/lib/screener-format.mjs';
import { fmtCents, fmtPct, fmtDays, fmtUsd, fmtShares, fmtDateTime, fmtRelative, fmtMinutes } from '@/lib/fmt.mjs';
import {
  mathsLine, levelRows, historyRows, historySpells, legTitle, netClass, edgeStatus, fillLine, RESOLUTION_RISK_NOTE,
  gapsText, OLDER_OMITTED_TEXT, HISTORY_LIMIT, LOG_CADENCE_NOTE, feeModelLine, buyLines, heldNote,
} from '@/lib/edge-format.mjs';

/** "0.2¢" or "0.2–0.3¢"-style range; "—" when unknown. */
function range(lo: number | null, hi: number | null, fmt: (v: number) => string) {
  if (lo == null || hi == null) return '—';
  return lo === hi ? fmt(lo) : `${fmt(lo)} – ${fmt(hi)}`;
}
import { EdgeBooksVerify } from './EdgeBooksVerify';
import { LinkOut } from '@/components/ui/LinkOut';
import { StateChip } from '@/components/ui/StateChip';

interface Level { price: number; size: number }
interface LevelRow { price: number; size: number }
interface Leg { marketId: string; token: string; side: 'YES' | 'NO'; question: string; slug?: string }
export interface EdgeData {
  id: string; family: string; eventId: string; eventSlug?: string; eventTitle?: string; legs: Leg[]; payout: number; maxLevels: number;
  shares: number; perShareCost: number; gross: number; net: number; netPerShare: number;
  annualized: number | null; daysToResolution: number | null; minOrderShares?: number | null; tradable: boolean; reason: string | null;
  booksSha256: string; booksUsed: Level[][]; computedAt: string;
  feeModel?: 'worst_of_two_topup'; netUsdcFee?: number; netShareFee?: number; legShares?: number[];
}
export interface EdgeEvent { seq: number; kind: string; at: string; edge: EdgeData | null }


export function EdgeDetail({ edge, current, firstSeenAt, updatedAt, events, canonical, nowMs, olderOmitted = false, absentScans = 0, gaps = 0 }: {
  edge: EdgeData; current: boolean; firstSeenAt: string; updatedAt: string; events: EdgeEvent[]; canonical: string; nowMs: number;
  olderOmitted?: boolean; absentScans?: number; gaps?: number;
}) {
  const m = mathsLine(edge);
  const fl = feeModelLine(edge);
  const tickets = buyLines(edge);
  const st = edgeStatus(edge, { current, nowMs, absentScans });
  const netCls = (v: number) => netClass(v, { feesUnknown: m.feesUnknown, live: st.tone === 'up' }); // lib/edge-format.mjs
  const hist = historyRows(events);
  const spells = historySpells(events, { openGaps: gaps });
  return (
    <section className="ed">
      <div className="ed-nav"><Link href="/" className="mono">← Opportunities</Link></div>
      {edge.eventTitle ? <h1 className="ed-title" data-field="event-title">{edge.eventTitle}</h1> : null}
      <div className="ed-h label">Edge {edge.id} · {edge.family}</div>
      {polymarketUrl(edge.eventSlug) ? (
        <div className="mono"><LinkOut className="ed-pm" href={polymarketUrl(edge.eventSlug)!} field="polymarket-event">Open event on Polymarket</LinkOut></div>
      ) : null}
      <div className="ed-status mono">
        {st.tone === 'up' ? <span data-field="status">{st.text}</span> : <StateChip icon={st.tone === 'warn' ? 'untradable' : 'info'} field="status">{st.text}</StateChip>}
        {!current && edge.reason && <span className="faint"> · last state: untradable: {edge.reason}</span>}
        <span className="faint"> · event {edge.eventId}</span>
      </div>

      <h2 className="ed-s label">Legs (buy all)</h2>
      <table className="ed-table">
        <thead><tr><th>#</th><th>Side · question</th><th>Market</th></tr></thead>
        <tbody>
          {edge.legs.map((l, i) => (
            <tr key={l.token}>
              <td className="mono">{i + 1}</td>
              <td>{legTitle(l)}</td>
              <td className="mono">
                {polymarketUrl(edge.eventSlug, l.slug)
                  ? <LinkOut className="ed-pm" href={polymarketUrl(edge.eventSlug, l.slug)!} field="polymarket-leg">{l.side} on Polymarket</LinkOut>
                  : <span className="faint" title="This edge was recorded before slugs were stored, so only the market id is shown">market id {l.marketId}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {tickets && (
        <div className="ed-maths mono" data-field="buy-lines">
          {tickets.map((t, i) => <div key={i}>{t.text}</div>)}
          <div className="faint ed-key">{heldNote(edge)}</div>
        </div>
      )}

      <h2 className="ed-s label">The maths</h2>
      <div className="ed-maths mono" data-field="maths">
        <div><span className="faint">per share </span><span data-field="maths-ps">{m.text.perShare}</span></div>
        <div><span className="faint">total ({fmtShares(edge.shares)} sh) </span><span data-field="maths-total">{m.text.total}</span></div>
        <div className="faint ed-key">payout − cost − fees = {m.netLabel} · asks walked up to {edge.maxLevels} level{edge.maxLevels === 1 ? '' : 's'}</div>
        {fl && <div className="faint ed-key" data-field="fee-line">{fl.line}</div>}
      </div>
      <dl className="ed-kv mono">
        <div><dt className="label">{m.feesUnknown ? 'Net before fees / share' : 'Net / share'}</dt><dd className={netCls(edge.netPerShare)}>{fmtCents(edge.netPerShare)}</dd></div>
        <div><dt className="label">{m.feesUnknown ? 'Net before fees' : 'Net total'}</dt><dd className={netCls(edge.net)}>{fmtUsd(edge.net)}</dd></div>
        <div><dt className="label">Size</dt><dd>{fmtUsd(edge.shares * edge.perShareCost)} · {fmtShares(edge.shares)} sh</dd></div>
        <div><dt className="label">Annualized</dt><dd>{fmtPct(edge.annualized)}</dd></div>
        <div><dt className="label">Min order</dt><dd>{edge.minOrderShares == null ? '—' : `${fmtShares(edge.minOrderShares)} sh`}</dd></div>
        <div><dt className="label">Days to resolution</dt><dd>{fmtDays(edge.daysToResolution)}</dd></div>
        <div><dt className="label">First seen</dt><dd data-field="first-seen" title={fmtRelative(firstSeenAt)}>{fmtDateTime(firstSeenAt)}</dd></div>
        <div><dt className="label">{current ? 'Last scan' : 'Last seen'}</dt><dd title={fmtRelative(updatedAt)}>{fmtDateTime(updatedAt)}</dd></div>
      </dl>

      <h2 className="ed-s label">Book levels touched (full displayed depth — the hashed evidence)</h2>
      <div className="ed-books">
        {edge.legs.map((l, i) => (
          <div key={l.token} className="ed-book" data-field="book">
            <div className="mono ed-book-h">{i + 1}. {l.side} <span className="faint">{l.question}</span></div>
            <table className="ed-table">
              <thead><tr><th className="r">Price</th><th className="r">Size</th></tr></thead>
              <tbody>
                {(levelRows(edge.booksUsed[i] ?? []) as LevelRow[]).map((r, k) => (
                  <tr key={k}>
                    <td className="r mono">{fmtCents(r.price)}</td>
                    <td className="r mono">{fmtShares(r.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      <div className="faint mono ed-note" data-field="fill-line">{fillLine(edge)}</div>

      <h2 className="ed-s label">Books hash</h2>
      <div className="faint mono ed-note">sha256 of the canonical JSON of the books above. Recompute it in this browser.</div>
      <EdgeBooksVerify canonical={canonical} publishedHash={edge.booksSha256} />

      <h2 className="ed-s label">Resolution risk</h2>
      <div className="ed-risk" data-field="risk-note"><StateChip icon="risk">Resolution risk</StateChip> {RESOLUTION_RISK_NOTE}</div>

      {hist.length > 0 && (
        <>
          <h2 className="ed-s label">History</h2>
          <table className="ed-table" data-field="history-spells">
            <thead><tr><th>Open</th><th>Until</th><th className="r">Net/sh</th><th className="r">Size</th><th>Changes</th></tr></thead>
            <tbody>
              {spells.map((s, i) => (
                <tr key={i}>
                  <td className="mono">{s.truncated ? '… ' : ''}{s.from}</td>
                  <td className="mono">{s.open ? (absentScans > 0 ? <span className="faint">still open · missing at last scan</span> : <span>still open</span>) : <>{s.to} <span className="faint">({fmtMinutes(s.minutes)})</span></>}</td>
                  <td className="r mono">{range(s.netMin, s.netMax, fmtCents)}{s.feesUnknown && <> <StateChip icon="fee">fees unknown</StateChip></>}</td>
                  <td className="r mono">{range(s.sizeMin, s.sizeMax, fmtUsd)}</td>
                  <td className="mono faint">{[s.reopens ? `reopened ${s.reopens}×` : null, s.resizes ? `${s.resizes} size change${s.resizes === 1 ? '' : 's'}` : null, gapsText(s.gaps)].filter(Boolean).join(' · ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="faint mono ed-note">Openings less than 10 minutes apart are one spell. {olderOmitted ? `Only the latest ${HISTORY_LIMIT} events are shown; ${OLDER_OMITTED_TEXT}. ` : ''}Every logged event is kept below. <span data-field="log-cadence">{LOG_CADENCE_NOTE}</span></div>
          <details className="ed-raw">
            <summary className="mono faint">Raw event log ({hist.length})</summary>
          <table className="ed-table" data-field="history">
            <thead><tr><th>When</th><th>Event</th><th className="r">Net/sh</th><th className="r">Size</th></tr></thead>
            <tbody>
              {hist.map((h) => (
                <tr key={h.seq}>
                  <td className="mono">{h.at}</td>
                  <td className="mono">{h.kind}</td>
                  <td className="r mono">{h.netPerShare == null ? '—' : fmtCents(h.netPerShare)}{h.feesUnknown && <> <StateChip icon="fee">fees unknown</StateChip></>}</td>
                  <td className="r mono">{h.sizeUsd == null ? '—' : fmtUsd(h.sizeUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </details>
        </>
      )}
      <Styles />
    </section>
  );
}

function Styles() {
  return (
    <style>{`
      .ed { padding: var(--sp-4); max-width: 960px; }
      .ed-note { margin-top: var(--sp-2); font-size: var(--fs-12); }
      .ed-raw { margin-top: var(--sp-3); }
      .ed-raw summary { cursor: pointer; }
      .ed-nav { margin-bottom: var(--sp-3); }
      .ed-nav a { color: var(--text-2); }
      .ed-h { margin: 0 0 var(--sp-2); }
      .ed-title { margin: 0 0 var(--sp-1); font-size: var(--fs-h2, 1.25rem); font-weight: 500; }
      .ed-pm { text-decoration: underline; text-underline-offset: 2px; }
      .ed-s { margin: var(--sp-6) 0 var(--sp-2); }
      .ed-status { margin-bottom: var(--sp-2); }
      .ed-table { width:100%; border-collapse:collapse; font-size:var(--fs-body); }
      .ed-table th { text-align:left; font-family:var(--font-mono); font-size:var(--fs-11);
        text-transform:uppercase; letter-spacing:var(--track-label); color:var(--text-2);
        font-weight:400; padding:var(--sp-2); border-bottom:1px solid var(--border-strong); }
      .ed-table td { padding:var(--sp-2); border-bottom:1px solid var(--border); vertical-align:top; }
      .ed-table .r { text-align:right; }
      .ed-maths { border:1px solid var(--border); padding:var(--sp-3); display:flex; flex-direction:column; gap:var(--sp-1); }
      .ed-key { font-size:var(--fs-12); margin-top:var(--sp-1); }
      .ed-kv { display:flex; flex-wrap:wrap; gap:var(--sp-3) 28px; margin:var(--sp-3) 0 0; }
      .ed-kv div { display:flex; flex-direction:column; gap:var(--sp-1); }
      .ed-kv dt, .ed-kv dd { margin:0; }
      .ed-books { display:flex; flex-direction:column; gap:var(--sp-4); }
      .ed-book-h { margin-bottom:var(--sp-1); }
      .ed-note { font-size:var(--fs-12); margin-bottom:var(--sp-2); }
      .ed-risk { border:1px dashed var(--border-strong); border-radius:var(--radius-sm); padding:var(--sp-3); line-height:var(--lh-prose); }
    `}</style>
  );
}
