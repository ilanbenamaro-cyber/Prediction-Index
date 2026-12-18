// components/opportunities/Opportunities.tsx — the D31 Opportunities page pieces (server components; the only client
// JS is the hash verifier inside the drawer and the LiveQuote islands that age Trade links on the clock). State lives
// in the URL: chips and "Details" are plain links, so the
// back button and shared links work. Guaranteed and statistical items are rendered in separate sections and never
// summed or ranked together (lib/opportunities-format.mjs).
import Link from 'next/link';
import { fmtCents, fmtDays, fmtPct, fmtAge } from '@/lib/screener-format.mjs';
import { fmtUsd2, fmtMinutes, historySpells, mathsLine, RESOLUTION_RISK_NOTE, gapsText, OLDER_OMITTED_TEXT, LOG_CADENCE_NOTE } from '@/lib/edge-format.mjs';
import { oppHref, MISSING_TEXT } from '@/lib/opportunities-format.mjs';
import { LABEL } from '@/lib/calibration-format.mjs';
import { EdgeBooksVerify } from '@/components/screener/EdgeBooksVerify';
import { LiveQuote } from './LiveQuote';

/* eslint-disable @typescript-eslint/no-explicit-any */
type SP = Record<string, string | undefined>;
export type Item = any;

const money = (v: number) => (v > 0 && v < 0.01 ? '<$0.01' : fmtUsd2(v));
const signed = (v: number) => (v > 0 ? `+${money(v)}` : money(v));
const ask = (v: number | null) => (v == null ? '—' : Number(v).toFixed(3));
const openFor = (m: number | null) => (m == null ? null : `open ${fmtMinutes(m)}`);
// kind colour (green guaranteed / amber statistical) only while the item is not missing from the last scan (R2, R3)
const kindTone = (it: Item) => (it.missing ? '' : it.kind === 'guaranteed' ? 'tone-g' : 'tone-s');
/** Why an item is not tradable now: missing from the last scan(s) and stale are neutral; else the stored reason. */
function untradableLine(it: Item, sentence = false) {
  if (it.missing) return { cls: 'muted', text: sentence ? `${MISSING_TEXT[0].toUpperCase()}${MISSING_TEXT.slice(1)}: not tradable now.` : `${MISSING_TEXT}: not tradable now` };
  if (it.stale) return { cls: 'tone-s', text: sentence ? 'Stale quote: not tradable now.' : 'stale quote: not tradable now' };
  return { cls: 'tone-s', text: sentence ? `Untradable: ${it.reason ?? 'unknown'}.` : `untradable: ${it.reason ?? 'unknown'}` };
}

export function Badge({ kind, short = false }: { kind: 'guaranteed' | 'statistical'; short?: boolean }) {
  const g = kind === 'guaranteed';
  return <span className={`opp-badge ${g ? 'is-g' : 'is-s'}`}>{short ? (g ? 'G' : 'S') : g ? 'Guaranteed' : 'Statistical'}</span>;
}

