// components/opportunities/Opportunities.tsx — the Opportunities page pieces (D31; layout PR 5.3, plan 10.6). Server
// components; the client islands are LiveQuote (Trade links age on the clock), the table body and card markup (from
// compact data, for page weight), the drawer's focus manager (components/ui/Drawer.tsx) and the charts and hash
// verifier inside the drawer. State lives in the URL: chips, sort, "Show all" and
// "Details" are plain links, so back, reload and shared links work. Guaranteed and statistical items sit in separate
// sections and are never summed or ranked together (lib/opportunities-format.mjs; a sorted table sorts within kind).
import Link from 'next/link';
import { fmtCents, fmtDays, fmtAge, fmtUsd, fmtDec, fmtMinutes, fmtShares } from '@/lib/fmt.mjs';
import { historySpells, whyLegsLine, gapsText, OLDER_OMITTED_TEXT, LOG_CADENCE_NOTE } from '@/lib/edge-format.mjs';
import {
  oppHref, MISSING_TEXT, valueTone, stabilityTone, untradableLine, hurdleLinks, HURDLE_LABEL, DUST_TEXT, statRiskLines,
} from '@/lib/opportunities-format.mjs';
import { LABEL } from '@/lib/calibration-format.mjs';
import { sortRows, pageRows, sortParam, ALL_ROWS, ROW_KEY_SLOT, type SortState } from '@/lib/data-table.mjs';
import { sparkSeries } from '@/lib/opportunities-spark.mjs';
import { POLYMARKET_ORIGIN } from '@/lib/live-quote.mjs';
import { resolutionChip } from '@/lib/resolution-format.mjs';
import { EdgeBooksVerify } from '@/components/screener/EdgeBooksVerify';
import { EdgeDetail } from '@/components/screener/EdgeDetail';
import { LiveQuote } from './LiveQuote';
import { AllRows, type AllRow } from './AllRows';
import { OppCardBody, type CardData } from './OppCardBody';
import { edgeHeading } from '@/lib/format-detail.mjs';
import { TradeTicket } from '@/components/ui/TradeTicket';
import { KindBadge } from '@/components/ui/KindBadge';
import { StateChip, ResolutionChip, type StateIcon } from '@/components/ui/StateChip';
import { FilterChips } from '@/components/ui/FilterChips';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Drawer } from '@/components/ui/Drawer';
import { Sparkline } from '@/components/charts/Sparkline';

/* eslint-disable @typescript-eslint/no-explicit-any */
type SP = Record<string, string | undefined>;
export type Item = any;
/** Raw logged points per edge id (lib/opportunities-list-read.mjs readEdgeSpells). */
export type SparkEvents = Record<string, { at: string; nps: unknown }[]>;

const openFor = (m: number | null) => (m == null ? null : `open ${fmtMinutes(m)}`);
// The value colour and the untradable line come from lib/opportunities-format.mjs (PR 3.6, CQ P2-9). Ruling R3: only
// the kind badge, the value, the section rule and the live Trade button carry the kind colour; every state (flickering,
// stale, untradable, missing, dust, below hurdle, resolution risk) is a neutral StateChip.

/** R7: a guaranteed edge that does not clear the user's hurdle keeps its row, with this NEUTRAL chip. */
export function HurdleChip({ it }: { it: Item }) {
  if (!it.hurdleChip) return null;
  return <StateChip icon="hurdle" field="below-hurdle">{it.hurdleChip}</StateChip>;
}

/** The hurdle control: server-rendered links (0/2/4/8 %/yr), the current one marked; `?hurdle=` takes any 0–50. */
export function HurdleNav({ sp, apr, base = '/' }: { sp: SP; apr: number; base?: string }) {
  const { links, custom } = hurdleLinks(sp, apr, base);
  return (
    <div className="opp-hurdle muted" data-field="hurdle">
      <FilterChips label={`Choose ${HURDLE_LABEL}`} field="hurdle-chips" chips={links.map((l) => ({ label: l.label, href: l.href, on: l.on, key: l.label }))} />
      {custom && <span className="chip is-on" aria-current="true">{custom}</span>}
      <span className="opp-hurdle-note">the best edge must earn this per year to headline</span>
    </div>
  );
}

