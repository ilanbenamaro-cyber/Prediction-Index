// components/opportunities/Opportunities.tsx — the D31 Opportunities page pieces (server components; the only client
// JS is the hash verifier and charts inside the drawer and the LiveQuote islands that age Trade links on the clock). State lives
// in the URL: chips and "Details" are plain links, so the
// back button and shared links work. Guaranteed and statistical items are rendered in separate sections and never
// summed or ranked together (lib/opportunities-format.mjs).
import Link from 'next/link';
import { fmtCents, fmtDays, fmtRate, fmtAge, fmtUsd, fmtDec, fmtNum, fmtShares, fmtMinutes } from '@/lib/fmt.mjs';
import { historySpells, gapsText, OLDER_OMITTED_TEXT, LOG_CADENCE_NOTE } from '@/lib/edge-format.mjs';
import { oppHref, MISSING_TEXT, valueTone, stabilityTone, untradableLine, hurdleLinks, HURDLE_LABEL, DUST_TEXT } from '@/lib/opportunities-format.mjs';
import { LABEL } from '@/lib/calibration-format.mjs';
import { EdgeBooksVerify } from '@/components/screener/EdgeBooksVerify';
import { EdgeDetail } from '@/components/screener/EdgeDetail';
import { TradeTicket } from '@/components/ui/TradeTicket';
import { LiveQuote } from './LiveQuote';
import { KindBadge } from '@/components/ui/KindBadge';
import { StateChip, type StateIcon } from '@/components/ui/StateChip';
import { FilterChips } from '@/components/ui/FilterChips';

/* eslint-disable @typescript-eslint/no-explicit-any */
type SP = Record<string, string | undefined>;
export type Item = any;

const openFor = (m: number | null) => (m == null ? null : `open ${fmtMinutes(m)}`);
// The value colour and the untradable line come from lib/opportunities-format.mjs (PR 3.6, CQ P2-9). Ruling R3: only
// the kind badge, the value, the section rule and the live Trade button carry the kind colour; every state (flickering,
// stale, untradable, missing, dust, below hurdle, resolution risk) is a neutral StateChip.

/** R7: a guaranteed edge that does not clear the user's hurdle keeps its row, with this NEUTRAL chip (never the
 *  kind's colour: it is the user's threshold, not a fault of the edge). Text from lib/opportunities-format.mjs. */
export function HurdleChip({ it }: { it: Item }) {
  if (!it.hurdleChip) return null;
  return <StateChip icon="hurdle" field="below-hurdle">{it.hurdleChip}</StateChip>;
}

/** The hurdle control: server-rendered links (0/2/4/8 %/yr), the current one marked; `?hurdle=` takes any 0–50. */
export function HurdleNav({ sp, apr }: { sp: SP; apr: number }) {
  const { links, custom } = hurdleLinks(sp, apr);
  return (
    <div className="opp-hurdle muted" data-field="hurdle">
      <FilterChips label="Your hurdle" field="hurdle-chips" lead={`${HURDLE_LABEL}:`} chips={links.map((l) => ({ label: l.label, href: l.href, on: l.on, key: l.label }))} />
      {custom && <span className="chip is-on" aria-current="true">{custom}</span>}
      <span className="opp-hurdle-note">the best edge must earn at least this per year to headline</span>
    </div>
  );
}

/** Steady is plain text; flickering is a neutral chip (R3: never amber). */
function StabilityLabel({ it }: { it: Item }) {
  const s = it.stability;
  if (it.missing) return <span className="muted">{s.label}</span>;
  return stabilityTone(it) === 'flickering' ? <StateChip icon="flicker" field="stability">{s.label}</StateChip> : <span data-field="stability">{s.label}</span>;
}

/** Why an item is not tradable now, as a neutral chip (missing, stale or the stored reason). */
function Untradable({ it, sentence = false }: { it: Item; sentence?: boolean }) {
  const u = untradableLine(it, sentence);
  return <StateChip icon={u.icon as StateIcon} field={it.missing ? 'missing' : 'untradable'}>{u.text}</StateChip>;
}

