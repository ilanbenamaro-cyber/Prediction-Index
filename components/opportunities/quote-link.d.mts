// components/opportunities/quote-link.d.mts — types for quote-link.mjs.
import type { ReactElement } from 'react';
import type { QuoteVariant } from '../../lib/live-quote.mjs';
export declare function QuoteLink(p: {
  href: string;
  kind: 'guaranteed' | 'statistical';
  tradable: boolean;
  stale: boolean;
  variant?: QuoteVariant;
  legs?: number;
  field?: string;
}): ReactElement;
