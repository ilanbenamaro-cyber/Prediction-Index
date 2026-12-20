// lib/brand.mjs — every user-facing brand string, and the site's address, in one file (owner item O6): a rename or a
// new domain is a change here only. test/meta-and-states.test.js fails if the product name is written anywhere else in
// app/, components/, lib/, core/ or middleware.ts. Pure, zero imports, client-safe (the login page reads NAME).

/** The product name, as written in titles, the top bar and the sign-in pages. */
export const NAME = 'Prediction Index';

/** The installed-app label (manifest short_name): home screens truncate anything much past 12 characters. */
export const SHORT_NAME = 'Pred. Index';

/** One line on what the product is (sign-in pages). */
export const TAGLINE = 'Polymarket edges you can verify';

/** The meta description and the manifest description. */
export const DESCRIPTION = 'Polymarket edges you can verify: guaranteed contradictions and statistical calibration signals.';

/** Every page title is "<page> · NAME"; a page with no title of its own is just NAME. */
export const TITLE_TEMPLATE = `%s · ${NAME}`;

/** The full <title> a page title produces under TITLE_TEMPLATE (what a browser tab shows). */
export const fullTitle = (title) => (title ? TITLE_TEMPLATE.replace('%s', title) : NAME);

/**
 * Colours the browser and the installed app paint before any CSS loads (manifest, theme-color). They must equal the
 * --bg token in app/globals.css; test/meta-and-states.test.js holds them to it.
 */
export const THEME = { background: '#0f1115', theme: '#0f1115' };

/**
 * Where "Request access" on /welcome sends an email (owner item O5/O6). null until the owner names an address: the page
 * then explains the invite route instead of linking to a mailbox nobody reads. Sign-up stays invite-only either way.
 * @type {string | null}
 */
export const ACCESS_REQUEST_EMAIL = null;

const LOCAL = 'http://localhost:3000';

/**
 * The site's absolute origin, no trailing slash. Vercel sets VERCEL_PROJECT_PRODUCTION_URL to the production host
 * (no scheme) on every deployment, previews included; anywhere else (local dev, tests) it is localhost.
 */
export function siteUrl(env = process.env) {
  const host = String(env?.VERCEL_PROJECT_PRODUCTION_URL ?? '')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  return host ? `https://${host}` : LOCAL;
}
