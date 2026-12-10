// Demo-Version: ersetzt den Server im Browser. Lesende Anfragen kommen aus einem Schnappschuss echter API-Antworten
// (demo/make-data.mjs), Sendungen lassen sich anlegen (mit echten Preisen, Prüfung und Etikett), alles andere
// wird angenommen, aber nicht gespeichert.
import { sampleLabelZpl } from '../server/docs/sample-label.js';
import { labelModel, layout, labelOrigin, widthMm } from '../server/carriers/dpd/label.js';
import { calcCost, pickTable, checkTable, scaleTable } from '../shared/freight.js';
import { rowToInput } from '../shared/csv-columns.js';
import { parseCsv } from '../shared/csv.js';
import { aztec } from '../shared/aztec.js';
import { bars } from '../shared/code128.js';
import { checkPostalCode } from '../shared/countries.js';
import { toast } from '../public/js/dom.js';

// sample-label.js gibt ZPL als Buffer zurück – im Browser reicht der Text
if (!globalThis.Buffer) globalThis.Buffer = { from: (x) => x, concat: (a) => a.join(''), isBuffer: () => false };

const realFetch = window.fetch.bind(window);
let D = null;
const S = { shipments: [], details: new Map(), docs: new Map(), images: new Map(), nextId: 1, nextDoc: 900000, shift: 0, cache: new Map() };

const ready = realFetch('./demo-data.json').then(r => { if (!r.ok) throw new Error(`Demo-Daten: HTTP ${r.status}`); return r.json(); }).then(init)
  .catch(e => { document.getElementById('app').innerHTML = `<div class="boot">Demo-Daten konnten nicht geladen werden: ${String(e.message).replace(/</g, '&lt;')}</div>`; throw e; });

