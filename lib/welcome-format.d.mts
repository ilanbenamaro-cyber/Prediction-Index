// lib/welcome-format.d.mts — types for lib/welcome-format.mjs.
import type { Spell } from '../components/charts/SpellTimeline';
import type { TimingLeg, TimingWindow } from '../components/charts/TimingCurveChart';

export declare function fillBlank(t: unknown): string;
export interface WelcomeLeg {
  key: string;
  side: string;
  question: string;
  short: string;
  buy: string;
  outcome: string;
}
export interface WelcomeModel {
  edge: {
    title: string;
    kindNote: string;
    legs: WelcomeLeg[];
    promise: string;
    receipt: { key: string; label: string; value: string }[];
    met: string;
    perShare: string;
    counted: boolean;
    countedNote: string;
    booksSha256: string;
    booksCanonical: string;
    resolutionSha256: string;
    foundAt: string;
  };
  timeline: { from: string; to: string; spells: Spell[] };
  timing: {
    title: string;
    legs: TimingLeg[];
    windows: TimingWindow[];
    hasCurve: boolean;
    asOf: string;
    asOfText: string;
    medianIdx: number | null;
    rawSha256: string | null;
    tail: string | null;
  };
}
export declare function welcomeModel(snap: unknown): WelcomeModel;
export declare function recordHeadline(v: { guaranteed: unknown; statistical: unknown }): { guaranteed: string; statistical: string };
