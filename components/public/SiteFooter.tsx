// components/public/SiteFooter.tsx — the disclaimer footer on EVERY page (plan 6.1; product audit P0-2): not investment
// advice; what "guaranteed" means; Polymarket's geography. The words live in lib/legal-copy.mjs (one source for the
// footer, /terms and the tests). Plain markup, no hooks, so client pages (sign-in) can render it too. Rendered by the
// app frame, the public shell, the sign-in pages and the root 404 (test/public-surface.test.js checks each).
import Link from 'next/link';
import { FOOTER_DISCLAIMERS } from '@/lib/legal-copy.mjs';

export function SiteFooter() {
  return (
    <footer className="site-foot" data-field="site-footer">
      <div className="site-foot-inner">
        <ul className="site-foot-lines">
          {FOOTER_DISCLAIMERS.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <nav className="site-foot-links" aria-label="About this site">
          <Link href="/terms">Terms and disclaimers</Link>
          <Link href="/how-it-works">How it works</Link>
        </nav>
      </div>
    </footer>
  );
}
