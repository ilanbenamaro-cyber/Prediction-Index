// lib/ingest/fees.d.mts — types for fees.mjs.
import type { FeeInfo, FeeFn } from './poller.mjs';

export const FEE_MODEL: 'worst_of_two';
export function feeFnFromSchedule(fees: FeeInfo | null | undefined): FeeFn | null;
export function shareFeeFnFromSchedule(fees: FeeInfo | null | undefined): FeeFn | null;
export function feeModelsFromSchedule(fees: FeeInfo | null | undefined): { usdc: FeeFn; shares: FeeFn } | null;
