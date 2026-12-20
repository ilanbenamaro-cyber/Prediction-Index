// lib/read-only-client.mjs — the ONE read-only guard for operator gates and dry runs (CQ P1-10).
//
// Two layers, both deny-by-default, both throw BEFORE any request leaves the process:
//   1. readOnlyClient(client): a Proxy over a supabase-js client. `from(t)` returns a query builder whose
//      insert / update / upsert / delete throw; `rpc(name)` throws unless `name` is allow-listed (allow-list only
//      `language sql stable` functions that write nothing); `schema(s)` returns a guarded client for that schema;
//      every other client method (auth, storage, functions, channel, removeChannel, …) throws.
//   2. readOnlyFetch(baseFetch): the transport guard (formerly measure-egress's assertReadOnly): GET / HEAD pass;
//      POST passes only to /rest/v1/rpc/<allow-listed>; anything else throws. It catches what layer 1 cannot see
//      (a library that builds its own request through the same client).
// createReadOnlyClient(createClient, url, key, options, { allowRpc }) applies both. Pure: no I/O of its own.
// scripts/operator-env.mjs hands these out to every gate unless `--apply` is passed.

export const MUTATING_METHODS = Object.freeze(['insert', 'update', 'upsert', 'delete']);

export class ReadOnlyViolation extends Error {
  constructor(what, label = 'read-only') {
    super(`${label} READ-ONLY GUARD: refused ${what}`);
    this.name = 'ReadOnlyViolation';
  }
}

/**
 * Transport-level check. GET/HEAD (and a missing method, fetch's default GET) pass; POST passes only to
 * `/rest/v1/rpc/<name>` with `name` allow-listed; everything else throws ReadOnlyViolation.
 * @param {string | undefined} method
 * @param {string} url
 * @param {readonly string[]} [allowRpc]
 * @param {string} [label]
 */
export function assertReadOnlyRequest(method, url, allowRpc = [], label = 'read-only') {
  const m = String(method ?? 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return;
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch {
    /* fall through to refuse */
  }
  const rpc = path.match(/^\/rest\/v1\/rpc\/([A-Za-z0-9_]+)$/);
  if (m === 'POST' && rpc && allowRpc.includes(rpc[1])) return;
  throw new ReadOnlyViolation(`${m} ${path || url}`, label);
}

/**
 * Wrap a fetch so every request passes assertReadOnlyRequest first.
 * @param {typeof fetch} [baseFetch]
 * @param {{ allowRpc?: readonly string[], label?: string }} [o]
 * @returns {typeof fetch}
 */
export function readOnlyFetch(baseFetch = globalThis.fetch, { allowRpc = [], label = 'read-only' } = {}) {
  return (input, init = {}) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init.method ?? (typeof input === 'object' && !(input instanceof URL) ? input.method : undefined);
    assertReadOnlyRequest(method, target, allowRpc, label);
    return baseFetch(input, init);
  };
}

const CLIENT_ALLOWED = new Set(['from', 'rpc', 'schema']);

/**
 * Client-level guard (layer 1). Deny-by-default over the client's methods; data properties pass through.
 * @template {{ from: Function } & Record<string, any>} T
 * @param {T} client  a supabase-js SupabaseClient
 * @param {{ allowRpc?: readonly string[], label?: string }} [o]
 * @returns {T}
 */
export function readOnlyClient(client, { allowRpc = [], label = 'read-only' } = {}) {
  if (!client || typeof client.from !== 'function') throw new TypeError('readOnlyClient: not a supabase client');
  const deny = (what) => () => {
    throw new ReadOnlyViolation(what, label);
  };
  const guardBuilder = (builder, table) =>
    new Proxy(builder, {
      get(target, prop, recv) {
        if (typeof prop === 'string' && MUTATING_METHODS.includes(prop)) return deny(`${prop} on ${table}`);
        const v = Reflect.get(target, prop, recv);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  return new Proxy(client, {
    get(target, prop, recv) {
      if (prop === 'from') return (table) => guardBuilder(target.from(table), table);
      if (prop === 'rpc') {
        return (name, ...rest) => {
          if (!allowRpc.includes(name)) return deny(`rpc ${name}`)();
          return target.rpc(name, ...rest);
        };
      }
      if (prop === 'schema') return (s) => readOnlyClient(target.schema(s), { allowRpc, label });
      if (prop === '__readOnly') return true;
      const v = Reflect.get(target, prop, recv);
      if (typeof prop === 'string' && !CLIENT_ALLOWED.has(prop) && (typeof v === 'function' || (v && typeof v === 'object'))) {
        // auth / storage / functions / realtime objects and every other method: refused (deny-by-default)
        if (prop === 'then') return undefined; // not a thenable
        if (typeof v === 'function') return deny(`client.${prop}()`);
        return new Proxy({}, { get: (_, p) => deny(`client.${prop}.${String(p)}`)() });
      }
      return v;
    },
  });
}

/** True when `client` came from readOnlyClient (used by tests and banners). */
export const isReadOnlyClient = (client) => Boolean(client && client.__readOnly === true);

/**
 * Build a client guarded at both layers.
 * @param {Function} createClient  supabase-js createClient (injected: keeps this module dependency-free)
 * @param {string} url
 * @param {string} key
 * @param {object} [options]  createClient options; options.global.fetch (e.g. a metered fetch) is wrapped, not replaced
 * @param {{ allowRpc?: readonly string[], label?: string }} [o]
 */
export function createReadOnlyClient(createClient, url, key, options = {}, { allowRpc = [], label = 'read-only' } = {}) {
  const baseFetch = options.global?.fetch ?? globalThis.fetch;
  const opts = { ...options, global: { ...(options.global ?? {}), fetch: readOnlyFetch(baseFetch, { allowRpc, label }) } };
  return readOnlyClient(createClient(url, key, opts), { allowRpc, label });
}
