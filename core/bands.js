// core/bands.js — the D13 exclusivity band, shared by the categorical guard (core/categorical.js) and the bucket
// mass guard (core/bucket-guard.js). One definition (D3). No imports, so it never joins an import cycle.

/** A one-winner board's raw prices sum inside [EXCLUSIVE_SUM_MIN, EXCLUSIVE_SUM_MAX] (observed live: 0.96–1.05 + vig). */
export const EXCLUSIVE_SUM_MIN = 0.8;
export const EXCLUSIVE_SUM_MAX = 1.25;