function Stability({ it }: { it: Item }) {
  if (it.kind !== 'guaranteed') return null;
  const s = it.stability;
  return (
    <div className="opp-stab">
      <span className={it.missing ? 'muted' : s.label === 'flickering' ? 'tone-s' : 'tone-g'}>{s.label}</span>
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
        <Badge kind={it.kind} />
      </div>
      <div className={`opp-value num ${kindTone(it)}`}>
        {signed(it.valueUsd)}{!g && <span className="opp-value-note">expected</span>}
      </div>
      <div className="opp-sub num muted">
        {fmtCents(it.perShare)}/sh · {money(it.sizeUsd)} · {fmtDays(it.days)}d{it.annualized != null ? ` · ${fmtPct(it.annualized)} ann.` : ''}
      </div>
      <div className="opp-legs num">
        {it.legs.map((l: any, i: number) => (
          <span key={i}>{i > 0 && ' + '}{l.side} {g ? l.label : ''} @ {ask(l.ask)}</span>
        ))}
      </div>
      {g ? <Stability it={it} /> : (
        <div className="opp-stab muted">similar markets: {fmtPct(it.bin.rate)} [{fmtPct(it.bin.lo)}–{fmtPct(it.bin.hi)}], n = {it.bin.n?.toLocaleString('en-US')}</div>
      )}
      {!it.tradable && <div className={`opp-stab ${untradableLine(it).cls}`} data-field={it.missing ? 'missing' : undefined}>{untradableLine(it).text}</div>}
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
    <nav className="opp-chips" aria-label="Filters">
      {CHIPS.map((c) => (
        <Link key={c.label} href={oppHref(sp, { ...c.patch, open: undefined })} className={`chip ${c.on(sp) ? 'is-on' : ''}`} aria-current={c.on(sp) ? 'true' : undefined}>{c.label}</Link>
      ))}
      <span className="chip-sep" aria-hidden="true" />
      {extra.map((c) => (
        <Link key={c.label} href={oppHref(sp, { ...toggle(c.k, c.v), open: undefined })} className={`chip ${sp[c.k] === c.v ? 'is-on' : ''}`} aria-pressed={sp[c.k] === c.v}>{c.label}</Link>
      ))}
    </nav>
  );
}

