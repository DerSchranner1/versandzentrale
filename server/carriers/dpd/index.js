// DPD – zwei Anbindungen je Konto (Schalter „Anbindung“):
//  • online:  DPD Web Services (LoginService 2.0 + ShipmentService 4.4), Etiketten kommen von DPD
//  • offline: eigene Etiketten nach DPD-Paketscheinspezifikation (Routendatenbank, Nummernkreis von DPD),
//             Sendungsdaten beim Tagesabschluss als MPSEXPDATA-Datei an das Depot
import { CarrierError } from '../http.js';
import { needsCustoms } from '../../../shared/countries.js';
import { storeOrders, getAuth, getTrackingData, toXml, tag, tags } from './soap.js';
import { route, routingInfo } from './routing.js';
import { labelModel, renderPdf, renderZpl } from './label.js';
import { buildFile, mpsId } from './mpsexp.js';
import { nextNumber, mod3736, listRanges } from '../../services/numbers.js';
import { q } from '../../db.js';

export const PRODUCTS = [
  { code: 'CL', name: 'DPD Classic', maxWeight: 31.5, online: 'CL', offline: true },
  { code: 'HOME', name: 'DPD Home (Predict, privat)', maxWeight: 31.5, online: 'CL', offline: true, predict: true },
  { code: 'CL_KP', name: 'DPD Kleinpaket', maxWeight: 3, offline: true, maxGirth: 90 },
  { code: 'HOME_KP', name: 'DPD Kleinpaket Home (Predict)', maxWeight: 3, offline: true, predict: true, maxGirth: 90 },
  { code: 'E830', name: 'DPD Express 8:30', maxWeight: 31.5, online: 'E830' },
  { code: 'E10', name: 'DPD Express 10:00', maxWeight: 31.5, online: 'E10' },
  { code: 'E12', name: 'DPD Express 12:00', maxWeight: 31.5, online: 'E12' },
  { code: 'E18', name: 'DPD Express 18:00', maxWeight: 31.5, online: 'E18' },
  { code: 'IE2', name: 'DPD International Express', maxWeight: 31.5, online: 'IE2' },
];

const SERVICE_CODE_DEFAULTS = { CL: '101', HOME: '327', CL_KP: '136', HOME_KP: '328' };

export const SERVICES = [
  { code: 'saturdayDelivery', label: 'Samstagszustellung', type: 'flag', products: ['E830', 'E10', 'E12', 'E18'], help: 'nur Online-Anbindung' },
  { code: 'higherInsurance', label: 'Höherversicherung (Warenwert EUR)', type: 'amount', products: ['CL', 'HOME', 'E830', 'E10', 'E12', 'E18', 'IE2'] },
  { code: 'cod', label: 'Nachnahme', type: 'group', products: ['CL', 'HOME'], help: 'nur Offline-Anbindung (DPD ShipmentService 4.4 nimmt keine Nachnahme mehr an)', fields: [
    { code: 'amount', label: 'Betrag (EUR)', type: 'amount', required: true },
    { code: 'purpose', label: 'Verwendungszweck', type: 'text', max: 35 },
  ] },
];

