'use client';
// components/zones/KeyboardShortcuts.tsx — the single global keyboard handler (Enh 8).
//
// The ONLY window keydown listener for app shortcuts (one place to map keys → bus events,
// which also keeps the legend honest). Mounted once in the app layout. Maps:
//   J / ↓  → next market · K / ↑ → prev · Enter → open focused · R → refresh ·
//   H → verify hash · Esc → close search / deselect · ? → this legend (⌘K is the
//   search island's own).
// Guards: never hijack typing (input/textarea/select/contentEditable), never override
// modifier combos (so ⌘K reaches MarketSearch). The single-key shortcuts are scoped by the pure
// keyInScope (lib/kbd-scope.mjs): only on the pages that use them, only when the target is the
// body or the rail, and switchable off from the `?` legend (WCAG 2.1.1 / 2.1.4, audit FE P0-1).
// Everywhere else ↑/↓ keep their native scroll.
// The legend is a native <dialog> opened with showModal() (PR 5.9, FE P2-9): the browser makes the page inert, traps
// focus, closes on Esc (the `cancel` event) and returns focus to where it was; a click on the backdrop also closes it.
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { KBD, emit } from './kbd';
import { keyInScope, shortcutsEnabled, KBD_STORAGE_KEY } from '@/lib/kbd-scope.mjs';

const SHORTCUTS: Array<[string, string]> = [
  ['J  ↓', 'Next market'],
  ['K  ↑', 'Previous market'],
  ['Enter', 'Open focused market'],
  ['R', 'Refresh current market'],
  ['H', 'Verify hash'],
  ['Esc', 'Close search · deselect'],
  ['⌘K', 'Search markets'],
  ['?', 'Toggle this legend'],
];

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset']);
function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === 'INPUT') return !NON_TEXT_INPUTS.has((el as HTMLInputElement).type); // "?" still toggles over a checkbox
  return el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
function targetOf(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return null;
  return { tagName: el.tagName, isContentEditable: el.isContentEditable, inRail: !!el.closest?.('[data-zone="rail"]') };
}
function readEnabled(): boolean {
  try { return shortcutsEnabled(window.localStorage.getItem(KBD_STORAGE_KEY)); } catch { return true; }
}

export function KeyboardShortcuts() {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [legend, setLegend] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = `${useId()}-kbd-h`;
  // state → the native dialog (showModal gives the focus trap, inert page and Esc)
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (legend && !d.open) d.showModal();
    else if (!legend && d.open) d.close();
  }, [legend]);
  useEffect(() => { setEnabled(readEnabled()); }, []);
  const toggleEnabled = () => {
    const next = !enabled;
    setEnabled(next);
    try { window.localStorage.setItem(KBD_STORAGE_KEY, next ? 'on' : 'off'); } catch { /* private mode: session-only */ }
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Legend: "?" (shift+/) or ⌘/Ctrl-/. Toggles even over a focused button, but not while typing.
      if (e.key === '?' || ((e.metaKey || e.ctrlKey) && e.key === '/')) {
        if (!isTyping(e.target)) { e.preventDefault(); setLegend((v) => !v); }
        return;
      }
      if (e.key === 'Escape') {
        if (legend) { setLegend(false); return; }
        const overlay = document.querySelector('[data-field="search-overlay"]');
        emit(KBD.escape); // close the search overlay + clear rail focus
        // nothing open → deselect the current market (stay on the same page; drop ?m= / ?open=)
        if (!overlay && (pathname === '/watchlist' || pathname === '/markets' || pathname === '/')) {
          // keep the page's filters; drop only the selection (?m=) and the open drawer (?open=)
          const q = new URLSearchParams(window.location.search);
          q.delete('m'); q.delete('open');
          const rest = q.toString();
          router.push(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
        }
        return;
      }
      // Leave modifier combos (⌘K …) and typing to their own handlers.
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;

      if (!keyInScope({ key: e.key, pathname, search: window.location.search, enabled, target: targetOf(e.target) })) return;
      e.preventDefault();
      switch (e.key) {
        case 'j': case 'ArrowDown': emit(KBD.nav, { dir: 1 }); break;
        case 'k': case 'ArrowUp': emit(KBD.nav, { dir: -1 }); break;
        case 'r': case 'R': emit(KBD.refresh); break;
        case 'h': case 'H': emit(KBD.hash); break;
        case 'Enter': emit(KBD.open); break;
        default: break;
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [legend, router, pathname, enabled]);

  return (
    <dialog
      ref={dialogRef}
      className="kbd-legend"
      aria-labelledby={headingId}
      data-field="kbd-legend"
      // Esc (cancel) and any other close path keep the state in step; a click on the backdrop (the dialog box itself,
      // outside its content) closes
      onClose={() => setLegend(false)}
      onClick={(e) => { if (e.target === e.currentTarget) setLegend(false); }}
    >
      {/* showModal() focuses the first focusable element, the Close button (no autoFocus: the closed dialog is in
          the server HTML, where an autofocus attribute would fight the page's own focus) */}
      <div className="kbd-legend-body">
        <div className="kbd-legend-top">
          <h2 className="kbd-legend-head label" id={headingId}>Keyboard shortcuts</h2>
          <button type="button" className="kbd-legend-close" onClick={() => setLegend(false)} data-field="kbd-close">
            Close
          </button>
        </div>
        <ul className="kbd-legend-list">
          {SHORTCUTS.map(([k, d]) => (
            <li key={k}><kbd>{k}</kbd><span>{d}</span></li>
          ))}
        </ul>
        <label className="kbd-legend-toggle">
          <input type="checkbox" checked={enabled} onChange={toggleEnabled} data-field="kbd-toggle" />
          <span>Single-key shortcuts {enabled ? 'on' : 'off'}</span>
        </label>
        <p className="kbd-legend-foot faint">J/K/↑/↓/Enter work on the watchlist; R/H on the watchlist and market pages. Esc or ? to close</p>
      </div>
    </dialog>
  );
}
