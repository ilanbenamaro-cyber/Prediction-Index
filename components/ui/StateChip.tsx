// components/ui/StateChip.tsx — the ONE way to show a state that is not a kind, a loss or an error (ruling R3): stale,
// missing, untradable, flickering, below hurdle, fee worst case, resolution risk, dust, lifecycle. Neutral text with an
// icon and words inside a dashed --border-strong pill, never green, amber or red, so "green = guaranteed" stays true.
// The icon is decorative (aria-hidden); the words carry the meaning.
import type { ReactNode } from 'react';
import { resolutionChip } from '@/lib/resolution-format.mjs';

export type StateIcon =
  'stale' | 'missing' | 'untradable' | 'flicker' | 'steady' | 'hurdle' | 'fee' | 'risk' | 'dust' | 'open' | 'pending' | 'resolved' | 'info';

export const STATE_ICONS: Record<StateIcon, string> = {
  stale: '◷',
  missing: '◌',
  untradable: '⊘',
  flicker: '↯',
  steady: '—',
  hurdle: '↓',
  fee: '±',
  risk: '!',
  dust: '·',
  open: '○',
  pending: '◐',
  resolved: '●',
  info: 'i',
};

export function StateChip({ icon = 'info', children, field, title }: { icon?: StateIcon; children: ReactNode; field?: string; title?: string }) {
  return (
    <span className="state-chip" data-field={field} data-state={icon} title={title}>
      <span className="state-chip-icon" aria-hidden="true">
        {STATE_ICONS[icon]}
      </span>
      <span className="state-chip-text">{children}</span>
    </span>
  );
}

const LIFECYCLE: Record<string, { icon: StateIcon; text: string }> = {
  OPEN: { icon: 'open', text: 'Open' },
  CLOSED_PENDING: { icon: 'pending', text: 'Closed, pending' },
  RESOLVED: { icon: 'resolved', text: 'Resolved' },
};

/** A market's lifecycle as a neutral chip (R3: lifecycle is never coloured). Unknown states render nothing. */
export function LifecycleChip({
  state,
  field = 'lifecycle',
  nearSettlement = false,
}: {
  state: string | null | undefined;
  field?: string;
  nearSettlement?: boolean;
}) {
  if (nearSettlement) {
    return (
      <StateChip icon="pending" field={field}>
        Near settlement
      </StateChip>
    );
  }
  const l = state ? LIFECYCLE[state] : undefined;
  if (!l) return null;
  return (
    <StateChip icon={l.icon} field={field}>
      {l.text}
    </StateChip>
  );
}

/** UMA resolution state of a leg, edge, signal or record row (PR 6.4): "Resolution proposed" / "Resolution disputed" as a
 *  neutral chip with the explanation as its title. Anything else renders nothing. */
export function ResolutionChip({ status, field }: { status: unknown; field?: string }) {
  const c = resolutionChip(status);
  if (!c) return null;
  return (
    <StateChip icon="risk" field={field ?? c.field} title={c.title}>
      {c.text}
    </StateChip>
  );
}
