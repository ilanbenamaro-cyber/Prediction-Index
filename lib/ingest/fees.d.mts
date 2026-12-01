// lib/ingest/fees.d.mts — types for fees.mjs.
import type { FeeInfo, FeeFn } from './poller.mjs';

export function feeFnFromSchedule(fees: FeeInfo | null | undefined): FeeFn | null;
