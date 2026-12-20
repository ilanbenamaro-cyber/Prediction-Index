// app/(public)/how-it-works/page.tsx — the method page (plan 10.6, PR 5.8): five short steps in the order a reader checks
// a trade, each with one diagram (components/how/HowDiagrams.tsx): proof (why some prices must agree) → price (what
// you would actually pay) → edge (the two kinds) → record (logged once, scored later) → verify (re-hash in the
// browser). Static; the calibration constants come from the same config the code uses and the record's small-sample
// rule from lib/record-format.mjs, so the words cannot drift from the code. The Phase 4 fee, top-up and calibration
// paragraphs are kept word for word. Public and static since PR 6.1 (ruling R1): no session, no Supabase.
import type { Metadata } from 'next';
import Link from 'next/link';
import { KindBadge } from '@/components/ui/KindBadge';
import { ProofDiagram, PriceDiagram, EdgeDiagram, RecordDiagram, VerifyDiagram } from '@/components/how/HowDiagrams';
import CONFIG from '@/core/calibration/config.json';
import { LABEL } from '@/lib/calibration-format.mjs';
import { MIN_N_TO_CALL, RECORD_SUB_LEAD } from '@/lib/record-format.mjs';
import { fmtUsd } from '@/lib/fmt.mjs';
import { NAME } from '@/lib/brand.mjs';
import { TITLES } from '@/lib/page-titles.mjs';
import { createHash } from 'node:crypto';
import { canonicalJson } from '@/core/edges/detect.js';
import { TamperDemo } from '@/components/screener/TamperDemo';

/** A sample of what an opportunity stores: the ask levels of two legs, hashed with the same recipe the scan uses
 *  (core/edges/detect.js canonicalJson + SHA-256). Sample numbers, not a live market. Used by the tamper demo (PR 5.6,
 *  audit VX P2-3: it used to sit beside the real check in the drawer and on the edge page). */
const SAMPLE_BOOKS = [
  [
    { price: 0.42, size: 1200 },
    { price: 0.43, size: 800 },
  ],
  [{ price: 0.55, size: 1500 }],
];

export const metadata: Metadata = { title: TITLES.howItWorks, alternates: { canonical: '/how-it-works' } };

function Step({ n, id, title, figure, children }: { n: number; id: string; title: string; figure: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="how-card how-step" id={id} aria-labelledby={`${id}-h`}>
      <div className="how-step-text">
        <h2 id={`${id}-h`}>
          <span className="how-step-n">{n}</span>
          {title}
        </h2>
        {children}
      </div>
      {figure}
    </section>
  );
}

