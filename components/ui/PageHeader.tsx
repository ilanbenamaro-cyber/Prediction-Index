// components/ui/PageHeader.tsx — the one page heading block: an h1, an optional one-line subtitle and optional actions
// that wrap under the title below 640px (never pushing the page wide).
import type { ReactNode } from 'react';

export function PageHeader({ title, sub, actions, field }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; field?: string }) {
  return (
    <header className="page-header" data-field={field ?? 'page-header'}>
      <div className="page-header-text">
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
