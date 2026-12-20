// test/helpers/fake-postgrest.mjs — in-memory supabase-js fake that honours the SELECT LIST like PostgREST does, so
// projection tests see exactly the columns a query asked for. Subset in use by the stores: select (plain columns, `*`,
// `alias:col->key`, `alias:col->>key`, `alias:col->N`, nested `alias:col->a->0->b`), eq / in / gt / gte / lt /
// not(col, 'is', null) (col may be a JSON path) / order /
// range / limit, insert (+ `.select(cols)` = return=representation), upsert (onConflict, ignoreDuplicates), update,
// delete, maxRows cap (1,000), missing tables (PGRST205), missing columns (opts.missingColumns: table -> [col]; a
// select naming one -> 42703, an insert/upsert/update carrying one -> PGRST204, as PostgREST answers), rpc (opts.rpcs: name -> (T, args) => data; a handler
// that throws { code, message } answers as a PostgREST error; no handler -> PGRST202; .order / .range on array results).
// Every response goes through JSON (like the wire); `log` records table, op, select list, filters and response bytes.

const SERIALS = { edge_events: 'seq', calibration_events: 'seq', signal_scores: 'id' };
const PK = {
  edges_current: ['id'],
  calibration_current: ['id'],
  edge_anchors: ['edge_id'],
  calibration_anchors: ['signal_id'],
  calibration_bins: ['version'],
  calibration_samples: ['market_id', 'horizon'],
  calibration_markets: ['market_id'],
};

/** Parse a PostgREST select list. `path.key` is the FIRST key; `path.keys` every key (nested paths).
 *  @returns {{name:string, col:string, path:null|{op:'->'|'->>', key:string, keys:string[]}}[] | null} null = `*` */
export function parseSelect(cols = '*') {
  const items = String(cols)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (items.length === 1 && items[0] === '*') return null;
  return items.map((raw) => {
    const m = /^(?:(\w+):)?(\w+)((?:->>?\w+)*)$/.exec(raw);
    if (!m) throw new Error(`fake-postgrest: unsupported select item "${raw}"`);
    const [, alias, col, rest] = m;
    if (!rest) return { name: alias ?? col, col, path: null };
    const steps = [...rest.matchAll(/(->>?)(\w+)/g)].map((x) => ({ op: x[1], key: x[2] }));
    if (steps.slice(0, -1).some((x) => x.op === '->>')) throw new Error(`fake-postgrest: ->> before the last step in "${raw}"`);
    const keys = steps.map((x) => x.key);
    return { name: alias ?? keys[keys.length - 1], col, path: { op: steps[steps.length - 1].op, key: keys[0], keys } };
  });
}

const step = (v, key) => {
  if (/^\d+$/.test(key)) return Array.isArray(v) && v[Number(key)] !== undefined ? v[Number(key)] : null;
  return v && typeof v === 'object' && !Array.isArray(v) && v[key] !== undefined ? v[key] : null;
};
const jsonPath = (v, { op, key, keys }) => {
  let out = v;
  for (const k of keys ?? [key]) {
    out = step(out, k);
    if (out === null) break;
  }
  if (op === '->>' && out !== null) out = typeof out === 'string' ? out : JSON.stringify(out);
  return out;
};

export function project(cols, row) {
  const items = parseSelect(cols);
  if (!items) return { ...row };
  const o = {};
  for (const it of items) o[it.name] = it.path ? jsonPath(row[it.col], it.path) : (row[it.col] ?? null);
  return o;
}

/** Top-level columns a select list reads WHOLE (no JSON path). `*` → ['*']. */
export function wholeColumns(cols) {
  const items = parseSelect(cols);
  return items ? items.filter((i) => !i.path).map((i) => i.col) : ['*'];
}

/** JSON-path keys a select list reads from `col`. */
export function pathKeys(cols, col) {
  const items = parseSelect(cols) ?? [];
  return items.filter((i) => i.path && i.col === col).map((i) => i.path.key);
}

