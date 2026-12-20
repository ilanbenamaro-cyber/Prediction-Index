// components/how/HowDiagrams.tsx — the five static diagrams of /how-it-works (plan 10.6: proof → price → edge →
// record → verify). Server-rendered SVG, no client code. Colours and type come from the design tokens through the
// .hf-* classes in app/globals.css (never a literal), highlights use --info (ruling R3: never a kind colour in a
// chart), and every text is at least 12 user units in a 320-unit viewBox shown no wider than 340px, so it stays at or
// above the 11px floor at 375px. Each figure is one role="img" with a one-sentence name, plus a visible caption. All
// numbers are one worked example (a "by June" leg underpriced against "by March"), consistent across the figures, and
// the captions say so.
import type { ReactNode } from 'react';

function Figure({ id, label, caption, viewBox, children }: { id: string; label: string; caption: ReactNode; viewBox: string; children: ReactNode }) {
  return (
    <figure className="how-fig" data-field={`how-fig-${id}`}>
      <svg viewBox={viewBox} role="img" aria-label={label} focusable="false">
        {children}
      </svg>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

/** 1 · proof: a later date priced below an earlier one. Scale: 2 units per cent, 0¢ at y = 150. */
export function ProofDiagram() {
  return (
    <Figure
      id="proof"
      viewBox="0 0 320 184"
      label="Example: the YES price for by March 31 is 40 cents and for by June 30 is 35 cents, below the 40 cents it must at least equal."
      caption="Example: “by June 30” is priced below “by March 31”. A later date can’t be less likely, so the two prices contradict each other."
    >
      <line className="hf-axis" x1="40" y1="150.5" x2="300" y2="150.5" />
      <rect className="hf-bar" x="80" y="70" width="64" height="80" rx="3" />
      <rect className="hf-hi" x="190" y="80" width="64" height="70" rx="3" />
      <line className="hf-ref" x1="176" y1="70.5" x2="268" y2="70.5" />
      <text className="hf-n" x="112" y="62" textAnchor="middle">
        40¢
      </text>
      <text className="hf-ink" x="222" y="100" textAnchor="middle">
        35¢
      </text>
      <text className="hf-t" x="222" y="60" textAnchor="middle">
        must be ≥ 40¢
      </text>
      <text className="hf-t" x="112" y="170" textAnchor="middle">
        By Mar 31
      </text>
      <text className="hf-t" x="222" y="170" textAnchor="middle">
        By Jun 30
      </text>
    </Figure>
  );
}

/** 2 · price: one leg's book. Asks above, the best bid below, bar length = shares (500 → 180 units). */
export function PriceDiagram() {
  const w = (shares: number) => (shares / 500) * 180;
  return (
    <Figure
      id="price"
      viewBox="0 0 320 210"
      label="Example order book for one leg: asks of 35 and 36 cents are filled, the 41 cent ask is not because the pair would stop paying, and the 34 cent midpoint is never used."
      caption="Example book for the “by June 30” YES leg. The edge is priced at the asks you would take, level by level; the size stops where buying more would lose money. The midpoint is never used."
    >
      <text className="hf-s" x="40" y="18" textAnchor="end">
        Ask
      </text>
      <text className="hf-s" x="90" y="18">
        Shares at that price
      </text>
      <text className="hf-n" x="40" y="54" textAnchor="end">
        41¢
      </text>
      <rect className="hf-bar" x="90" y="40" width={w(500)} height="22" rx="3" />
      <text className="hf-t" x="98" y="55">
        not filled: pair stops paying
      </text>
      <text className="hf-n" x="40" y="86" textAnchor="end">
        36¢
      </text>
      <rect className="hf-hi" x="90" y="72" width={w(300)} height="22" rx="3" />
      <text className="hf-t" x={96 + w(300)} y="87">
        all 300 bought
      </text>
      <text className="hf-n" x="40" y="118" textAnchor="end">
        35¢
      </text>
      <rect className="hf-hi" x="90" y="104" width={w(200)} height="22" rx="3" />
      <text className="hf-t" x={96 + w(200)} y="119">
        all 200 bought
      </text>
      <line className="hf-ref" x1="16" y1="142.5" x2="304" y2="142.5" />
      <text className="hf-t" x="304" y="160" textAnchor="end">
        midpoint 34¢, never used
      </text>
      <text className="hf-n" x="40" y="190" textAnchor="end">
        33¢
      </text>
      <rect className="hf-ghost" x="90.5" y="176.5" width={w(400)} height="21" rx="3" />
      <text className="hf-s" x="98" y="191">
        best bid, not used to price
      </text>
    </Figure>
  );
}

/** 3 · edge: the guaranteed pair against $1 (280 units = $1), and a statistical signal on an 85–100% scale. */
export function EdgeDiagram() {
  const x = (pct: number) => 16 + ((pct - 85) / 15) * 280;
  return (
    <Figure
      id="edge"
      viewBox="0 0 320 232"
      label="Top: two legs costing 35 and 60 cents, 95 cents together, against a payout of at least one dollar. Bottom: an ask plus fee of 90.5 cents against similar markets that resolved the same way 93 to 97 percent of the time."
      caption="Top: the two legs cost 95¢ together and at least one always pays $1, so 5¢ a share is locked in before fees. Bottom: a statistical signal appears only when the low end of how similar markets resolved still beats the ask plus the fee. Example numbers."
    >
      <text className="hf-t-strong" x="16" y="20">
        Guaranteed
      </text>
      <rect className="hf-hi" x="16" y="40" width="98" height="26" rx="3" />
      <text className="hf-ink" x="65" y="58" textAnchor="middle">
        35¢
      </text>
      <rect className="hf-box" x="114.5" y="40.5" width="167" height="25" rx="3" />
      <text className="hf-n" x="198" y="58" textAnchor="middle">
        60¢
      </text>
      <line className="hf-ref" x1="296.5" y1="30" x2="296.5" y2="76" />
      <text className="hf-t" x="304" y="22" textAnchor="end">
        $1 at least
      </text>
      <text className="hf-t" x="304" y="94" textAnchor="end">
        5¢ locked in, before fees
      </text>

      <text className="hf-t-strong" x="16" y="134">
        Statistical
      </text>
      <line className="hf-axis" x1="16" y1="190.5" x2="296" y2="190.5" />
      {[85, 90, 95, 100].map((p) => (
        <g key={p}>
          <line className="hf-axis" x1={x(p) + 0.5} y1="190" x2={x(p) + 0.5} y2="195" />
          <text className="hf-s" x={x(p)} y="212" textAnchor={p === 85 ? 'start' : p === 100 ? 'end' : 'middle'}>
            {p}%
          </text>
        </g>
      ))}
      <line className="hf-ref" x1={x(90.5)} y1="158" x2={x(90.5)} y2="194" />
      <text className="hf-t" x={x(90.5) - 4} y="166" textAnchor="end">
        ask + fee
      </text>
      <text className="hf-n" x={x(90.5) - 4} y="182" textAnchor="end">
        90.5¢
      </text>
      <rect className="hf-band" x={x(93)} y="174" width={x(97) - x(93)} height="16" rx="2" />
      <circle className="hf-hi" cx={x(95)} cy="182" r="4" />
      <text className="hf-t" x={x(93)} y="166">
        resolved 93–97%
      </text>
    </Figure>
  );
}

/** 4 · record: one signal's life, top to bottom. */
export function RecordDiagram() {
  const rows: [string, string, boolean][] = [
    ['First seen', 'logged once, never edited', true],
    ['Price moves', 'the logged quote stays as it was', false],
    ['Market settles', 'every leg has a final outcome', false],
    ['Scored', 'at the first quote that qualified', true],
  ];
  return (
    <Figure
      id="record"
      viewBox="0 0 320 184"
      label="A signal is logged when first seen, keeps its logged quote while the price moves, waits until every leg settles, and is then scored at its first qualifying quote."
      caption="A signal’s life on the record. The quote that gets scored is fixed when the signal first qualifies, so a later, better price can’t be swapped in."
    >
      <line className="hf-line" x1="24" y1="24" x2="24" y2="160" />
      {rows.map(([title, sub, filled], i) => {
        const y = 24 + i * 45.3;
        return (
          <g key={title}>
            <circle className={filled ? 'hf-hi' : 'hf-node'} cx="24" cy={y} r="7" />
            <text className="hf-t-strong" x="44" y={y - 2}>
              {title}
            </text>
            <text className="hf-s" x="44" y={y + 15}>
              {sub}
            </text>
          </g>
        );
      })}
    </Figure>
  );
}

/** 5 · verify: re-hash the stored books in the browser and compare with the stored hash. */
export function VerifyDiagram() {
  return (
    <Figure
      id="verify"
      viewBox="0 0 320 164"
      label="Your browser hashes the stored order books with SHA-256 and compares the result with the hash stored when the opportunity was first seen; equal hashes mean the books are untouched."
      caption="Your browser re-hashes the stored books with SHA-256 and compares the result with the hash stored at first sight. Example hash."
    >
      <text className="hf-s" x="168" y="22" textAnchor="middle">
        SHA-256
      </text>
      <rect className="hf-box" x="16.5" y="30.5" width="140" height="36" rx="4" />
      <text className="hf-t" x="86" y="53" textAnchor="middle">
        Order books we priced
      </text>
      <line className="hf-line" x1="158" y1="48.5" x2="174" y2="48.5" />
      <path className="hf-arrow" d="M174 44.5 L180 48.5 L174 52.5 Z" />
      <rect className="hf-box" x="182.5" y="30.5" width="121" height="36" rx="4" />
      <text className="hf-n" x="243" y="53" textAnchor="middle">
        9f2c…41ab
      </text>

      <rect className="hf-box" x="16.5" y="84.5" width="140" height="36" rx="4" />
      <text className="hf-t" x="86" y="107" textAnchor="middle">
        Hash stored then
      </text>
      <line className="hf-line" x1="158" y1="102.5" x2="174" y2="102.5" />
      <path className="hf-arrow" d="M174 98.5 L180 102.5 L174 106.5 Z" />
      <rect className="hf-box" x="182.5" y="84.5" width="121" height="36" rx="4" />
      <text className="hf-n" x="243" y="107" textAnchor="middle">
        9f2c…41ab
      </text>

      <text className="hf-t-strong" x="243" y="148" textAnchor="middle">
        Same hash: untouched
      </text>
    </Figure>
  );
}
