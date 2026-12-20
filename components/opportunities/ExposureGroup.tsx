// components/opportunities/ExposureGroup.tsx — statistical signals that share a driver, as one exposure (PR 4.4 /
// 5.3; DQ P1-4, plan 10.6 "8 signals ≈ 1 exposure (crypto) ▸"). A native <details> (no client JS): the summary says
// how many signals and events move together (the section line says why: same driver, they win or lose together);
// opened, it names the first events with their signal counts in one line. Statistical only (its edge says so). COUNTS ONLY:
// never a summed $ or EV (D31). Every signal is a row in the table below, so the group does not repeat them.
/* eslint-disable @typescript-eslint/no-explicit-any */
export const EVENTS_SHOWN = 3;

export function ExposureGroups({ groups }: { groups: any[] }) {
  if (!groups.length) return null;
  return (
    <div className="opp-groups" data-field="exposure-groups">
      {groups.map((g) => (
        <ExposureGroup key={g.key} g={g} />
      ))}
    </div>
  );
}

export function ExposureGroup({ g }: { g: any }) {
  const more = g.events.length - EVENTS_SHOWN;
  return (
    <details className="opp-group">
      <summary>
        <span className="opp-group-title">{g.title}</span>
        <span className="muted">{` · ${g.events.length} event${g.events.length === 1 ? '' : 's'}`}</span>
      </summary>
      <p className="opp-group-events">
        {g.events
          .slice(0, EVENTS_SHOWN)
          .map((ev: any) => ev.head)
          .join('; ')}
        {more > 0 ? `; and ${more} more event${more === 1 ? '' : 's'}` : ''}
      </p>
    </details>
  );
}
