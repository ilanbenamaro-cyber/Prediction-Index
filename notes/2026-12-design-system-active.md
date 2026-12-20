# Design system (active, 2026-12)

The visual contract for Prediction Index from PR 5.0 onward. It refines the D31 look (`2026-12-ui-overhaul-design-active.md`)
without changing its hues; what changes is what each colour is allowed to mean. The source of truth for values is the
token block in `app/globals.css` (between `TOKENS:BEGIN` and `TOKENS:END`); this note explains them. If the two disagree,
the CSS wins and this note is out of date.

Enforced by `test/design-tokens.test.js` (contrast floors, no stray literals, fonts) and checked visually in the UI
gallery (`/dev/gallery`, local only).

## 1. Direction

A trader's screen, not a marketing page. Dark, quiet surfaces; numbers set in a monospace face so columns line up;
colour spent only where it carries a decision. Two "kind" colours exist and each has exactly one job. Wherever the reader
has to choose (take this trade or not, trust this number or not) there is a chart or a plain sentence, never a
decoration. Formatting goes through one formatter (`lib/fmt.mjs`), so the same number never appears two ways.

Pages render on the server. Client code is limited to small islands that need the browser: chart crosshairs, search,
drawer focus, live staleness, sorting.

Dark only (ruling R13): `color-scheme: dark` is set on `:root`, so native controls and scrollbars match. A light theme
would double the visual QA for no benefit to the people using this.

## 2. Tokens and computed contrast

Ratios are WCAG 2.x contrast ratios computed from the token values by `lib/design-tokens.mjs` (the same code the test
runs). Nothing here was copied from an audit: an earlier audit's hex suggestions turned out to be wrong, so every value
was recomputed. **All 10.2 values pass their floors as written; no value was adjusted.**

### Surfaces (darkest first)

| Token | Value | Use |
|---|---|---|
| `--bg-sunk` | `#0b0d10` | wells, inset areas, the gallery strip |
| `--bg` | `#0f1115` | page background |
| `--surface-1` | `#171b22` | cards |
| `--surface-2` | `#1c212a` | raised rows, hover |
| `--surface-3` | `#222834` | active pills, popovers |

### Text, on every surface

| Token | Value | on `--bg` | `--bg-sunk` | `--surface-1` | `--surface-2` | `--surface-3` | Floor |
|---|---|---|---|---|---|---|---|
| `--text` | `#e8eaee` | 15.69 | 16.15 | 14.33 | 13.41 | 12.27 | 4.5 |
| `--text-2` | `#aeb5c2` | 9.17 | 9.44 | 8.38 | 7.84 | 7.17 | 4.5 |
| `--text-3` | `#8b93a3` | 6.12 | 6.30 | 5.59 | 5.23 | **4.79** | 4.5 |

