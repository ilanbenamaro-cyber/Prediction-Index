// core/edges/validate.js — JSON-schema validation of edge records (same ajv pattern as core/validate.js).

import Ajv2020 from 'ajv/dist/2020.js';
// IMPORTED (bundled), not read from disk — see core/validate.js.
import schemaJson from './edge.schema.json' with { type: 'json' };

let _validate = null;
function validator() {
  if (_validate) return _validate;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  _validate = ajv.compile(structuredClone(schemaJson));
  return _validate;
}

export function validateEdge(edge) {
  const v = validator();
  if (v(edge)) return { ok: true };
  return { ok: false, errors: (v.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`) };
}
