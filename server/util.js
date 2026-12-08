// Kleine Helfer
export const TZ = process.env.TZ || 'Europe/Berlin';

/** Heutiges Datum (YYYY-MM-DD) in der Zeitzone des Versandstandorts */
export function today(d = new Date()) {
  return d.toLocaleDateString('sv-SE', { timeZone: TZ });
}

export function nowHm(d = new Date()) {
  return d.toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "1,5" → 1.5; leere Werte → undefined */
export function num(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

export function str(v, max) {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  if (!s) return undefined;
  return max ? s.slice(0, max) : s;
}
