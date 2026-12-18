# UI overhaul — design (2026-12-07)

Status: **approved by owner 2026-12-07** (mockups `overhaul-v3` in the brainstorm session; owner: "this looks right,
build it start to finish"). The owner unlocked **D23** (LEDGER look) for this; the new look is decision **D31**.

## Why

The owner doesn't like how the site looks, feels or flows. The site is two products stitched together: the original
quant view (watchlist rail + market detail) is the home page, and the trader product (edges, calibration) hides behind
a small "SCREENER" link. The rescope (D27) put traders first.

## Goals / non-goals / anti-goals

- **Goals:** the trader lands on what they can act on; every opportunity links to Polymarket; guaranteed and
  statistical edges are clearly separate; markets and opportunities link both ways; usable on a phone.
- **Non-goals:** light mode, alerts, wallet connection, new data products, changes to any computed number.
- **Anti-goals:** any number shown that isn't backed by stored, verifiable data; summing edge sizes (legs are shared);
  mixing or summing guaranteed and statistical values; losing a trust feature (hash verify, collecting states,
  "statistical, not guaranteed" labels); breaking existing deep links.

## Approaches considered

- **A. Restyle in place (chosen, my call; owner handed me the how).** Plain-CSS design tokens in `app/globals.css`,
  server components with state in the URL, the existing components restyled through the tokens. No new dependencies.
- **B. Adopt Tailwind + a component kit.** Faster to reach a generic "app" look, but a new toolchain, every
  component rewritten, and a second styling system living beside the old one during the move.
- **C. Separate new frontend.** Cleanest slate, but doubles the surface and the auth/RLS boundary for no gain.

## Decisions (owner-approved via the mockup, details my calls)

1. **D31 look:** dark (`#0f1115` base, `#171b22` cards), rounded 10–12 px, Inter for text, IBM Plex Mono for numbers.
   Colour = meaning: green = guaranteed / up, amber = statistical / medium, red = negative / stale.
2. **Navigation:** top bar `Opportunities · Markets · Watchlist · How it works` + search; on narrow screens the nav
   becomes a bottom bar. The watchlist rail lives only on `/watchlist`.
3. **Routes:** `/` = Opportunities. `/markets?m=<slug>` = market page. `/watchlist?m=<id>` = rail + detail (today's
   home). Old links keep working: `/?m=` → `/markets?m=`, `/screener` → `/`, `/screener/calibration` →
   `/?type=statistical`. `/edge/[id]` and `/calibration/[id]` stay as full pages.
4. **Opportunities page:** headline "Best: +$X locked in" (the best single guaranteed edge — never a total);
   live dot from the newest scan (red + banner when stale); chips All / Guaranteed / Statistical / ≥ $5 /
   Resolves < 30d, plus "Show under $1" and "Show untradable"; a **Guaranteed** section (top 3 cards) and a
   **Statistical** section (top 3 cards), never mixed or summed; then the full table of everything that passes
   the filters, with a type badge. Cards show legs and asks, net $ and per share, size, days, and stability.
5. **Stability:** "steady" or "flickering" from the edge's `opened` events in the last 24 h (≥ 3 → flickering),
   plus "open for" from the current row's `first_seen_at`. No sparkline.
6. **Details drawer:** `?open=e:<id>` / `?open=c:<id>` renders a side panel server-side (back button closes it):
   legs with Polymarket links, the maths, spells history, hash verify, resolution-risk note, trade button.
7. **Market page:** today's detail content in the new look, plus "Opportunities in this market" (edges and signals
   whose `eventSlug` is this market) and a Polymarket link.
8. **How it works:** what an edge is, what calibration is (the method note moves here), how to verify (hashes).
9. **Smaller:** login copy "Polymarket edges you can verify · invite-only"; search hides finished markets by default.

## Left to the builder

Exact spacing and component markup within the tokens; which existing classes are renamed vs restyled; test design.
