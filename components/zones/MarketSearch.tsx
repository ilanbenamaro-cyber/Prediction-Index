'use client';
// components/zones/MarketSearch.tsx — Zone 3 search, the command-bar island.
// Keyboard-first: ⌘/Ctrl-K focuses, ↑/↓ move, Enter opens the result, Esc dismisses (then clears), Tab or
// click-outside closes. ARIA 1.2 combobox (PR 5.9, FE P1-11): the input is role=combobox and keeps focus; the
// results are role=option in a role=listbox pointed at by aria-activedescendant; the key logic is the pure
// lib/combobox.mjs; a polite live region says "8 markets found" / "Searching…" / the empty line. Debounced fetch to the /api/search proxy (no direct gamma call).
//
// Selecting a result NAVIGATES to /markets?m=<slug> (compute-then-serve on the detail page) — it does
// NOT add the market to any watchlist. Landing on the detail page only computes + serves the
// verified record (DetailData → serveMarket, which populates the catalog); adding is a separate,
// explicit action on the detail page (see AddToWatchlist). Browsing never mutates the watchlist.

import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { KBD } from './kbd';
import { fmtUsdCompact } from '@/lib/fmt.mjs';
import type { SearchResult } from '@/app/api/search/route';
import { searchOutcome, searchErrorText, searchEmptyText, searchCountText, typeLabel, typeNote } from '@/lib/search-format.mjs';
import { COMBO_CLOSED, comboReduce, comboKey, optionId } from '@/lib/combobox.mjs';

const DEBOUNCE_MS = 250;
const MIN_Q = 2;
// Type chips (Enh 5, PR 5.4): the market shape is legible BEFORE opening it; a board we don't price keeps its row with
// "Not priced" (lib/search-format.mjs), never hidden.

