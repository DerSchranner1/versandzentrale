// GLS – ShipIT Webservice (REST)
// Doku: https://shipit.gls-group.eu/webservices/ (REST → Processing shipments)
import { carrierFetch, CarrierError } from '../http.js';
import { needsCustoms } from '../../../shared/countries.js';
import { glsClean } from '../../../shared/address.js';

const MEDIA = 'application/glsVersion1+json';

export const PRODUCTS = [
  { code: 'PARCEL', name: 'GLS Paket', maxWeight: 40 },
  { code: 'EXPRESS', name: 'GLS Express', maxWeight: 40 },
];

const EXPRESS_TIMES = [
  ['', 'Nächster Werktag'], ['service_0800', 'bis 8:00 Uhr'], ['service_0900', 'bis 9:00 Uhr'], ['service_1000', 'bis 10:00 Uhr'],
  ['service_1200', 'bis 12:00 Uhr'], ['service_1300', 'bis 13:00 Uhr (FR)'], ['service_Saturday', 'Samstag'],
  ['service_saturday_0900', 'Samstag bis 9:00'], ['service_saturday_1000', 'Samstag bis 10:00'], ['service_saturday_1200', 'Samstag bis 12:00'],
];

const BOTH = ['PARCEL', 'EXPRESS'];

export const SERVICES = [
  { code: 'flexdelivery', label: 'FlexDeliveryService (Zustelloptionen per E-Mail)', type: 'flag', products: ['PARCEL'], help: 'E-Mail-Adresse des Empfängers erforderlich' },
  { code: 'guaranteed24', label: 'Guaranteed24Service', type: 'flag', products: ['PARCEL'] },
  { code: 'addresseeonly', label: 'AddresseeOnlyService (nur an Empfänger persönlich)', type: 'flag', products: BOTH },
  { code: 'privatedelivery', label: 'PrivateDeliveryService', type: 'flag', products: ['PARCEL'] },
  { code: 'signature', label: 'SignatureService (Unterschrift)', type: 'flag', products: BOTH },
  { code: 'documentreturn', label: 'DocumentReturnService', type: 'flag', products: BOTH },
  { code: 'tyre', label: 'TyreService (Reifen, > 3 kg)', type: 'flag', products: ['PARCEL'] },
  { code: 'deposit', label: 'DepositService (Ablagegenehmigung)', type: 'text', max: 60, products: ['PARCEL'], placeholder: 'Ablageort, z. B. Garage' },
  { code: 'shopreturn', label: 'ShopReturnService (Retourenetikett)', type: 'flag', products: ['PARCEL'] },
  { code: 'ident', label: 'IdentService', type: 'group', products: ['PARCEL'], fields: [
    { code: 'Firstname', label: 'Vorname', type: 'text', max: 40, required: true },
    { code: 'Lastname', label: 'Nachname', type: 'text', max: 40, required: true },
    { code: 'Birthdate', label: 'Geburtsdatum', type: 'date', required: true },
    { code: 'Nationality', label: 'Nationalität (ISO, z. B. DE)', type: 'text', max: 2, required: true },
  ] },
  { code: 'identpin', label: 'IdentPINService', type: 'group', products: ['PARCEL'], fields: [
    { code: 'PIN', label: 'PIN (4 Ziffern)', type: 'text', max: 4, required: true },
    { code: 'Birthdate', label: 'Geburtsdatum', type: 'date' },
  ] },
  { code: 'expressTime', label: 'Express-Zeitfenster', type: 'select', options: EXPRESS_TIMES, products: ['EXPRESS'] },
  { code: 'cash', label: 'CashService (Nachnahme)', type: 'group', products: BOTH, fields: [
    { code: 'amount', label: 'Betrag (EUR)', type: 'amount', required: true },
    { code: 'reason', label: 'Verwendungszweck', type: 'text', max: 160 },
  ] },
  { code: 'addonliability', label: 'AddOnLiabilityService (Höherhaftung, Wert EUR)', type: 'amount', products: BOTH },
];