export default function HowItWorksPage() {
  const split = String(CONFIG.splitDate).slice(0, 10);
  const start = String(CONFIG.startDate).slice(0, 10);
  const sample = canonicalJson(SAMPLE_BOOKS);
  const sampleHash = createHash('sha256').update(sample).digest('hex');
  return (
    <div className="page-inner how">
      <h1 className="page-title">How it works</h1>
      <p className="muted how-lead">
        {NAME} scans every multi-outcome Polymarket event every minute and shows two kinds of opportunity. Every number on the site is computed from stored
        order books and can be re-checked in your browser. Five steps, in the order you would check a trade:
      </p>

      <Step n={1} id="proof" title="Some prices have to agree" figure={<ProofDiagram />}>
        <p>
          Some markets in the same event must agree with each other: &ldquo;by June&rdquo; can&apos;t be less likely than &ldquo;by March&rdquo;; &ldquo;above
          $115k&rdquo; can&apos;t be more likely than &ldquo;above $110k&rdquo;; and at most one candidate can win an election. When their prices break that logic,
          buying the right combination of legs pays at least $1 per share whatever happens.
        </p>
        <h3 id="timing">Timing: &ldquo;when will it happen?&rdquo;</h3>
        <p>
          Some events are asked as a ladder of dates: &ldquo;by March 31?&rdquo;, &ldquo;by June 30?&rdquo;, &ldquo;by December 31?&rdquo;. When we can prove the
          dates share the same rules, the market page shows them as one timing curve.
        </p>
        <ul>
          <li>
            Each bar is the chance it happens <b>by</b> that date. A later date can&apos;t be less likely, so where prices dip we smooth them into a curve that
            never falls (the raw prices stay visible and in the hash).
          </li>
          <li>
            The chance per window is the difference between two dates. We only know the dates that have a market: <b>nothing is filled in between them</b>.
          </li>
          <li>
            &ldquo;After the last date or never&rdquo; is what the last date leaves over: it may happen later, or not at all. The market can&apos;t tell those
            apart.
          </li>
          <li>The median is the first window where the chance reaches 50%.</li>
          <li>
            An <b>order break</b> is a later date priced below an earlier one, which can&apos;t be right. When the screener finds a trade in it, the break links to
            that edge.
          </li>
        </ul>
      </Step>

      <Step n={2} id="price" title="Priced at what you would actually pay" figure={<PriceDiagram />}>
        <ul>
          <li>
            Priced at the <b>best asks</b> in the real order books (never midpoints), after Polymarket&apos;s taker fee. Until a real fill confirms whether that
            fee is charged in USDC or taken out of the shares bought, each leg is bought with a small top-up (shown on the ticket) so it still holds the full basket
            if the fee is taken in shares, the edge is priced both ways at that size, and it counts as tradable only if it still pays under the worse one; taker
            rebates are not counted (conservative).
          </li>
          <li>
            <b>Size</b> walks the books only while the trade still makes money. Edges share legs, so sizes don&apos;t add up across rows.
          </li>
          <li>
            <b>Steady / flickering</b> says how often the edge reopened in the last 24 hours: a flickering edge may be gone by the time you trade.
          </li>
        </ul>
      </Step>

      <Step n={3} id="edge" title="Two kinds of edge" figure={<EdgeDiagram />}>
        <h3>
          <KindBadge kind="guaranteed" /> Contradictions between related markets
        </h3>
        <p>When the legs cost less than $1 in total and together always pay at least $1, the difference is locked in when you buy.</p>
        <ul>
          <li>
            Resolution risk: the payout is only guaranteed if every leg resolves as its wording implies. Read each market&apos;s rules.
          </li>
        </ul>
        <h3>
          <KindBadge kind="statistical" /> Calibration: how similar markets resolved
        </h3>
        <p>
          {LABEL[0].toUpperCase() + LABEL.slice(1)}. We sample every resolved Polymarket Yes/No market since {start} that traded at least{' '}
          {fmtUsd(CONFIG.historyMinVolume, { digits: 0 })} and resolved cleanly, at the price {CONFIG.horizons.map((h) => h.anchorDays).join(', ')} days before its
          end date (only if it was still open then, so no hindsight).
        </p>
        <ul>
          <li>Markets are grouped into bins by category (from event tags) × price band × time to end.</li>
          <li>
            A bin needs {CONFIG.minN} markets before and {CONFIG.minN} after {split}, and only goes <b>live</b> if both halves show the same bias. Otherwise it
            shows &ldquo;collecting&rdquo; or &ldquo;unconfirmed&rdquo; and no rate.
          </li>
          <li>
            A signal appears only when even the pessimistic end of the bin&apos;s 95% interval beats the ask plus the fee, at least {CONFIG.minHoursToEnd} hours
            before the end, on a market that has traded {fmtUsd(CONFIG.openMinVolume, { digits: 0 })}.
          </li>
          <li>
            The value shown is the <b>expected</b> profit at the bin&apos;s observed rate. Past calibration does not guarantee future resolution.
          </li>
        </ul>
        <p data-field="calibration-v2">
          Three safeguards keep the bins honest. Markets priced at {CONFIG.tailExclusion.atOrBelow * 100}¢ or less, or {CONFIG.tailExclusion.atOrAbove * 100}¢ or
          more, were usually already decided, so they are left out of the history, and we never rate an ask at those prices. Markets sampled on the same day tend to
          move together, so each bin&apos;s interval is widened to count them as fewer independent observations. And a bin can only switch between live and not live
          once a month, on the 1st; every switch is logged.
        </p>
      </Step>

      <Step n={4} id="record" title="Logged once, scored when it settles" figure={<RecordDiagram />}>
        <p>
          Each opportunity is recorded the first time it appears, so the track record can&apos;t be cherry-picked. {RECORD_SUB_LEAD} A signal is scored only once
          every leg has a final outcome.
        </p>
        <ul>
          <li>Guaranteed and statistical results are kept apart and never added up into one dollar total.</li>
          <li>
            Below {MIN_N_TO_CALL} scored signals, or while the interval still includes zero, the statistical record says &ldquo;Too early to call&rdquo;.
          </li>
        </ul>
      </Step>

      <Step n={5} id="verify" title="Check any number yourself" figure={<VerifyDiagram />}>
        <p>
          Every opportunity stores the exact order-book levels it was priced on and their SHA-256 hash. Open any opportunity&apos;s Details and press{' '}
          <b>verify</b>: your browser re-hashes the books and compares. Market pages carry the same check for their data.
        </p>
        <h3 id="verification" data-field="how-verification">
          How verification works
        </h3>
        <p>A hash is a fingerprint of the exact numbers: change one digit and it no longer matches. Try it on a sample.</p>
        <details className="how-demo">
          <summary>Try the check on a sample, then tamper with it</summary>
          <p className="muted">
            Press <b>verify hash</b>: it matches. Then press <b>Tamper one level</b>, which changes one size in this page, and verify again: it no longer
            matches. Nothing is sent anywhere.
          </p>
          <TamperDemo canonical={sample} publishedHash={sampleHash} />
        </details>
      </Step>

      {/* public and static (PR 6.1): the page cannot tell a member from a visitor, so it offers both ways on */}
      <p className="muted">
        Members: <Link href="/">back to Opportunities</Link>. New here: <Link href="/welcome">see a real scored example</Link>.
      </p>
    </div>
  );
}