export const ACCOUNT_FIELDS = [
  { key: 'connection', label: 'Anbindung', type: 'select', options: [['online', 'Online – DPD Web Services (Etikett von DPD)'], ['offline', 'Offline – eigene Etiketten + MPSEXPDATA (DPD-Zertifizierung nötig)']], default: 'online' },
  { key: 'delisId', label: 'DELIS-ID (Benutzer)', type: 'text', help: 'Testsystem: Zugangsdaten von DPD (esolutions.dpd.com)' },
  { key: 'password', label: 'Passwort (nur online)', type: 'password', secret: true },
  { key: 'sendingDepot', label: 'Versanddepot (4-stellig)', type: 'text', pattern: '^\\d{4}$', placeholder: '0163' },
  { key: 'customerNumber', label: 'DPD-Kundennummer', type: 'text' },
  { key: 'messageLanguage', label: 'Sprache der Meldungen', type: 'select', options: [['de_DE', 'Deutsch'], ['en_EN', 'Englisch']], default: 'de_DE' },
  { key: 'endpoint', label: 'Abweichende Web-Service-URL (optional)', type: 'text', placeholder: 'https://public-ws.dpd.com/services' },
  ...['CL', 'HOME', 'CL_KP', 'HOME_KP'].map(p => ({ key: `serviceCode_${p}`, label: `Servicecode ${PRODUCTS.find(x => x.code === p).name}`, type: 'text', default: SERVICE_CODE_DEFAULTS[p], pattern: '^\\d{3}$', group: 'Offline-Etiketten' })),
  { key: 'serviceCode_COD', label: 'Servicecode Classic + Nachnahme', type: 'text', default: '109', pattern: '^\\d{3}$', group: 'Offline-Etiketten', help: 'Servicecodes laut DPD-Vertrag bzw. Routendatenbank (Tabelle SERVICE)' },
  { key: 'serviceCode_HOME_COD', label: 'Servicecode Home + Nachnahme', type: 'text', default: '', pattern: '^\\d{3}$', group: 'Offline-Etiketten' },
  { key: 'predictRule', label: 'Predict: Regelcode im MSG-Satz', type: 'text', default: '904', group: 'Offline-Etiketten' },
  { key: 'logoZpl', label: 'DPD-Logo als ZPL-Grafik (^GFA…, von DPD)', type: 'text', group: 'Offline-Etiketten' },
  { key: 'transferMode', label: 'Datenübertragung', type: 'select', options: [['none', 'manuell (Datei im Tagesabschluss herunterladen)'], ['directory', 'in Verzeichnis schreiben (z. B. für FTP-Client)'], ['command', 'Befehl ausführen (sftp, WinSCP …)']], default: 'none', group: 'Datenübertragung (offline)' },
  { key: 'transferDirectory', label: 'Verzeichnis', type: 'text', group: 'Datenübertragung (offline)' },
  { key: 'transferCommand', label: 'Befehl ({file} = Datei, {sem} = Semaphor-Datei, {name} = Dateiname)', type: 'text', placeholder: 'winscp.com /command "open sftp://user@host/" "put {file}" "put {sem}" "exit"', group: 'Datenübertragung (offline)' },
  { key: 'codAccountHolder', label: 'Kontoinhaber', type: 'text', group: 'Nachnahme (offline)' },
  { key: 'codBankName', label: 'Bank', type: 'text', group: 'Nachnahme (offline)' },
  { key: 'codIban', label: 'IBAN', type: 'text', group: 'Nachnahme (offline)' },
  { key: 'codBic', label: 'BIC', type: 'text', group: 'Nachnahme (offline)' },
];

export function cfg(account) {
  const c = { ...(account.config || {}), ...(account.secrets || {}) };
  c.connection = c.connection === 'offline' ? 'offline' : 'online';
  return c;
}
export const isOffline = (account) => cfg(account).connection === 'offline';

function serviceCode(c, s) {
  const p = s.product;
  if (s.services?.cod) {
    const code = p.startsWith('HOME') ? c.serviceCode_HOME_COD : (c.serviceCode_COD || '109');
    if (!code) throw new CarrierError(`DPD: für ${p} mit Nachnahme ist kein Servicecode eingetragen`);
    return String(code);
  }
  return String(c[`serviceCode_${p}`] || SERVICE_CODE_DEFAULTS[p] || '');
}

