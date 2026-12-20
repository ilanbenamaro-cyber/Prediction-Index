// lib/ui-gallery.mjs — the UI gallery flag (PR 5.0). Pure, zero imports.
//
// /dev/gallery renders every component and page view from test fixtures, with no DB and no auth. It exists only where
// UI_GALLERY is exactly 'on' (set in .env.local, never on Vercel):
//   • middleware.ts lets /dev/gallery and /dev/gallery/... past the session gate ONLY when the flag is on; with the flag
//     off the path takes the normal gate (signed out: 307 to /login);
//   • the gallery layout and every gallery page call notFound() when the flag is off (signed in: 404).
// The prefix match is exact: /dev/galleryx and /dev/gallery-old are not gallery paths.

export const GALLERY_BASE = '/dev/gallery';

/** True only when UI_GALLERY is exactly 'on'. @param {Record<string, string | undefined>} [env] */
export function galleryEnabled(env = process.env) {
  return env.UI_GALLERY === 'on';
}

/** /dev/gallery itself or a sub-path of it. @param {string} pathname */
export function isGalleryPath(pathname) {
  return pathname === GALLERY_BASE || (typeof pathname === 'string' && pathname.startsWith(`${GALLERY_BASE}/`));
}

/** The middleware exemption: a gallery path AND the flag on. @param {string} pathname @param {Record<string, string | undefined>} [env] */
export function galleryBypassesGate(pathname, env = process.env) {
  return galleryEnabled(env) && isGalleryPath(pathname);
}
