// components/record/TrackRecord.tsx — the /track-record page pieces (server components; plan 10.6, PR 5.7).
// Two panels that never mix (D31/D35/O4): the guaranteed panel (n, paid ≥ promised with its Wilson interval, median
// return, scored per month) and the statistical panel (n, won, alpha ± CI or "Too early to call", price paid versus
// resolved per live bin). Every figure is a count, a rate or a per-share mean: no dollar amount is ever added up.
// Dollars appear only per row, in the rows table.
//
// Colour (ruling R3): each panel carries only its own kind colour (its top rule, its heading, a realized gain in it)
// and its own chart series (guaranteed: series 1; statistical: series 2), so the panels never share a colour. The
// rows table sits outside both panels, so a gain there is neutral text with a sign; a loss is --neg everywhere.
import Link from 'next/link';
import { fmtUsd, fmtPct, fmtPp, fmtShares, fmtDay, fmtDayShort } from '@/lib/fmt.mjs';
import type { Card as CardModel, BinRow, TableRow, TrackRecordPage, RecordKind, RecordStatus, WeekSummary, WeekKind } from '@/lib/record-format.mjs';
import { NOT_COUNTED_NOTE } from '@/lib/record-format.mjs';
import { Card } from '@/components/ui/Card';
import { StatTile } from '@/components/ui/StatTile';
import { StateChip, ResolutionChip } from '@/components/ui/StateChip';
import { FilterChips } from '@/components/ui/FilterChips';
import { RecordBarsPanel } from '@/components/charts/RecordBars';
import { ReliabilityDiagram, type ReliabilityBin } from '@/components/charts/ReliabilityDiagram';

type K = 'guaranteed' | 'statistical';
// A realized gain takes the panel's OWN kind colour, inside that panel only; a loss is red; zero or unknown is neutral.
const gainTone = (kind: K) => (kind === 'guaranteed' ? 'tone-g' : 'tone-s');
const panelTone = (v: number | null, kind: K) => (v == null ? undefined : v > 0 ? gainTone(kind) : v < 0 ? 'tone-r' : undefined);
// Outside the panels (the rows table): a gain is neutral, a loss red.
const rowTone = (v: number | null) => (v != null && v < 0 ? 'tone-r' : undefined);
// per-share means are shown in percentage points of the $1 payout (a mean, never a dollar total)
const pp = (v: number) => fmtPp(v, { space: true });
const ret = (v: number) => fmtPct(v, { digits: 1, sign: true, floor: false });
const DASH = '—';

/** "2 open · 0 void · 1 excluded (reason), not in these counts". The public view (open = null, plan 6.1) leaves the
 *  open count out: open signals are never shown signed out. */
function Footnote({ c, kind }: { c: CardModel; kind: K }) {
  const reasons = c.excludedReasons.map((r) => (r.n > 1 ? `${r.reason} ×${r.n}` : r.reason)).join('; ');
  return (
    <p className="rec-foot">
      {c.open != null && `${c.open} open · `}
      {c.void} void
      {c.excluded > 0 && (
        <span data-field={`excluded-${kind}`}>
          {' · '}
          {c.excluded} excluded ({reasons})
        </span>
      )}
      <span className="rec-faint"> · {c.open != null ? 'open, void' : 'void'} and excluded rows are not in these counts</span>
    </p>
  );
}

