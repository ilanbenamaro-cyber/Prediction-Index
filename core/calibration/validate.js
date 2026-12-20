// core/calibration/validate.js — JSON-schema validation of calibration signals (same ajv pattern as core/edges/validate.js).
import Ajv2020 from 'ajv/dist/2020.js';
// IMPORTED (bundled), not read from disk — see core/validate.js.
import schemaJson from './signal.schema.json' with { type: 'json' };

/** The calibration signal contract's semver (D22): bump minor for additive fields, major for a breaking change. */
export const SIGNAL_SCHEMA_VERSION = schemaJson.version;

let _validate = null;
function validator() {
  if (_validate) return _validate;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  _validate = ajv.compile(structuredClone(schemaJson));
  return _validate;
}

export function validateSignal(signal) {
  const v = validator();
  if (v(signal)) return { ok: true };
  return { ok: false, errors: (v.errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.message}`) };
}
