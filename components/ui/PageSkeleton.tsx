// components/ui/PageSkeleton.tsx — the page-shaped placeholder every app/(app)/**/loading.tsx streams while the
// server reads (FE P1-2): the real page title (so the reader knows where they landed), one Skeleton status region
// naming the wait for screen readers, and decorative blocks laid out like the page that is coming. Server component;
// the shimmer stops under prefers-reduced-motion (the global rule).
import { Skeleton } from './Skeleton';

export type SkeletonLayout = 'cards' | 'detail' | 'record' | 'list';

const Bars = ({ widths }: { widths: number[] }) => (
  <>
    {widths.map((w, i) => (
      <span key={i} className="skeleton-bar" style={{ width: `${w}%` }} />
    ))}
  </>
);

const Block = ({ tall = false, widths = [64, 88, 72] }: { tall?: boolean; widths?: number[] }) => (
  <div className={`page-skel-block${tall ? ' is-tall' : ''}`}>
    <Bars widths={widths} />
  </div>
);

export function PageSkeleton({ title, label, layout, level = 1 }: { title: string; label: string; layout: SkeletonLayout; level?: 1 | 2 }) {
  const H = level === 1 ? 'h1' : 'h2';
  return (
    <div className="page-inner page-skel" data-field="page-skeleton" data-layout={layout}>
      <H className="page-title">{title}</H>
      <Skeleton label={label} lines={2} field="page-skeleton-status" />
      <div className={`page-skel-body page-skel-${layout}`} aria-hidden="true">
        {layout === 'cards' && (
          <>
            <div className="page-skel-row">
              <Block />
              <Block />
              <Block />
            </div>
            <Block tall widths={[96, 90, 94, 86, 92]} />
          </>
        )}
        {layout === 'detail' && (
          <div className="page-skel-split">
            <div className="page-skel-main">
              <Block tall widths={[40, 92, 84]} />
              <Block widths={[90, 76, 82, 70]} />
            </div>
            <Block widths={[70, 90, 60, 84]} />
          </div>
        )}
        {layout === 'record' && (
          <>
            <div className="page-skel-row is-two">
              <Block widths={[50, 80, 66, 90]} />
              <Block widths={[50, 80, 66, 90]} />
            </div>
            <Block tall widths={[96, 90, 94, 86, 92]} />
          </>
        )}
        {layout === 'list' && (
          <div className="page-skel-list">
            {[78, 64, 84, 70, 58].map((w, i) => (
              <div key={i} className="page-skel-item">
                <span className="skeleton-bar" style={{ width: `${w}%` }} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