// --- Datum: Schnappschuss wandert in ganzen Wochen mit, damit „letzte 7 Tage“ immer gefüllt ist ----------
const DAY = 86400_000;
const RE_DATE = /^(\d{4}-\d{2}-\d{2})/;
function shiftStr(s) {
  const m = RE_DATE.exec(s);
  if (!m || !S.shift) return s;
  const d = new Date(`${m[1]}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return s;
  return new Date(d.getTime() + S.shift * DAY).toISOString().slice(0, 10) + s.slice(10);
}
function shiftDeep(v) {
  if (typeof v === 'string') return shiftStr(v);
  if (Array.isArray(v)) return v.map(shiftDeep);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = shiftDeep(x); return o; }
  return v;
}
const unshift = (s) => { const m = RE_DATE.exec(s || ''); if (!m || !S.shift) return s; return new Date(new Date(`${m[1]}T12:00:00Z`).getTime() - S.shift * DAY).toISOString().slice(0, 10) + s.slice(10); };

function init(data) {
  D = data;
  const made = new Date(`${D.createdAt.slice(0, 10)}T12:00:00Z`);
  const now = new Date(`${new Date().toLocaleDateString('sv-SE')}T12:00:00Z`);
  S.shift = Math.max(0, Math.floor((now - made) / DAY / 7) * 7);
  S.shipments = shiftDeep(D.templates.shipmentsList.rows);
  S.nextId = Math.max(...S.shipments.map(s => s.id), 0) + 1;
  for (const [k, v] of Object.entries(D.images)) if (k.startsWith('doc:')) S.images.set(Number(k.slice(4)), v);
  if (D.routes['GET /me']?.user) delete D.routes['GET /me'].user.sid;
}

// --- Antworten ----------------------------------------------------------------------------
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const text = (t, type = 'text/plain') => new Response(t, { status: 200, headers: { 'Content-Type': type } });
const notInDemo = () => json({ error: 'In der Demo-Version nicht enthalten' }, 404);
let noticeShown = 0;
function demoNotice() {
  if (Date.now() - noticeShown < 4000) return;
  noticeShown = Date.now();
  setTimeout(() => toast('Demo: Änderung wird angezeigt, aber nicht gespeichert', 'warn', 3500), 50);
}

/** Schnappschuss-Antwort: genaue Abfrage, sonst gleicher Pfad (bei Zeiträumen der mit der passendsten Länge) */
function lookup(path, query) {
  const exact = `GET ${path}${query.toString() ? `?${query}` : ''}`;
  const keyOf = (k) => (S.cache.has(k) ? S.cache.get(k) : (S.cache.set(k, shiftDeep(D.routes[k])), S.cache.get(k)));
  if (D.routes[unshiftKey(exact)] !== undefined) return keyOf(unshiftKey(exact));
  if (D.routes[`GET ${path}`] !== undefined) return keyOf(`GET ${path}`);
  const cands = Object.keys(D.routes).filter(k => k.startsWith(`GET ${path}?`));
  if (!cands.length) return undefined;
  const span = (qs) => { const p = new URLSearchParams(qs); const f = p.get('from'), t = p.get('to'); return f && t ? (Date.parse(t) - Date.parse(f)) / DAY : null; };
  const want = span(query.toString());
  if (want === null) return keyOf(cands[0]);
  const best = cands.map(k => [k, Math.abs((span(k.split('?')[1]) ?? 0) - want)]).sort((a, b) => a[1] - b[1])[0][0];
  return keyOf(best);
}
function unshiftKey(k) { return k.replace(/(from|to)=(\d{4}-\d{2}-\d{2})/g, (_, n, d) => `${n}=${unshift(d)}`); }

function searchList(qp) {
  const qs = (qp.get('q') || qp.get('reference') || '').toLowerCase();
  let rows = S.shipments.filter(s => {
    if (qp.get('carrier') && s.carrier !== qp.get('carrier')) return false;
    if (qp.get('status') && s.status !== qp.get('status')) return false;
    const dl = qp.get('delivery');
    if (dl === 'open' && (!['created', 'closed'].includes(s.status) || ['delivered', 'returned'].includes(s.delivery_status))) return false;
    if (dl && dl !== 'open' && s.delivery_status !== dl) return false;
    if (qp.get('from') && s.ship_date < qp.get('from')) return false;
    if (qp.get('to') && s.ship_date > qp.get('to')) return false;
    if (qs && !`${s.reference} ${s.name1} ${s.city} ${s.postal_code} ${s.tracking_numbers} ${s.id}`.toLowerCase().includes(qs)) return false;
    return true;
  });
  const total = rows.length;
  const off = Number(qp.get('offset')) || 0, lim = Number(qp.get('limit')) || 100;
  rows = rows.slice(off, off + lim);
  return { total, rows };
}

// --- Preise, Prüfung, Neuanlage --------------------------------------------------------------
const meta = () => lookup('/meta', new URLSearchParams());
// Preislisten: Schnappschuss + in dieser Sitzung angelegte/geänderte (nicht gespeichert)
const R = { edited: new Map(), deleted: new Set(), fuel: null, nextId: 9001, resolved: new Set() };
const baseRates = () => lookup('/fcc/rates', new URLSearchParams()) || [];
const rates = () => [...baseRates().filter(t => !R.deleted.has(t.id)).map(t => R.edited.get(t.id) || t), ...[...R.edited.values()].filter(t => !baseRates().some(b => b.id === t.id))];
const fuel = () => R.fuel || lookup('/fcc/fuel', new URLSearchParams()) || {};
const svcLabeler = (carrier) => (code) => meta().carriers.find(c => c.id === carrier)?.services.find(x => x.code === code)?.label.replace(/\s*\(.*\)$/, '') || code;
const calc = (t, input) => calcCost(t, input, fuel()[t.carrier] || [], { serviceLabel: svcLabeler(t.carrier) });
const isDpdOffline = (acc) => acc.carrier === 'dpd' && /offline/i.test(acc.name);

function quote(body) {
  const m = meta();
  const consignee = body.consignee || {};
  const country = String(consignee.country || 'DE').toUpperCase();
  const parcels = (body.parcels || []).map(p => ({ ...p, weight: Number(p.weight) || 0 }));
  const out = [];
  for (const acc of m.accounts.filter(a => !body.clientId || a.clientId === body.clientId)) {
    const car = m.carriers.find(c => c.id === acc.carrier);
    for (const prod of car.products) {
      if (acc.carrier === 'dpd' && (isDpdOffline(acc) ? !prod.offline : !prod.online)) continue;
      if (parcels.some(p => p.weight > prod.maxWeight)) continue;
      if (consignee.type && consignee.type !== 'address' && !car.consigneeTypes.includes(consignee.type)) continue;
      if (country !== 'DE' && ['V62KP', 'V01PAK', 'CL_KP', 'HOME_KP', 'E830', 'E10', 'E12', 'E18'].includes(prod.code)) continue;
      if (country === 'DE' && ['V53WPAK', 'V54EPAK', 'V66WPI', 'IE2'].includes(prod.code)) continue;
      const date = new Date().toLocaleDateString('sv-SE');
      const t = pickTable(rates(), { carrier: acc.carrier, product: prod.code, accountId: acc.id, clientId: acc.clientId, date });
      const c = t ? calc(t, { country, postalCode: consignee.postalCode, parcels, services: body.services || {}, shipDate: date, consigneeType: consignee.type }) : null;
      out.push({ accountId: acc.id, accountName: acc.name, carrier: acc.carrier, carrierName: car.name, product: prod.code, productName: prod.name, price: c?.total ?? null, currency: 'EUR', mode: acc.mode, _cost: c });
    }
  }
  return out.sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
}

function resolve(body) {
  const m = meta();
  let acc = m.accounts.find(a => a.id === Number(body.carrierAccountId));
  let product = body.product;
  const offers = quote(body);
  if (!acc && body.carrier && body.carrier !== 'auto') acc = m.accounts.find(a => a.carrier === body.carrier);
  if (!acc) { const o = offers.find(x => x.price != null) || offers[0]; if (o) { acc = m.accounts.find(a => a.id === o.accountId); product = product || o.product; } }
  if (!acc) return null;
  const car = m.carriers.find(c => c.id === acc.carrier);
  if (!product || !car.products.some(p => p.code === product)) product = (offers.find(o => o.accountId === acc.id) || {}).product || car.products[0].code;
  const offer = offers.find(o => o.accountId === acc.id && o.product === product);
  return { acc, car, product, prod: car.products.find(p => p.code === product), offer };
}

function validate(body) {
  const errors = [], warnings = [];
  const c = body.consignee || {};
  const r = resolve(body);
  const req = (f, msg) => { if (!String(c[f] ?? '').trim()) errors.push({ field: `consignee.${f}`, message: msg }); };
  req('name1', 'Name fehlt');
  if (!c.type || c.type === 'address') req('street', 'Straße fehlt');
  req('postalCode', 'PLZ fehlt'); req('city', 'Ort fehlt');
  if (c.postalCode && !checkPostalCode(c.country || 'DE', c.postalCode)) errors.push({ field: 'consignee.postalCode', message: 'PLZ passt nicht zum Land' });
  (body.parcels || []).forEach((p, i) => {
    const w = Number(p.weight);
    if (!(w > 0)) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: Gewicht fehlt` });
    else if (r?.prod && w > r.prod.maxWeight) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: ${r.prod.name} max. ${String(r.prod.maxWeight).replace('.', ',')} kg` });
  });
  if (r?.acc.mode === 'simulation') warnings.push({ message: 'Simulationsmodus: Es wird nichts an den Frachtführer übertragen.', level: 'info' });
  return { ok: !errors.length, errors, warnings, resolved: r ? { clientId: r.acc.clientId, carrierAccountId: r.acc.id, carrier: r.acc.carrier, product: r.product, mode: r.acc.mode, price: r.offer?.price ?? null, shipDate: new Date().toLocaleDateString('sv-SE') } : null };
}

const rndDigits = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
let dpdSerial = 4600000;
function trackingNumber(carrier) {
  if (carrier === 'dpd') return `0163${String(dpdSerial++).padStart(10, '0')}`;
  const d = new Date();
  return `SIM${carrier === 'dhl' ? 'D' : 'G'}${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${rndDigits(6)}`;
}

function dpdRoute(postalCode, serviceCode) {
  const T = D.templates.dpd;
  const pc = String(postalCode || '').replace(/\s/g, '');
  const r = T.routes.find(x => x.country === 'DE' && pc.length === x.begin_pc.length && pc >= x.begin_pc && pc <= x.end_pc) || T.routes[0];
  const dep = T.depots.find(x => x.depot === r.d_depot) || {};
  const svc = T.services.find(x => String(x.code) === String(serviceCode)) || {};
  return { dDepot: r.d_depot, oSort: r.o_sort, dSort: r.d_sort, groupingPriority: r.grouping_priority, barcodeId: Number(r.barcode_id) || 37, lot: `${dep.iata || ''}${r.grouping_priority || ''}`,
    serviceText: svc.text, serviceMark: svc.mark, countryNum: '276', countryA2: 'DE', version: JSON.parse(T.routing || '{}').version || '', sendingDepotInfo: T.depots.find(x => x.depot === T.account.config.sendingDepot) || {} };
}

/** DPD-Etikett aus denselben Layout-Daten wie das PDF auf eine Zeichenfläche zeichnen */
function drawDpd(model) {
  const S_ = 4.5; // Pixel je mm
  const cv = document.createElement('canvas');
  cv.width = Math.round(105 * S_); cv.height = Math.round(148 * S_);
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000'; g.strokeStyle = '#000';
  const font = (h, bold, mono) => `${bold ? 'bold ' : ''}${(h / 0.718) * S_}px ${mono ? 'Courier New, monospace' : 'Helvetica, Arial, sans-serif'}`;
  const fitH = (e) => { let h = e.h; if (e.fit && e.max) while (h > e.h * 0.7 && widthMm(e.text, h, e.bold) > e.max) h -= e.h * 0.05; return h; };
  for (const e of layout(model)) {
    if (e.t === 'text') {
      const h = fitH(e);
      g.font = font(h, e.bold);
      let t = e.text;
      if (e.max && !e.fit) while (t.length > 1 && g.measureText(t).width > e.max * S_) t = t.slice(0, -1);
      const w = g.measureText(t).width;
      const x = (e.align === 'right' ? e.x * S_ - w : e.align === 'center' ? e.x * S_ - w / 2 : e.x * S_);
      if (e.invert) { g.fillRect(x, (e.y - h * 0.35) * S_, w, h * 1.7 * S_); g.fillStyle = '#fff'; g.fillText(t, x, (e.y + h) * S_); g.fillStyle = '#000'; }
      else g.fillText(t, x, (e.y + h) * S_);
    } else if (e.t === 'wordmark') { g.font = font(e.h, true); g.fillText(e.text, e.x * S_, (e.y + e.h) * S_); }
    else if (e.t === 'line') { g.lineWidth = Math.max(1, e.w * S_); g.beginPath(); g.moveTo(e.x1 * S_, e.y1 * S_); g.lineTo(e.x2 * S_, e.y2 * S_); g.stroke(); }
    else if (e.t === 'box') { g.lineWidth = 0.45 * S_; g.strokeRect(e.x * S_, e.y * S_, e.w * S_, e.h * S_); }
    else if (e.t === 'heavy') {
      if (e.level === 20) g.fillRect(e.x * S_, e.y * S_, e.w * S_, e.h * S_); else { g.lineWidth = 0.8 * S_; g.strokeRect((e.x + 0.4) * S_, (e.y + 0.4) * S_, (e.w - 0.8) * S_, (e.h - 0.8) * S_); }
      g.fillStyle = e.level === 20 ? '#fff' : '#000'; g.textAlign = 'center';
      g.font = font(4, true); g.fillText(`${e.level}+`, (e.x + e.w / 2) * S_, (e.y + 4.6) * S_);
      g.font = font(1.6, true); g.fillText(`über ${e.level} kg`, (e.x + e.w / 2) * S_, (e.y + 7.6) * S_);
      g.textAlign = 'left'; g.fillStyle = '#000';
    } else if (e.t === 'tracking') {
      let x = e.x * S_; const y = (e.y + 6) * S_;
      g.font = font(6, true); g.fillText(e.depot, x, y); x += g.measureText(e.depot).width + 1.6 * S_;
      g.font = font(4, true); g.fillText(e.rest, x, y); x += g.measureText(e.rest).width + 1.2 * S_;
      g.font = font(2, true); g.fillText(e.check, x, y);
    } else if (e.t === 'aztec') {
      const a = aztec(e.data, 23); const mod = (e.size / a.size) * S_;
      for (let yy = 0; yy < a.size; yy++) for (let xx = 0; xx < a.size; xx++) if (a.get(xx, yy)) g.fillRect(e.x * S_ + xx * mod, e.y * S_ + yy * mod, Math.ceil(mod), Math.ceil(mod));
    } else if (e.t === 'barcode') {
      const { bars: b, modules } = bars(e.data);
      const width = modules * e.module; const x0 = (105 - width) / 2;
      g.fillRect(x0 * S_, (e.y - 1.5) * S_, width * S_, 0.5 * S_);
      let x = x0;
      b.forEach((w, i) => { if (i % 2 === 0) g.fillRect(x * S_, e.y * S_, w * e.module * S_, e.h * S_); x += w * e.module; });
      g.font = font(2, false, true); g.textAlign = 'center'; g.fillText(e.plain, 52.5 * S_, (e.y + e.h + 3.2) * S_); g.textAlign = 'left';
    }
  }
  return cv.toDataURL('image/png');
}

function createShipment(body) {
  const v = validate(body);
  if (v.errors.length) return json({ error: v.errors[0].message, details: { errors: v.errors, warnings: v.warnings } }, 422);
  const r = resolve(body);
  const tpl = D.templates.create[r.acc.id] || Object.values(D.templates.create).find(t => t.response.shipment.carrier === r.acc.carrier);
  const id = S.nextId++;
  const now = new Date();
  const ts = `${now.toLocaleDateString('sv-SE')} ${now.toTimeString().slice(0, 8)}`;
  const consignee = { type: 'address', ...body.consignee, country: String(body.consignee.country || 'DE').toUpperCase() };
  const parcels = (body.parcels || []).map(p => ({ ...p, weight: Number(p.weight) || 0 }));
  const trackingNumbers = parcels.map(() => trackingNumber(r.acc.carrier));
  const svcLabels = Object.keys(body.services || {}).map(k => r.car.services.find(s => s.code === k)?.label || k);
  const detail = structuredClone(tpl.detail);
  const shipper = detail.shipper;
  const docs = [];
  parcels.forEach((p, i) => {
    const docId = S.nextDoc++;
    if (r.acc.carrier === 'dpd') {
      const serviceCode = { CL: '101', HOME: '327', CL_KP: '136', HOME_KP: '328' }[r.product] || '101';
      const route = dpdRoute(consignee.postalCode, serviceCode);
      const s = { consignee, shipper, reference: body.reference, reference2: body.reference2, services: body.services || {}, shipDate: now.toLocaleDateString('sv-SE') };
      const model = labelModel({ s, account: D.templates.dpd.account, route, parcel: p, index: i + 1, count: parcels.length, parcelNo: trackingNumbers[i], serviceCode, origin: labelOrigin({ routeVersion: route.version }), test: true });
      S.images.set(docId, drawDpd(model));
      docs.push({ id: docId, parcel_id: null, kind: 'label', format: 'PDF', size: 30000, created_at: ts });
    } else {
      const zpl = sampleLabelZpl({ carrierName: r.car.name, productName: r.prod.name, trackingNumber: trackingNumbers[i], shipper, consignee, weight: p.weight, parcelNo: i + 1, parcelCount: parcels.length, reference: body.reference, services: svcLabels, shipDate: now.toLocaleDateString('sv-SE') }, 203);
      S.docs.set(docId, zpl);
      docs.push({ id: docId, parcel_id: null, kind: 'label', format: 'ZPL', size: zpl.length, created_at: ts });
    }
  });
  const cost = r.offer?._cost || null;
  Object.assign(detail, {
    id, carrierAccountId: r.acc.id, accountName: r.acc.name, carrier: r.acc.carrier, carrierName: r.car.name, product: r.product, productName: r.prod.name, mode: r.acc.mode,
    status: 'created', reference: body.reference || null, reference2: body.reference2 || null, shipDate: now.toLocaleDateString('sv-SE'), consignee, services: body.services || {},
    parcelCount: parcels.length, totalWeight: Math.round(parcels.reduce((a, p) => a + p.weight, 0) * 1000) / 1000, cost: cost?.total ?? null, costDetail: cost,
    trackingNumbers, createdAt: ts, createdBy: 'admin', source: 'dialog', dayCloseId: null, deliveryStatus: null, deliveredAt: null, deliveredTo: null, lastEvent: null, invoicedCost: null,
    parcels: parcels.map((p, i) => ({ id: id * 10 + i, seq: i + 1, trackingNumber: trackingNumbers[i], weight: p.weight, length: p.length || null, width: p.width || null, height: p.height || null, reference: null, content: null, routingCode: null, carrierData: {}, loadId: null, loadName: null, loadedAt: null, trackingUrl: r.acc.carrier === 'dpd' ? `https://tracking.dpd.de/status/de_DE/parcel/${trackingNumbers[i]}` : null })),
    documents: docs, printJobs: [{ id: id, status: 'done', printer: 'Zebra ZD621 Packplatz 1', created_at: ts, error: null }],
  });
  S.details.set(id, detail);
  S.shipments.unshift({ id, client_id: detail.clientId, carrier: detail.carrier, product: detail.product, mode: detail.mode, status: 'created', reference: detail.reference, ship_date: detail.shipDate,
    name1: consignee.name1, postal_code: consignee.postalCode, city: consignee.city, country: consignee.country, parcel_count: detail.parcelCount, total_weight: detail.totalWeight, cost: detail.cost,
    invoiced_cost: null, tracking_numbers: trackingNumbers.join(','), created_at: ts, created_by: 'admin', day_close_id: null, delivery_status: null, delivered_at: null, account_name: r.acc.name, trackingNumbers, carrierName: r.car.name });
  const warnings = r.acc.mode === 'simulation' ? [{ message: 'Demo/Simulation: Es wurde nichts an den Frachtführer übertragen.', level: 'warning' }] : [];
  return json({ shipment: detail, print: [{ jobId: id, status: 'done', printer: 'Zebra ZD621 Packplatz 1' }], labels: docs, warnings });
}

