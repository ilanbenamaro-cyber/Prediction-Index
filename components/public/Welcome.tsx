// components/public/Welcome.tsx — the /welcome page body (plan 10.6 "/welcome", plan 6.1, ruling R1). Server component,
// static: everything comes from the lib/welcome-format.mjs model over the committed snapshot. Order:
//   1. the promise (h1) and the two ways in (Sign in, Request access);
//   2. the memorable part: a real scored edge as a receipt (legs, cost, fees, payout, result) with its books hash
//      re-checked in this browser (EdgeBooksVerify) and its resolution hash; labelled "example" and "not counted";
//   3. the same edge's open spells (SpellTimeline) and a timing curve snapshot (TimingCurveChart), each with its date;
//   4. the record's headline (only when the caller passes one: flags.publicTrackRecord);
//   5. how access works (invite-only, owner item O5).
// Kind colour (ruling R3) appears only where the design system allows it: the Guaranteed badge and the card's rule.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ACCESS_REQUEST_EMAIL } from '@/lib/brand.mjs';
import type { WelcomeModel } from '@/lib/welcome-format.mjs';
import { KindBadge } from '@/components/ui/KindBadge';
import { Card } from '@/components/ui/Card';
import { SpellTimeline } from '@/components/charts/SpellTimeline';
import { TimingCurveChart } from '@/components/charts/TimingCurveChart';
import { EdgeBooksVerify } from '@/components/screener/EdgeBooksVerify';

/** The headline lines (recordHeadline) or nothing. */
export function RecordHeadlineCard({ lines }: { lines: { guaranteed: string; statistical: string } }) {
  return (
    <section className="pub-section" aria-labelledby="welcome-record" data-field="welcome-record">
      <h2 id="welcome-record" className="pub-h2">
        The track record
      </h2>
      <p className="pub-p">Every signal we published as tradable, scored once it settled. The two kinds are counted apart and never added up in dollars.</p>
      <ul className="pub-record">
        <li>{lines.guaranteed}</li>
        <li>{lines.statistical}</li>
      </ul>
      <p className="pub-p">
        <Link href="/track-record">See every settled row</Link>
      </p>
    </section>
  );
}

function RequestAccess({ children }: { children: ReactNode }) {
  return ACCESS_REQUEST_EMAIL ? (
    <a className="btn btn-quiet" href={`mailto:${ACCESS_REQUEST_EMAIL}?subject=${encodeURIComponent('Access request')}`} data-field="request-access">
      {children}
    </a>
  ) : (
    <a className="btn btn-quiet" href="#access" data-field="request-access">
      {children}
    </a>
  );
}

export function WelcomeView({ m, record }: { m: WelcomeModel; record?: ReactNode }) {
  const e = m.edge;
  const t = m.timing;
  return (
    <div className="pub-inner welcome" data-field="welcome">
      <section className="welcome-hero" aria-labelledby="welcome-title">
        <div className="welcome-pitch">
          <h1 id="welcome-title" className="welcome-title">
            Polymarket prices that can&apos;t all be right, with the proof attached.
          </h1>
          <p className="welcome-lead">
            Some markets in the same event have to agree: &ldquo;by June&rdquo; can&apos;t be less likely than &ldquo;by March&rdquo;. When their prices break
            that logic, buying the right legs pays at least $1 a share whatever happens. We scan every multi-outcome event each minute, price each edge from the
            order books as they stood, and publish a hash of those books so you can check the numbers yourself.
          </p>
          <div className="welcome-cta">
            <Link className="btn btn-neutral" href="/login" data-field="welcome-sign-in">
              Sign in
            </Link>
            <RequestAccess>Request access</RequestAccess>
            <Link className="welcome-how" href="/how-it-works">
              How it works
            </Link>
          </div>
        </div>

        <Card kind="guaranteed" as="article" className="receipt" field="welcome-example" label="Example: a scored edge">
          <div className="receipt-head">
            <KindBadge kind="guaranteed" />
            <span className="receipt-tag" data-field="example-label">
              Example
            </span>
          </div>
          <h2 className="receipt-title">{e.title}</h2>
          <p className="receipt-note">{e.kindNote}</p>
          <ol className="receipt-legs" aria-label="The two legs">
            {e.legs.map((l) => (
              <li key={l.key}>
                <span className="receipt-q" title={l.question}>
                  {l.short}
                </span>
                <span className="num receipt-buy">{l.buy}</span>
                <span className="receipt-out">{l.outcome}</span>
              </li>
            ))}
          </ol>
          <p className="receipt-promise">{e.promise}</p>
          <dl className="receipt-sums">
            {e.receipt.map((r) => (
              <div key={r.key} className={r.key === 'pnl' ? 'receipt-total' : undefined} data-field={`receipt-${r.key}`}>
                <dt>{r.label}</dt>
                <dd className="num">{r.value}</dd>
              </div>
            ))}
          </dl>
          <p className="receipt-met">
            {e.met} {e.perShare}
          </p>
          <p className="receipt-counted" data-field="example-counted">
            {e.countedNote}
          </p>
          <div className="receipt-proof">
            <h3 className="receipt-h3">Check it yourself</h3>
            <p className="receipt-small">The order books it was priced on, found {e.foundAt}, re-hashed in your browser:</p>
            <EdgeBooksVerify canonical={e.booksCanonical} publishedHash={e.booksSha256} />
            <p className="receipt-small">
              Hash of the two settled legs as scored:{' '}
              <code className="num receipt-hash" data-field="resolution-hash">
                {e.resolutionSha256}
              </code>
            </p>
          </div>
        </Card>
      </section>

      <div className="welcome-charts">
        <Card as="section" className="welcome-chart" field="welcome-spells" label="When the example edge was open">
          <h2 className="pub-h2">The week before it settled</h2>
          <p className="pub-small">The example edge over the week before it settled: each bar is a stretch when the books allowed it.</p>
          <SpellTimeline from={m.timeline.from} to={m.timeline.to} spells={m.timeline.spells} />
        </Card>
        <Card as="section" className="welcome-chart" field="welcome-timing" label="A timing curve snapshot">
          <h2 className="pub-h2">A timing curve</h2>
          <p className="pub-small">
            {t.title} From Polymarket prices as of <span data-field="timing-as-of">{t.asOfText}</span>: a fixed snapshot, not live.
          </p>
          <TimingCurveChart legs={t.legs} windows={t.windows} hasCurve={t.hasCurve} asOf={t.asOf} medianIdx={t.medianIdx} />
          <p className="pub-small">
            Steps: the chance it has happened by each date. Bars: the chance per window between two dates.{t.tail ? ` ${t.tail}` : ''}
          </p>
        </Card>
      </div>

      {record}

      <section className="pub-section" id="access" aria-labelledby="welcome-access" data-field="welcome-access">
        <h2 id="welcome-access" className="pub-h2">
          Access
        </h2>
        <p className="pub-p">
          Accounts are by invite while the terms are reviewed. If a member has sent you an invite code, accept it to create your account; if you already have
          one, sign in.
          {ACCESS_REQUEST_EMAIL ? ' To ask for an invite, email us.' : ''}
        </p>
        <div className="welcome-cta">
          <Link className="btn btn-neutral" href="/login">
            Sign in
          </Link>
          <Link className="btn btn-quiet" href="/signup" data-field="welcome-accept-invite">
            Accept an invite
          </Link>
        </div>
      </section>
    </div>
  );
}
