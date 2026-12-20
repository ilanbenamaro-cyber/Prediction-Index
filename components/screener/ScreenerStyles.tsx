// components/screener/ScreenerStyles.tsx — the screener's shared styles (LEDGER look: 0 radius, mono numbers,
// colour = meaning). The screener table, filters and tabs it once styled were retired by D31 (audit CQ P2-4);
// the rules are kept byte-identical because the calibration panel still renders them.

/** Rendered by the calibration panel (components/screener/CalibrationPanel.tsx). */
export function ScreenerStyles() {
  return (
    <style>{`
      .scr { padding: var(--sp-4); }
      .scr-h { margin: 0 0 var(--sp-3); }
      .scr-filters { display:flex; flex-wrap:wrap; align-items:flex-end; gap:var(--sp-3); margin-bottom:var(--sp-4); }
      .scr-filters label { display:flex; flex-direction:column; gap:var(--sp-1); }
      .scr-filters .scr-chk { flex-direction:row; align-items:center; }
      .scr-filters select, .scr-filters input:not([type=checkbox]), .scr-filters button {
        background:var(--surface-1); color:var(--text); border:1px solid var(--border-strong);
        border-radius:var(--radius-sm); padding:var(--sp-1) var(--sp-2); font-size:var(--fs-body); }
      .scr-filters input:not([type=checkbox]) { width:88px; }
      .scr-filters button { cursor:pointer; }
      .scr-scroll { overflow-x:auto; max-width:100%; } /* phone: wide tables scroll inside, the page never does */
      .scr-table { width:100%; border-collapse:collapse; font-size:var(--fs-body); }
      .scr-table th { text-align:left; font-family:var(--font-mono); font-size:var(--fs-11);
        text-transform:uppercase; letter-spacing:var(--track-label); color:var(--text-2);
        font-weight:400; padding:var(--sp-2); border-bottom:1px solid var(--border-strong); }
      .scr-table td { padding:var(--sp-2); border-bottom:1px solid var(--border); vertical-align:top; }
      .scr-table .r { text-align:right; }
      .scr-link { color:var(--text); }
      .scr-link:hover { text-decoration:underline; }
      .scr-pm { text-decoration:none; }
      .scr-event { min-width:16rem; }
      .scr-pm:hover { color:var(--text); }
      .scr-untradable td { color:var(--text-3); }
      .scr-untradable .scr-link { color:var(--text-3); }
      .scr-banner { border:1px dashed var(--border-strong); border-radius:var(--radius-sm); padding:var(--sp-2) var(--sp-3); margin-bottom:var(--sp-3); color:var(--text-2); }
      .scr-state { padding:var(--sp-8) var(--sp-4); border:1px solid var(--border); }
      .scr-detail { margin-top:var(--sp-2); font-size:var(--fs-12); }
      .scr-tabs { display:flex; gap:var(--sp-4); margin:0 0 var(--sp-3); border-bottom:1px solid var(--border); }
      .scr-tab { color:var(--text-2); padding:var(--sp-1) 0; border-bottom:2px solid transparent; }
      .scr-tab.is-active { color:var(--text); border-bottom-color:var(--text); }
      .scr-label { border:1px solid var(--border-strong); padding:var(--sp-2) var(--sp-3); margin-bottom:var(--sp-3); }
      .scr-note { margin-top:var(--sp-6); max-width:72ch; font-size:var(--fs-12); line-height:1.6; }
      .scr-note li { margin-bottom:var(--sp-1); }
    `}</style>
  );
}