/** One kind's week: counts only (flagged, settled, paid ≥ promised / won) and the panels' own verdict wording. */
function WeekBlock({ kind, w }: { kind: K; w: WeekKind }) {
  const g = kind === 'guaranteed';
  return (
    <div className="rec-week-kind" data-field={`week-${kind}`}>
      <h3 className="rec-week-k">
        <span className={g ? 'tone-g' : 'tone-s'}>{g ? 'Guaranteed' : 'Statistical'}</span>
      </h3>
      <dl className="rec-week-kv num">
        <div>
          <dt>Flagged</dt>
          <dd data-field={`week-flagged-${kind}`}>{w.flagged}</dd>
        </div>
        <div>
          <dt>Settled</dt>
          <dd data-field={`week-settled-${kind}`}>
            {w.settled}
            {w.void + w.excluded > 0 && <span className="rec-faint"> (+{w.void} void, {w.excluded} excluded)</span>}
          </dd>
        </div>
        <div>
          <dt>{g ? 'Paid ≥ promised' : 'Won'}</dt>
          <dd data-field={`week-hits-${kind}`}>{w.settled ? `${w.hits} of ${w.settled}` : DASH}</dd>
        </div>
      </dl>
      <p className="rec-week-call" data-field={`week-verdict-${kind}`} data-call={w.verdict?.call ?? 'none'}>
        {w.verdict ? w.verdict.text : 'Nothing settled in these 7 days.'}
      </p>
    </div>
  );
}

/** PR P1-3: the last 7 days at a glance, per kind and never summed: what we flagged, what settled, what paid. */
export function WeekCard({ w }: { w: WeekSummary | null }) {
  if (!w) return null;
  const from = fmtDayShort(w.from.slice(0, 10));
  const to = fmtDayShort(w.to.slice(0, 10));
  return (
    <section className="rec-week" aria-labelledby="rec-week-h" data-field="record-week">
      <div className="rec-week-head">
        <h2 id="rec-week-h" className="rec-week-title">
          Last 7 days: what we flagged, what paid
        </h2>
        <span className="rec-faint">
          Signals whose markets settled {from} – {to} (UTC). Counts only.
        </span>
      </div>
      <div className="rec-week-grid">
        <WeekBlock kind="guaranteed" w={w.guaranteed} />
        <WeekBlock kind="statistical" w={w.statistical} />
      </div>
    </section>
  );
}

function PanelHead({ kind }: { kind: K }) {
  const g = kind === 'guaranteed';
  return (
    <div className="rec-panel-head">
      <h2 id={`rec-${kind}`} className="rec-panel-title">
        <span className={g ? 'tone-g' : 'tone-s'}>{g ? 'Guaranteed' : 'Statistical'}</span>
      </h2>
      <span className="rec-faint">{g ? 'locked in at entry' : 'history says the ask was mispriced; not guaranteed'}</span>
    </div>
  );
}

export function GuaranteedPanel({ c }: { c: CardModel }) {
  const [hit, n] = c.promisedMetOrWon;
  const none = c.scored === 0;
  const h = c.hitRate;
  return (
    <Card as="section" kind="guaranteed" className="rec-panel" field="card-guaranteed" label="Guaranteed record">
      <PanelHead kind="guaranteed" />
      <div className="rec-tiles">
        <StatTile label="Scored" value={none ? <span className="rec-faint">Collecting</span> : c.scored} field="tile-scored-guaranteed" />
        <StatTile label="Paid ≥ promised" value={none ? DASH : `${hit} / ${n}`} field="tile-hits-guaranteed" />
        <StatTile label="95% Wilson interval" value={h ? `${fmtPct(h.lo)}–${fmtPct(h.hi)}` : DASH} field="tile-wilson-guaranteed" />
        <StatTile
          label="Median return"
          value={c.medianReturn == null ? DASH : <span className={panelTone(c.medianReturn, 'guaranteed')}>{ret(c.medianReturn)}</span>}
          field="tile-median-guaranteed"
        />
      </div>
      {h && (
        <p className="rec-line num" data-field="hit-rate-guaranteed">
          Paid ≥ promised {fmtPct(h.rate)} (95% Wilson interval {fmtPct(h.lo)}–{fmtPct(h.hi)})
        </p>
      )}
      {none && <p className="rec-line">Collecting: an edge scores once every market it bought resolves.</p>}
      <RecordBarsPanel p={{ key: 'guaranteed', title: 'Scored per month', hitLabel: 'Paid ≥ promised', months: c.byMonth, s: 1 }} />
      <Footnote c={c} kind="guaranteed" />
      {c.byFamily && c.byFamily.length > 0 && <p className="rec-foot rec-faint">By family: {c.byFamily.map((f) => `${f.family} ${f.scored}`).join(' · ')}</p>}
    </Card>
  );
}