export const ACCOUNT_FIELDS = [
  { key: 'endpoint', label: 'ShipIT-Endpunkt (URL vom GLS-Ansprechpartner)', type: 'text', required: ['sandbox', 'production'], placeholder: 'https://shipit-wbm-xx01.gls-group.eu:443', help: 'Basis-URL; „/backend/rs“ wird automatisch ergänzt' },
  { key: 'user', label: 'ShipIT-Benutzer', type: 'text', required: ['sandbox', 'production'] },
  { key: 'password', label: 'ShipIT-Passwort', type: 'password', secret: true, required: ['sandbox', 'production'] },
  { key: 'contactId', label: 'GLS Contact-ID', type: 'text', required: ['sandbox', 'production'] },
  { key: 'pdfFormat', label: 'Grafikformat für Nicht-Zebra-Drucker', type: 'select', options: [['PDF', 'PDF'], ['PNG', 'PNG (Grafik)']], default: 'PDF', group: 'Etiketten' },
  { key: 'defaultCategory', label: 'Empfängerkategorie (Standard)', type: 'select', options: [['', 'keine Angabe'], ['PRIVATE', 'Privat'], ['BUSINESS', 'Geschäftlich']], default: '' },
  { key: 'incoterm', label: 'Incoterm-Code für Zollsendungen (2-stellig laut GLS-Vertrag)', type: 'text', pattern: '^\\d{2}$' },
];

function cfg(account) { return { ...(account.config || {}), ...(account.secrets || {}) }; }

function root(account) {
  const ep = String(cfg(account).endpoint || '').trim().replace(/\/+$/, '');
  if (!ep) throw new CarrierError('GLS: ShipIT-Endpunkt fehlt im Frachtführer-Konto');
  return /\/backend\/rs$/.test(ep) ? ep : `${ep}/backend/rs`;
}

function headers(account) {
  const k = cfg(account);
  return {
    Authorization: 'Basic ' + Buffer.from(`${k.user}:${k.password}`).toString('base64'),
    'Content-Type': MEDIA,
    Accept: `${MEDIA}, application/json`,
  };
}

export function validate(s, account) {
  const errors = [], warnings = [];
  const p = PRODUCTS.find(x => x.code === s.product);
  const c = s.consignee || {};
  if (!p) { errors.push({ field: 'product', message: `Unbekanntes GLS-Produkt ${s.product}` }); return { errors, warnings }; }
  if (s.parcels.length > 150) errors.push({ field: 'parcels', message: 'GLS: max. 150 Packstücke je Sendung' });
  s.parcels.forEach((pc, i) => {
    if (pc.weight > p.maxWeight) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: max. ${p.maxWeight} kg` });
    if (pc.weight <= 0.1) warnings.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: GLS verlangt > 0,1 kg – es werden 0,11 kg übertragen` });
  });
  if (c.type === 'locker' || c.type === 'postoffice') errors.push({ field: 'consignee.type', message: 'Packstation/Postfiliale gibt es nur bei DHL – für GLS „PaketShop“ wählen' });
  if (c.type === 'parcelshop' && !c.parcelShopId) errors.push({ field: 'consignee.parcelShopId', message: 'PaketShop-ID fehlt' });
  if (c.type !== 'parcelshop' && !c.street) errors.push({ field: 'consignee.street', message: 'Straße fehlt' });
  for (const [f, n] of [['name1', 40], ['name2', 40], ['name3', 40], ['street', 40], ['city', 40]]) {
    if (c[f] && String(c[f]).length > n) warnings.push({ field: `consignee.${f}`, message: `${f} wird auf ${n} Zeichen gekürzt` });
  }
  if (/[\\"{},;()|]/.test([c.name1, c.name2, c.name3, c.street, c.city].join(''))) warnings.push({ field: 'consignee', message: 'Zeichen wie ; , ( ) " werden für GLS entfernt' });
  const sv = s.services || {};
  for (const code of Object.keys(sv)) {
    const def = SERVICES.find(x => x.code === code);
    if (!def) { errors.push({ field: `services.${code}`, message: `Unbekannter GLS-Service ${code}` }); continue; }
    if (!def.products.includes(s.product)) errors.push({ field: `services.${code}`, message: `${def.label} ist bei ${p.name} nicht buchbar` });
  }
  if (sv.flexdelivery && !c.email) errors.push({ field: 'consignee.email', message: 'FlexDeliveryService braucht die E-Mail des Empfängers' });
  if (sv.tyre && s.parcels.some(pc => pc.weight <= 3)) errors.push({ field: 'services.tyre', message: 'TyreService nur für Packstücke über 3 kg' });
  if (sv.identpin && !/^\d{4}$/.test(String(sv.identpin.PIN || ''))) errors.push({ field: 'services.identpin', message: 'IdentPIN: 4-stellige PIN nötig' });
  if (sv.ident && (!sv.ident.Firstname || !sv.ident.Lastname || !sv.ident.Birthdate || !sv.ident.Nationality)) errors.push({ field: 'services.ident', message: 'IdentService: Vorname, Nachname, Geburtsdatum und Nationalität nötig' });
  if (sv.cash && !(Number(sv.cash.amount) > 0)) errors.push({ field: 'services.cash', message: 'Nachnahmebetrag fehlt' });
  if (account.mode !== 'simulation' && !cfg(account).contactId) errors.push({ field: 'carrierAccountId', message: 'GLS Contact-ID fehlt im Konto' });
  if (needsCustoms(s.shipper?.country || 'DE', c.country) && !cfg(account).incoterm) warnings.push({ field: 'customs', message: 'Für Nicht-EU-Ziele erwartet GLS meist einen Incoterm-Code (im Konto hinterlegen)' });
  return { errors, warnings };
}

function address(a) {
  return clean({
    Name1: glsClean(a.name1, 40), Name2: glsClean(a.name2, 40), Name3: glsClean(a.name3, 40),
    CountryCode: String(a.country || 'DE').toUpperCase(), Province: glsClean(a.state, 40),
    ZIPCode: glsClean(a.postalCode, 10), City: glsClean(a.city, 40),
    Street: glsClean(a.street, 40), StreetNumber: glsClean(a.houseNo, 40),
    eMail: a.email ? String(a.email).trim().slice(0, 80) : undefined,
    ContactPerson: glsClean(a.contact, 40),
    FixedLinePhonenumber: a.phone && !isMobile(a.phone) ? glsClean(a.phone, 35) : undefined,
    MobilePhoneNumber: glsClean(a.mobile || (a.phone && isMobile(a.phone) ? a.phone : undefined), 35),
  });
}

function isMobile(p) { return /^(\+49|0049|0)\s*1[5-7]/.test(String(p).replace(/[\s/-]/g, '')); }

function clean(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || o[k] === '') delete o[k];
  return o;
}

