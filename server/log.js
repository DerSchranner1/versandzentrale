// Protokollierung: Anwendungslog, Kommunikationslog (Frachtführer-APIs), Audit-Log
import { q } from './db.js';
import { config } from './config.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];
const SECRET_KEYS = /pass(word)?|secret|token|api[-_]?key|authorization|client_secret|iban|bic/i;
const MAX_BODY = 200_000;

function write(level, category, message, context, username) {
  if (!config.silent || level === 'error') {
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${category}] ${message}`;
    (level === 'error' ? console.error : console.log)(line + (context && level === 'error' ? ' ' + safeJson(context) : ''));
  }
  try {
    q.run('INSERT INTO app_log (level, category, message, context, username) VALUES (?,?,?,?,?)',
      level, category, String(message), context ? safeJson(mask(context)) : null, username ?? null);
  } catch { /* DB noch nicht bereit */ }
}

export const log = Object.fromEntries(LEVELS.map(l => [l, (cat, msg, ctx, user) => write(l, cat, msg, ctx, user)]));

function safeJson(v) {
  try { return typeof v === 'string' ? v : JSON.stringify(v); } catch { return String(v); }
}

/** Entfernt Geheimnisse aus Objekten/Headern bevor sie geloggt werden */
export function mask(v, depth = 0) {
  if (depth > 8 || v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(x => mask(x, depth + 1));
  if (typeof v === 'object') {
    if (v instanceof Uint8Array) return `<${v.length} Bytes>`;
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (SECRET_KEYS.test(k) && typeof val !== 'object') out[k] = val ? '***' : val;
      else out[k] = mask(val, depth + 1);
    }
    return out;
  }
  return v;
}

/** Große Base64-Blöcke (Labels) kürzen, damit das Log lesbar bleibt */
export function shortenBody(body) {
  if (body === undefined || body === null) return null;
  let s = typeof body === 'string' ? body : safeJson(body);
  s = s.replace(/"(b64|Data|data|zpl2|label)"\s*:\s*"([A-Za-z0-9+/=\\n^~,.:; -]{400,})"/g,
    (_, k, v) => `"${k}":"<${v.length} Zeichen gekürzt>"`);
  if (s.length > MAX_BODY) s = s.slice(0, MAX_BODY) + `… <${s.length - MAX_BODY} Zeichen gekürzt>`;
  return s;
}

export function commLog(entry) {
  try {
    q.run(`INSERT INTO comm_log (carrier, account_id, shipment_id, operation, method, url, status, duration_ms, request, response, error)
           VALUES (:carrier, :account_id, :shipment_id, :operation, :method, :url, :status, :duration_ms, :request, :response, :error)`, {
      carrier: entry.carrier, account_id: entry.accountId ?? null, shipment_id: entry.shipmentId ?? null,
      operation: entry.operation, method: entry.method ?? null, url: entry.url ?? null,
      status: entry.status ?? null, duration_ms: entry.durationMs ?? null,
      request: shortenBody(maskBody(entry.request)), response: shortenBody(maskBody(entry.response)),
      error: entry.error ?? null,
    });
  } catch (e) { console.error('comm_log', e.message); }
}

function maskBody(b) {
  if (b === undefined || b === null) return null;
  if (typeof b === 'string') {
    try { return JSON.stringify(mask(JSON.parse(b))); } catch { return b.replace(/(password=)[^&]+/gi, '$1***').replace(/(client_secret=)[^&]+/gi, '$1***'); }
  }
  return mask(b);
}

export function audit(user, action, entity, entityId, details, ip) {
  try {
    q.run('INSERT INTO audit_log (username, action, entity, entity_id, details, ip) VALUES (?,?,?,?,?,?)',
      user?.username ?? user ?? null, action, entity ?? null, entityId != null ? String(entityId) : null,
      details ? safeJson(mask(details)) : null, ip ?? null);
  } catch (e) { console.error('audit_log', e.message); }
}

export function purgeLogs(days) {
  const d = `-${Math.max(1, Number(days) || 30)} days`;
  const a = q.run("DELETE FROM app_log WHERE ts < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)", d).changes;
  const c = q.run("DELETE FROM comm_log WHERE ts < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)", d).changes;
  q.run("DELETE FROM sessions WHERE expires_at < datetime('now')");
  return { app: a, comm: c };
}
