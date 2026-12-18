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
import { useEffect, useState } from 'react';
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

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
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

  if (!legend) return null;
  return (
    <div className="kbd-legend-backdrop" onClick={() => setLegend(false)} data-field="kbd-legend">
      <div className="kbd-legend" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Keyboard shortcuts">
        <div className="kbd-legend-head label">Keyboard shortcuts</div>
        <ul className="kbd-legend-list">
          {SHORTCUTS.map(([k, d]) => (
            <li key={k}><kbd>{k}</kbd><span>{d}</span></li>
          ))}
        </ul>
        <label className="kbd-legend-toggle">
          <input type="checkbox" checked={enabled} onChange={toggleEnabled} data-field="kbd-toggle" />
          <span>Single-key shortcuts {enabled ? 'on' : 'off'}</span>
        </label>
        <div className="kbd-legend-foot faint">J/K/↑/↓/Enter work on the watchlist; R/H on the watchlist and market pages. Esc or ? to close</div>
      </div>
    </div>
  );
}
