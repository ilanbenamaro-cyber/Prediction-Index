// lib/freshness-schedule.mjs — the HOSTED freshness schedule, derived from vercel.json.
//
// core/freshness.js is pure (D3): it never reads deploy config. This module feeds it the real
// `/api/snapshot` cron expressions from vercel.json. vercel.json is a static JSON import, so the
// bundler inlines it at build time: no runtime file read, nothing to add to output file tracing.
// Every hosted record builder (lib/compute.mjs, lib/backfill-record.mjs) passes HOSTED_VERCEL;
// the v1/SpaceX path keeps core's default V1_ACTIONS. test/schedule-coupling.test.js checks it.
import VERCEL from '../vercel.json' with { type: 'json' };
import { hostedScheduleFromCrons } from '../core/freshness.js';

/** The `/api/snapshot` cron expressions in vercel.json (the hosted snapshot pipeline). */
export const HOSTED_SNAPSHOT_CRONS = Object.freeze(
  (VERCEL.crons ?? []).filter((c) => c.path === '/api/snapshot').map((c) => c.schedule)
);

export const HOSTED_VERCEL = hostedScheduleFromCrons(HOSTED_SNAPSHOT_CRONS);
