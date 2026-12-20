// components/ui/KindBadge.tsx — the opportunity kind: "Guaranteed" in green or "Statistical" in amber (ruling R3: the
// badge is one of the four places a kind colour may appear). The short form shows "G" / "S" but screen readers get
// the full word (FE P2-1: a bare letter was read as the letter).
import { SrOnly } from './SrOnly';
import type { Kind } from './Card';

export function KindBadge({ kind, short = false }: { kind: Kind; short?: boolean }) {
  const g = kind === 'guaranteed';
  const word = g ? 'Guaranteed' : 'Statistical';
  return (
    <span className={`kind-badge ${g ? 'kind-badge-g' : 'kind-badge-s'}`} data-field="kind-badge" data-kind={kind} title={short ? word : undefined}>
      {short ? (
        <>
          <span aria-hidden="true">{g ? 'G' : 'S'}</span>
          <SrOnly>{word}</SrOnly>
        </>
      ) : (
        word
      )}
    </span>
  );
}