`--text-3` is the dimmest colour any text may use. The tightest pair is `--text-3` on `--surface-3` at 4.79:1. The old
`--text-faint` (#5f6778, about 2.6–3.4:1) carried table headers, axis labels and untradable rows; it is gone, and its
name now points at `--text-3`.

### Borders

| Token | Value | on `--bg` | Rule |
|---|---|---|---|
| `--border` | `#2a303c` | 1.43 | decorative dividers only; never the only edge of a control |
| `--border-strong` | `#3a4252` | 1.87 | emphasised dividers; the dashed outline of neutral state chips |
| `--border-input` | `#616a7c` | **3.47** | form fields and other control boundaries (floor 3:1, WCAG 1.4.11) |

The login and sign-up inputs and the top-bar search box use `--border-input` from PR 5.0.

### Kind, state and interaction

| Token | Value | Lowest ratio over the five surfaces | Ink on its fill |
|---|---|---|---|
| `--g` guaranteed | `#34d399` | 7.69 | `--g-ink` `#05261a`: **8.41** (floor 7) |
| `--s` statistical | `#e3a54a` | 6.86 | `--s-ink` `#2a1a02`: **7.82** (floor 7) |
| `--neg` loss / error | `#f87171` | 5.34 | — |
| `--info` / `--focus` | `#8ab4ff` | 7.07 | — |

Each of these is at least 3:1 on every surface, so it works as a mark or outline as well as text. Washes
(`--g-wash`, `--s-wash`, `--neg-wash`) are the same hue at 12% alpha, for badge backgrounds only. Ink tokens are for
text that sits on a solid kind fill (the primary Trade buttons) and clear the stricter 7:1.

### Chart colours

| Token | Value | Hue | Lowest ratio over the five surfaces |
|---|---|---|---|
| `--ch-1` | `#8ab4ff` (= `--info`) | blue | 7.07 |
| `--ch-2` | `#00909c` | teal-cyan | 3.85 |
| `--ch-3` | `#964afe` | violet | 3.31 |
| `--ch-ref` | `#8b93a3` | neutral reference lines | 4.79 |
| `--ch-band` | `#8ab4ff` at 18% | fill behind a line | — |

**Ruling (coordinator, 2026-12-19).** `--ch-1` stays the `--info` blue, because ruling R3 makes blue the primary series.
`--ch-2` and `--ch-3` were replaced. The plan's lilac and pink (`#a78bfa`, `#f0abfc`) failed the dataviz palette check:
the lilac sat only 10.5 from the blue for normal vision (floor 15) and 6.7 apart under deuteranopia. The new pair was
picked by searching the sRGB grid for the two colours that keep every series pair furthest apart under normal, protan and
deutan vision. The search was restricted to colours that:
- sit inside the dark-mode lightness band (OKLCH L 0.48–0.70) with chroma ≥ 0.10;
- reach at least 3:1 on all five surfaces;
- stay at least 40° of hue and 20 ΔE away from guaranteed green, statistical amber and loss red.

Only a cyan plus violet pair can get every pair above 15; with magenta or pink, at least one pair under colour blindness
always fell below 15.

Distances (OKLab ΔE×100; the same model and thresholds as the skill's `validate_palette.js`, all pairs):

| Pair | Normal | Protan | Deutan | Tritan |
|---|---|---|---|---|
| `--ch-1` · `--ch-2` | 20.2 | 17.4 | 18.2 | 15.4 |
| `--ch-1` · `--ch-3` | 24.0 | 22.3 | 19.5 | 20.5 |
| `--ch-2` · `--ch-3` | 27.4 | 19.4 | **16.8** | 12.9 |

Distance from the reserved hues: `--ch-2` is 20.5 from `--g`, 26.9 from `--s` and 29.1 from `--neg`; `--ch-3` is
41.2 / 39.1 / 30.8.

Validator run (`--mode dark --surface #222834 --pairs all`, three slots):
- PASS on chroma floor, CVD separation (worst 16.8, deutan, between `--ch-2` and `--ch-3`), normal-vision floor (worst
  20.2) and contrast.
- FAIL on lightness band, for `--ch-1` only: L 0.769 is above the dark band's 0.70.

That failure is a direct result of the ruling, since `--ch-1` must equal `--info`, and it does not hurt separation: the
two new colours alone pass every check. Tritanopia, which the skill only reports, is weakest between `--ch-2` and
`--ch-3` at 12.9.

`test/design-tokens.test.js` holds these rules:
- every series pair is at least 15 apart for normal, protan and deutan vision;
- `--ch-1` equals `--info`;
- the band, chroma and reserved-hue limits above;
- spot values checked against the skill's own output, so the two calculations cannot drift apart.

The gallery's tokens page shows the live distance table.

Series still carry a legend from two series up, and direct labels when there are few; colour is never the only
identity.

### Elevation

`--scrim` (black at 50%) behind sheets and dialogs; `--shadow-pop` for popovers and tooltips; `--shadow-sheet` for the
phone bottom sheet. No other shadows.

## 3. What colour means (ruling R3)

The hues are unchanged from D31; their meaning is narrowed so that a trader can trust "green means guaranteed".

| On screen | Treatment |
|---|---|
| Guaranteed opportunity: its badge, value, section rule, primary Trade button | `--g` |
| Statistical opportunity: its badge, value (always written as "exp."), section rule, Trade button | `--s` |
| Realised loss, error, destructive action | `--neg` |
| Links, focus ring, sort arrows, the external-link arrow, the main chart series | `--info` |
| Confidence (reliability, liquidity) | a neutral three-step meter plus words, e.g. "Reliability: medium" |
| Price movement | neutral text with an arrow and a sign, e.g. "▲ +2.1 pp" |
| Stale, missing, untradable, flickering, below hurdle, fee worst case, resolution risk | a neutral chip with an icon and words, dashed `--border-strong` outline |
| Lifecycle (open, closed pending, resolved) | neutral chips; a resolved outcome in `--text`, bold |
| Chart highlights (median, leading outcome, the price you pay) | `--info` or a light ring; never amber |
| Gains in the track record | the panel's own kind colour, inside that panel only |

A separate warning orange was considered and rejected: next to statistical amber it brings back the confusion this rule
removes. Green and red price deltas were rejected for the same reason.

PR 5.0 introduced the tokens with the old names (`--c-high`, `--c-med`, `--c-low`, `--accent-amber`, `--tier1`, …) as
aliases. PR 5.1 replaced every use and deleted the aliases (`test/design-tokens.test.js` fails on any old name in app/,
components/ or lib/). Confidence became the neutral `ConfidenceMeter`; stale, missing, untradable, flickering, below
hurdle, dust, fee unknown, resolution risk and lifecycle became the neutral `StateChip`; the coloured split signal bar
on rail rows and detail headlines is gone; amber chart highlights (median, leading outcome, tracked rung, touch bounds,
crosshair) moved to `--info` or `--text`; price movement is neutral text with ▲ / ▼.

Enforced by `test/kind-colour.test.js`: a CSS rule that uses `--g`, `--s` or their wash/ink, and any source line that
applies `tone-g`, `tone-s`, `btn-g` or `btn-s`, must be listed in `test/kind-colour-allow.json` with the kind element it
colours (badge, value, section rule or card edge, primary Trade button). An entry that matches nothing fails, so the list
stays exact.

## 4. Type

Two families, both self-hosted from `@fontsource` packages under the SIL Open Font License 1.1, so a build never needs
the network (a Google Fonts outage broke a build on 2026-12-19; Inter had already moved for a Vercel-only failure).

- **Inter** (variable) for text and UI, at 400, 500 and 600 only.
- **IBM Plex Mono** for numbers, with tabular figures, at 400 and 600 only. The 500 weight was dropped: nothing needed
  it, and it was a third preloaded file on every page.

Nothing is set heavier than 600; `b` and `strong` resolve to 600.

| Token | Size | Role |
|---|---|---|
| `--fs-11` | 11px | the floor: small labels, uppercase with `--track-label` (0.04em) |
| `--fs-12` | 12px | secondary text, captions, table headers |
| `--fs-body` | 13.5px | body and most data |
| `--fs-15` | 15px | emphasis |
| `--fs-17` | 17px | section headings |
| `--fs-21` | 21px | page title |
| `--fs-28` | 28px | hero number |
| `--fs-40` | 40px | landing and detail hero |

Line height: 1.2 for numbers (`--lh-tight`), 1.4 for data (`--lh-data`), 1.6 for prose (`--lh-prose`). The old 9.5px
badge and 10.5px label sizes are gone; the old size names alias the new steps.

Seven chart label sizes inside scaled SVGs (6–8 units) remain as listed exceptions in `test/design-tokens-allow.json`.
They are viewBox units that grow with the chart, not CSS pixels; the chart kit in PR 5.2 measures the chart width and
sets real pixel sizes from this scale, after which the allow-list should be empty.

## 5. Space, shape, layout

- Space on a 4px grid: 4, 8, 12, 16, 24, 32, 48, 64 (`--sp-1` … `--sp-16`).
- Radius: 12px cards, 8px controls, full pill for chips. One radius per level of hierarchy, not one for everything.
- Layout: content up to 1280px (`--content-max`), 12 columns, 24px gutters (`--gutter`). Breakpoints are 640, 860 and
  1120px; media queries cannot read variables, so they are written as numbers and listed here.
- Phone (375px) rule: the page never scrolls sideways. Wide tables scroll inside their own container. The gallery check
  found two places that broke this and PR 5.0 fixed them: the market header's action row now wraps under the title
  below 640px, and the calibration tables scroll inside a wrapper.

## 6. Motion and targets

- 120ms for state changes (`--dur-state`), 200ms for the drawer (`--dur-drawer`), one easing curve (`--ease`).
- Under `prefers-reduced-motion: reduce` every animation and transition is cut to effectively zero.
- Interactive targets are at least 28px tall (`--target-min`), 44px under a coarse pointer (`--target-coarse`, applied
  by a `pointer: coarse` media rule), with at least 4px between neighbours (`--target-gap`). PR 5.1 applies these to the
  shell and primitives.
- PR 5.9 measured every control in the gallery (1440 fine pointer, 375 coarse) and closed the gaps in one block of
  `app/globals.css` ("Tap targets"): summaries, the search box, external and back links, verify/refresh/add buttons,
  "Show all", the rail's remove button (28px, 44px on touch), the sign-in fields. Links inside a line of text keep their
  flow (WCAG 2.5.8 inline exception) and are underlined so colour is not their only cue.
- Focus: one global `:focus-visible` rule, a 2px `--focus` outline with a 2px offset (PR 5.1). No rule may remove an
  outline (`test/kind-colour.test.js`). Bordered inputs (the search box, the login fields) also turn their border blue.

## 7. Component inventory (plan)

PR 5.0 added no new components; it put every existing one in the gallery. PR 5.1 built the shell and the primitives in
`components/ui/` (gallery page `primitives`; `test/ui-primitives.test.js` checks their accessible names); the data and
chart sets follow in PRs 5.2 to 5.6, each with its own gallery entry:

- **Shell:** top bar; phone bottom bar with icons and one label set (Opportunities, Markets, Watchlist, Record, Method)
  and `env(safe-area-inset-bottom)` padding; skip link to `<main id="main">`; user menu (a native `<details>`, so no
  client JS) with the email and the sign-out Server Action form, at every width; page header.
- **Primitives:** card, stat tile, kind badge (the full word available to screen readers), neutral state chip,
  confidence meter, button (guaranteed primary, statistical primary, neutral, quiet, danger), external link (announces
  "opens in new tab"), filter chips, tabs, tooltip, skeleton, empty state, error state (reference plus retry), "as of"
  stamp, number (wraps the formatter), screen-reader-only text.
- **Data:** data table (caption, scoped headers, sticky header, sort kept in the URL, first 25 rows then "show all", list
  layout under 640px); drawer (side panel from 860px, a modal sheet below with the page made inert, Escape to close,
  focus returned); trade ticket (numbered orders with limit prices, fee line, capital, lock-up, worst case); maths line;
  leg list; hash verification; exposure group; search combobox (ARIA 1.2 pattern); shortcuts dialog.
  PR 5.3 built the data table (`components/ui/DataTable.tsx`, logic in `lib/data-table.mjs`), the drawer
  (`components/ui/Drawer.tsx`, `lib/drawer-focus.mjs`; the drawer shows the shared `TradeTicket` from PR 5.6) and the
  exposure group on the home page.
  PR 5.9 made the search an ARIA 1.2 combobox (key logic in `lib/combobox.mjs`; the gallery's top bar searches fixture
  markets through `/dev/gallery/search`) and the shortcuts legend a native `<dialog>` opened with `showModal()`. Table
  scroll wrappers are focusable regions, every table has a caption and scoped headers (`test/a11y-tables.test.js`).
- **No inline `<style>` (PR 5.9):** the report-only CSP (`lib/csp.mjs`) gives `<style>` elements a nonce requirement, so
  CSS lives in `.css` files; the data table's phone layout is static rules read from `data-l<n>` attributes on its
  wrapper (`listModeStaticCss`, pasted between the DT-LIST markers in `globals.css` and checked by a test).
- **Page weight (PR 5.3):** a server-rendered element costs its markup and again its element tree in the page's flight
  payload. Long repeated lists (the home's table rows and cards) therefore render from compact, server-formatted data
  in one small client component each (`AllRows`, `OppCardBody`): the payload carries the data once, the markup is the
  same, and nothing is formatted on the client. Each client component costs about 0.5 KB of chunk list per page, so
  islands are merged where they share a place (the scan status and the first-visit explainer are one). Budget for
  `/`: 90 KB of HTML at prod volume (`/dev/gallery/opportunities/volume`, 20 edges and 130 signals).
- **Charts:** sparkline, price history, distribution, timing curve, touch ladder, categorical bars, depth ladder, spell
  timeline, reliability diagram, record bars.

## 8. Chart rules

- No charting library renders anything. Charts are server-rendered SVG built on `d3-scale`, `d3-shape` and `d3-array`
  (small pure functions that run in Server Components). Rejected: Recharts (large and client-only) and canvas libraries
  (no server render, weak accessibility, a second visual language).
- Width is measured, so axis text stays at least 11px even at 375px; tick labels stay horizontal and thin out instead of
  rotating.
- One `role="img"` per chart with a generated one-sentence summary (start, now, low, high).
- Left and right arrow keys step through the points with a live readout; every chart has a "Show data" table under it.
- Every plotted number comes from a stored field. A chart with too few points says it is still collecting; it never draws
  a line through nothing.
- One y-axis per chart. Thin marks, a quiet grid, direct labels where there are few series, a legend whenever there are
  two or more. Series colour follows the series, never its rank. Text is set in text colours, never in the series colour.
- Placement: a sparkline of net per share on guaranteed cards (none on statistical cards, which have no honest trend);
  spell timeline and depth ladder in the drawer and on the edge page; reliability diagram on the calibration page; price
  history on every market page plus the shape's own chart; a 7-day sparkline per watchlist row; record bars on the track
  record; one real scored example on the public landing page.

## 9. The UI gallery

`/dev/gallery` renders every page view and every component file with the real components on fixture data from
`test/fixtures` (`test/fixtures/gallery/`): no database, no sign-in, no network. Guaranteed edges in it are priced by
the real detector on fixed order books; market pages use records computed from the captured live fixtures
(`scripts/dev/gallery-fixtures.mjs` regenerates them).

- It exists only when `UI_GALLERY=on`, which is set only in a developer's `.env.local` (`.env.example` leaves it blank).
  With the flag off the middleware keeps the normal sign-in gate on the path, and the gallery's layout and every page
  return 404. On Vercel the flag is never set.
- The index lists the routes; for every file in `components/`, the gallery pages where it renders; and the UI pieces the
  Phase 4 PRs added, each on the gallery page that shows it:
  - hurdle links and the below-hurdle chip;
  - the dust count, the toggle and dust rows (`opportunities/all`);
  - exposure groups and per-card exposure lines;
  - the price age beside quotes;
  - top-up ticket and fee lines for both kinds (`opportunities/drawer`, `opportunities/signal`, `edge`, `calibration`);
  - window bounds and hazard on the timing view;
  - the record's Wilson and confidence intervals and the small-sample verdict.
  `test/ui-gallery.test.js` keeps both lists honest: every component file must be listed, and each listed component's
  or piece's own markup must appear in the hermetic render of each page named for it.
- The tokens page shows each token's value and the live contrast table.
- Visual acceptance for every Phase 5 PR: each gallery page at 1440×900 and 375×812 on a fresh production build, zero
  console errors, and `document.documentElement.scrollWidth <= clientWidth`.
