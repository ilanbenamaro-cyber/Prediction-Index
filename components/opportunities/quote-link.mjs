// components/opportunities/quote-link.mjs — the Trade/View link markup for an opportunity (no JSX, no hooks, so the
// hermetic node tests can render it with react-dom/server). LiveQuote (the client island) feeds it the current clock
// verdict; the server render feeds it the render-time verdict, so the first paint is already correct.
// It opens a new tab, so (FE P2-2) the ↗ is decorative and screen readers hear "(opens in new tab)"; the icon-only
// table variant gets the full name as its aria-label ("Trade on Polymarket (opens in new tab)").
import { createElement } from 'react';
import { quoteButton } from '../../lib/live-quote.mjs';

const NEW_TAB = '(opens in new tab)';

/** @param {{href:string, kind:'guaranteed'|'statistical', tradable:boolean, stale:boolean, variant?:'card'|'drawer'|'ext', legs?:number, field?:string}} p */
export function QuoteLink({ href, kind, tradable, stale, variant = 'card', legs = 1, field }) {
  const b = quoteButton({ kind, tradable, stale, variant, legs });
  const iconOnly = variant === 'ext';
  const words = iconOnly ? '' : b.text.replace(/ ↗$/, '');
  return createElement(
    'a',
    {
      // no title: the words (or the icon's aria-label) already name the link, and a tooltip repeating them only adds
      // weight to every card and table row (PR 5.3)
      className: b.className,
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      'aria-label': iconOnly ? `${b.title} ${NEW_TAB}` : undefined,
      'data-field': field,
      'data-quote': b.live ? 'live' : b.aged ? 'aged' : 'untradable',
    },
    // icon-only: the aria-label names the link and replaces its content for screen readers, so the glyph is bare
    ...(iconOnly
      ? ['↗']
      : [
          words,
          createElement('span', { 'aria-hidden': 'true', key: 'arrow' }, ' ↗'),
          createElement('span', { className: 'sr-only', key: 'sr' }, ` ${NEW_TAB}`),
        ]),
  );
}
