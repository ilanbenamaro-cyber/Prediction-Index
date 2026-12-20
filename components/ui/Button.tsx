// components/ui/Button.tsx — the five buttons (plan 10.4). primary-g / primary-s are the kind Trade buttons (ruling
// R3: a solid kind fill with its 7:1 ink) and only ever act on an opportunity of that kind; neutral is the default
// action; quiet is a low-emphasis action; danger is destructive (--neg). With `href` it renders a link (a new-tab link
// when `external`, with the "opens in new tab" text), otherwise a <button>.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SrOnly } from './SrOnly';
import { NEW_TAB_TEXT } from './LinkOut';

export type ButtonVariant = 'primary-g' | 'primary-s' | 'neutral' | 'quiet' | 'danger';

const CLASS: Record<ButtonVariant, string> = {
  'primary-g': 'btn-g',
  'primary-s': 'btn-s',
  neutral: 'btn-neutral',
  quiet: 'btn-quiet',
  danger: 'btn-danger',
};

export function buttonClass(variant: ButtonVariant, block = false): string {
  return `btn ${CLASS[variant]}${block ? ' btn-block' : ''}`;
}

export function Button({
  variant = 'neutral',
  children,
  href,
  external = false,
  type = 'button',
  block = false,
  disabled,
  field,
}: {
  variant?: ButtonVariant;
  children: ReactNode;
  href?: string;
  external?: boolean;
  type?: 'button' | 'submit';
  block?: boolean;
  disabled?: boolean;
  field?: string;
}) {
  const cls = buttonClass(variant, block);
  if (href && external) {
    return (
      <a className={cls} href={href} target="_blank" rel="noopener noreferrer" data-field={field}>
        {children}
        <span aria-hidden="true"> ↗</span>
        <SrOnly> {NEW_TAB_TEXT}</SrOnly>
      </a>
    );
  }
  if (href) {
    return (
      <Link className={cls} href={href} data-field={field}>
        {children}
      </Link>
    );
  }
  return (
    <button className={cls} type={type} disabled={disabled} data-field={field}>
      {children}
    </button>
  );
}