// `hotkey={false}` for a second search on the same page (the not-found page): ⌘K stays with the top bar's search.
// `endpoint`: the search API (the UI gallery points it at its fixture route; the app always uses /api/search).
export function MarketSearch({
  hotkey = true,
  label = 'Search markets',
  endpoint = '/api/search',
}: { hotkey?: boolean; label?: string; endpoint?: string } = {}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  // a failed search is an error line with the server's reference, never "no results" (VX P1-12, D20)
  const [error, setError] = useState<{ ref: string | null } | null>(null);
  const [combo, dispatch] = useReducer(comboReduce, COMBO_CLOSED);
  const listboxId = `${useId()}-lb`;

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // ⌘/Ctrl-K focuses the search line.
  useEffect(() => {
    if (!hotkey) return;
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        dispatch({ type: 'open' });
        inputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hotkey]);

  // FIX 5: close the overlay AND clear the query — every close path (click-outside, Tab away, both Escape
  // handlers, selecting a result) must leave the search line empty, or the next ⌘K session appends to stale text.
  function closeSearch() {
    dispatch({ type: 'close' }); setQuery(''); setResults([]); setError(null);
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
    if (q.length < MIN_Q) { setResults([]); setError(null); setLoading(false); dispatch({ type: 'results', count: 0 }); return; }
    setLoading(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${endpoint}?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        const body: unknown = await res.json().catch(() => null);
        const out = searchOutcome(res.status, body);
        if (out.kind === 'error') { setResults([]); setError({ ref: out.ref }); dispatch({ type: 'results', count: 0 }); }
        else { setResults(out.results as SearchResult[]); setError(null); dispatch({ type: 'results', count: out.results.length }); }
      } catch (e) {
        // an abort is the next keystroke, not a failure; anything else (network, CORS) is said, not swallowed
        if (!ctrl.signal.aborted) {
          setResults([]); setError({ ref: null }); dispatch({ type: 'results', count: 0 });
          console.warn('[search] request failed:', (e as Error).message);
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query, endpoint]);

  /** Open a result: navigate to its detail (compute-then-serve). Does NOT add to any watchlist. */
  function open_(r: SearchResult) {
    closeSearch();
    router.push(`/markets?m=${encodeURIComponent(r.slug)}`);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const step = comboKey(combo, e.key);
    if (step.preventDefault) e.preventDefault();
    if (step.effect === 'select') { const r = results[step.index]; if (r) open_(r); return; }
    if (step.effect === 'close' || step.effect === 'clear') { closeSearch(); return; }
    if (step.state !== combo) {
      if (step.state.open !== combo.open) dispatch({ type: 'open' });
      if (step.state.active !== combo.active) dispatch({ type: 'hover', index: step.state.active });
    }
  }

  const typed = query.trim().length >= MIN_Q;
  const showOverlay = combo.open && (loading || results.length > 0 || typed);
  const expanded = combo.open && results.length > 0;
  const active = expanded ? combo.active : -1;
  // One polite announcement at a time; the error line is its own role=alert.
  const status = !combo.open || !typed ? '' : loading ? 'Searching…' : error ? '' : results.length ? searchCountText(results.length) : searchEmptyText(query);

  // keep the active option in view as the arrows move through a long list
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(optionId(listboxId, active) ?? '')?.scrollIntoView({ block: 'nearest' });
  }, [active, listboxId]);

  return (
    <div
      className="cmdbar-search-wrap"
      ref={containerRef}
      onBlur={(e) => { if (!containerRef.current?.contains(e.relatedTarget as Node | null)) { if (combo.open) closeSearch(); } }}
    >
      <div className="cmdbar-search" onClick={() => { dispatch({ type: 'open' }); inputRef.current?.focus(); }}>
        <span className="faint mono" aria-hidden="true">/</span>
        <input
          ref={inputRef}
          className="cmdbar-input mono"
          type="text"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={optionId(listboxId, active)}
          autoComplete="off"
          spellCheck={false}
          placeholder={hotkey ? 'search markets…  (⌘K)' : 'search markets…'}
          value={query}
          onChange={(e) => { setQuery(e.target.value); dispatch({ type: 'input' }); }}
          onFocus={() => dispatch({ type: 'open' })}
          onKeyDown={onKeyDown}
          data-field="search-input"
          aria-label={label}
        />
      </div>
      <div className="sr-only" role="status" aria-live="polite" data-field="search-status">{status}</div>

      {/* mousedown anywhere in the overlay keeps focus in the input, so the blur-close never beats a click */}
      {showOverlay && (
        <div className="search-overlay" data-field="search-overlay" onMouseDown={(e) => e.preventDefault()}>
          {loading && <div className="search-state faint" aria-hidden="true">Searching…</div>}
          {!loading && error && (
            <div className="search-error" role="alert" data-field="search-error">{searchErrorText(error.ref)}</div>
          )}
          {!loading && !error && results.length === 0 && typed && (
            <div className="search-state faint" aria-hidden="true" data-field="search-empty">{searchEmptyText(query)}</div>
          )}
          {results.length > 0 && (
            <div id={listboxId} role="listbox" aria-label={`${label}: results`} className="search-listbox">
              {results.map((r, i) => (
                <div
                  key={r.slug}
                  id={optionId(listboxId, i)}
                  role="option"
                  aria-selected={i === active}
                  className={`search-row${i === active ? ' is-highlighted' : ''}`}
                  data-field="search-row"
                  data-slug={r.slug}
                  onMouseEnter={() => dispatch({ type: 'hover', index: i })}
                  onClick={() => open_(r)}
                >
                  <span className={`wl-dot ${r.closed ? 'state-resolved' : 'state-open'}`} aria-hidden="true" />
                  <span className="search-title">{r.title}</span>
                  <span className={`search-type${r.type && r.type !== 'unsupported' ? '' : ' is-unpriced'}`} data-field="search-type" title={typeNote(r.type) ?? undefined}>
                    {typeLabel(r.type)}
                  </span>
                  {r.category && <span className="search-cat faint">{r.category}</span>}
                  {r.volume != null && <span className="search-vol faint num">{fmtUsdCompact(r.volume)}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