/** Why an item is not tradable now, as a neutral chip (missing, stale or the stored reason). */
function Untradable({ it, sentence = false }: { it: Item; sentence?: boolean }) {
  const u = untradableLine(it, sentence);
  return <StateChip icon={u.icon as StateIcon} field={it.missing ? 'missing' : 'untradable'}>{u.text}</StateChip>;
}

/** CardData without its empty fields: null, undefined and false are left out of the page payload. */
function cardData(c: Record<string, unknown>): CardData {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(c)) if (v !== null && v !== undefined && v !== false) out[k] = v;
  return out as unknown as CardData;
}

/** The fields both cards share (CardData, components/opportunities/OppCardBody.tsx). */
function cardBase(it: Item, detailsHref: string) {
  const u = it.tradable ? null : untradableLine(it);
  return {
    k: it.key, g: it.kind === 'guaranteed', title: it.title, value: fmtUsd(it.valueUsd, { sign: true, floor: true }), tone: valueTone(it),
    exposure: it.exposureLine ?? null, dim: !it.tradable,
    untr: u ? ([u.icon as StateIcon, u.text, it.missing ? 'missing' : 'untradable'] as [StateIcon, string, string]) : null,
    trade: it.url ? { href: it.url, tradable: it.tradable, stale: it.stale, at: it.computedAt } : null,
    open: it.url ? null : it.href, details: detailsHref,
    res: it.resolution ?? null, // PR 6.4: neutral UMA chip
  };
}

/** A guaranteed card: the locked-in net (28px, --g), its facts, the net-per-share sparkline, legs and states. */
export function GuaranteedCard({ it, detailsHref, spark }: { it: Item; detailsHref: string; spark?: SparkEvents[string] }) {
  const pts = spark ? sparkSeries(spark, { at: it.computedAt, nps: it.perShare }) : null;
  const s = it.stability;
  const c = cardData({
    ...cardBase(it, detailsHref),
    facts: [`${fmtCents(it.perShare)}/sh`, fmtUsd(it.sizeUsd, { floor: true }), it.aprText, `${fmtDays(it.days)}d`],
    lock: it.lockText ?? null,
    legs: it.legs.map((l: any) => `${l.side} ${l.label} @ ${fmtDec(l.ask, 3)}`).join(' + '),
    why: whyLegsLine(it),
    stab: {
      label: s.label,
      tail: s.label === 'flickering' ? `reopened ${s.reopens}× in 24h` : openFor(s.openForMin) ?? 'open',
      ...(stabilityTone(it) === 'flickering' ? { flick: true } : {}),
      ...(it.missing ? { missing: true } : {}),
    },
    hurdle: it.hurdleChip ?? null,
  });
  return <OppCardBody c={c} spark={pts ? <Sparkline name="Net per share" points={[]} timed={pts} width={88} height={28} /> : null} />;
}

/** A statistical card, compact: "exp." value (21px, --s), the risk line and the bin-vs-price comparison (1 dp). */
export function StatCard({ it, detailsHref }: { it: Item; detailsHref: string }) {
  const r = statRiskLines(it);
  const c = cardData({
    ...cardBase(it, detailsHref),
    facts: [`${it.legs[0]?.side} @ ${fmtDec(it.legs[0]?.ask, 3)} · ${fmtCents(it.perShare)}/sh · ${fmtDays(it.days)}d`],
    risk: r.risk, bin: r.bin,
  });
  return <OppCardBody c={c} />;
}