export function fakeDb(seed = {}, { maxRows = 1000, missing = [], missingColumns = {}, hooks = {}, rpcs = {} } = {}) {
  const T = structuredClone(seed);
  const log = [];
  const serial = {};
  const tbl = (t) => (T[t] ??= []);
  const from = (t) => {
    const q = { op: 'select', cols: '*', rows: null, opts: {}, filters: [], desc: [], ord: [], rng: null, lim: null, returning: null };
    const f = (kind, c, v, fn) => {
      q.filters.push(fn);
      q.desc.push([kind, c, v]);
      return b;
    };
    const b = {
      select(cols = '*') {
        if (q.op === 'select') q.cols = cols;
        else q.returning = cols;
        return b;
      },
      insert(rows) {
        q.op = 'insert';
        q.rows = Array.isArray(rows) ? rows : [rows];
        return b;
      },
      upsert(rows, opts) {
        q.op = 'upsert';
        q.rows = Array.isArray(rows) ? rows : [rows];
        q.opts = opts ?? {};
        return b;
      },
      update(patch) {
        q.op = 'update';
        q.patch = patch;
        return b;
      },
      delete() {
        q.op = 'delete';
        return b;
      },
      eq: (c, v) => f('eq', c, v, (r) => r[c] === v),
      in: (c, v) => f('in', c, v, (r) => v.includes(r[c])),
      gt: (c, v) => f('gt', c, v, (r) => r[c] > v),
      gte: (c, v) => f('gte', c, v, (r) => r[c] >= v),
      lt: (c, v) => f('lt', c, v, (r) => r[c] < v),
      // .not(col, 'is', null) only (col may be a JSON path like `edge->>resolution`), as the list read uses it
      not: (c, op, v) => {
        if (op !== 'is' || v !== null) throw new Error(`fake-postgrest: unsupported not(${c}, ${op}, ${v})`);
        const it = parseSelect(c)[0];
        return f('not', c, [op, v], (r) => (it.path ? jsonPath(r[it.col], it.path) : (r[it.col] ?? null)) !== null);
      },
      order(c, o) {
        q.ord.push([c, o?.ascending !== false]);
        return b;
      },
      range(a, z) {
        q.rng = [a, z];
        return b;
      },
      limit(n) {
        q.lim = n;
        return b;
      },
      maybeSingle() {
        q.single = true;
        return b;
      },
      then(res, rej) {
        return Promise.resolve().then(run).then(single).then(res, rej);
      },
    };
    // .maybeSingle(): one row -> the object, none -> null, more -> PGRST116 (as PostgREST)
    function single(r) {
      if (!q.single || r.error || !Array.isArray(r.data)) return r;
      if (r.data.length > 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      return { data: r.data[0] ?? null, error: null };
    }
    function run() {
      const entry = { t, op: q.op, cols: q.cols, desc: q.desc, lim: q.lim, rng: q.rng, bytes: 0, rows: 0 };
      log.push(entry);
      if (missing.includes(t)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${t}'` } };
      const gone = missingColumns[t] ?? [];
      if (gone.length) {
        const read = q.op === 'select' ? (parseSelect(q.cols) ?? []).map((i) => i.col) : [];
        const sel = read.find((c) => gone.includes(c));
        if (sel) return { data: null, error: { code: '42703', message: `column ${t}.${sel} does not exist` } };
        const written = q.op === 'update' ? [q.patch] : (q.rows ?? []);
        const w = gone.find((c) => written.some((r) => r && Object.prototype.hasOwnProperty.call(r, c)));
        if (w) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${w}' column of '${t}' in the schema cache` } };
      }
      const hookErr = hooks[`${t}:${q.op}`]?.(T, q);
      if (hookErr) return { data: null, error: hookErr };
      const rows = tbl(t);
      if (q.op === 'insert') {
        const added = [];
        for (const r of q.rows) {
          const s = SERIALS[t];
          const add = structuredClone(r);
          if (s && add[s] == null) {
            serial[t] ??= Math.max(0, ...rows.map((x) => Number(x[s]) || 0));
            add[s] = ++serial[t];
          }
          rows.push(add);
          added.push(add);
        }
        if (q.returning == null) return { data: null, error: null };
        const body = JSON.stringify(added.map((r) => project(q.returning, r)));
        entry.bytes = Buffer.byteLength(body);
        return { data: JSON.parse(body), error: null };
      }
      if (q.op === 'upsert') {
        const keys = q.opts.onConflict ? q.opts.onConflict.split(',').map((x) => x.trim()) : PK[t];
        for (const r of q.rows) {
          const i = rows.findIndex((x) => keys.every((k) => x[k] === r[k]));
          if (i < 0) rows.push(structuredClone(r));
          else if (!q.opts.ignoreDuplicates) rows[i] = { ...rows[i], ...structuredClone(r) };
        }
        return { data: null, error: null };
      }
      if (q.op === 'delete') {
        T[t] = rows.filter((r) => !q.filters.every((fn) => fn(r)));
        return { data: null, error: null };
      }
      if (q.op === 'update') {
        for (let i = 0; i < rows.length; i++) if (q.filters.every((fn) => fn(rows[i]))) rows[i] = { ...rows[i], ...structuredClone(q.patch) };
        return { data: null, error: null };
      }
      let d = rows.filter((r) => q.filters.every((fn) => fn(r)));
      if (q.ord.length) {
        d = [...d].sort((x, y) => {
          for (const [c, asc] of q.ord) {
            if (x[c] === y[c]) continue;
            return (x[c] < y[c] ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        });
      }
      if (q.rng) d = d.slice(q.rng[0], q.rng[1] + 1);
      if (q.lim != null) d = d.slice(0, q.lim);
      d = d.slice(0, maxRows);
      const body = JSON.stringify(d.map((r) => project(q.cols, r)));
      entry.bytes = Buffer.byteLength(body);
      entry.rows = d.length;
      return { data: JSON.parse(body), error: null };
    }
    return b;
  };
  // rpc(name, args) is thenable and, like supabase-js, takes .order(col) / .range(a, z) on the function's rows.
  const rpc = (name, args) => {
    const ord = [];
    let rng = null;
    const run = () => {
      const entry = { t: `rpc:${name}`, op: 'rpc', cols: null, desc: [], lim: null, rng, bytes: 0, rows: 0, args };
      log.push(entry);
      const hookErr = hooks[`rpc:${name}`]?.(T, args);
      if (hookErr) return { data: null, error: hookErr };
      if (!rpcs[name])
        return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name} without parameters in the schema cache` } };
      let d;
      try {
        d = rpcs[name](T, args);
      } catch (e) {
        // a handler raises like Postgres: { code, message } becomes the PostgREST error (the handler owns atomicity)
        if (e && typeof e.code === 'string') return { data: null, error: { code: e.code, message: e.message } };
        throw e;
      }
      if (Array.isArray(d)) {
        if (ord.length) {
          d = [...d].sort((x, y) => {
            for (const c of ord) if (x[c] !== y[c]) return x[c] < y[c] ? -1 : 1;
            return 0;
          });
        }
        if (rng) d = d.slice(rng[0], rng[1] + 1);
        d = d.slice(0, maxRows);
        entry.rows = d.length;
      }
      const body = JSON.stringify(d);
      entry.bytes = Buffer.byteLength(body);
      return { data: JSON.parse(body), error: null };
    };
    const b = {
      order(c) {
        ord.push(c);
        return b;
      },
      range(a, z) {
        rng = [a, z];
        return b;
      },
      then(res, rej) {
        return Promise.resolve().then(run).then(res, rej);
      },
    };
    return b;
  };
  return { from, T, log, rpc };
}
