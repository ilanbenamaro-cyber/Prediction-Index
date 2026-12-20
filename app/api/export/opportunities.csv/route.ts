// app/api/export/opportunities.csv/route.ts — GET: every current guaranteed edge and statistical signal as CSV (PR 6.3).
// Session only (middleware gate + a live getUser() here), 10 per user per minute per instance, streamed from the same
// cached read the home page uses. Columns and rules: lib/export-format.mjs; order of checks: lib/export-handler.mjs.
import { makeExportHandler } from '@/lib/export-handler.mjs';
import { OPPS_COLUMNS } from '@/lib/export-format.mjs';
import { exportLimiter, readOpportunitiesExport } from '@/lib/export-read.mjs';
import { exportUserId } from '@/lib/export-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = makeExportHandler({
  name: 'opportunities',
  columns: OPPS_COLUMNS,
  getUserId: exportUserId,
  limiter: exportLimiter,
  read: readOpportunitiesExport,
});
