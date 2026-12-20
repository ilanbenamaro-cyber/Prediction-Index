'use client';
// components/ui/Drawer.tsx — the details drawer (PR 5.3; plan 10.4, audit FE P0-2, VX P2-11). The content is
// server-rendered and passed in; this island only manages focus and the modal behaviour (lib/drawer-focus.mjs):
//   • from 860px: a side panel beside the list (role="dialog", not modal). On open, focus moves to its heading;
//   • below 860px: a bottom sheet over a backdrop, role="dialog" aria-modal="true", the rest of the page `inert`,
//     Tab / Shift+Tab wrap inside, Escape closes it (as does the backdrop and the close link);
//   • on close, focus returns to the control that opened it (found again by its data-opens value).
// Closing is navigation to `closeHref` (the drawer lives in the URL, D31), so back / reload / shared links still work.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { FOCUSABLE, MODAL_QUERY, OPENER_ATTR, inertSiblings, openerSelector, trapNext } from '@/lib/drawer-focus.mjs';

export function Drawer({
  titleId,
  closeHref,
  openerKey,
  children,
  field = 'drawer',
  label,
  inline = false,
  alert = false,
}: {
  /** id of the heading inside `children` (aria-labelledby; it gets focus on open) */
  titleId?: string;
  closeHref: string;
  /** the key of the opener to return focus to (data-opens) */
  openerKey?: string | null;
  children: ReactNode;
  field?: string;
  /** accessible name when there is no heading id */
  label?: string;
  /** gallery: render the panel in the flow, no modal behaviour */
  inline?: boolean;
  /** an error panel (role="alert" inside) */
  alert?: boolean;
}) {
  const router = useRouter();
  const ref = useRef<HTMLElement>(null);
  const [modal, setModal] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // modal below 860px, tracked live (rotating a tablet crosses the line)
  useEffect(() => {
    if (inline) return;
    const mq = window.matchMedia(MODAL_QUERY);
    const on = () => setModal(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [inline]);

  // focus the heading on open; on close, return focus to the control that opened it. Next remounts the page when its
  // search params change, so the opener is found again by its data-opens value: the one the focused element carried
  // when the drawer mounted (a card's or a table row's Details link), else the first carrying the item key (a page
  // loaded with ?open=).
  useEffect(() => {
    if (inline) return;
    const active = document.activeElement as HTMLElement | null;
    const opened = active && !ref.current?.contains(active) ? active.getAttribute(OPENER_ATTR) : null;
    const head = (titleId && document.getElementById(titleId)) || ref.current;
    head?.focus({ preventScroll: true });
    const back = opened ?? openerKey ?? null;
    return () => {
      // only when the drawer itself closed (not when it switched to another item), after the new page committed
      window.setTimeout(() => {
        if (alive.current || !back) return;
        (document.querySelector(openerSelector(back)) as HTMLElement | null)?.focus();
      });
    };
  }, [inline, titleId, openerKey]);

  // modal: inert the rest of the page while open
  useEffect(() => {
    if (!modal || inline || !ref.current) return;
    const sibs = inertSiblings(ref.current, (n: Element) => Array.from(n.children)).filter((n) => !n.hasAttribute('inert'));
    sibs.forEach((n) => n.setAttribute('inert', ''));
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      sibs.forEach((n) => n.removeAttribute('inert'));
      document.body.style.overflow = prev;
    };
  }, [modal, inline]);

  const close = () => router.push(closeHref, { scroll: false });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (inline) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // the global shortcut handler would also navigate
      close();
      return;
    }
    if (e.key !== 'Tab' || !modal || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n === document.activeElement);
    const idx = items.indexOf(document.activeElement as HTMLElement);
    const next = trapNext(idx, items.length, e.shiftKey);
    if (next === null) {
      if (items.length === 0) e.preventDefault();
      return;
    }
    e.preventDefault();
    items[next].focus();
  };

  return (
    <>
      {modal && !inline && <div className="drawer-backdrop" aria-hidden="true" onClick={close} data-field="drawer-backdrop" />}
      <aside
        ref={ref}
        className={`drawer${inline ? ' is-inline' : ''}${modal ? ' is-modal' : ''}`}
        role="dialog"
        aria-modal={modal ? true : undefined}
        aria-labelledby={titleId}
        aria-label={titleId ? undefined : label}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-field={field}
        data-alert={alert ? 'true' : undefined}
      >
        {children}
      </aside>
    </>
  );
}
