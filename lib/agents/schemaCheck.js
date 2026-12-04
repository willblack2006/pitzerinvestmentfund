// Validates a model's JSON answer against the JSON Schema subset the agents use (type, properties, required,
// additionalProperties, items, enum, anyOf, min/max for numbers, strings and arrays). Returns a list of
// problems (empty = valid), each with a path, so a failed answer can be sent back to the model once.
const typeOk = (t, v) => {
  switch (t) {
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    default: return true;
  }
};

function validate(schema, value, path = "$", out = []) {
  if (!schema || typeof schema !== "object") return out;
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some((s) => validate(s, value, path, []).length === 0)) out.push(`${path}: matches none of the allowed shapes`);
    return out;
  }
  const types = schema.type == null ? null : [].concat(schema.type);
  if (types && !types.some((t) => typeOk(t, value))) { out.push(`${path}: expected ${types.join(" or ")}`); return out; }
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) out.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) out.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength != null && value.length > schema.maxLength) out.push(`${path}: longer than ${schema.maxLength}`);
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) out.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum != null && value > schema.maximum) out.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) out.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems != null && value.length > schema.maxItems) out.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, `${path}[${i}]`, out));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const k of schema.required || []) if (!(k in value)) out.push(`${path}.${k}: missing`);
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) validate(props[k], v, `${path}.${k}`, out);
      else if (schema.additionalProperties === false) out.push(`${path}.${k}: not allowed`);
    }
  }
  return out.slice(0, 20);
}

module.exports = { validate };
