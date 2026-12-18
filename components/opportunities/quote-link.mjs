// components/opportunities/quote-link.mjs — the Trade/View link markup for an opportunity (no JSX, no hooks, so the
// hermetic node tests can render it with react-dom/server). LiveQuote (the client island) feeds it the current clock
// verdict; the server render feeds it the render-time verdict, so the first paint is already correct.
import { createElement } from 'react';
import { quoteButton } from '../../lib/live-quote.mjs';

/** @param {{href:string, kind:'guaranteed'|'statistical', tradable:boolean, stale:boolean, variant?:'card'|'drawer'|'ext', legs?:number, field?:string}} p */
export function QuoteLink({ href, kind, tradable, stale, variant = 'card', legs = 1, field }) {
  const b = quoteButton({ kind, tradable, stale, variant, legs });
  return createElement('a', {
    className: b.className, href, target: '_blank', rel: 'noopener noreferrer', title: b.title,
    'data-field': field, 'data-quote': b.live ? 'live' : b.aged ? 'aged' : 'untradable',
  }, b.text);
}
