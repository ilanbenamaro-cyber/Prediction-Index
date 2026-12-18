// lib/flags.mjs — feature flags: committed defaults, an env var may override, none is ever required.
//
//   scanRpc (env FLAG_SCAN_RPC, default on): the scan writes through the one-transaction `log_scan` RPC (migration 0029,
//     PR 2.2). Off = the old multi-request JS writer in lib/signal-log-store.mjs. Kept one week after 0029 reaches
//     prod, then the JS writer and this flag are deleted (plan 2.2).
//   resizeCooldownMin (env FLAG_RESIZE_COOLDOWN_MIN, default 60): a resize that keeps the counted status is logged at
//     most once per this many minutes per id (lib/edges-diff.mjs; counted-status changes are always logged at once).
//
// Boolean env values: 1 / true / on / yes and 0 / false / off / no (any case). Number flags: a finite number >= 0.
// Anything else keeps the default, loudly.

export const FLAG_DEFAULTS = Object.freeze({ scanRpc: true, resizeCooldownMin: 60 });
export const FLAG_ENV = Object.freeze({ scanRpc: 'FLAG_SCAN_RPC', resizeCooldownMin: 'FLAG_RESIZE_COOLDOWN_MIN' });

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