export function buildRequest(s, account, labelSpec) {
  const k = cfg(account);
  const sv = s.services || {};
  const c = s.consignee;
  const svc = [];
  const simple = (name) => svc.push({ Service: { ServiceName: `service_${name}` } });
  for (const f of ['flexdelivery', 'guaranteed24', 'addresseeonly', 'privatedelivery', 'signature', 'documentreturn', 'tyre']) if (sv[f]) simple(f);
  if (sv.expressTime) svc.push({ Service: { ServiceName: sv.expressTime } });
  if (sv.deposit) svc.push({ Deposit: { ServiceName: 'service_deposit', PlaceOfDeposit: glsClean(sv.deposit, 60) } });
  if (sv.shopreturn) svc.push({ ShopReturn: { ServiceName: 'service_shopreturn', NumberOfLabels: 1 } });
  if (sv.ident) svc.push({ Ident: clean({ ServiceName: 'service_ident', Birthdate: sv.ident.Birthdate, Firstname: glsClean(sv.ident.Firstname, 40), Lastname: glsClean(sv.ident.Lastname, 40), Nationality: String(sv.ident.Nationality || '').toUpperCase() }) });
  if (sv.identpin) svc.push({ IdentPIN: clean({ ServiceName: 'service_identpin', PIN: String(sv.identpin.PIN), Birthdate: sv.identpin.Birthdate || undefined }) });
  if (c.type === 'parcelshop') svc.push({ ShopDelivery: { ServiceName: 'service_shopdelivery', ParcelShopID: String(c.parcelShopId) } });

  const dg = s.dangerousGoods || [];
  const units = s.parcels.map((pc, i) => {
    const us = [];
    if (i === 0 && sv.cash) us.push({ Cash: { ServiceName: 'service_cash', Reason: glsClean(sv.cash.reason || s.reference || 'Nachnahme', 160), Amount: Number(sv.cash.amount), Currency: 'EUR' } });
    if (sv.addonliability) us.push({ AddonLiability: clean({ ServiceName: 'service_addonliability', Amount: Number(sv.addonliability), Currency: 'EUR', ParcelContent: glsClean(pc.content, 255) }) });
    const myDg = dg.filter(d => (d.parcelIndex ?? 0) === i);
    const lq = myDg.filter(d => d.lq), haz = myDg.filter(d => !d.lq && d.glsHazNo);
    if (lq.length) us.push({ LimitedQuantities: { ServiceName: 'service_limitedquantities', Weight: round2(lq.reduce((a, d) => a + Number(d.quantity || 0), 0)) || undefined } });
    for (const h of haz) us.push({ HazardousGoods: { ServiceName: 'service_hazardousgoods', HazardousGood: [{ GLSHazNo: String(h.glsHazNo).slice(0, 8), Weight: round2(h.quantity) }] } });
    return clean({
      ShipmentUnitReference: pc.reference ? [glsClean(pc.reference, 40)] : undefined,
      Weight: Math.max(0.11, round2(pc.weight)),
      Note1: glsClean(pc.content || s.note1, 50),
      Note2: glsClean(s.note2, 50),
      Service: us.length ? us : undefined,
    });
  });

  const zpl = labelSpec?.type === 'ZPL';
  const shipment = clean({
    ShipmentReference: s.reference ? [glsClean(s.reference, 40)] : undefined,
    ShippingDate: s.shipDate,
    IncotermCode: needsCustoms(s.shipper?.country || 'DE', c.country) && k.incoterm ? String(k.incoterm) : undefined,
    Identifier: glsClean(s.identifier, 40),
    Middleware: 'versandzentrale',
    Product: s.product,
    Consignee: clean({
      ConsigneeID: glsClean(c.customerNo, 40),
      Category: c.category || k.defaultCategory || undefined,
      Address: address(c.type === 'parcelshop' ? { ...c, street: c.street || 'PaketShop' } : c),
    }),
    Shipper: clean({
      ContactID: k.contactId,
      AlternativeShipperAddress: s.coverAddress ? address(s.coverAddress) : undefined,
    }),
    ShipmentUnit: units,
    Service: svc.length ? svc : undefined,
  });
  return {
    Shipment: shipment,
    PrintingOptions: { ReturnLabels: { TemplateSet: zpl ? (labelSpec.dpi >= 300 ? 'ZPL_300' : 'ZPL_200') : 'NONE', LabelFormat: zpl ? 'ZEBRA' : (k.pdfFormat || 'PDF') } },
  };
}

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

