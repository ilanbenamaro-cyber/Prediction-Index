// lib/flags.mjs — feature flags: committed defaults, an env var may override, none is ever required.
//
//   scanRpc (env FLAG_SCAN_RPC, default on): the scan writes through the one-transaction `log_scan` RPC (migration 0029,
//     PR 2.2). Off = the old multi-request JS writer in lib/signal-log-store.mjs. Kept one week after 0029 reaches
//     prod, then the JS writer and this flag are deleted (plan 2.2).
//   resizeCooldownMin (env FLAG_RESIZE_COOLDOWN_MIN, default 60): a resize that keeps the counted status is logged at
//     most once per this many minutes per id (lib/edges-diff.mjs; counted-status changes are always logged at once).
//   alerts (env FLAG_ALERTS, default on): the crons evaluate alert rules at the end of /api/scan, /api/score and
//     /api/snapshot (plan 6.2, lib/alerts/run.mjs). Off = no rule is read and no alert is written (the kill switch).
//   publicTrackRecord (env FLAG_PUBLIC_TRACK_RECORD, default OFF): signed-out visitors may open /track-record, which then
//     shows settled rows and aggregates only (no open signals, no hypothetical rows; lib/record-format.mjs
//     publicTrackRecordPage), from the 5-minute cached read; /welcome shows the record's headline. Off = /track-record
//     stays behind sign-in as before (lib/public-paths.mjs). Turned on only on the owner's word after legal review
//     (owner item O5, ruling R1). Static pages read it at build time: a change needs a redeploy.
//
// Alert delivery channels (alertChannels below) are not flags: each one is DORMANT until its key exists in the env
// (owner item O7) and is never required. Email: RESEND_API_KEY + ALERT_EMAIL_FROM (a sender on a domain verified in
// Resend). Telegram: TELEGRAM_BOT_TOKEN. In-app delivery (/alerts, the bell) needs no key.
//
// Boolean env values: 1 / true / on / yes and 0 / false / off / no (any case). Number flags: a finite number >= 0.
// Anything else keeps the default, loudly.

export const FLAG_DEFAULTS = Object.freeze({ scanRpc: true, resizeCooldownMin: 60, alerts: true, publicTrackRecord: false });
export const FLAG_ENV = Object.freeze({
  scanRpc: 'FLAG_SCAN_RPC',
  resizeCooldownMin: 'FLAG_RESIZE_COOLDOWN_MIN',
  alerts: 'FLAG_ALERTS',
  publicTrackRecord: 'FLAG_PUBLIC_TRACK_RECORD',
});

const ON = new Set(['1', 'true', 'on', 'yes']);
const OFF = new Set(['0', 'false', 'off', 'no']);

/** Resolve every flag from `env` over the committed defaults. Pure apart from the warning. */
export function readFlags(env = process.env, warn = console.error) {
  const out = { ...FLAG_DEFAULTS };
  for (const [name, key] of Object.entries(FLAG_ENV)) {
    const raw = env?.[key];
    if (raw == null || String(raw).trim() === '') continue;
    const v = String(raw).trim().toLowerCase();
    if (typeof FLAG_DEFAULTS[name] === 'number') {
      const n = Number(v);
      if (v !== '' && Number.isFinite(n) && n >= 0) out[name] = n;
      else warn(`FLAGS: ${key}=${JSON.stringify(raw)} is not a number >= 0; keeping the default ${name}=${FLAG_DEFAULTS[name]}`);
      continue;
    }
    if (ON.has(v)) out[name] = true;
    else if (OFF.has(v)) out[name] = false;
    else warn(`FLAGS: ${key}=${JSON.stringify(raw)} is not on/off; keeping the default ${name}=${FLAG_DEFAULTS[name]}`);
  }
  return Object.freeze(out);
}

/** The process's flags (read once at import). */
export const flags = readFlags();

const keyOf = (env, name) => {
  const v = env?.[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/**
 * Alert delivery channels from the env: each is null (dormant) until its key exists. Email needs both the Resend key
 * and a sender address; a key without a sender stays dormant, loudly. Pure apart from the warning.
 * @returns {{ email: { cred: string, from: string } | null, telegram: { cred: string } | null }}
 */
export function alertChannels(env = process.env, warn = console.error) {
  const resend = keyOf(env, 'RESEND_API_KEY');
  const from = keyOf(env, 'ALERT_EMAIL_FROM');
  if (resend && !from) warn('ALERTS: RESEND_API_KEY is set but ALERT_EMAIL_FROM is not; email alerts stay off until both exist');
  const bot = keyOf(env, 'TELEGRAM_BOT_TOKEN');
  return { email: resend && from ? { cred: resend, from } : null, telegram: bot ? { cred: bot } : null };
}