function Stability({ it }: { it: Item }) {
  if (it.kind !== 'guaranteed') return null;
  const s = it.stability;
  return (
    <div className="opp-stab">
      <StabilityLabel it={it} />
      <span className="muted"> · {s.label === 'flickering' ? `reopened ${s.reopens}× in 24h` : openFor(s.openForMin) ?? 'open'}</span>
    </div>
  );
}

export function OppCard({ it, sp }: { it: Item; sp: SP }) {
  const g = it.kind === 'guaranteed';
  return (
    <article className={`opp-card ${g ? '' : 'is-stat'} ${it.tradable ? '' : 'is-untradable'}`} data-field="opp-card" data-kind={it.kind}>
      <div className="opp-card-top">
        <span className="opp-card-title" title={it.title}>{it.title}</span>
        <KindBadge kind={it.kind} />
      </div>
      <div className={`opp-value num ${valueTone(it)}`}>
        {fmtUsd(it.valueUsd, { sign: true, floor: true })}
        {g ? <span className="opp-value-note" data-field="annualized">{it.aprText}</span> : <span className="opp-value-note">expected</span>}
      </div>
      <div className="opp-sub num muted">
        {fmtCents(it.perShare)}/sh · {fmtUsd(it.sizeUsd, { floor: true })} · {fmtDays(it.days)}d
      </div>
      {it.hurdleChip && <div className="opp-stab"><HurdleChip it={it} /></div>}
      {it.lockText && <div className="opp-stab muted" data-field="locked-until">{it.lockText}</div>}
      <div className="opp-legs num">
        {it.legs.map((l: any, i: number) => (
          <span key={i}>{i > 0 && ' + '}{l.side} {g ? l.label : ''} @ {fmtDec(l.ask, 3)}</span>
        ))}
      </div>
      {g ? <Stability it={it} /> : (
        <div className="opp-stab muted">similar markets: {fmtRate(it.bin.rate)} [{fmtRate(it.bin.lo)}–{fmtRate(it.bin.hi)}], n = {fmtNum(it.bin.n)}</div>
      )}
      {it.exposureLine && <div className="opp-stab muted" data-field="exposure">{it.exposureLine}</div>}
      {!it.tradable && <div className="opp-stab"><Untradable it={it} /></div>}
      <div className="opp-actions">
        {it.url
          ? <LiveQuote href={it.url} kind={it.kind} tradable={it.tradable} stale={it.stale} computedAt={it.computedAt} field="trade" />
          : <Link className="btn btn-quiet" href={it.href}>Open</Link>}
        <Link className="btn btn-quiet" href={oppHref(sp, { open: it.key })} scroll={false} data-field="details">Details</Link>
      </div>
    </article>
  );
}

const CHIPS: Array<{ label: string; patch: SP; on: (sp: SP) => boolean }> = [
  { label: 'All', patch: { type: undefined }, on: (sp) => !sp.type || sp.type === 'all' },
  { label: 'Guaranteed', patch: { type: 'guaranteed' }, on: (sp) => sp.type === 'guaranteed' },
  { label: 'Statistical', patch: { type: 'statistical' }, on: (sp) => sp.type === 'statistical' },
];

export function OppChips({ sp }: { sp: SP }) {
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
        CHIPS.map((c) => ({ label: c.label, href: oppHref(sp, { ...c.patch, open: undefined }), on: c.on(sp), key: c.label })),
        extra.map((c) => ({ label: c.label, href: oppHref(sp, { ...toggle(c.k, c.v), open: undefined }), on: sp[c.k] === c.v, key: c.label })),
      ]}
    />
  );
}