function glsError(r, prefix) {
  const h = r.headers || {};
  const parts = [h.error, h.message, h.args].filter(Boolean);
  const j = r.json || {};
  if (j.error || j.message || j.exceptionText) parts.push(j.error, j.message, j.exceptionText);
  if (Array.isArray(j.errors)) parts.push(...j.errors.map(e => e.message || e.description || JSON.stringify(e)));
  const msg = [...new Set(parts.filter(Boolean))].join(' – ') || r.text?.slice(0, 300) || `HTTP ${r.status}`;
  if (r.status === 401) return new CarrierError(`${prefix}: Anmeldung abgelehnt – ShipIT-Benutzer/Passwort prüfen`, { status: 401 });
  if (r.status === 490) return new CarrierError(`${prefix}: GLS-Backend derzeit nicht aktiv (490)`, { status: 490, retryable: true });
  return new CarrierError(`${prefix}: ${msg}`, { status: r.status, messages: [{ message: msg, level: 'error' }] });
}

function decodePrintData(pd) {
  const fmt = String(pd.LabelFormat || '').toUpperCase();
  const buf = Buffer.from(pd.Data || '', 'base64');
  if (fmt === 'ZEBRA' || /^\s*\^XA|\^XA/.test(buf.subarray(0, 200).toString('latin1'))) return { format: 'ZPL', data: buf };
  if (fmt.startsWith('PNG')) return { format: 'PNG', data: buf };
  return { format: 'PDF', data: buf };
}