// ---------------------------------------------------------------------------
// Prüfung
// ---------------------------------------------------------------------------
export function validate(s, account) {
  const errors = [], warnings = [];
  const c = cfg(account);
  const p = PRODUCTS.find(x => x.code === s.product);
  const k = s.consignee || {};
  if (!p) { errors.push({ field: 'product', message: `Unbekanntes DPD-Produkt ${s.product}` }); return { errors, warnings }; }
  const offline = c.connection === 'offline';
  if (c.connection === 'offline' && !p.offline) errors.push({ field: 'product', message: `${p.name} gibt es nur mit Online-Anbindung` });
  if (c.connection === 'online' && !p.online) errors.push({ field: 'product', message: `${p.name} ist nur in der Offline-Anbindung eingerichtet` });
  if (s.parcels.length > 99) errors.push({ field: 'parcels', message: 'DPD: max. 99 Packstücke je Sendung' });
  s.parcels.forEach((pc, i) => {
    if (pc.weight > p.maxWeight) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: ${p.name} max. ${String(p.maxWeight).replace('.', ',')} kg` });
    if (pc.length && pc.width && pc.height) {
      const d = [pc.length, pc.width, pc.height].sort((a, b) => b - a);
      if (d[0] > 175) errors.push({ field: `parcels.${i}.length`, message: `Packstück ${i + 1}: max. Länge 175 cm` });
      if (d[0] + 2 * (d[1] + d[2]) > 300) errors.push({ field: `parcels.${i}`, message: `Packstück ${i + 1}: Gurtmaß über 300 cm` });
      if (p.maxGirth && d[0] + d[1] + d[2] > p.maxGirth) errors.push({ field: `parcels.${i}`, message: `Packstück ${i + 1}: Kleinpaket max. ${p.maxGirth} cm (L+B+H)` });
    }
  });
  if (k.type === 'locker' || k.type === 'postoffice') errors.push({ field: 'consignee.type', message: 'Packstation/Postfiliale gibt es nur bei DHL – für DPD „PaketShop“ wählen' });
  if (k.type === 'parcelshop') {
    if (!k.parcelShopId) errors.push({ field: 'consignee.parcelShopId', message: 'Pickup-Paketshop-ID fehlt' });
    if (c.connection === 'offline') errors.push({ field: 'consignee.type', message: 'Paketshop-Zustellung ist nur mit Online-Anbindung eingerichtet' });
    if (!k.email && !k.phone) errors.push({ field: 'consignee.email', message: 'Für Paketshop-Zustellung E-Mail oder Mobilnummer angeben' });
  } else if (!k.street) errors.push({ field: 'consignee.street', message: 'Straße fehlt' });
  if (p.predict && !k.email && !k.phone) errors.push({ field: 'consignee.email', message: 'DPD Predict braucht E-Mail oder Mobilnummer des Empfängers' });
  for (const [f, n] of [['name1', 35], ['name2', 35], ['street', 35], ['city', 35]]) {
    if (k[f] && String(k[f]).length > n) warnings.push({ field: `consignee.${f}`, message: `${f} wird auf ${n} Zeichen gekürzt` });
  }
  if (k.houseNo && String(k.houseNo).length > 8) warnings.push({ field: 'consignee.houseNo', message: 'Hausnummer max. 8 Zeichen' });
  const sv = s.services || {};
  if (sv.cod && c.connection === 'online') errors.push({ field: 'services.cod', message: 'Nachnahme geht bei DPD nur über die Offline-Anbindung (Web Service 4.4 ohne Nachnahme)' });
  if (sv.cod && !(Number(sv.cod.amount) > 0)) errors.push({ field: 'services.cod.amount', message: 'Nachnahmebetrag fehlt' });
  if (sv.cod && Number(sv.cod.amount) > 3500) errors.push({ field: 'services.cod.amount', message: 'Nachnahme max. 3.500 EUR' });
  if (sv.cod && c.connection === 'offline' && !c.codIban) errors.push({ field: 'services.cod', message: 'Für Nachnahme IBAN im DPD-Konto eintragen' });
  if (sv.saturdayDelivery && c.connection === 'offline') errors.push({ field: 'services.saturdayDelivery', message: 'Samstagszustellung nur mit Online-Anbindung' });
  if (sv.higherInsurance && Number(sv.higherInsurance) > 13000) errors.push({ field: 'services.higherInsurance', message: 'Höherversicherung max. 13.000 EUR' });
  if (needsCustoms(s.shipper?.country, k.country)) {
    if (c.connection === 'offline') errors.push({ field: 'consignee.country', message: 'Zollsendungen (Nicht-EU) sind in der Offline-Anbindung nicht eingerichtet – Online-Konto verwenden' });
    else warnings.push({ field: 'customs', message: 'DPD-Zolldaten (international) werden noch nicht übertragen – Handelsrechnung beilegen' });
  }
  if (offline) {
    if (!/^\d{4}$/.test(String(c.sendingDepot || ''))) errors.push({ field: 'account', message: 'DPD-Konto: Versanddepot (4-stellig) fehlt' });
    if (!c.delisId) errors.push({ field: 'account', message: 'DPD-Konto: DELIS-ID fehlt' });
    if (!routingInfo()) errors.push({ field: 'account', message: 'DPD-Routendatenbank ist nicht importiert (Einstellungen → DPD-Routendatenbank)' });
    else if (routingInfo().expired) warnings.push({ field: 'account', message: `DPD-Routendatenbank ist abgelaufen (${routingInfo().expiration}) – aktuelle Version importieren` });
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Online: ShipmentService 4.4
// ---------------------------------------------------------------------------
function address(a, typeOverride) {
  return {
    addressType: typeOverride || (a.company || a.name2 ? 'COM' : 'PRV'),
    name1: String(a.name1 || '').slice(0, 35), name2: String(a.name2 || '').slice(0, 35),
    street: String(a.street || '').slice(0, 35), houseNo: String(a.houseNo || '').slice(0, 8),
    state: a.state, country: String(a.country || 'DE').toUpperCase(), zipCode: String(a.postalCode || '').replace(/\s/g, '').slice(0, 9), city: String(a.city || '').slice(0, 35),
    customerNumber: a.customerNo, contact: String(a.contact || a.name3 || '').slice(0, 35), phone: a.phone, email: a.email, comment: String(a.addressExtra || '').slice(0, 70),
  };
}

export function buildRequest(s, account, labelSpec = {}) {
  const c = cfg(account);
  const p = PRODUCTS.find(x => x.code === s.product);
  const k = s.consignee;
  const sh = s.coverAddress || s.shipper;
  const notify = { channel: k.email ? 1 : 3, value: k.email || k.phone, language: (k.country || 'DE').toUpperCase() };
  const order = {
    generalShipmentData: {
      identificationNumber: s.reference, sendingDepot: c.sendingDepot, product: p.online,
      mpsCustomerReferenceNumber1: s.reference, mpsCustomerReferenceNumber2: s.reference2,
      sender: { ...address(sh, 'COM'), customerNumber: c.customerNumber },
      recipient: address(k),
    },
    parcels: s.parcels.map((pc, i) => ({
      customerReferenceNumber1: pc.reference || s.reference, customerReferenceNumber2: s.reference2,
      weight: Math.max(1, Math.round((Number(pc.weight) || 0) * 100)), // Einheit 10 g
      volume: pc.length && pc.width && pc.height ? [pc.length, pc.width, pc.height].map(v => String(Math.round(v)).padStart(3, '0')).join('') : undefined,
      content: pc.content,
      higherInsurance: s.services?.higherInsurance && i === 0 ? { amount: Math.round(Number(s.services.higherInsurance) * 100), currency: 'EUR' } : undefined,
    })),
    productAndServiceData: {
      orderType: 'consignment',
      saturdayDelivery: s.services?.saturdayDelivery ? 'true' : undefined,
      parcelShopDelivery: k.type === 'parcelshop' ? { parcelShopId: k.parcelShopId, parcelShopNotification: notify } : undefined,
      predict: p.predict && k.type !== 'parcelshop' ? notify : undefined,
    },
  };
  const zpl = labelSpec.type === 'ZPL';
  const printOptions = { printOption: { outputFormat: zpl ? 'ZPL' : 'PDF', paperFormat: 'A6' }, splitByParcel: 'true' };
  return { order, printOptions, xml: toXml({ order }) };
}

async function createOnline(ctx, s, { labelSpec }) {
  const c = cfg(ctx.account);
  if (!c.delisId || !c.password) throw new CarrierError('DPD-Konto: DELIS-ID und Passwort eintragen');
  const req = buildRequest(s, ctx.account, labelSpec);
  const text = await storeOrders(ctx, c, req.xml, req.printOptions);
  const resp = tags(text, 'shipmentResponses')[0] || '';
  const faults = tags(resp, 'faults').map(f => ({ message: `${tag(f, 'message') || ''}${tag(f, 'faultCode') ? ` (${tag(f, 'faultCode')})` : ''}`, level: 'error' }));
  const infos = tags(resp, 'parcelInformation');
  if (!infos.length) throw new CarrierError(`DPD: ${faults.map(f => f.message).join('; ') || 'keine Paketnummer erhalten'}`, { messages: faults });
  const fmtOf = (o) => /ZPL/i.test(tag(o, 'format') || '') ? 'ZPL' : 'PDF';
  const documents = [];
  const parcels = infos.map((pi, i) => {
    const out = tags(pi, 'output')[0];
    if (out && tag(out, 'content')) documents.push({ kind: 'label', format: fmtOf(out), data: Buffer.from(tag(out, 'content'), 'base64'), parcelIndex: i });
    return { trackingNumber: tag(pi, 'parcelLabelNumber'), carrierData: { dpdReference: tag(pi, 'dpdReference') } };
  });
  if (!documents.length) {
    const out = tags(text, 'output').find(o => tag(o, 'content'));
    if (out) documents.push({ kind: 'label', format: fmtOf(out), data: Buffer.from(tag(out, 'content'), 'base64'), parcelIndex: null });
  }
  return { parcels, documents, warnings: faults.map(f => ({ ...f, level: 'warning' })), carrierData: { connection: 'online', mpsId: tag(resp, 'mpsId') } };
}

// ---------------------------------------------------------------------------
// Offline: eigene Etiketten
// ---------------------------------------------------------------------------
const isTest = (account) => account.mode !== 'production';

function render(models, labelSpec) {
  if (labelSpec?.type === 'ZPL') return models.map((m, i) => ({ kind: 'label', format: 'ZPL', data: renderZpl([m], labelSpec.dpi || 203), parcelIndex: i }));
  return models.map((m, i) => ({ kind: 'label', format: 'PDF', data: renderPdf([m]), parcelIndex: i }));
}

function countryNum(a2) {
  return q.get('SELECT num FROM dpd_countries WHERE a2 = ?', String(a2 || 'DE').toUpperCase())?.num || '';
}

async function createOffline(ctx, s, { labelSpec, trackingNumbers } = {}) {
  const account = ctx.account;
  const c = cfg(account);
  if (!/^\d{4}$/.test(String(c.sendingDepot || ''))) throw new CarrierError('DPD-Konto: Versanddepot (4-stellig) fehlt');
  const code = serviceCode(c, s);
  const r = route({ sendingDepot: c.sendingDepot, serviceCode: code, country: s.consignee.country, postalCode: s.consignee.postalCode });
  const numbers = s.parcels.map((_, i) => {
    if (trackingNumbers?.[i]) return trackingNumbers[i];
    const n = nextNumber(account.id, 'DPD Paketnummern');
    const no = `${n.prefix}${n.padded}`;
    if (!/^\d{14}$/.test(no)) throw new CarrierError(`DPD-Nummernkreis liefert „${no}“ – erwartet 14 Ziffern (Präfix + laufende Nummer)`);
    return no;
  });
  const origin = `${new Date().toISOString().slice(0, 10)} · versandzentrale · Route ${r.version || ''}${isTest(account) ? ' · TEST' : ''}`;
  const models = s.parcels.map((pc, i) => labelModel({ s, account, route: r, parcel: pc, index: i + 1, count: s.parcels.length, parcelNo: numbers[i], serviceCode: code, origin, test: isTest(account) }));
  const warnings = [];
  if (r.ambiguous) warnings.push({ message: 'DPD-Routendatenbank liefert mehrere Routen – erste verwendet', level: 'warning' });
  if (routingInfo()?.expired) warnings.push({ message: 'DPD-Routendatenbank ist abgelaufen – bitte aktualisieren', level: 'warning' });
  const routeData = { dDepot: r.dDepot, oSort: r.oSort, dSort: r.dSort, lot: r.lot, version: r.version, barcodeId: r.barcodeId, serviceText: r.serviceText, serviceMark: r.serviceMark, countryNum: r.countryNum, countryA2: r.countryA2, groupingPriority: r.groupingPriority };
  return {
    parcels: numbers.map((no, i) => ({ trackingNumber: no, routingCode: `${r.countryA2}-${r.dDepot} ${r.dSort || ''}`.trim(), carrierData: { check: mod3736(no), barcode: models[i].barcode.data.slice(1) } })),
    documents: render(models, labelSpec),
    warnings,
    carrierData: { connection: 'offline', serviceCode: code, route: routeData, mpsId: mpsId(numbers[0], s.shipDate), shipperCountryNum: countryNum((s.coverAddress || s.shipper).country), test: isTest(account) },
  };
}

export async function createShipment(ctx, s, opts = {}) {
  if (opts.validateOnly) return { ok: true, messages: [] };
  return isOffline(ctx.account) ? createOffline(ctx, s, opts) : createOnline(ctx, s, opts);
}

export async function cancelShipment(ctx, shipment) {
  // DPD berechnet nur übergebene (gescannte) Pakete; offline fehlen stornierte Sendungen einfach in der MPSEXPDATA-Datei.
  if (shipment.dayCloseId) throw new CarrierError('Sendung ist bereits im Tagesabschluss an DPD übertragen – Storno bitte beim Depot melden');
  return { ok: true, message: isOffline(ctx.account) ? 'Paketnummer verworfen' : 'DPD hat keine Storno-Schnittstelle: Paket einfach nicht übergeben' };
}

export async function reprint(ctx, shipment, { labelSpec }) {
  if (!isOffline(ctx.account)) return null; // online: gespeicherte Etiketten
  const cd = shipment.carrierData || {};
  if (!cd.route) throw new CarrierError('Keine Routendaten gespeichert – Etikett kann nicht neu erzeugt werden');
  const r = { ...cd.route, sendingDepotInfo: q.get('SELECT * FROM dpd_depots WHERE depot = ?', String(cfg(ctx.account).sendingDepot)) };
  const s = { ...shipment, coverAddress: shipment.coverAddress };
  const origin = `${shipment.shipDate} · versandzentrale · Route ${r.version || ''} · Nachdruck${cd.test ? ' · TEST' : ''}`;
  const models = shipment.parcels.map((pc, i) => labelModel({ s, account: ctx.account, route: r, parcel: pc, index: i + 1, count: shipment.parcels.length, parcelNo: pc.trackingNumber, serviceCode: cd.serviceCode, origin, test: cd.test }));
  return { documents: render(models, labelSpec) };
}

/** Tagesabschluss: online nur lokale Liste; offline zusätzlich MPSEXPDATA-Datei für die Übertragung */
export async function closeDay(ctx, shipments) {
  if (!isOffline(ctx.account)) return { ok: true, results: shipments.map(s => ({ trackingNumber: s.trackingNumbers[0], ok: true })), documents: [], message: `${shipments.length} Sendung(en) – DPD-Abholung mit Ladeliste übergeben` };
  const c = cfg(ctx.account);
  const offline = shipments.filter(s => s.carrierData?.connection === 'offline');
  const seq = Number(q.get("SELECT COUNT(*) AS n FROM transfers WHERE carrier_account_id = ?", ctx.account.id).n) + 1;
  const file = buildFile({
    delisId: c.delisId, depot: c.sendingDepot, customerNo: c.customerNumber, user: c.delisId, seq,
    shipments: offline.map(s => ({
      mpsId: s.carrierData.mpsId, shipDate: s.shipDate, reference: s.reference, reference2: s.reference2, serviceCode: s.carrierData.serviceCode,
      shipper: s.coverAddress || s.shipper, consignee: s.consignee, shipperCountryNum: s.carrierData.shipperCountryNum, consigneeCountryNum: s.carrierData.route?.countryNum,
      route: s.carrierData.route, parcels: s.parcels.map(p => ({ parcelNo: p.trackingNumber, weight: p.weight, length: p.length, width: p.width, height: p.height, reference: p.reference })),
      cod: s.services?.cod ? { amount: s.services.cod.amount, currency: 'EUR', purpose: s.services.cod.purpose || s.reference, iban: c.codIban, bic: c.codBic, accountHolder: c.codAccountHolder, bankName: c.codBankName } : null,
      insurance: s.services?.higherInsurance ? { amount: s.services.higherInsurance, currency: 'EUR', content: s.parcels[0]?.content } : null,
      predict: PRODUCTS.find(p => p.code === s.product)?.predict ? { email: s.consignee.email, phone: s.consignee.phone, language: (s.consignee.country || 'DE').toUpperCase(), rule: c.predictRule } : null,
    })),
  });
  return {
    ok: true, results: shipments.map(s => ({ trackingNumber: s.trackingNumbers[0], ok: true })), documents: [],
    transfers: offline.length ? [{ filename: file.filename, content: file.content, semaphore: true }] : [],
    message: `${offline.length} Sendung(en) in ${file.filename}`,
  };
}

export async function testConnection(ctx) {
  const c = cfg(ctx.account);
  if (c.connection === 'offline') {
    const info = routingInfo();
    const ranges = listRanges(ctx.account.id).filter(r => r.active);
    const left = ranges.reduce((a, r) => a + r.remaining, 0);
    const problems = [];
    if (!info) problems.push('Routendatenbank fehlt');
    else if (info.expired) problems.push(`Routendatenbank abgelaufen (${info.expiration})`);
    if (!left) problems.push('kein freier Nummernkreis');
    if (info && c.sendingDepot && !q.get('SELECT depot FROM dpd_depots WHERE depot = ?', String(c.sendingDepot))) problems.push(`Depot ${c.sendingDepot} nicht in der Routendatenbank`);
    return problems.length ? { ok: false, message: `Offline-Betrieb noch nicht bereit: ${problems.join(', ')}` } : { ok: true, message: `Offline bereit – Route ${info.version}, noch ${left.toLocaleString('de-DE')} Paketnummern` };
  }
  try {
    const a = await getAuth(ctx, c, { force: true });
    return { ok: true, message: `Anmeldung erfolgreich (Depot ${a.depot || '–'})` };
  } catch (e) { return { ok: false, message: e.message }; }
}

// ---------------------------------------------------------------------------
// Sendungsstatus (POD) über ParcelLifeCycleService – nur online-Zugangsdaten
// ---------------------------------------------------------------------------
export function mapDpdStatus(code = '', text = '') {
  const c = String(code).toUpperCase();
  if (/DELIVERED/.test(c) || /zugestellt/i.test(text)) return 'delivered';
  if (/RETURN/.test(c)) return 'returned';
  if (/COURIER|OUT_FOR_DELIVERY|IN_DELIVERY/.test(c) || /in zustellung/i.test(text)) return 'out-for-delivery';
  if (/PROBLEM|NOT_DELIVERED|EXCEPTION/.test(c)) return 'exception';
  if (/DATA|ORDER_RECEIVED|PICKUP_ORDER/.test(c)) return 'pre-transit';
  return c ? 'transit' : 'unknown';
}

export async function track(ctx, parcels) {
  const c = cfg(ctx.account);
  if (!c.delisId || !c.password) throw new CarrierError('DPD-Status: DELIS-ID und Passwort im Konto eintragen (auch bei Offline-Anbindung)');
  const out = [];
  for (const p of parcels) {
    const n = p.trackingNumber;
    const text = await getTrackingData(ctx, c, n);
    const events = tags(text, 'statusInfo').map(si => {
      const code = tag(si, 'status');
      const label = tag(tags(si, 'description')[0] || '', 'text') || tag(tags(si, 'label')[0] || '', 'content') || code;
      return { code, text: label, status: mapDpdStatus(code, label), location: tag(tags(si, 'location')[0] || '', 'content') || null,
        time: dpdDate(tag(tags(si, 'date')[0] || '', 'content') || tag(si, 'date')), reached: tag(si, 'statusHasBeenReached') !== 'false' };
    }).filter(e => e.reached && e.time);
    const last = events.at(-1);
    out.push({ trackingNumber: n, events, status: last?.status || 'unknown', deliveredAt: last?.status === 'delivered' ? last.time : null, recipient: tag(text, 'receiverName') || null });
  }
  return out;
}

function dpdDate(s) {
  if (!s) return null;
  const m = String(s).match(/(\d{2})\.(\d{2})\.(\d{4}),?\s*(\d{2}):(\d{2})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:00`;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export default {
  id: 'dpd',
  name: 'DPD',
  color: '#DC0032',
  products: PRODUCTS.map(p => ({ code: p.code, name: p.name, maxWeight: p.maxWeight, online: !!p.online, offline: !!p.offline })),
  services: SERVICES,
  accountFields: ACCOUNT_FIELDS,
  consigneeTypes: ['address', 'parcelshop'],
  supportsMultiParcel: true,
  customsFields: null,
  productAllowed: (code, country, account) => {
    const p = PRODUCTS.find(x => x.code === code);
    if (!p) return false;
    if (account && (isOffline(account) ? !p.offline : !p.online)) return false;
    if (code === 'IE2') return country !== 'DE';
    if (code.startsWith('E')) return country === 'DE';
    if (code.endsWith('_KP')) return country === 'DE';
    return true;
  },
  defaultProduct: () => 'CL',
  trackingUrl: (n) => `https://tracking.dpd.de/status/de_DE/parcel/${encodeURIComponent(n)}`,
  /** Offline-Konten erzeugen Etiketten lokal – auch im Simulationsmodus (dann als Testetikett) */
  localLabels: (account) => isOffline(account),
  validate, createShipment, cancelShipment, reprint, closeDay, testConnection, buildRequest, track,
};
