// components/ui/Tooltip.tsx — a short explanation shown on hover AND on keyboard focus (WCAG 1.4.13), with no client
// JS: the trigger is focusable and points at the tip with aria-describedby, so screen readers read it either way. The
// tip is display:none until shown, so a hidden tip never widens the page at 375px. For a term, not for anything a user
// must read to act (that goes in the page text).
import { useId, type ReactNode } from 'react';

export function Tooltip({ tip, children, field }: { tip: ReactNode; children: ReactNode; field?: string }) {
  const id = `tip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <span className="tooltip" data-field={field ?? 'tooltip'}>
      <span className="tooltip-trigger" tabIndex={0} aria-describedby={id}>
        {children}
      </span>
      <span className="tooltip-body" role="tooltip" id={id}>
        {tip}
      </span>
    </span>
  );
}
