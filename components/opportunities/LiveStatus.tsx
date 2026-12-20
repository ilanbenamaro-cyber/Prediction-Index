'use client';
// components/opportunities/LiveStatus.tsx — the scan status beside the headline (PR 5.3; audit VX P2-13): "● live ·
// scanned 45s ago", ticking on the clock; the dot pulses once when a newer scan lands (no pulse under reduced motion,
// CSS); an "N new" pill counts opportunities first seen since this page was opened. While the tab is visible the page
// asks the server for fresh data every POLL_MS (router.refresh: the server components re-render with the newest
// cached list); a hidden tab never polls. The dot is neutral (R3); the words say live / stale.
// It also renders the first-visit explainer (audit VX P1-13): one dismissible line saying what the two kinds mean, for
// the first three visits (counted once per tab session, kept in localStorage; lib/live-status.mjs explainerState),
// rendered after hydration only, so a returning reader never sees it flash. One island for both keeps the page to one
// client reference (each costs its chunk list in the page payload).
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { fmtAge } from '@/lib/fmt.mjs';
import {
  POLL_MS,
  PULSE_MS,
  ageSecAt,
  countNew,
  newPillText,
  shouldPoll,
  EXPLAINER_DONE,
  EXPLAINER_KEY,
  EXPLAINER_SESSION_KEY,
  explainerState,
} from '@/lib/live-status.mjs';

const TICK_MS = 5_000;

export function LiveStatus({
  state,
  scannedAt,
  ageSec,
  lastChangeSec,
  renderedAtSec,
  ages,
}: {
  state: 'live' | 'stale' | 'unknown';
  scannedAt: string | null;
  /** server-side age at render, so the first paint and hydration agree */
  ageSec: number | null;
  lastChangeSec: number | null;
  /** server render time (epoch s): "new" means first seen after the page was first opened */
  renderedAtSec: number;
  /** ages in minutes at render of the listed opportunities first seen in the last 6 hours (lib/live-status.mjs recentAges) */
  ages: number[];
}) {
  const router = useRouter();
  const [age, setAge] = useState<number | null>(ageSec);
  const [pulse, setPulse] = useState(false);
  const [since, setSince] = useState(renderedAtSec);
  const lastPoll = useRef(Date.now());
  const lastScan = useRef(scannedAt);

  // clock: re-age the scan time
  useEffect(() => {
    const tick = () => setAge(ageSecAt(scannedAt, Date.now()) ?? ageSec);
    tick();
    const t = window.setInterval(tick, TICK_MS);
    return () => window.clearInterval(t);
  }, [scannedAt, ageSec]);

  // a newer scan landed (a refresh brought a new scannedAt): pulse once
  useEffect(() => {
    if (scannedAt && lastScan.current && scannedAt !== lastScan.current) {
      setPulse(true);
      const t = window.setTimeout(() => setPulse(false), PULSE_MS);
      lastScan.current = scannedAt;
      return () => window.clearTimeout(t);
    }
    lastScan.current = scannedAt;
  }, [scannedAt]);

  // poll the server while visible
  useEffect(() => {
    const maybe = () => {
      const now = Date.now();
      if (shouldPoll({ visible: document.visibilityState === 'visible', lastMs: lastPoll.current, nowMs: now })) {
        lastPoll.current = now;
        router.refresh();
      }
    };
    const t = window.setInterval(maybe, POLL_MS / 4);
    document.addEventListener('visibilitychange', maybe);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', maybe);
    };
  }, [router]);

  const pill = newPillText(
    countNew(
      ages.map((m) => renderedAtSec - m * 60),
      since,
    ),
  );
  return (
    <>
      <div className="opp-live" data-field="scan-status">
        <span className={`dot is-${state}${pulse ? ' is-pulse' : ''}`} aria-hidden="true" />
        <span>
          {state === 'unknown' ? (
            <>no open edges{lastChangeSec != null ? ` · last change ${fmtAge(lastChangeSec)} ago` : ''}</>
          ) : (
            <>
              {state} · scanned {fmtAge(age)} ago
            </>
          )}
        </span>
        <span aria-live="polite">
          {pill && (
            <button
              type="button"
              className="opp-new"
              data-field="new-pill"
              onClick={() => {
                setSince(Math.floor(Date.now() / 1000));
                window.scrollTo({ top: 0 });
              }}
              title="Opportunities first seen since you opened this page. Click to mark them seen."
            >
              {pill}
            </button>
          )}
        </span>
      </div>
      <FirstVisit />
    </>
  );
}

/** The first-visit explainer (see the header comment). */
function FirstVisit({ learnHref = '/how-it-works' }: { learnHref?: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      const st = explainerState(window.localStorage.getItem(EXPLAINER_KEY), window.sessionStorage.getItem(EXPLAINER_SESSION_KEY) === '1');
      if (st.store !== null) window.localStorage.setItem(EXPLAINER_KEY, st.store);
      window.sessionStorage.setItem(EXPLAINER_SESSION_KEY, '1');
      setShow(st.show);
    } catch {
      setShow(false); // storage blocked: never nag on every view
    }
  }, []);
  if (!show) return null;
  return (
    <aside className="opp-explainer" aria-label="What the two kinds mean" data-field="explainer">
      <p>
        <b>Guaranteed</b>: buy every leg and the payout is locked in, whatever happens. <b>Statistical</b>: how similar markets resolved says the price is
        wrong; it can still lose. <Link href={learnHref}>How it works</Link>
      </p>
      <button
        type="button"
        className="btn btn-quiet"
        onClick={() => {
          try {
            window.localStorage.setItem(EXPLAINER_KEY, EXPLAINER_DONE);
          } catch {
            /* private mode: hidden for this view only */
          }
          setShow(false);
        }}
      >
        Got it
      </button>
    </aside>
  );
}
