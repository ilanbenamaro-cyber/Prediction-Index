// components/charts/stepper.ts — the keyboard and pointer stepping logic of every kit chart (PR 5.2), as a pure
// reducer so it is tested without a DOM. ChartStepper.tsx only wires keys and pointer positions to these actions.

export interface StepState {
  /** The selected point, or null when nothing is selected (no readout). */
  i: number | null;
  n: number;
}

export type StepAction = { type: 'next' } | { type: 'prev' } | { type: 'first' } | { type: 'last' } | { type: 'set'; i: number } | { type: 'clear' };

const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, i));

/** ←/→ (and ↑/↓) step one point, Home/End jump to the ends, Escape clears. From nothing, → starts at the first
 *  point and ← at the last (the newest, on a time axis). Steps stop at the ends; they do not wrap. */
export function stepReducer(s: StepState, a: StepAction): StepState {
  if (s.n <= 0) return { i: null, n: 0 };
  switch (a.type) {
    case 'next':
      return { ...s, i: s.i == null ? 0 : clamp(s.i + 1, s.n) };
    case 'prev':
      return { ...s, i: s.i == null ? s.n - 1 : clamp(s.i - 1, s.n) };
    case 'first':
      return { ...s, i: 0 };
    case 'last':
      return { ...s, i: s.n - 1 };
    case 'set':
      return Number.isFinite(a.i) ? { ...s, i: clamp(Math.round(a.i), s.n) } : s;
    case 'clear':
      return { ...s, i: null };
    default:
      return s;
  }
}

/** The action for a key, or null for keys the chart leaves alone (so Tab and page keys keep working). */
export function keyAction(key: string): StepAction | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return { type: 'next' };
    case 'ArrowLeft':
    case 'ArrowUp':
      return { type: 'prev' };
    case 'Home':
      return { type: 'first' };
    case 'End':
      return { type: 'last' };
    case 'Escape':
      return { type: 'clear' };
    default:
      return null;
  }
}

/** Index of the position nearest `v` (ties go to the earlier one); -1 when there are none. */
export function nearestIndex(positions: number[], v: number): number {
  let best = -1;
  let bestD = Infinity;
  positions.forEach((p, i) => {
    const d = Math.abs(p - v);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** The live readout for a selection: the point's own text plus where it sits ("3 of 30"), or '' for none. */
export function readout(texts: string[], i: number | null): string {
  if (i == null || i < 0 || i >= texts.length) return '';
  return `${texts[i]} (${i + 1} of ${texts.length})`;
}