/** Either card (the gallery's components page shows both kinds). */
export function OppCard({ it, sp, base = '/', spark }: { it: Item; sp: SP; base?: string; spark?: SparkEvents[string] }) {
  const detailsHref = oppHref(sp, { open: it.key }, base);
  return it.kind === 'guaranteed' ? <GuaranteedCard it={it} detailsHref={detailsHref} spark={spark} /> : <StatCard it={it} detailsHref={detailsHref} />;
}

const CHIPS: Array<{ label: string; patch: SP; on: (sp: SP) => boolean }> = [
  { label: 'All', patch: { type: undefined }, on: (sp) => !sp.type || sp.type === 'all' },
  { label: 'Guaranteed', patch: { type: 'guaranteed' }, on: (sp) => sp.type === 'guaranteed' },
  { label: 'Statistical', patch: { type: 'statistical' }, on: (sp) => sp.type === 'statistical' },
];

export function OppChips({ sp, base = '/' }: { sp: SP; base?: string }) {
  const toggle = (k: string, v: string) => (sp[k] === v ? { [k]: undefined } : { [k]: v });
  const extra: Array<{ label: string; k: string; v: string }> = [
    { label: '≥ $5', k: 'min', v: '5' },
    { label: 'Resolves < 30d', k: 'days', v: '30' },
    { label: 'Show under $1', k: 'small', v: '1' },
    { label: 'Show untradable', k: 'all', v: '1' },
  ];
  return (
    <FilterChips
      label="Filters"
      field="opp-chips"
      groups={[
        CHIPS.map((c) => ({ label: c.label, href: oppHref(sp, { ...c.patch, open: undefined, rows: undefined }, base), on: c.on(sp), key: c.label })),
        extra.map((c) => ({ label: c.label, href: oppHref(sp, { ...toggle(c.k, c.v), open: undefined, rows: undefined }, base), on: sp[c.k] === c.v, key: c.label })),
      ]}
    />
  );
}

// ── the ALL table ──
export const TABLE_COLUMNS: Column[] = [
  { key: 'kind', label: 'Kind', srLabel: true, list: 'lead' },
  { key: 'market', label: 'Market · trade', list: 'title' },
  { key: 'value', label: 'Value', align: 'right', sortable: true, firstDir: 'desc', list: 'value' },
  { key: 'apr', label: '%/yr', align: 'right', sortable: true, firstDir: 'desc', list: 'hide' },
  { key: 'pershare', label: 'Per share', align: 'right', sortable: true, firstDir: 'desc', list: 'hide' },
  { key: 'size', label: 'Size', align: 'right', sortable: true, firstDir: 'desc', list: 'hide' },
  { key: 'days', label: 'Days', align: 'right', sortable: true, firstDir: 'asc', list: 'hide' },
  { key: 'trade', label: 'Trade', srLabel: true, align: 'right', list: 'action' },
];
const SORT_VALUE: Record<string, (it: Item) => number | null> = {
  value: (it) => it.valueUsd, apr: (it) => it.annualized, pershare: (it) => it.perShare, size: (it) => it.sizeUsd, days: (it) => it.days,
};

/** An item → the compact, formatted row the client body renders (components/opportunities/AllRows.tsx). */
export function allRow(it: Item): AllRow {
  const chips: AllRow[11] = [];
  if (it.dust) chips.push(['dust', DUST_TEXT, 'dust']);
  if (it.hurdleChip) chips.push(['hurdle', it.hurdleChip, 'below-hurdle']);
  if (it.missing) chips.push(['missing', MISSING_TEXT, 'missing']);
  else if (stabilityTone(it) === 'flickering') chips.push(['flicker', it.stability.label, 'stability']);
  const res = resolutionChip(it.resolution); // PR 6.4
  if (res) chips.push(['risk', res.text, res.field]);
  const url: string | null = it.url ?? null;
  const path = url && url.startsWith(POLYMARKET_ORIGIN) ? url.slice(POLYMARKET_ORIGIN.length) : null;
  return [
    it.key, it.kind === 'guaranteed', it.title, it.trade,
    `${fmtUsd(it.valueUsd, { floor: true })}${it.kind === 'statistical' ? ' exp.' : ''}`, valueTone(it),
    it.aprText, fmtCents(it.perShare), fmtUsd(it.sizeUsd, { floor: true }), `${fmtDays(it.days)}d`, !it.tradable, chips,
    path === null ? null : [path, it.tradable, it.stale, it.computedAt],
  ];
}

