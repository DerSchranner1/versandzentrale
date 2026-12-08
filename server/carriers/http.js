// HTTP-Aufrufe zu den Frachtführern – mit Timeout und Kommunikationsprotokoll
import { commLog } from '../log.js';
import { config } from '../config.js';

export class CarrierError extends Error {
  /**
   * @param {string} message  verständliche Meldung für die Oberfläche
   * @param {object} [info]   { status, messages: [{field, message}], raw, retryable }
   */
  constructor(message, info = {}) {
    super(message);
    this.carrierError = true;
    Object.assign(this, info);
  }
}

/**
 * @param {object} ctx  { carrier, account, shipmentId }
 * @param {string} operation  z. B. "createShipment"
 * @param {object} req  { method, url, headers, json | form | body, timeout, logRequest }
 */
export async function carrierFetch(ctx, operation, req) {
  const headers = { ...(req.headers || {}) };
  let body;
  if (req.json !== undefined) {
    body = JSON.stringify(req.json);
    if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  } else if (req.form) {
    body = new URLSearchParams(req.form).toString();
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (req.body !== undefined) body = req.body;
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), req.timeout || config.carrierTimeout);
  let res, text = '', buffer = null, error = null;
  try {
    res = await fetch(req.url, { method: req.method || 'GET', headers, body, signal: ac.signal });
    if (req.binary) { buffer = Buffer.from(await res.arrayBuffer()); text = `[${buffer.length} Bytes ${res.headers.get('content-type') || ''}]`; }
    else text = await res.text();
  } catch (e) {
    error = e.name === 'AbortError' ? `Zeitüberschreitung nach ${(req.timeout || config.carrierTimeout) / 1000} s` : (e.cause?.message || e.message);
  } finally { clearTimeout(timer); }

  const respHeaders = res ? Object.fromEntries(res.headers.entries()) : {};
  commLog({
    carrier: ctx.carrier, accountId: ctx.account?.id, shipmentId: ctx.shipmentId, operation,
    method: req.method || 'GET', url: req.url, status: res?.status ?? null, durationMs: Date.now() - started,
    request: req.logRequest ?? (req.json !== undefined ? req.json : req.form ?? req.body ?? null),
    response: text || (res ? { headers: pickHeaders(respHeaders) } : null),
    error,
  });
  if (error) throw new CarrierError(`${ctx.carrierName || ctx.carrier}: keine Verbindung (${error})`, { retryable: true });

  let json = null;
  if (text && !req.binary) { try { json = JSON.parse(text); } catch { /* kein JSON */ } }
  return { status: res.status, ok: res.ok, headers: respHeaders, text, json, buffer };
}

function pickHeaders(h) {
  const out = {};
  for (const k of ['error', 'message', 'args', 'content-type']) if (h[k]) out[k] = h[k];
  return out;
}
