import 'server-only';
// lib/page-reads.ts — the edge and calibration pages' reads, memoized per request with React cache() (PR 5.8): each
// page's generateMetadata (the tab title) and the page itself call the same function, so a request still makes ONE
// read. Nothing is cached across requests (that stays the readers' own business).
import { cache } from 'react';
import { readEdge } from '@/lib/edge-read.mjs';
import { readCalibrationMarket } from '@/lib/calibration-read.mjs';

export const readEdgeOnce = cache((id: string) => readEdge(id));
export const readCalibrationMarketOnce = cache((marketId: string) => readCalibrationMarket(marketId));