/** The full list as one sortable table: guaranteed rows first, then statistical, sorted within kind (D31). */
export function AllTable({ items, sp, base = '/', sort }: { items: Item[]; sp: SP; base?: string; sort: SortState }) {
  if (!items.length) return null;
  const sorted = sortRows(items, sort, (it, k) => SORT_VALUE[k]?.(it) ?? null, (it) => it.kind);
  const page = pageRows(sorted, sp.rows);
  return (
    <DataTable
      id="all"
      field="opp-table"
      caption={`Guaranteed first, then statistical${sort ? '; sorted within each kind' : ''}`}
      columns={TABLE_COLUMNS}
      rows={page.rows.map((it: Item) => ({ key: it.key, cells: [] }))}
      body={<AllRows rows={page.rows.map(allRow)} detailsHref={oppHref(sp, { open: ROW_KEY_SLOT }, base)} />}
      sort={sort}
      sortHref={(s) => oppHref(sp, { sort: sortParam(s) ?? undefined, open: undefined }, base)}
      total={page.total}
      showAllHref={page.cut ? `${oppHref(sp, { rows: ALL_ROWS, open: undefined }, base)}#all` : null}
    />
  );
}

/** The Details drawer (server-rendered from ?open=), inside the focus-managing Drawer (PR 5.3: a side panel from 860px,
 *  a modal sheet below). `d` is readDrawer()'s result; `it` the list item when present. A guaranteed edge renders the
 *  edge page's own EdgeDetail in compact mode (PR 5.6, audit CQ P2-5: one rendering); a statistical signal shows its
 *  rate, ticket, history and proof. */
export function OppDrawer({ d, it, sp, canonical, base = '/' }: { d: any; it: Item | null; sp: SP; canonical: string | null; base?: string }) {
  const close = oppHref(sp, { open: undefined }, base);
  const g = d.kind === 'guaranteed';
  const rec = g ? d.edge : d.signal;
  const tradable = it?.tradable === true; // stale or untradable: a quiet "View", never a kind-coloured "Trade" (review 2026-12-07)
  const key = it?.key ?? `${g ? 'e' : 'c'}:${rec.id}`;
  return (
    <Drawer titleId="drawer-title" closeHref={close} openerKey={key}>
      <div className="drawer-head">
        <div>
          <KindBadge kind={g ? 'guaranteed' : 'statistical'} />
          <h2 className="drawer-title" id="drawer-title" tabIndex={-1}>
            {it?.title ?? (g ? edgeHeading(rec) : rec.question)}
          </h2>
          <p className="muted drawer-lede">{g ? 'Buy every leg: the payout is locked in whatever happens.' : `${LABEL}: based on how similar markets resolved.`}</p>
        </div>
        <Link href={close} scroll={false} className="drawer-close" aria-label="Close details">
          <span aria-hidden="true">✕</span>
        </Link>
      </div>

      {g ? (
        <EdgeDetail
          compact
          edge={rec}
          current={d.current !== false}
          firstSeenAt={d.firstSeenAt}
          updatedAt={d.updatedAt ?? rec.computedAt}
          events={d.events ?? []}
          canonical={canonical}
          nowMs={Date.now()}
          olderOmitted={d.olderOmitted === true}
          absentScans={d.absentScans ?? 0}
          gaps={d.gaps ?? 0}
          trade={it ? { href: it.url ?? null, tradable, stale: it.stale === true, computedAt: it.computedAt ?? null } : undefined}
        />
      ) : (
        <SignalDrawerBody d={d} it={it} rec={rec} canonical={canonical} tradable={tradable} />
      )}

      <div className="drawer-foot muted">
        <Link href={g ? `/edge/${rec.id}` : `/calibration/${encodeURIComponent(rec.marketId)}`}>Open full page</Link>
        {it?.stale ? ' · quote is stale' : ''}
        {d.events?.[0]?.at ? ` · last change ${fmtAge(Math.round((Date.now() - Date.parse(d.events[0].at)) / 1000))} ago` : ''}
      </div>
    </Drawer>
  );
}

