// lib/legal-copy.mjs — the disclaimer words shown on every page and on /terms (plan 6.1; product audit P0-2). One
// place, so the footer, the terms page and the tests say exactly the same thing. Plain language, written before legal
// review: owner item O5 has counsel review them (and the word "guaranteed") before any public launch, so /terms carries
// a visible draft note until then. Pure, zero imports.

/** The three lines of the footer disclaimer, in order (components/public/SiteFooter.tsx renders them on every page). */
export const FOOTER_DISCLAIMERS = Object.freeze([
  'Not investment advice. Information only: you decide and you carry the risk of every trade.',
  '“Guaranteed” means guaranteed if every leg resolves as worded.',
  'Polymarket is not available in the US and some other countries. Check that you may use it where you live.',
]);

/** /terms is a draft until counsel reviews it (O5). Shown in a visible note at the top of the page. */
export const TERMS_DRAFT_NOTE = 'Draft pending legal review. These terms have not yet been reviewed by a lawyer and will change before any public launch.';

/** The date this draft's text was written (YYYY-MM-DD; PR 6.1, commit aae76cd). Change it only when the text changes,
 *  to that day: never a future date (test/public-surface.test.js holds it to a real past-or-today calendar day). */
export const TERMS_DATE = '2026-12-19';
