// components/public/Terms.tsx — the /terms body (plan 6.1; product audit P0-2): plain-language terms and disclaimers.
// A DRAFT until counsel reviews it (owner item O5): the draft note is the first thing on the page. The three footer
// lines come from lib/legal-copy.mjs, so the footer and these terms can never say different things.
import Link from 'next/link';
import { NAME } from '@/lib/brand.mjs';
import { FOOTER_DISCLAIMERS, TERMS_DATE, TERMS_DRAFT_NOTE } from '@/lib/legal-copy.mjs';

export function TermsView() {
  return (
    <div className="pub-inner terms" data-field="terms">
      <h1 className="page-title">Terms and disclaimers</h1>
      <p className="terms-draft" role="note" data-field="terms-draft">
        {TERMS_DRAFT_NOTE}
      </p>
      <p className="pub-small">
        Draft of <time dateTime={TERMS_DATE}>{TERMS_DATE}</time>.
      </p>

      <section aria-labelledby="t-short">
        <h2 id="t-short" className="pub-h2">
          The short version
        </h2>
        <ul className="terms-list">
          {FOOTER_DISCLAIMERS.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="t-what">
        <h2 id="t-what" className="pub-h2">
          What this site is
        </h2>
        <p className="pub-p">
          {NAME} is an information service. It reads public Polymarket prices and order books, finds prices that contradict each other or look mispriced against
          history, and shows the arithmetic. It is not investment, financial, legal or tax advice, and nothing on it is a recommendation or an offer to buy or
          sell anything. We are not a broker: we do not place trades, hold money or have access to your Polymarket account. Any trade you make is your own
          decision, made on Polymarket under Polymarket&apos;s terms.
        </p>
      </section>

      <section aria-labelledby="t-guaranteed">
        <h2 id="t-guaranteed" className="pub-h2">
          What &ldquo;guaranteed&rdquo; means
        </h2>
        <p className="pub-p">
          A guaranteed edge is guaranteed if every leg resolves as worded. It is arithmetic over the prices we saw, not a promise about the world. It can still
          lose money when:
        </p>
        <ul className="terms-list">
          <li>a market resolves differently from its wording, or a resolution is disputed, delayed or reversed;</li>
          <li>you fill at worse prices than the books we priced, or only part of an order fills;</li>
          <li>fees differ from the fee models we assume, or change;</li>
          <li>a market is cancelled, voided or closed early, or Polymarket itself has a problem.</li>
        </ul>
        <p className="pub-p">
          Statistical signals are not guaranteed at all: they say the price has been wrong in the past for similar markets, and any single one can lose. Past
          results, including our track record, do not predict future results.
        </p>
      </section>

      <section aria-labelledby="t-where">
        <h2 id="t-where" className="pub-h2">
          Where Polymarket is available
        </h2>
        <p className="pub-p">
          Polymarket is not available in the United States and a number of other countries and regions. You are responsible for checking that you may use
          Polymarket, and act on anything shown here, where you live. Nothing here is aimed at people in places where that is not allowed.
        </p>
      </section>

      <section aria-labelledby="t-data">
        <h2 id="t-data" className="pub-h2">
          Where the numbers come from
        </h2>
        <p className="pub-p">
          Prices, order books and market details come from Polymarket&apos;s public data services. We store the inputs each number was computed from and publish
          a SHA-256 hash of them, so you can re-check a number in your browser (<Link href="/how-it-works#verify">how verification works</Link>). Data can still
          be late, incomplete or wrong, at the source or in our processing. Every price shows when it was read; check it on Polymarket before you trade.
          Polymarket is a separate service with its own terms.
        </p>
      </section>

      <section aria-labelledby="t-warranty">
        <h2 id="t-warranty" className="pub-h2">
          No warranty
        </h2>
        <p className="pub-p">
          The site is provided as is and as available, without any warranty of accuracy, completeness, availability or fitness for a purpose. To the extent the
          law allows, we are not liable for losses from using it or from relying on anything it shows.
        </p>
      </section>

      <section aria-labelledby="t-accounts">
        <h2 id="t-accounts" className="pub-h2">
          Accounts
        </h2>
        <p className="pub-p">
          Accounts are by invite. Keep your password to yourself; you are responsible for what happens under your account. We may suspend or remove access, for
          example to stop misuse or automated scraping.
        </p>
      </section>

      <section aria-labelledby="t-changes">
        <h2 id="t-changes" className="pub-h2">
          Changes
        </h2>
        <p className="pub-p">We will update these terms, starting with the legal review. The date at the top says which version you are reading.</p>
      </section>
    </div>
  );
}