// --- Router ------------------------------------------------------------------------------------------
async function handle(method, pq, body) {
  await ready;
  const [path, qstr = ''] = pq.split('?');
  const qp = new URLSearchParams(qstr);
  let m;
  if (method === 'GET') {
    if (path === '/shipments') return json(searchList(qp));
    if ((m = path.match(/^\/shipments\/(\d+)$/)) && S.details.has(+m[1])) return json(S.details.get(+m[1]));
    if ((m = path.match(/^\/shipments\/(\d+)\/tracking$/)) && S.details.has(+m[1])) return json({ status: null, events: [], pod: [] });
    if ((m = path.match(/^\/documents\/(\d+)\/content$/)) && S.docs.has(+m[1])) return text(S.docs.get(+m[1]));
    if (path === '/fcc/rates') return json(rates());
    if ((m = path.match(/^\/fcc\/rates\/(\d+)$/))) { const t = rates().find(x => x.id === +m[1]); return t ? json(t) : notInDemo(); }
    if (path === '/fcc/fuel') return json(fuel());
    if (path === '/alerts') return json((lookup('/alerts', qp) || []).filter(a => !R.resolved.has(a.id)));
    const r = lookup(path, qp);
    if (r === undefined) return notInDemo();
    if (r && r.__text !== undefined) return text(r.__text, r.__type);
    return json(r);
  }
  if (path === '/auth/login') return json({ user: lookup('/me', qp).user });
  if (path === '/auth/logout' || path === '/me/station') return json({ ok: true });
  if (path === '/rates/quote') return json(quote(body || {}).map(({ _cost, ...o }) => o));
  if (path === '/shipments/validate') return json(validate(body || {}));
  if (path === '/shipments' && method === 'POST') return createShipment(body || {});
  if ((m = path.match(/^\/shipments\/(\d+)\/cancel$/))) {
    const id = +m[1];
    const row = S.shipments.find(s => s.id === id);
    if (row) row.status = 'cancelled';
    const d = S.details.get(id) || structuredClone(lookup(`/shipments/${id}`, qp));
    if (d) { d.status = 'cancelled'; d.cancelledAt = new Date().toISOString().replace('T', ' ').slice(0, 19); S.details.set(id, d); }
    return json({ ok: true, shipment: d });
  }
  if (/^\/shipments\/\d+\/reprint$/.test(path)) return json({ print: [{ jobId: 1, status: 'done', printer: 'Zebra ZD621 Packplatz 1' }] });
  if ((m = path.match(/^\/shipments\/(\d+)\/(tracking|retry)$/))) { const t = lookup(`/shipments/${m[1]}/tracking`, qp); return json(m[2] === 'tracking' ? t : { ok: false, error: 'GLS-Testsystem antwortet weiterhin nicht (Demo)' }); }
  if (path === '/scale/read') { const w = Math.round((0.4 + Math.random() * 6) * 1000) / 1000; return json({ weight: w, raw: `ST,GS,+  ${w.toFixed(3)}kg` }); }
  if (path === '/dayclose') { demoNotice(); return json({ results: (body?.accountIds || []).map(id => ({ accountId: id, ok: false, error: 'Demo: Tagesabschluss wird nicht ausgeführt' })) }); }
  if ((m = path.match(/^\/loads\/(\d+)\/scan$/))) return json({ result: { ok: true, level: 'ok', message: `${body?.code || ''}: verladen (Demo)` }, load: lookup(`/loads/${m[1]}`, qp) });
  if (path === '/batch/preview') {
    const rows = parseCsv(body?.csv || '');
    if (!rows.length) return json({ error: 'Keine Datenzeilen gefunden – erste Zeile muss die Spaltennamen enthalten' }, 400);
    return json({ columns: Object.keys(rows[0]), rows: rows.slice(0, 2000).map(x => ({ raw: x, input: rowToInput(x) })) });
  }
  if (path === '/batch/ship') return json({ error: 'Demo: Es werden keine Etiketten erzeugt – Vorschau und Prüfung funktionieren aber wie im echten Betrieb.' }, 400);
  // Preislisten: Prüfung und Probe rechnen wie auf dem Server, Speichern nur für diese Sitzung
  if (path === '/fcc/rates/test') { const t = body?.table || {}; const c = checkTable(t); const input = body?.input || {}; return json({ result: calc(t, { ...input, parcels: (input.parcels || [{}]).map(p => ({ ...p, weight: Number(String(p.weight ?? 0).replace(',', '.')) || 0 })) }), ...c }); }
  if ((path === '/fcc/rates' && method === 'POST') || ((m = path.match(/^\/fcc\/rates\/(\d+)$/)) && method === 'PUT')) {
    const c = checkTable(body || {});
    if (c.errors.length) return json({ error: c.errors.slice(0, 5).join(' · ') }, 400);
    const id = m ? +m[1] : R.nextId++;
    const t = { ...body, id, updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19), updatedBy: 'admin' };
    R.edited.set(id, t); demoNotice();
    return json({ ...t, warnings: c.warnings });
  }
  if ((m = path.match(/^\/fcc\/rates\/(\d+)$/)) && method === 'DELETE') { R.deleted.add(+m[1]); R.edited.delete(+m[1]); demoNotice(); return json({ ok: true }); }
  if ((m = path.match(/^\/fcc\/rates\/(\d+)\/copy$/))) {
    const src = rates().find(x => x.id === +m[1]);
    if (!src) return notInDemo();
    const t = { ...(body?.percent ? scaleTable(src, body.percent, { surcharges: body.surcharges !== false }) : structuredClone(src)), id: R.nextId++, name: body?.name || `${src.name} (Kopie)`, validFrom: body?.validFrom || src.validFrom, validTo: null, active: true };
    R.edited.set(t.id, t);
    if (body?.endPrevious && body.validFrom) { const d = new Date(`${body.validFrom}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); R.edited.set(src.id, { ...src, validTo: d.toISOString().slice(0, 10) }); }
    demoNotice();
    return json(t);
  }
  if (path === '/fcc/fuel' && method === 'PUT') { R.fuel = body || {}; demoNotice(); return json(R.fuel); }
  if (path === '/fcc/recalculate') {
    const rows = S.shipments.filter(x => x.status !== 'cancelled' && x.ship_date >= body?.from && x.ship_date <= body?.to && (!body?.carrier || x.carrier === body.carrier));
    const sum = Math.round(rows.reduce((a, x) => a + (x.cost || 0), 0) * 100) / 100;
    if (!body?.dryRun) demoNotice();
    return json({ checked: rows.length, changed: 0, withoutRate: rows.filter(x => x.cost == null).length, before: sum, after: sum, difference: 0, dryRun: !!body?.dryRun });
  }
  if ((m = path.match(/^\/alerts\/(\d+)\/resolve$/))) { R.resolved.add(+m[1]); return json({ ok: true }); }
  if (path === '/admin/dpd/routing/update') { await new Promise(r => setTimeout(r, 700)); const i = lookup('/admin/dpd/routing', qp) || {}; return json({ ok: true, status: 'current', latest: i.distVersion || i.version || '26120701', installed: i.distVersion || i.version }); }
  if (/^\/admin\/(accounts\/\d+\/)?transfer-test$/.test(path)) {
    const host = body?.config?.sftpHost || 'edi.depot0163.example';
    await new Promise(r => setTimeout(r, 900));
    if (!/\.example$/.test(host)) {
      const user = body?.config?.sftpUser || 'mustermann01';
      return json({ ok: true, ms: 412, hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:Demo0nly8x5Qm2LkT7vR1cW9pZ4eH6jN3sA0bYfU5gE', known: false, matches: null }, steps: [
        { id: 'dns', ok: true, text: `${host} → 203.0.113.25`, ms: 9 },
        { id: 'tcp', ok: true, text: 'Port 22 erreichbar (203.0.113.25) – Firewall lässt die Verbindung durch', ms: 31 },
        { id: 'banner', ok: true, text: 'SSH-Server meldet sich: SSH-2.0-OpenSSH_9.6', ms: 28 },
        { id: 'kex', ok: true, text: 'Verschlüsselung ausgehandelt: aes128-gcm@openssh.com, Schlüsseltausch curve25519-sha256', ms: 64 },
        { id: 'auth', ok: true, text: `Anmeldung als ${user} erfolgreich (Passwort)`, ms: 182 },
        { id: 'sftp', ok: true, text: 'SFTP verfügbar', ms: 22 },
        { id: 'dir', ok: true, text: `Zielverzeichnis ${body?.config?.sftpDirectory || '/in'}: 0 Einträge`, ms: 41 },
        ...(body?.writeTest ? [{ id: 'write', ok: true, text: 'Testdatei geschrieben und wieder gelöscht', ms: 35 }] : []),
        { id: 'hostkey', ok: true, text: 'Neuer Server-Fingerabdruck – mit den Angaben des Frachtführers vergleichen und übernehmen', ms: 0 },
        { id: 'demo', ok: true, text: 'Demo: simulierter Ablauf – es wurde keine echte Verbindung aufgebaut.', ms: 0 }] });
    }
    return json({ ok: false, ms: 20012, hostKey: null, steps: [
      { id: 'dns', ok: true, text: `${host} → 203.0.113.25`, ms: 12 },
      { id: 'tcp', ok: false, text: `Keine Verbindung zu ${host}:22 innerhalb von 20 s – vermutlich blockiert die Firewall ausgehend Port 22 (oder Servername/Port falsch)`, ms: 20000 },
      { id: 'demo', ok: true, text: 'Demo: So sieht es aus, wenn die Firewall Port 22 sperrt. Tipp: anderen Servernamen eintragen (z. B. sftp.test.de) und erneut testen – dann zeigt die Demo einen erfolgreichen Ablauf.', ms: 0 }] });
  }
  if (path === '/admin/apikeys' && method === 'POST') { demoNotice(); return json({ id: 0, key: 'vz_DEMO_nur_Anzeige_kein_echter_Schluessel_0000' }); }
  if (/^\/admin\/(accounts|printers|interfaces)\/\d+\/test$/.test(path)) return json({ ok: true, message: 'Demo: Verbindung wird nicht wirklich geprüft' });
  if (/^\/admin\/printers\/\d+\/test$/.test(path)) return json({ print: [{ status: 'done' }] });
  demoNotice();
  return json({ ok: true, demo: true, id: 0 });
}

window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith('/api/v1/')) return realFetch(input, init);
  let body;
  try { body = init.body ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
  return handle((init.method || 'GET').toUpperCase(), url.slice(7), body);
};

// Vorschaubilder für die Oberfläche (PDF-Etiketten, Listen, Nachweise)
window.vzDemo = {
  docImage: (id) => S.images.get(Number(id)) || null,
};

// Links auf Downloads/PDFs: Bild aus dem Schnappschuss zeigen, sonst Hinweis
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/api/"], a[href^="/downloads/"]');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href').split('?')[0];
  const docId = (href.match(/^\/api\/v1\/documents\/(\d+)\/content$/) || [])[1];
  const imgs = D?.images[`url:${href}`] || (docId && S.images.get(+docId) ? [S.images.get(+docId)] : null);
  if (!imgs) { toast('In der Demo-Version gibt es keinen Download', 'warn', 3000); return; }
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal wide"><div class="modal-h"><b>${a.textContent.replace(/</g, '&lt;')}</b><button class="btn ghost x">✕</button></div><div class="modal-b" style="background:#e9ece8;display:flex;flex-direction:column;gap:10px;align-items:center"></div></div>`;
  const b = bg.querySelector('.modal-b');
  for (const src of [].concat(imgs)) { const im = document.createElement('img'); im.src = src; im.style.cssText = 'max-width:100%;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.15)'; b.append(im); }
  bg.addEventListener('click', (ev) => { if (ev.target === bg || ev.target.closest('.x')) bg.remove(); });
  document.body.append(bg);
}, true);

// Hinweis „Demo“
const pill = document.createElement('div');
pill.textContent = 'Demo';
pill.title = 'Demo mit Beispieldaten – nichts wird gespeichert';
pill.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:80;background:#1d3a40;color:#fff;font:600 11px/1 system-ui,sans-serif;padding:5px 9px;border-radius:999px;opacity:.75;pointer-events:none';
document.addEventListener('DOMContentLoaded', () => document.body.append(pill));
if (document.readyState !== 'loading') document.body.append(pill);
