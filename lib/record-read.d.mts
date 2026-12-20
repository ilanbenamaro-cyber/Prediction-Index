// lib/record-read.d.mts — types for lib/record-read.mjs (the /track-record reader, server-only).
import type { TrackRecordPage } from './record-format.mjs';

export declare const TRACK_RECORD_REVALIDATE_S: number;
export declare const TRACK_RECORD_TAG: string;
/** The cached page model for ?p= / ?kind= / ?status= (clamped). Throws on a real DB error. */
export declare function readTrackRecordPage(p: unknown, kind: unknown, status: unknown): Promise<TrackRecordPage>;