/** The live bins that have a recorded ask, as dot-plot points: x = mean implied-YES ask paid, y = observed YES rate. */
export function binPoints(bins: BinRow[]): ReliabilityBin[] {
  return bins
    .filter((b) => b.meanAsk != null)
    .map((b) => ({
      label: `${b.binKey} (${b.binsVersion})`,
      price: b.meanAsk as number,
      rate: b.observed.rate,
      lo: b.observed.lo,
      hi: b.observed.hi,
      n: b.observed.n,
    }));
}

export function StatisticalPanel({ c, bins }: { c: CardModel; bins: BinRow[] }) {
  const [hit, n] = c.promisedMetOrWon;
  const none = c.scored === 0;
  const h = c.hitRate;
  const a = c.alpha;
  const v = c.verdict;
  const points = binPoints(bins);
  const unplotted = bins.length - points.length;
  return (
    <Card as="section" kind="statistical" className="rec-panel" field="card-statistical" label="Statistical record">
      <PanelHead kind="statistical" />
      <div className="rec-tiles">
        <StatTile label="Scored" value={none ? <span className="rec-faint">Collecting</span> : c.scored} field="tile-scored-statistical" />
        <StatTile label="Won" value={none ? DASH : `${hit} / ${n}`} field="tile-hits-statistical" />
        <StatTile
          label="Alpha per share"
          value={a ? <span className={v?.call === 'too_early' ? undefined : panelTone(a.mean, 'statistical')}>{pp(a.mean)}</span> : DASH}
          field="tile-alpha-statistical"
        />
        <StatTile
          label="Median return"
          value={c.medianReturn == null ? DASH : <span className={panelTone(c.medianReturn, 'statistical')}>{ret(c.medianReturn)}</span>}
          field="tile-median-statistical"
        />
      </div>
      {v && (
        <p className="rec-verdict" data-field="verdict-statistical" data-call={v.call}>
          <b className={v.call === 'ahead' ? gainTone('statistical') : v.call === 'behind' ? 'tone-r' : undefined}>{v.text}</b>
        </p>
      )}
      {a && (
        <p className="rec-line num" data-field="alpha-statistical">
          Alpha per share {pp(a.mean)}
          {a.lo != null && a.hi != null ? ` (95% CI ${pp(a.lo)} to ${pp(a.hi)})` : ' (no interval below 2 signals)'}
          <span className="rec-faint"> · mean of outcome − price paid − fee</span>
        </p>
      )}
      {h && (
        <p className="rec-line num" data-field="hit-rate-statistical">
          Won {fmtPct(h.rate)} (95% Wilson interval {fmtPct(h.lo)}–{fmtPct(h.hi)})
        </p>
      )}
      {none && <p className="rec-line">Collecting: a statistical signal scores once its market resolves.</p>}
      <div data-field="bins-held">
        <ReliabilityDiagram
          bins={points}
          s={2}
          title="Price paid versus resolved, per live bin"
          note="x: the mean implied-YES ask we paid, before fees. y: how often YES resolved, with its 95% Wilson interval. On the dashed line the price was exactly right."
          collectingText="Collecting: no counted statistical signal has resolved yet."
        />
        {unplotted > 0 && (
          <p className="rec-foot rec-faint" data-field="bins-unplotted">
            {unplotted} bin{unplotted === 1 ? '' : 's'} without a recorded ask {unplotted === 1 ? 'is' : 'are'} not plotted.
          </p>
        )}
      </div>
      <Footnote c={c} kind="statistical" />
    </Card>
  );
}

function TypeBadge({ r }: { r: TableRow }) {
  if (r.status === 'void') return <StateChip icon="info">void</StateChip>;
  if (r.status === 'excluded') return <StateChip icon="untradable">excluded</StateChip>;
  return r.kind === 'edge' ? <span className="rec-badge is-g">{r.family ?? 'edge'}</span> : <span className="rec-badge is-s">statistical</span>;
}

