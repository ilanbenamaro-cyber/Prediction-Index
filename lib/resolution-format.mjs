// lib/resolution-format.mjs — the words of the UMA resolution chip (PR 6.4; core/edges/resolution.js). Pure and
// client-safe (no imports): the ResolutionChip in components/ui/StateChip.tsx and every view model that lists one use it.
// Neutral by ruling R3 (a StateChip, never green/amber/red). Values other than 'proposed' / 'disputed' show nothing.

const CHIPS = Object.freeze({
  proposed: Object.freeze({
    text: 'Resolution proposed',
    title: 'An outcome was proposed to the UMA oracle and its challenge window is running. It can still be disputed.',
  }),
  disputed: Object.freeze({
    text: 'Resolution disputed',
    title: 'A proposed outcome was disputed: settlement can be late or go to a UMA vote. An edge with this leg is never guaranteed.',
  }),
});

/** 'proposed' | 'disputed' -> { status, text, title, field }; anything else -> null (no chip). */
export function resolutionChip(status) {
  const c = status === 'proposed' || status === 'disputed' ? CHIPS[status] : null;
  return c ? { status, text: c.text, title: c.title, field: `resolution-${status}` } : null;
}

/** The worst flag of a list (disputed > proposed), null when none (the client-safe twin of core's worstResolution). */
export function worstOf(values) {
  let worst = null;
  for (const v of values ?? []) {
    if (v === 'disputed') return 'disputed';
    if (v === 'proposed') worst = 'proposed';
  }
  return worst;
}

/** Lower-case chip words for inline lists ("resolution proposed"), null when not flagged. */
export function resolutionWords(status) {
  const c = resolutionChip(status);
  return c ? c.text.toLowerCase() : null;
}
