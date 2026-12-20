// lib/safe-error.mjs — generic error bodies for server responses (pure server code, no framework imports).
//
// A server error answers the caller with a short reference only; the full detail goes to the server log under
// the same reference, so an operator can find it from the ref a caller reports.
import { randomBytes } from 'node:crypto';

const defaultLog = (...args) => console.error(...args);

/** Log the real error with a fresh 8-hex ref; return the ref and the generic caller-facing message. */
export function safeError(e, context, log = defaultLog) {
  const ref = randomBytes(4).toString('hex');
  const detail = e instanceof Error ? (e.stack ?? e.message) : String(e);
  log(`[${context}] internal error ref=${ref}`, detail);
  return { ref, userMessage: 'internal' };
}

/** The JSON body for a status >= 500 response: { error: 'internal', ref }. */
export function internalErrorBody(e, context, log = defaultLog) {
  const { ref, userMessage } = safeError(e, context, log);
  return { error: userMessage, ref };
}

// Machine reason codes (snake_case, optionally followed by a parenthesised operator hint) are safe to return.
const MACHINE_CODE_RE = /^[a-z][a-z0-9_]*(?: \([^)]*\))?$/;
// "<stage> failed: <detail>" keeps only the stage label.
const STAGE_RE = /^([A-Za-z][A-Za-z0-9_.]*(?: [A-Za-z][A-Za-z0-9_.]*)? failed):/;

function redactReason(reason) {
  if (typeof reason !== 'string') return reason;
  if (MACHINE_CODE_RE.test(reason)) return reason;
  const stage = reason.match(STAGE_RE);
  return stage ? stage[1] : 'internal';
}

/**
 * A run summary returned with a >= 500 status: keep every machine field (status, counts, timings, reason codes),
 * reduce free-text reasons to their stage label, add a ref, and log the original summary under that ref.
 */
export function redactRunSummary(summary, context, log = defaultLog) {
  const ref = randomBytes(4).toString('hex');
  log(`[${context}] run not complete ref=${ref}`, JSON.stringify(summary));
  const out = { ...summary, ref };
  for (const k of ['reason', 'calReason', 'error']) {
    if (k in out) out[k] = redactReason(out[k]);
  }
  return out;
}
