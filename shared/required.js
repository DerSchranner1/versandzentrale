// Pflichtfelder der Frachtführer-Konten – eine Regel für Oberfläche und Server.
// required: true | ['sandbox','production'] (Modi) | { mode: [...], connection: [...], <Feld>: [...] } (alle Bedingungen müssen passen)
// Felder mit „when“ sind nur Pflicht, wenn sie überhaupt angezeigt werden.

const val = (fields, ctx, key) => (ctx[key] !== undefined && ctx[key] !== '' ? ctx[key] : fields.find(f => f.key === key)?.default);

export function fieldShown(f, fields, ctx) {
  return !f.when || Object.entries(f.when).every(([k, vals]) => vals.includes(val(fields, ctx, k)));
}

/** ctx: { mode, ...config } */
export function fieldRequired(f, fields, ctx) {
  const r = f.required;
  if (!r) return false;
  if (!fieldShown(f, fields, ctx)) return false;
  if (r === true) return true;
  if (Array.isArray(r)) return r.includes(ctx.mode);
  return Object.entries(r).every(([k, vals]) => vals.includes(k === 'mode' ? ctx.mode : val(fields, ctx, k)));
}