/** The statistical drawer's body: the leg, the bin against the price (1 dp, the card's line), the ticket, the spell
 *  history and the books proof (in a closed section: the ticket and the Trade button come first). */
function SignalDrawerBody({ d, it, rec, canonical, tradable }: { d: any; it: Item | null; rec: any; canonical: string | null; tradable: boolean }) {
  const spells = historySpells(d.events ?? [], { openGaps: d.gaps ?? 0 });
  const legs = it?.legs ?? [];
  const tradeUrl = it?.url ?? null;
  const bin = it ? statRiskLines(it).bin : null;
  return (
    <>
      <div className="drawer-sec">
        {legs.map((l: any, i: number) => (
          <div key={i} className="drawer-leg">
            <span className="num">
              {l.side} {l.label} <span className="muted">ask {fmtDec(l.ask, 3)}</span>
            </span>
            {l.url && <LiveQuote href={l.url} kind="statistical" tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="ext" field="leg-trade" />}
          </div>
        ))}
        {bin && <div className="num">{bin} · n = {rec.bin?.n}</div>}
        <div className="num">
          expected {fmtCents(rec.evPerShare)}/sh × {fmtShares(rec.shares)} sh ={' '}
          <span className={it?.missing ? '' : 'tone-s'} data-kind-value="statistical">{fmtUsd(rec.evPerShare * rec.shares, { floor: true })}</span>
        </div>
        <div className="muted">pessimistic bound still beats ask + fee by {fmtCents(rec.edgeAtBound)}/sh · bins v{rec.binsVersion}</div>
        {rec.resolution && (
          <div>
            <ResolutionChip status={rec.resolution} />
          </div>
        )}
      </div>

      <TradeTicket item={rec} />

      {tradeUrl && (
        <LiveQuote href={tradeUrl} kind="statistical" tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="drawer" legs={legs.length} field="drawer-trade" />
      )}
      {it && !tradable && <div className="opp-line"><Untradable it={it} sentence /></div>}

      <details className="drawer-sec drawer-more">
        <summary>History and proof</summary>
        {spells.length === 0 ? <div className="muted">No logged events.</div> : spells.slice(0, 4).map((s: any, i: number) => (
          <div key={i} className="num muted opp-spell">
            {s.truncated ? '… ' : ''}{s.from} → {s.open ? (d.absentScans > 0 ? <span className="muted">still open · {MISSING_TEXT}</span> : <span>still open</span>) : `${s.to} (${fmtMinutes(s.minutes)})`}
            {s.reopens ? ` · reopened ${s.reopens}×` : ''}{s.resizes ? ` · ${s.resizes} size change${s.resizes === 1 ? '' : 's'}` : ''}{gapsText(s.gaps) ? ` · ${gapsText(s.gaps)}` : ''}
          </div>
        ))}
        {d.olderOmitted && <div className="muted" data-field="older-omitted">Latest 200 events shown; {OLDER_OMITTED_TEXT}.</div>}
        {spells.length > 0 && <div className="muted" data-field="log-cadence">{LOG_CADENCE_NOTE}</div>}
        {canonical && rec.booksSha256 && (
          <>
            <div className="dp-h3">Proof: the order book this was priced on</div>
            <EdgeBooksVerify canonical={canonical} publishedHash={rec.booksSha256} />
          </>
        )}
      </details>
    </>
  );
}
