// DPD Web Services (SOAP): LoginService 2.0 (Token), ShipmentService 4.4 (Aufträge + Etiketten), ParcelLifeCycleService 2.0 (Status)
import { carrierFetch, CarrierError } from '../http.js';

export const ENDPOINTS = {
  production: 'https://public-ws.dpd.com/services',
  sandbox: 'https://public-ws-stage.dpd.com/services',
};

const NS = {
  login: 'http://dpd.com/common/service/types/LoginService/2.0',
  auth: 'http://dpd.com/common/service/types/Authentication/2.0',
  ship: 'http://dpd.com/common/service/types/ShipmentService/4.4',
  plc: 'http://dpd.com/common/service/types/ParcelLifeCycleService/2.0',
};

export const xmlEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Objekt → XML (Arrays = wiederholte Elemente, null/undefined/'' werden ausgelassen) */
export function toXml(obj) {
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) { for (const item of v) out += toXml({ [k]: item }); continue; }
    if (typeof v === 'object') out += `<${k}>${toXml(v)}</${k}>`;
    else out += `<${k}>${xmlEsc(v)}</${k}>`;
  }
  return out;
}

const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');

/** Alle Vorkommen eines Elements (ohne Namensraum-Präfix) als Text */
export function tags(xml, name) {
  const re = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}
export const tag = (xml, name) => { const t = tags(xml, name)[0]; return t === undefined ? undefined : unesc(t.trim()); };

export function envelope(body, header = '') {
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Header>${header}</soapenv:Header><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;
}

function faultOf(text) {
  const code = tag(text, 'errorCode') || tag(text, 'faultcode');
  const msg = tag(text, 'errorMessage') || tag(text, 'faultstring');
  return msg ? `${msg}${code ? ` (${code})` : ''}` : null;
}

function base(account, cfg) {
  return String(cfg.endpoint || ENDPOINTS[account.mode === 'production' ? 'production' : 'sandbox']).replace(/\/$/, '');
}

const tokens = new Map();

export async function getAuth(ctx, cfg, { force = false } = {}) {
  const key = `${ctx.account.id}:${cfg.delisId}`;
  const cached = tokens.get(key);
  if (!force && cached && cached.expires > Date.now() + 60_000) return cached;
  const body = `<ns:getAuth xmlns:ns="${NS.login}">${toXml({ delisId: cfg.delisId, password: cfg.password, messageLanguage: cfg.messageLanguage || 'de_DE' })}</ns:getAuth>`;
  const r = await carrierFetch(ctx, 'login', {
    method: 'POST', url: `${base(ctx.account, cfg)}/LoginService/V2_0/`, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '"http://dpd.com/common/service/LoginService/2.0/getAuth"' },
    body: envelope(body), logRequest: { delisId: cfg.delisId, password: '***' },
  });
  const token = tag(r.text, 'authToken');
  if (!r.ok || !token) {
    const f = faultOf(r.text);
    throw new CarrierError(`DPD-Anmeldung fehlgeschlagen: ${f || `HTTP ${r.status}`}`, { status: r.status, retryable: r.status >= 500 && !f });
  }
  const exp = Date.parse(tag(r.text, 'authTokenExpires') || '') || Date.now() + 12 * 3600_000;
  const t = { token, depot: tag(r.text, 'depot'), customerUid: tag(r.text, 'customerUid'), expires: exp };
  tokens.set(key, t);
  return t;
}

async function call(ctx, cfg, service, action, ns, bodyInner, { op }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const auth = await getAuth(ctx, cfg, { force: attempt > 0 });
    const header = `<ns:authentication xmlns:ns="${NS.auth}">${toXml({ delisId: cfg.delisId, authToken: auth.token, messageLanguage: cfg.messageLanguage || 'de_DE' })}</ns:authentication>`;
    const r = await carrierFetch(ctx, op, {
      method: 'POST', url: `${base(ctx.account, cfg)}/${service}/`, headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: `"${action}"` },
      body: envelope(bodyInner, header),
    });
    const fault = faultOf(r.text);
    // abgelaufener Token → einmal neu anmelden
    if (attempt === 0 && /LOGIN_5|token/i.test(String(tag(r.text, 'errorCode') || '')) ) continue;
    if (!r.ok) throw new CarrierError(`DPD: ${fault || `HTTP ${r.status}`}`, { status: r.status, retryable: r.status >= 500 && !fault, raw: r.text.slice(0, 2000) });
    return r.text;
  }
  throw new CarrierError('DPD: Anmeldung abgelaufen');
}

export function storeOrders(ctx, cfg, ordersXml, printOptions) {
  const body = `<ns1:storeOrders xmlns:ns1="${NS.ship}">${toXml({ printOptions })}${ordersXml}</ns1:storeOrders>`;
  return call(ctx, cfg, 'ShipmentService/V4_4', 'http://dpd.com/common/service/ShipmentService/4.4/storeOrders', NS.ship, body, { op: 'createShipment' });
}

export function getTrackingData(ctx, cfg, parcelLabelNumber) {
  const body = `<ns1:getTrackingData xmlns:ns1="${NS.plc}">${toXml({ parcelLabelNumber, language: 'de_DE' })}</ns1:getTrackingData>`;
  return call(ctx, cfg, 'ParcelLifeCycleService/V2_0', 'http://dpd.com/common/service/ParcelLifeCycleService/2.0/getTrackingData', NS.plc, body, { op: 'tracking' });
}
