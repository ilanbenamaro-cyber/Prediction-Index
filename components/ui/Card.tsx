// components/ui/Card.tsx — the surface-1 container (12px radius, decorative border). A `kind` card carries its kind's
// 2px top rule (ruling R3: the section rule is one of the four places a kind colour may appear); every other card is
// neutral.
import type { ReactNode } from 'react';

export type Kind = 'guaranteed' | 'statistical';

export function Card({
  children,
  kind,
  as = 'div',
  className,
  field,
  label,
}: {
  children: ReactNode;
  kind?: Kind;
  as?: 'div' | 'section' | 'article';
  className?: string;
  field?: string;
  /** accessible name for a section/article card */
  label?: string;
}) {
  const Tag = as;
  const cls = ['card', kind === 'guaranteed' ? 'card-g' : kind === 'statistical' ? 'card-s' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <Tag className={cls} data-field={field} aria-label={label}>
      {children}
    </Tag>
  );
}
