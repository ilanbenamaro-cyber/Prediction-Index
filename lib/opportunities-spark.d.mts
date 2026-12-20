// lib/opportunities-spark.d.mts — types for lib/opportunities-spark.mjs.
export declare const SPARK_MAX_POINTS: number;
export interface TimedValue {
  at: string;
  value: number;
}
export declare function sparkSeries(events: { at: string; nps: unknown }[], current?: { at: string | null; nps: unknown } | null): TimedValue[];
export declare function sparkSummary(name: string, pts: TimedValue[]): string;