export async function createShipment(ctx, s, { labelSpec, validateOnly = false } = {}) {
  const body = buildRequest(s, ctx.account, labelSpec);
  const base = root(ctx.account);
  if (validateOnly) {
    const r = await carrierFetch(ctx, 'validate', { method: 'POST', url: `${base}/shipments/validate`, headers: headers(ctx.account), json: { Shipment: body.Shipment } });
    if (!r.ok) { const e = glsError(r, 'GLS-Prüfung'); return { ok: false, messages: e.messages || [{ message: e.message, level: 'error' }] }; }
    const issues = r.json?.validationResult?.Issues || r.json?.Issues || [];
    return { ok: !issues.length || r.json?.success === true, messages: issues.map(i => ({ field: i.Location, message: i.Rule || JSON.stringify(i), level: 'error' })) };
  }
  const r = await carrierFetch(ctx, 'createShipment', { method: 'POST', url: `${base}/shipments`, headers: headers(ctx.account), json: body });
  if (!r.ok) throw glsError(r, 'GLS');
  const cs = r.json?.CreatedShipment || r.json;
  const pdata = cs?.ParcelData || [];
  if (!pdata.length) throw new CarrierError('GLS: Antwort ohne Paketdaten', { status: r.status });
  const parcels = pdata.map(p => ({
    trackingNumber: p.ParcelNumber || p.TrackID,
    routingCode: p.RoutingInfo ? [p.RoutingInfo.HubLocation, p.RoutingInfo.DepotNumber, p.RoutingInfo.Tour].filter(Boolean).join('/') : undefined,
    carrierData: { trackId: p.TrackID, parcelNumber: p.ParcelNumber },
  }));
  const prints = cs.PrintData || [];
  const documents = prints.map((pd, i) => ({ kind: 'label', ...decodePrintData(pd), parcelIndex: prints.length === parcels.length ? i : null }));
  return {
    parcels, documents, warnings: [],
    carrierData: { customerId: cs.CustomerID, pickupLocation: cs.PickupLocation },
  };
}

export async function cancelShipment(ctx, shipment) {
  const base = root(ctx.account);
  const errs = [];
  for (const p of shipment.parcels) {
    const id = p.carrierData?.trackId || p.trackingNumber;
    if (!id) continue;
    const r = await carrierFetch(ctx, 'cancelShipment', { method: 'POST', url: `${base}/shipments/cancel/${encodeURIComponent(id)}`, headers: headers(ctx.account), json: {} });
    const result = r.json?.result || r.json?.Result;
    if (!r.ok || (result && !/CANCELLED|CANCELLATION_PENDING/i.test(result))) errs.push(`${id}: ${result || glsError(r, 'GLS').message}`);
  }
  if (errs.length) throw new CarrierError(`GLS-Storno fehlgeschlagen: ${errs.join('; ')}`);
  return { ok: true };
}

export async function reprint(ctx, shipment, { labelSpec }) {
  const base = root(ctx.account);
  const documents = [];
  for (const [i, p] of shipment.parcels.entries()) {
    const zpl = labelSpec?.type === 'ZPL';
    const r = await carrierFetch(ctx, 'reprintParcel', {
      method: 'POST', url: `${base}/shipments/reprintparcel`, headers: headers(ctx.account),
      json: { TrackID: p.carrierData?.trackId || p.trackingNumber, CreationDate: shipment.shipDate, PrintingOptions: { ReturnLabels: { TemplateSet: zpl ? (labelSpec.dpi >= 300 ? 'ZPL_300' : 'ZPL_200') : 'NONE', LabelFormat: zpl ? 'ZEBRA' : (cfg(ctx.account).pdfFormat || 'PDF') } } },
    });
    if (!r.ok) throw glsError(r, 'GLS-Nachdruck');
    const cs = r.json?.CreatedShipment || r.json;
    for (const pd of cs?.PrintData || []) documents.push({ kind: 'label', ...decodePrintData(pd), parcelIndex: i });
  }
  return { documents };
}

export async function closeDay(ctx, shipments, { date }) {
  const r = await carrierFetch(ctx, 'endOfDay', { method: 'POST', url: `${root(ctx.account)}/shipments/endofday?date=${encodeURIComponent(date)}`, headers: headers(ctx.account), json: {} });
  if (!r.ok) throw glsError(r, 'GLS-Tagesabschluss');
  const reported = (r.json?.Shipments || []).length;
  return { ok: true, results: shipments.map(s => ({ trackingNumber: s.trackingNumbers[0], ok: true })), documents: [], message: `GLS-Tagesabschluss gemeldet (${reported} Sendung(en) im GLS-Tagesbericht)` };
}

