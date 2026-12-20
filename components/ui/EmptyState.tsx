// components/ui/EmptyState.tsx — "nothing here yet" as a direction, not a mood: what is empty, why, and the one action
// that changes it (a link or button passed as `action`). Neutral; a dashed --border-strong edge says "a slot".
import type { ReactNode } from 'react';

export function EmptyState({ title, children, action, field }: { title: ReactNode; children?: ReactNode; action?: ReactNode; field?: string }) {
  return (
    <div className="empty-state" data-field={field ?? 'empty-state'}>
      <p className="empty-state-title">{title}</p>
      {children && <p className="empty-state-body">{children}</p>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}
