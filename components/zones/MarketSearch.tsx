'use client';
// components/zones/MarketSearch.tsx — Zone 3 search, the command-bar island.
// Keyboard-first: ⌘/Ctrl-K focuses, ↑/↓ move, Enter opens the result, Esc dismisses,
// click-outside closes. Debounced fetch to the /api/search proxy (no direct gamma call).
//
// Selecting a result NAVIGATES to /markets?m=<slug> (compute-then-serve on the detail page) — it does
// NOT add the market to any watchlist. Landing on the detail page only computes + serves the
// verified record (DetailData → serveMarket, which populates the catalog); adding is a separate,
// explicit action on the detail page (see AddToWatchlist). Browsing never mutates the watchlist.

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { KBD } from './kbd';
import { fmtUsdCompact } from '@/lib/fmt.mjs';
import type { SearchResult } from '@/app/api/search/route';
import { searchOutcome, searchErrorText, searchEmptyText, typeLabel, typeNote } from '@/lib/search-format.mjs';

const DEBOUNCE_MS = 250;
const MIN_Q = 2;
// Type chips (Enh 5, PR 5.4): the market shape is legible BEFORE opening it; a board we don't price keeps its row with
// "Not priced" (lib/search-format.mjs), never hidden.

// `hotkey={false}` for a second search on the same page (the not-found page): ⌘K stays with the top bar's search.
export function MarketSearch({ hotkey = true, label = 'Search markets' }: { hotkey?: boolean; label?: string } = {}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  // a failed search is an error line with the server's reference, never "no results" (VX P1-12, D20)
  const [error, setError] = useState<{ ref: string | null } | null>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // ⌘/Ctrl-K focuses the search line.
  useEffect(() => {
    if (!hotkey) return;
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hotkey]);

  // FIX 5: close the overlay AND clear the query — every close path (click-outside, both Escape
  // handlers, selecting a result) must leave the search line empty. Previously only open_() (result
  // selection) cleared it, so Escape (or any other close) left the typed text sitting in the input;
  // the next ⌘K session then appended to that stale text ("bitcoin" + "kraken" → "bitcoinkraken").
  function closeSearch() {
    setOpen(false); setQuery(''); setResults([]); setError(null);
  }

  // Click-outside closes the overlay.
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) closeSearch();
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Enh 8: the global Esc handler closes the overlay even when the input isn't focused
  // (the input's own onKeyDown still handles Esc while typing).
  useEffect(() => {
    function onEsc() { closeSearch(); }
    window.addEventListener(KBD.escape, onEsc);
    return () => window.removeEventListener(KBD.escape, onEsc);
  }, []);

  // Debounced search via the proxy; abort the in-flight request on each keystroke.
  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_Q) { setResults([]); setError(null); setLoading(false); return; }
    setLoading(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        const body: unknown = await res.json().catch(() => null);
        const out = searchOutcome(res.status, body);
        if (out.kind === 'error') { setResults([]); setError({ ref: out.ref }); }
        else { setResults(out.results as SearchResult[]); setError(null); }
        setHighlight(0);
      } catch (e) {
        // an abort is the next keystroke, not a failure; anything else (network, CORS) is said, not swallowed
        if (!ctrl.signal.aborted) { setResults([]); setError({ ref: null }); console.warn('[search] request failed:', (e as Error).message); }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query]);

  /** Open a result: navigate to its detail (compute-then-serve). Does NOT add to any watchlist. */
  function open_(r: SearchResult) {
    closeSearch();
    router.push(`/markets?m=${encodeURIComponent(r.slug)}`);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight((h) => Math.min(h + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = results[highlight]; if (r) open_(r); }
    else if (e.key === 'Escape') { closeSearch(); inputRef.current?.blur(); }
  }

  const showOverlay = open && (loading || results.length > 0 || (query.trim().length >= MIN_Q));

  return (
    <div className="cmdbar-search-wrap" ref={containerRef}>
      <div className="cmdbar-search" onClick={() => { setOpen(true); inputRef.current?.focus(); }}>
        <span className="faint mono">/</span>
        <input
          ref={inputRef}
          className="cmdbar-input mono"
          placeholder={hotkey ? 'search markets…  (⌘K)' : 'search markets…'}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          data-field="search-input"
          aria-label={label}
        />
      </div>

      {showOverlay && (
        <div className="search-overlay" role="listbox" data-field="search-overlay">
          {loading && <div className="search-state faint" role="status">Searching…</div>}
          {!loading && error && (
            <div className="search-error" role="alert" data-field="search-error">{searchErrorText(error.ref)}</div>
          )}
          {!loading && !error && results.length === 0 && query.trim().length >= MIN_Q && (
            <div className="search-state faint" role="status" data-field="search-empty">{searchEmptyText(query)}</div>
          )}
          {results.map((r, i) => (
            <button
              key={r.slug}
              type="button"
              role="option"
              aria-selected={i === highlight}
              className={`search-row${i === highlight ? ' is-highlighted' : ''}`}
              data-field="search-row"
              data-slug={r.slug}
              onMouseEnter={() => setHighlight(i)}
              onClick={() => open_(r)}
            >
              <span className={`wl-dot ${r.closed ? 'state-resolved' : 'state-open'}`} aria-hidden="true" />
              <span className="search-title">{r.title}</span>
              <span className={`search-type${r.type && r.type !== 'unsupported' ? '' : ' is-unpriced'}`} data-field="search-type" title={typeNote(r.type) ?? undefined}>
                {typeLabel(r.type)}
              </span>
              {r.category && <span className="search-cat faint">{r.category}</span>}
              {r.volume != null && <span className="search-vol faint num">{fmtUsdCompact(r.volume)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