const KIND_LABEL: Record<RecordKind, string> = { all: 'All kinds', guaranteed: 'Guaranteed', statistical: 'Statistical' };
const STATUS_LABEL: Record<RecordStatus, string> = {
  counted: 'All counted',
  scored: 'Scored',
  void: 'Void',
  excluded: 'Excluded',
  'not-counted': 'Not counted',
};

/** /track-record?kind=&status=&p= (defaults and page 1 left out, so the bare path is the default view). `base` is the
 *  route path (the UI gallery renders the same view under its own path). */
export function recordHref(p: number, kind: RecordKind = 'all', status: RecordStatus = 'counted', base = '/track-record') {
  const q = new URLSearchParams();
  if (kind !== 'all') q.set('kind', kind);
  if (status !== 'counted') q.set('status', status);
  if (p > 1) q.set('p', String(p));
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

export function RecordTable({ rows, caption, hypothetical = false }: { rows: TableRow[]; caption: string; hypothetical?: boolean }) {
  return (
    <div className="opp-table-wrap" tabIndex={0} role="region" aria-label="Scored signals">
      <table className="opp-table rec-table" data-field="record-rows">
        <caption className="rec-caption">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Resolved</th>
            <th scope="col">Signal</th>
            <th scope="col">Type</th>
            <th scope="col" className="r">
              Shares
            </th>
            <th scope="col" className="r">
              Cost
            </th>
            <th scope="col" className="r">
              Paid
            </th>
            <th scope="col" className="r">
              P&amp;L
            </th>
            <th scope="col" className="r">
              Return
            </th>
            <th scope="col">Verify</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const muted = r.status !== 'scored' || hypothetical;
            return (
              <tr key={r.key} className={muted ? 'is-untradable' : undefined} data-kind={r.kind} data-status={r.status}>
                <td className="num">{fmtDay(r.resolvedAt)}</td>
                <th scope="row" className="rec-row-head">
                  {r.href ? (
                    <Link href={r.href} className="opp-row-title">
                      {r.label}
                    </Link>
                  ) : (
                    <span className="opp-row-title">{r.label}</span>
                  )}
                  {r.reason && (
                    <div className="opp-row-trade muted">
                      {r.status === 'excluded' ? 'excluded: ' : ''}
                      {r.reason}
                    </div>
                  )}
                  {r.resolution && (
                    <div className="opp-row-trade">
                      <ResolutionChip status={r.resolution} />
                    </div>
                  )}
                  {r.status === 'excluded' && <div className="opp-row-trade muted">would-be score, not counted</div>}
                  {hypothetical && <div className="opp-row-trade muted">hypothetical: not counted</div>}
                </th>
                <td>
                  <TypeBadge r={r} />
                </td>
                <td className="r num">{fmtShares(r.shares)}</td>
                <td className="r num">{r.cost == null ? DASH : fmtUsd(r.cost, { floor: true })}</td>
                <td className="r num">{r.status === 'void' || r.paid == null ? DASH : fmtUsd(r.paid, { floor: true })}</td>
                <td className={`r num ${muted ? '' : (rowTone(r.pnl) ?? '')}`}>{r.pnl == null ? DASH : fmtUsd(r.pnl, { sign: true, floor: true })}</td>
                <td className={`r num ${muted ? '' : (rowTone(r.ret) ?? '')}`}>{r.ret == null ? DASH : ret(r.ret)}</td>
                <td className="num">
                  {r.sha && r.href ? (
                    <Link href={r.href} title={r.verifyTitle ?? undefined}>
                      verify {r.shaShort}
                    </Link>
                  ) : r.sha ? (
                    <span title={r.verifyTitle ?? undefined}>{r.shaShort}</span>
                  ) : (
                    DASH
                  )}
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
    <nav className="rec-pager muted" aria-label="Rows pages">
      {page > 1 ? <Link href={href(page - 1)}>← newer</Link> : <span />}
      <span className="num">
        page {page} / {pages}
      </span>
      {page < pages ? <Link href={href(page + 1)}>older →</Link> : <span />}
    </nav>
  );
}

/** The rows: kind and status filters (URL state, plain links), the table, its pager. */
export function RecordRows({ v, base = '/track-record' }: { v: TrackRecordPage; base?: string }) {
  const t = v.table;
  const kinds: RecordKind[] = ['all', 'guaranteed', 'statistical'];
  // the public view (plan 6.1) has no hypothetical "not counted" filter
  const statuses: RecordStatus[] = v.public ? ['counted', 'scored', 'void', 'excluded'] : ['counted', 'scored', 'void', 'excluded', 'not-counted'];
  const notCounted = t.status === 'not-counted';
  const caption = `${t.total} ${t.total === 1 ? 'row' : 'rows'}, newest first: ${KIND_LABEL[t.kind].toLowerCase()}, ${STATUS_LABEL[t.status].toLowerCase()}`;
  const filtered = t.kind !== 'all' || t.status !== 'counted';
  return (
    <section className="rec-rows" aria-labelledby="rec-rows-title" data-field="record-rows-section">
      <div className="rec-rows-head">
        <h2 id="rec-rows-title" className="rec-rows-title">
          Every row
        </h2>
        <span className="rec-faint">each row is its own trade; rows share legs, so dollar amounts are never added up</span>
      </div>
      <FilterChips
        label="Filter rows"
        field="record-filters"
        groups={[
          kinds.map((k) => ({ key: `k-${k}`, label: KIND_LABEL[k], href: recordHref(1, k, t.status, base), on: t.kind === k })),
          statuses.map((s) => ({ key: `s-${s}`, label: STATUS_LABEL[s], href: recordHref(1, t.kind, s, base), on: t.status === s })),
        ]}
      />
      {notCounted && (
        <p className="rec-line" data-field="not-counted">
          {v.notCountedLogged} logged signals weren&apos;t tradable ≥ $1 when published; these rows show their hypothetical scores. {NOT_COUNTED_NOTE}
        </p>
      )}
      {t.rows.length ? (
        <RecordTable rows={t.rows} caption={caption} hypothetical={notCounted} />
      ) : (
        <div className="opp-empty muted" data-field="record-rows-empty">
          {filtered ? (
            <>
              No rows match these filters. <Link href={recordHref(1, 'all', 'counted', base)}>Show every counted row</Link>
            </>
          ) : (
            'Collecting: nothing has resolved yet.'
          )}
        </div>
      )}
      <Pager page={t.page} pages={t.pages} href={(p) => recordHref(p, t.kind, t.status, base)} />
    </section>
  );
}

/** How a row gets its score, in plain words (D35, PR 4.5). */
export function HowScoring() {
  return (
    <details className="rec-how" id="how-scoring-works" data-field="how-scoring-works">
      <summary>How scoring works</summary>
      <ul>
        <li>
          A signal counts if it was tradable and worth $1 or more when we first published it. It is scored once, at that first moment, with the order-book
          prices we logged then, and the score is never rewritten.
        </li>
        <li>A guaranteed edge is a hit when every leg resolved and it paid at least what it promised.</li>
        <li>
          A statistical signal wins when the side we flagged resolved its way. Alpha is the average over signals of outcome − price paid − fee, per share; each
          signal counts once.
        </li>
        <li>With fewer than 30 scored signals, or while the 95% interval still includes zero, the page says &ldquo;Too early to call&rdquo;.</li>
        <li>A row that can&apos;t resolve to a clean win or loss is void. A row with a known data problem is excluded: listed, never counted.</li>
        <li>Rows share legs, so dollar amounts are shown per row and never added up.</li>
      </ul>
      <p className="rec-how-more">
        <Link href="/how-it-works#record" data-field="how-scoring-method-link">
          How the record fits the method
        </Link>
      </p>
    </details>
  );
}
