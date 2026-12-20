// app/api/export/track-record.csv/route.ts — GET: every live score row of the signal record as CSV (PR 6.3). Session only
// (middleware gate + a live getUser() here), 10 per user per minute per instance (shared with the opportunities
// export), built from the same cached page model /track-record renders. Columns and rules: lib/export-format.mjs.
import { makeExportHandler } from '@/lib/export-handler.mjs';
import { RECORD_COLUMNS } from '@/lib/export-format.mjs';
import { exportLimiter, readTrackRecordExport } from '@/lib/export-read.mjs';
import { exportUserId } from '@/lib/export-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = makeExportHandler({
  name: 'track-record',
  columns: RECORD_COLUMNS,
  getUserId: exportUserId,
  limiter: exportLimiter,
  read: readTrackRecordExport,
});
