// components/record/TrackRecord.tsx — the /track-record page pieces (server components, layout A, D31 tokens).
// Guaranteed and statistical results are separate cards and never summed (O4): the cards carry counts, hit rates and
// a median return; dollar amounts appear only per row. Every value comes from a stored score row (lib/record-format.mjs).
import Link from 'next/link';
import type { ReactNode } from 'react';
import { fmtUsd2 } from '@/lib/edge-format.mjs';
import type { Card, BinRow, TableRow } from '@/lib/record-format.mjs';
import { binInterval } from '@/lib/record-format.mjs';

const money = (v: number) => (v > 0 && v < 0.01 ? '<$0.01' : fmtUsd2(v));
const signedUsd = (v: number) => (v > 0 ? `+${money(v)}` : money(v));
const signedPct = (v: number) => `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
const pct0 = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(0)}%`);
const tone = (v: number | null) => (v == null ? 'muted' : v > 0 ? 'tone-g' : v < 0 ? 'tone-r' : 'muted');
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '—');
const shares = (v: number | null) => (v == null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(2));
// per-share means are shown in percentage points of the $1 payout (a mean, never a dollar total)
const pp = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(1)} pp`;

/** Hit rate with its Wilson interval, the per-share alpha with its t-interval, and the small-n verdict (PR 4.5). */
function Stats({ kind, c }: { kind: 'guaranteed' | 'statistical'; c: Card }) {
  const g = kind === 'guaranteed';
  if (c.scored === 0) return null;
  const h = c.hitRate;
  const a = c.alpha;
  return (
    <div className="rec-stats" data-field={`stats-${kind}`}>
      {c.verdict && (
        <div className="rec-note" data-field={`verdict-${kind}`}>
          <b className={c.verdict.call === 'ahead' ? 'tone-g' : c.verdict.call === 'behind' ? 'tone-r' : undefined}>{c.verdict.text}</b>
        </div>
      )}
      {h && (
        <div className="rec-note num" data-field={`hit-rate-${kind}`}>
          {g ? 'Paid ≥ promised' : 'Won'} {pct0(h.rate)} (95% Wilson interval {pct0(h.lo)}–{pct0(h.hi)})
        </div>
      )}
      {a && (
        <div className="rec-note num" data-field={`alpha-${kind}`}>
          {g ? 'Margin' : 'Alpha'} per share {pp(a.mean)}
          {a.lo != null && a.hi != null ? ` (95% CI ${pp(a.lo)} to ${pp(a.hi)})` : ' (no interval below 2 signals)'}
          <span className="rec-faint"> · mean of outcome − price paid − fee</span>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rec-kpi">
      <div className="rec-kpi-l">{label}</div>
      <div className="rec-kpi-v num">{children}</div>
    </div>
  );
}

export function RecordCard({ kind, c }: { kind: 'guaranteed' | 'statistical'; c: Card }) {
  const g = kind === 'guaranteed';
  const [hit, n] = c.promisedMetOrWon;
  const none = c.scored === 0;
  return (
    <section className={`rec-card ${g ? '' : 'is-stat'}`} data-field={`card-${kind}`}>
      <div className="rec-card-head">
        <b className={g ? 'tone-g' : 'tone-s'}>{g ? 'Guaranteed' : 'Statistical'}</b>
        <span className="muted">{g ? 'locked in at entry' : 'statistical, not guaranteed'}</span>
      </div>
      <div className="rec-kpis">
        <Kpi label="Scored">{none ? <span className="rec-faint">Collecting</span> : c.scored}</Kpi>
        <Kpi label={g ? 'Paid ≥ promised' : 'Won'}>
          {none ? <span className="rec-faint">—</span> : <span className={hit === n ? 'tone-g' : undefined}>{hit} / {n}</span>}
        </Kpi>
        <Kpi label="Median return">
          {c.medianReturn == null ? <span className="rec-faint">—</span> : <span className={tone(c.medianReturn)}>{signedPct(c.medianReturn)}</span>}
        </Kpi>
        <Kpi label="Open · void">{c.open} · <span className={c.void > 0 ? 'tone-s' : undefined}>{c.void}</span></Kpi>
      </div>
      <Stats kind={kind} c={c} />
      {c.excluded > 0 && (
        <div className="rec-note" data-field={`excluded-${kind}`}>
          {c.excluded} excluded ({c.excludedReasons.map((r) => (r.n > 1 ? `${r.reason} ×${r.n}` : r.reason)).join('; ')}) · not in these counts
        </div>
      )}
      {g && c.byFamily && c.byFamily.length > 0 && (
        <div className="rec-note">By family: {c.byFamily.map((f) => `${f.family} ${f.scored} scored`).join(' · ')}</div>
      )}
      {none && (
        <div className="rec-note">
          Collecting: {g ? 'edges' : 'calibration signals'} score once every market they bought resolves.
        </div>
      )}
    </section>
  );
}

export function BinsHeld({ bins }: { bins: BinRow[] }) {
  return (
    <section className="rec-card is-stat" data-field="bins-held">
      <div className="rec-card-head"><b className="tone-s">Did the bins hold?</b>
        <span className="muted">observed YES rate (95% Wilson interval) vs the mean implied-YES ask we paid, before fees</span></div>
      {bins.length === 0 ? <div className="rec-note">Collecting: no counted calibration signal has resolved yet.</div> : (
        <div className="rec-bins">
          {bins.map((b) => {
            // bar = the observed YES rate's Wilson interval; marker = the mean ask paid (PR 4.5: the comparison is
            // against what we paid, not the bin's rate). No marker when the ask is unknown (never a fallback value).
            const iv = binInterval(b.observed);
            return (
              <div key={`${b.binsVersion}|${b.binKey}`} className="rec-bin">
                <div className="rec-bin-line num">
                  <span>{b.binKey} <span className="rec-faint">· bins {b.binsVersion}</span></span>
                  <span>
                    observed {b.observed.k}/{b.observed.n} = {pct0(b.observed.rate)} ({pct0(b.observed.lo)}–{pct0(b.observed.hi)})
                    {' · '}mean ask paid {pct0(b.meanAsk)}
                    <span className="rec-faint"> · bin predicted {pct0(b.predicted.rate)} ({pct0(b.predicted.lo)}–{pct0(b.predicted.hi)})</span>
                  </span>
                </div>
                <div className="rec-calbar" aria-hidden="true">
                  {iv && <i style={{ left: `${iv.lo * 100}%`, width: `${Math.max(0.5, (iv.hi - iv.lo) * 100)}%` }} />}
                  {b.meanAsk != null && <b style={{ left: `${b.meanAsk * 100}%` }} />}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function TypeBadge({ r }: { r: TableRow }) {
  if (r.status === 'void') return <span className="rec-badge is-r">void</span>;
  if (r.status === 'excluded') return <span className="rec-badge is-r">excluded</span>;
  return r.kind === 'edge'
    ? <span className="rec-badge is-g">{r.family ?? 'edge'}</span>
    : <span className="rec-badge is-s">statistical</span>;
}

export function RecordTable({ rows, hypothetical = false }: { rows: TableRow[]; hypothetical?: boolean }) {
  return (
    <div className="opp-table-wrap">
      <table className="opp-table rec-table" data-field={hypothetical ? 'not-counted-table' : 'scored-table'}>
        <thead>
          <tr><th>Resolved</th><th>Event</th><th>Type</th><th className="r">Shares</th><th className="r">Cost</th>
            <th className="r">Paid</th><th className="r">P&amp;L</th><th className="r">Return</th><th>Verify</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const muted = r.status !== 'scored';
            return (
              <tr key={r.key} className={muted ? 'is-untradable' : undefined}>
                <td className="num">{day(r.resolvedAt)}</td>
                <td>
                  {r.href ? <Link href={r.href} className="opp-row-title">{r.label}</Link> : <span className="opp-row-title">{r.label}</span>}
                  {r.reason && <div className="opp-row-trade muted">{r.status === 'excluded' ? 'excluded: ' : ''}{r.reason}</div>}
                  {r.status === 'excluded' && <div className="opp-row-trade muted">would-be score, not counted</div>}
                  {hypothetical && <div className="opp-row-trade muted">hypothetical</div>}
                </td>
                <td><TypeBadge r={r} /></td>
                <td className="r num">{shares(r.shares)}</td>
                <td className="r num">{r.cost == null ? '—' : money(r.cost)}</td>
                <td className="r num">{r.status === 'void' || r.paid == null ? '—' : money(r.paid)}</td>
                <td className={`r num ${muted ? '' : tone(r.pnl)}`}>{r.pnl == null ? '—' : signedUsd(r.pnl)}</td>
                <td className={`r num ${muted ? '' : tone(r.ret)}`}>{r.ret == null ? '—' : signedPct(r.ret)}</td>
                <td className="num">
                  {r.sha && r.href ? <Link href={r.href} title={r.verifyTitle ?? undefined}>verify {r.shaShort}</Link>
                    : r.sha ? <span title={r.verifyTitle ?? undefined}>{r.shaShort}</span> : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, pages, href }: { page: number; pages: number; href: (p: number) => string }) {
  if (pages <= 1) return null;
  return (
    <div className="rec-pager muted">
      {page > 1 ? <Link href={href(page - 1)}>← newer</Link> : <span />}
      <span className="num">page {page} / {pages}</span>
      {page < pages ? <Link href={href(page + 1)}>older →</Link> : <span />}
    </div>
  );
}