export async function testConnection(ctx) {
  const k = cfg(ctx.account);
  const sample = {
    product: 'PARCEL', shipDate: new Date().toISOString().slice(0, 10), reference: 'Verbindungstest',
    consignee: { name1: 'Test', street: 'Teststraße', houseNo: '1', postalCode: '36286', city: 'Neuenstein', country: 'DE' },
    shipper: { country: 'DE' }, parcels: [{ weight: 1 }], services: {},
  };
  const body = buildRequest(sample, ctx.account, { type: 'PDF' });
  const r = await carrierFetch(ctx, 'testConnection', { method: 'POST', url: `${root(ctx.account)}/shipments/validate`, headers: headers(ctx.account), json: { Shipment: body.Shipment } });
  if (r.status === 401) throw glsError(r, 'GLS');
  if (!r.ok && r.status !== 400) throw glsError(r, 'GLS');
  return { ok: true, message: `Verbunden mit ${root(ctx.account)} (Contact-ID ${k.contactId || '–'})` };
}

// ---------------------------------------------------------------------------
// Sendungsstatus und Zustellnachweis (ShipIT Tracking: /tracking/parceldetails, /tracking/parcelpod)
// ---------------------------------------------------------------------------
export function mapGlsStatus(code = '', text = '') {
  const c = String(code).toUpperCase(), t = String(text);
  if (/^DELIVERED/.test(c) || /zugestellt|has been delivered|delivered to/i.test(t)) return 'delivered';
  if (/RETURN|RETOUR/.test(c) || /zurück an|returned/i.test(t)) return 'returned';
  if (/NOTDELIVERED|DAMAGED|CANCEL/.test(c) || /nicht zugestellt|could not be delivered/i.test(t)) return 'exception';
  if (/INDELIVERY|OUT_?FOR_?DELIVERY/.test(c) || /in zustellung|out for delivery/i.test(t)) return 'out-for-delivery';
  if (/PREADVICE|DATA_?RECEIVED/.test(c)) return 'pre-transit';
  if (c) return 'transit';
  return 'unknown';
}

export async function track(ctx, parcels) {
  const base = root(ctx.account);
  const out = [];
  for (const p of parcels) {
    const id = p.carrierData?.trackId || p.trackingNumber;
    const r = await carrierFetch(ctx, 'tracking', { method: 'POST', url: `${base}/tracking/parceldetails`, headers: headers(ctx.account), json: { TrackID: id } });
    if (r.status === 404) { out.push({ trackingNumber: p.trackingNumber, status: 'unknown', events: [] }); continue; }
    if (!r.ok) throw glsError(r, 'GLS-Sendungsstatus');
    const u = r.json?.UnitDetail || {};
    const events = (u.History || []).map(h => ({ time: h.Date, code: h.StatusCode, status: mapGlsStatus(h.StatusCode, h.Description), text: h.Description, location: h.Location || h.LocationCode }))
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));
    const last = events.at(-1);
    const status = last ? last.status : 'pre-transit';
    let pod = null;
    if (status === 'delivered') {
      const d = await carrierFetch(ctx, 'pod', { method: 'POST', url: `${base}/tracking/parcelpod`, headers: headers(ctx.account), json: { TrackID: id } }).catch(() => null);
      const img = d?.ok ? d.json?.PODItem?.ImageData : null;
      if (img) { const buf = Buffer.from(img, 'base64'); pod = { format: buf.subarray(0, 4).toString('latin1') === '%PDF' ? 'PDF' : 'PNG', data: buf }; }
    }
    out.push({ trackingNumber: p.trackingNumber, status, events, deliveredAt: status === 'delivered' ? last.time : null, recipient: u.Signature || u.DeliveredTo || u.ConsigneeName || null, pod });
  }
  return out;
}

export default {
  id: 'gls',
  name: 'GLS',
  color: '#061AB1',
  products: PRODUCTS.map(p => ({ code: p.code, name: p.name, maxWeight: p.maxWeight, zone: 'all' })),
  services: SERVICES,
  accountFields: ACCOUNT_FIELDS,
  consigneeTypes: ['address', 'parcelshop'],
  supportsMultiParcel: true,
  customsFields: null,
  productAllowed: () => true,
  defaultProduct: () => 'PARCEL',
  trackingUrl: (n) => `https://gls-group.com/DE/de/paketverfolgung?match=${encodeURIComponent(n)}`,
  validate, createShipment, cancelShipment, reprint, closeDay, testConnection, buildRequest, track,
};
