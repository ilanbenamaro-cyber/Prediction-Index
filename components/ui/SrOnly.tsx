// components/ui/SrOnly.tsx — text for screen readers only (FE P2-2: the shared .sr-only utility). Visually hidden with
// the clip pattern, so it stays in the accessibility tree and in copy-paste, unlike display:none.
import type { ReactNode } from 'react';

export function SrOnly({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}