export function OppTable({ items, sp }: { items: Item[]; sp: SP }) {
  if (!items.length) return null;
  return (
    <div className="opp-table-wrap">
      <table className="opp-table" data-field="opp-table">
        <thead>
          <tr><th scope="col">Type</th><th scope="col">Market · trade</th><th scope="col" className="r">Value</th><th scope="col" className="r">Annualized</th><th scope="col" className="r">Per share</th><th scope="col" className="r">Size</th><th scope="col" className="r">Days</th><th scope="col">Stability</th><th scope="col"><span className="sr-only">Trade</span></th></tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.key} className={it.tradable ? '' : 'is-untradable'}>
              <td><KindBadge kind={it.kind} short /></td>
              <td>
                <Link href={oppHref(sp, { open: it.key })} scroll={false} className="opp-row-title">{it.title}</Link>
                <div className="muted num opp-row-trade">{it.trade}{it.dust ? <> <StateChip icon="dust" field="dust">{DUST_TEXT}</StateChip></> : null} <HurdleChip it={it} /></div>
              </td>
              <td className={`r num ${valueTone(it)}`}>{fmtUsd(it.valueUsd, { floor: true })}{it.kind === 'statistical' ? ' exp.' : ''}</td>
              <td className="r num">{it.aprText}</td>
              <td className="r num">{fmtCents(it.perShare)}</td>
              <td className="r num">{fmtUsd(it.sizeUsd, { floor: true })}</td>
              <td className="r num">{fmtDays(it.days)}</td>
              <td>{it.missing ? <StateChip icon="missing" field="missing">{MISSING_TEXT}</StateChip> : it.kind === 'guaranteed' ? <StabilityLabel it={it} /> : <span className="muted">—</span>}</td>
              <td className="r">{it.url ? <LiveQuote href={it.url} kind={it.kind} tradable={it.tradable} stale={it.stale} computedAt={it.computedAt} variant="ext" field="row-trade" /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The statistical list, grouped (DQ P1-4): one <details> per driver ("12 signals ≈ 1 exposure (crypto, ≤ 3 days to
 * end)"), and inside it one block per event. No client JS; a group shows counts only, never a summed $ or EV.
 */
export function StatGroups({ groups, sp }: { groups: any[]; sp: SP }) {
  if (!groups.length) return null;
  return (
    <div className="opp-groups" data-field="exposure-groups">
      {groups.map((g) => (
        <details key={g.key} className="opp-group" data-field="exposure-group">
          <summary>
            <KindBadge kind="statistical" short /> <span className="opp-group-title">{g.title}</span>
            <span className="muted"> · {g.sub}</span>
          </summary>
          {g.events.map((ev: any) => (
            <div key={ev.key} className="opp-group-event">
              <div className="opp-group-event-head muted">{ev.head}</div>
              <OppTable items={ev.items} sp={sp} />
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}

/** The Details drawer (server-rendered from ?open=). `d` is readDrawer()'s result; `it` the list item when present.
 *  A guaranteed edge renders the edge page's own EdgeDetail in compact mode (PR 5.6, audit CQ P2-5: one rendering);
 *  a statistical signal shows its rate, ticket, history and proof. The "tamper" demo lives on How it works. */
export function OppDrawer({ d, it, sp, canonical }: { d: any; it: Item | null; sp: SP; canonical: string | null }) {
  const close = oppHref(sp, { open: undefined });
  const g = d.kind === 'guaranteed';
  const rec = g ? d.edge : d.signal;
  const tradable = it?.tradable === true; // stale or untradable: a quiet "View", never a kind-coloured "Trade" (review 2026-12-07)
  return (
    <aside className="opp-drawer" aria-label="Opportunity details" data-field="drawer">
      <div className="opp-drawer-head">
        <div>
          <KindBadge kind={g ? 'guaranteed' : 'statistical'} />
          <h2 className="opp-drawer-title">{it?.title ?? (g ? rec.eventTitle ?? rec.legs?.[0]?.question : rec.question)}</h2>
          <div className="muted">{g ? 'Buy every leg: the payout is locked in whatever happens.' : `${LABEL}: based on how similar markets resolved.`}</div>
        </div>
        <Link href={close} scroll={false} className="opp-close" aria-label="Close details"><span aria-hidden="true">✕</span></Link>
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

      <div className="opp-drawer-foot muted">
        <Link href={g ? `/edge/${rec.id}` : `/calibration/${encodeURIComponent(rec.marketId)}`}>Open full page</Link>
        {it?.stale ? ' · quote is stale' : ''}
        {d.events?.[0]?.at ? ` · last change ${fmtAge(Math.round((Date.now() - Date.parse(d.events[0].at)) / 1000))} ago` : ''}
      </div>
    </aside>
  );
}

/** The statistical drawer's body: the leg, the bin's rate, the ticket, the spell history and the books proof. */
function SignalDrawerBody({ d, it, rec, canonical, tradable }: { d: any; it: Item | null; rec: any; canonical: string | null; tradable: boolean }) {
  const spells = historySpells(d.events ?? [], { openGaps: d.gaps ?? 0 });
  const legs = it?.legs ?? [];
  const tradeUrl = it?.url ?? null;
  return (
    <>
      <div className="opp-drawer-sec">
        {legs.map((l: any, i: number) => (
          <div key={i} className="opp-drawer-leg num">
            <span>{i + 1} · {l.side} {l.label}</span>
            <span className="muted"> ask {fmtDec(l.ask, 3)}</span>
            {l.url && <> <LiveQuote href={l.url} kind="statistical" tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="ext" field="leg-trade" /></>}
          </div>
        ))}
      </div>

      <div className="opp-drawer-sec num">
        <div>similar markets resolved {rec.side === 'NO' ? 'NO' : 'YES'} {fmtRate(it?.bin?.rate ?? null)} [{fmtRate(it?.bin?.lo ?? null)}–{fmtRate(it?.bin?.hi ?? null)}] · n = {rec.bin?.n}</div>
        <div>expected {fmtCents(rec.evPerShare)}/sh × {fmtShares(rec.shares)} sh = <span className={it?.missing ? '' : 'tone-s'} data-kind-value="statistical">{fmtUsd(rec.evPerShare * rec.shares, { floor: true })}</span></div>
        <div className="muted">pessimistic bound still beats ask + fee by {fmtCents(rec.edgeAtBound)}/sh · bins v{rec.binsVersion}</div>
      </div>

      <TradeTicket item={rec} />

      <div className="opp-drawer-sec">
        <div className="dp-h3">History</div>
        {spells.length === 0 ? <div className="muted">No logged events.</div> : spells.slice(0, 4).map((s: any, i: number) => (
          <div key={i} className="num muted opp-spell">
            {s.truncated ? '… ' : ''}{s.from} → {s.open ? (d.absentScans > 0 ? <span className="muted">still open · {MISSING_TEXT}</span> : <span>still open</span>) : `${s.to} (${fmtMinutes(s.minutes)})`}
            {s.reopens ? ` · reopened ${s.reopens}×` : ''}{s.resizes ? ` · ${s.resizes} size change${s.resizes === 1 ? '' : 's'}` : ''}{gapsText(s.gaps) ? ` · ${gapsText(s.gaps)}` : ''}
          </div>
        ))}
        {d.olderOmitted && <div className="muted" data-field="older-omitted">Latest 200 events shown; {OLDER_OMITTED_TEXT}.</div>}
        {spells.length > 0 && <div className="muted" data-field="log-cadence">{LOG_CADENCE_NOTE}</div>}
      </div>

      {canonical && rec.booksSha256 && (
        <div className="opp-drawer-sec">
          <div className="dp-h3">Proof: the order book this was priced on</div>
          <EdgeBooksVerify canonical={canonical} publishedHash={rec.booksSha256} />
        </div>
      )}

      {tradeUrl && (
        <LiveQuote href={tradeUrl} kind="statistical" tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="drawer" legs={legs.length} field="drawer-trade" />
      )}
      {it && !tradable && <div className="opp-stab"><Untradable it={it} sentence /></div>}
    </>
  );
}
