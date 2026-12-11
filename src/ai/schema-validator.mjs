// Small JSON-Schema subset validator (no dependencies).
// Supported: type, enum, properties, required, additionalProperties(false), items,
// minItems, maxItems, minLength, maxLength, minimum, maximum, pattern, nullable.

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function typeMatches(expected, v) {
  const t = typeOf(v);
  if (expected === 'number') return t === 'number' || t === 'integer';
  return expected === t;
}

export function validate(schema, data, at = '$') {
  const errors = [];
  walk(schema, data, at, errors);
  return { ok: errors.length === 0, errors };
}

function walk(schema, v, at, errors) {
  if (!schema || typeof schema !== 'object') return;
  if (v === null && schema.nullable) return;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, v))) {
      errors.push(`${at}: expected ${types.join('|')}, got ${typeOf(v)}`);
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(v)) errors.push(`${at}: must be one of ${JSON.stringify(schema.enum)}`);
  if (typeof v === 'string') {
    if (schema.minLength != null && v.length < schema.minLength) errors.push(`${at}: shorter than ${schema.minLength} chars`);
    if (schema.maxLength != null && v.length > schema.maxLength) errors.push(`${at}: longer than ${schema.maxLength} chars`);
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) errors.push(`${at}: does not match ${schema.pattern}`);
  }
  if (typeof v === 'number') {
    if (schema.minimum != null && v < schema.minimum) errors.push(`${at}: below minimum ${schema.minimum}`);
    if (schema.maximum != null && v > schema.maximum) errors.push(`${at}: above maximum ${schema.maximum}`);
  }
  if (Array.isArray(v)) {
    if (schema.minItems != null && v.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} items`);
    if (schema.maxItems != null && v.length > schema.maxItems) errors.push(`${at}: allows at most ${schema.maxItems} items`);
    if (schema.items) v.forEach((item, i) => walk(schema.items, item, `${at}[${i}]`, errors));
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const req of schema.required ?? []) if (!(req in v)) errors.push(`${at}: missing required "${req}"`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) if (k in v) walk(sub, v[k], `${at}.${k}`, errors);
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(v)) if (!(k in (schema.properties ?? {}))) errors.push(`${at}: unexpected property "${k}"`);
    }
  }
}
