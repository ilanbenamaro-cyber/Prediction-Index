// lib/loading-views.d.mts — types for lib/loading-views.mjs.
import type { SkeletonLayout } from '../components/ui/PageSkeleton';

export interface LoadingView {
  file: string;
  title: string;
  label: string;
  layout: SkeletonLayout;
}
export declare const LOADING_VIEWS: Record<'home' | 'markets' | 'watchlist' | 'edge' | 'calibration' | 'howItWorks' | 'notFound' | 'trackRecord' | 'alerts', LoadingView>;
