// components/ui/LinkOut.tsx — a link that opens a new tab (FE P2-2). The ↗ is decorative and blue (R3: the external-
// link arrow is interactive); screen readers hear "(opens in new tab)". An icon-only link must pass `label`, which
// becomes its accessible name.
import type { ReactNode } from 'react';
import { SrOnly } from './SrOnly';

export const NEW_TAB_TEXT = '(opens in new tab)';

export function LinkOut({
  href,
  children,
  label,
  className,
  field,
}: {
  href: string;
  children?: ReactNode;
  /** required when there are no visible words */
  label?: string;
  className?: string;
  field?: string;
}) {
  return (
    <a
      className={['link-out', className].filter(Boolean).join(' ')}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-field={field}
      aria-label={label ? `${label} ${NEW_TAB_TEXT}` : undefined}
    >
      {children}
      <span className="link-out-arrow" aria-hidden="true">
        {children ? ' ↗' : '↗'}
      </span>
      {!label && <SrOnly> {NEW_TAB_TEXT}</SrOnly>}
    </a>
  );
}
