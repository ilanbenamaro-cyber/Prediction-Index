// lib/combobox.mjs — the keyboard logic of the market search combobox (PR 5.9, FE P1-11), pure so it is tested without
// a browser. ARIA 1.2 combobox with a listbox popup: focus stays in the input, the active option is pointed at with
// aria-activedescendant, and these keys act (https://www.w3.org/WAI/ARIA/apg/patterns/combobox/):
//   ArrowDown  opens the popup if closed; otherwise moves to the next option (stops at the last)
//   ArrowUp    moves to the previous option (stops at the first); opens on the last option if closed
//   Enter      opens the active option (only when the popup is open and an option is active)
//   Escape     closes the popup; when it is already closed, clears the input
//   Tab        closes the popup and lets focus move on (never prevented)
// Anything else is left to the input (typing, Home/End move the caret).

/** @typedef {{ open: boolean, active: number, count: number }} ComboState */

/** @type {ComboState} */
export const COMBO_CLOSED = Object.freeze({ open: false, active: -1, count: 0 });

/**
 * State changes that are not keys.
 * @param {ComboState} state
 * @param {{ type: 'open' } | { type: 'close' } | { type: 'input' } | { type: 'results', count: number } | { type: 'hover', index: number }} action
 * @returns {ComboState}
 */
export function comboReduce(state, action) {
  switch (action.type) {
    case 'open':
      return state.open ? state : { ...state, open: true };
    case 'close':
      return COMBO_CLOSED;
    case 'input':
      return { ...state, open: true };
    case 'results': {
      const count = Math.max(0, Math.floor(action.count) || 0);
      return { ...state, count, active: count > 0 ? 0 : -1 };
    }
    case 'hover':
      return action.index >= 0 && action.index < state.count ? { ...state, active: action.index } : state;
    default:
      return state;
  }
}

/**
 * One key press in the input.
 * @param {ComboState} state
 * @param {string} key KeyboardEvent.key
 * @returns {{ state: ComboState, effect: 'none' | 'select' | 'close' | 'clear', index: number, preventDefault: boolean }}
 */
export function comboKey(state, key) {
  const none = { state, effect: /** @type {const} */ ('none'), index: -1, preventDefault: false };
  const last = state.count - 1;
  switch (key) {
    case 'ArrowDown':
      if (!state.open) return { ...none, state: { ...state, open: true, active: state.count > 0 ? 0 : -1 }, preventDefault: true };
      return { ...none, state: { ...state, active: Math.min(state.active + 1, last) }, preventDefault: true };
    case 'ArrowUp':
      if (!state.open) return { ...none, state: { ...state, open: true, active: last }, preventDefault: true };
      return { ...none, state: { ...state, active: state.count > 0 ? Math.max(state.active - 1, 0) : -1 }, preventDefault: true };
    case 'Enter':
      if (state.open && state.active >= 0 && state.active < state.count) {
        return { state: COMBO_CLOSED, effect: 'select', index: state.active, preventDefault: true };
      }
      return { ...none, preventDefault: true }; // a form-less input: Enter never submits anything
    case 'Escape':
      return state.open
        ? { state: COMBO_CLOSED, effect: 'close', index: -1, preventDefault: true }
        : { state: COMBO_CLOSED, effect: 'clear', index: -1, preventDefault: true };
    case 'Tab':
      return state.open ? { state: COMBO_CLOSED, effect: 'close', index: -1, preventDefault: false } : none;
    default:
      return none;
  }
}

/** The id of option `i` under a listbox id, or undefined when nothing is active (no aria-activedescendant). */
export function optionId(listboxId, i) {
  return i >= 0 ? `${listboxId}-opt-${i}` : undefined;
}
