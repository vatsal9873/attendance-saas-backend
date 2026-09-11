// Converts Postgres's snake_case column names to the camelCase the frontend expects,
// recursively, for any JSON response shape (objects, arrays, nested JSONB columns).
// Applied once as response middleware (see index.js) rather than in every route,
// so none of the existing, working route files need their internals rewritten.

function toCamel(key) {
  return key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

// Some Postgres-compatible engines (notably pg-mem, used for local/offline testing) don't
// always auto-parse JSONB columns into real objects the way node-postgres does against a
// real Postgres/Neon database — they can come back as a raw JSON string instead. Detect
// and parse that case so the frontend always receives a real object either way.
function maybeParseJson(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function camelizeKeys(input) {
  if (Array.isArray(input)) {
    return input.map(camelizeKeys);
  }
  if (input !== null && typeof input === 'object' && !(input instanceof Date)) {
    const out = {};
    for (const [key, value] of Object.entries(input)) {
      out[toCamel(key)] = camelizeKeys(maybeParseJson(value));
    }
    return out;
  }
  return input;
}

module.exports = { camelizeKeys };