export function OppTable({ items, sp }: { items: Item[]; sp: SP }) {
  if (!items.length) return null;
  return (
    <div className="opp-table-wrap">
      <table className="opp-table" data-field="opp-table">
        <thead>
          <tr><th>Type</th><th>Market · trade</th><th className="r">Value</th><th className="r">Per share</th><th className="r">Size</th><th className="r">Days</th><th>Stability</th><th /></tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.key} className={it.tradable ? '' : 'is-untradable'}>
              <td><Badge kind={it.kind} short /></td>
              <td>
                <Link href={oppHref(sp, { open: it.key })} scroll={false} className="opp-row-title">{it.title}</Link>
                <div className="muted num opp-row-trade">{it.trade}</div>
              </td>
              <td className={`r num ${kindTone(it)}`}>{money(it.valueUsd)}{it.kind === 'statistical' ? ' exp.' : ''}</td>
              <td className="r num">{fmtCents(it.perShare)}</td>
              <td className="r num">{money(it.sizeUsd)}</td>
              <td className="r num">{fmtDays(it.days)}</td>
              <td>{it.missing ? <span className="muted" data-field="missing">{MISSING_TEXT}</span> : it.kind === 'guaranteed' ? <span className={it.stability.label === 'flickering' ? 'tone-s' : 'tone-g'}>{it.stability.label}</span> : <span className="muted">—</span>}</td>
              <td className="r">{it.url ? <LiveQuote href={it.url} kind={it.kind} tradable={it.tradable} stale={it.stale} computedAt={it.computedAt} variant="ext" field="row-trade" /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The Details drawer (server-rendered from ?open=). `d` is readDrawer()'s result; `it` the list item when present. */
export function OppDrawer({ d, it, sp, canonical }: { d: any; it: Item | null; sp: SP; canonical: string | null }) {
  const close = oppHref(sp, { open: undefined });
  const g = d.kind === 'guaranteed';
  const rec = g ? d.edge : d.signal;
  const spells = historySpells(d.events ?? [], { openGaps: d.gaps ?? 0 });
  const m = g ? mathsLine(rec) : null;
  const legs = it?.legs ?? (g ? rec.legs.map((l: any) => ({ side: l.side, label: l.question, ask: null, url: null })) : []);
  const tradeUrl = it?.url ?? null;
  const tradable = it?.tradable === true; // stale or untradable: a quiet "View", never a green "Trade" (review 2026-12-07)
  return (
    <aside className="opp-drawer" aria-label="Opportunity details" data-field="drawer">
      <div className="opp-drawer-head">
        <div>
          <Badge kind={g ? 'guaranteed' : 'statistical'} />
          <h2 className="opp-drawer-title">{it?.title ?? (g ? rec.eventTitle ?? rec.legs?.[0]?.question : rec.question)}</h2>
          <div className="muted">{g ? 'Buy every leg: the payout is locked in whatever happens.' : `${LABEL}: based on how similar markets resolved.`}</div>
        </div>
        <Link href={close} scroll={false} className="opp-close" aria-label="Close details">✕</Link>
      </div>

      <div className="opp-drawer-sec">
        {legs.map((l: any, i: number) => (
          <div key={i} className="opp-drawer-leg num">
            <span>{i + 1} · {l.side} {l.label}</span>
            <span className="muted"> ask {ask(l.ask)}</span>
            {l.url && <> <LiveQuote href={l.url} kind={g ? 'guaranteed' : 'statistical'} tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="ext" field="leg-trade" /></>}
          </div>
        ))}
      </div>

      <div className="opp-drawer-sec num">
        {g ? (
          <>
            <div>{m!.text.perShare} <span className="muted">per share</span></div>
            <div>{m!.text.total} <span className="muted">× {rec.shares} sh</span></div>
          </>
        ) : (
          <>
            <div>similar markets resolved {rec.side === 'NO' ? 'NO' : 'YES'} {fmtPct(it?.bin?.rate ?? null)} [{fmtPct(it?.bin?.lo ?? null)}–{fmtPct(it?.bin?.hi ?? null)}] · n = {rec.bin?.n}</div>
            <div>expected {fmtCents(rec.evPerShare)}/sh × {rec.shares} sh = <span className={it?.missing ? '' : 'tone-s'}>{money(rec.evPerShare * rec.shares)}</span></div>
            <div className="muted">pessimistic bound still beats ask + fee by {fmtCents(rec.edgeAtBound)}/sh · bins v{rec.binsVersion}</div>
          </>
        )}
      </div>

      <div className="opp-drawer-sec">
        <div className="label">History</div>
        {spells.length === 0 ? <div className="muted">No logged events.</div> : spells.slice(0, 4).map((s: any, i: number) => (
          <div key={i} className="num muted opp-spell">
            {s.truncated ? '… ' : ''}{s.from.slice(5, 16)} → {s.open ? (d.absentScans > 0 ? <span className="muted">still open · {MISSING_TEXT}</span> : <span className="tone-g">still open</span>) : `${s.to!.slice(5, 16)} (${fmtMinutes(s.minutes)})`}
            {s.reopens ? ` · reopened ${s.reopens}×` : ''}{s.resizes ? ` · ${s.resizes} size change${s.resizes === 1 ? '' : 's'}` : ''}{gapsText(s.gaps) ? ` · ${gapsText(s.gaps)}` : ''}
          </div>
        ))}
        {d.olderOmitted && <div className="muted" data-field="older-omitted">Latest 200 events shown; {OLDER_OMITTED_TEXT}.</div>}
        {spells.length > 0 && <div className="muted" data-field="log-cadence">{LOG_CADENCE_NOTE}</div>}
      </div>

      {canonical && rec.booksSha256 && (
        <div className="opp-drawer-sec">
          <div className="label">Proof: the order books this was priced on</div>
          <EdgeBooksVerify canonical={canonical} publishedHash={rec.booksSha256} />
        </div>
      )}

      {g && <div className="opp-drawer-sec tone-s opp-risk">{RESOLUTION_RISK_NOTE}</div>}

      {tradeUrl && (
        <LiveQuote href={tradeUrl} kind={g ? 'guaranteed' : 'statistical'} tradable={tradable} stale={it?.stale ?? true} computedAt={it?.computedAt ?? null} variant="drawer" legs={legs.length} field="drawer-trade" />
      )}
      {it && !tradable && <div className={`${untradableLine(it, true).cls} opp-stab`}>{untradableLine(it, true).text}</div>}
      <div className="opp-drawer-foot muted">
        <Link href={g ? `/edge/${rec.id}` : `/calibration/${encodeURIComponent(rec.marketId)}`}>Open full page</Link>
        {it?.stale ? ' · quote is stale' : ''}
        {d.events?.[0]?.at ? ` · last change ${fmtAge(Math.round((Date.now() - Date.parse(d.events[0].at)) / 1000))} ago` : ''}
      </div>
    </aside>
  );
}
