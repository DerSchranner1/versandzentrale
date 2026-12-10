// DHL Paket – Parcel DE Shipping API v2 (Post & Paket Deutschland)
// Doku: https://developer.dhl.com/api-reference/parcel-de-shipping-post-parcel-germany-v2
import { TRANSFER_FIELDS } from '../transfer-fields.js';
import { carrierFetch, CarrierError } from '../http.js';
import { toIso3, needsCustoms, EU } from '../../../shared/countries.js';
import { cut } from '../../../shared/address.js';
import { config } from '../../config.js';
import { offlineNotReady, offlineStatus } from './offline.js';
import { q } from '../../db.js';

const isOffline = (account) => account?.config?.connection === 'offline';

const URLS = {
  production: { api: 'https://api-eu.dhl.com/parcel/de/shipping/v2', auth: 'https://api-eu.dhl.com/parcel/de/account/auth/ropc/v1/token' },
  sandbox: { api: 'https://api-sandbox.dhl.com/parcel/de/shipping/v2', auth: 'https://api-sandbox.dhl.com/parcel/de/account/auth/ropc/v1/token' },
};

const SANDBOX = { gkpUser: 'user-valid', gkpPassword: 'SandboxPasswort2023!', ekp: '3333333333' };

export const PRODUCTS = [
  { code: 'V01PAK', name: 'DHL Paket', procedure: '01', zone: 'domestic', maxWeight: 31.5 },
  { code: 'V62KP', name: 'DHL Kleinpaket', procedure: '62', zone: 'domestic', maxWeight: 1, maxDims: [35, 25, 8] },
  { code: 'V53WPAK', name: 'DHL Paket International', procedure: '53', zone: 'international', maxWeight: 31.5 },
  { code: 'V54EPAK', name: 'DHL Europaket (B2B)', procedure: '54', zone: 'europe', maxWeight: 31.5 },
  { code: 'V66WPI', name: 'Warenpost International', procedure: '66', zone: 'international', maxWeight: 1 },
];

const NAT = ['V01PAK'];
const INTL = ['V53WPAK', 'V54EPAK', 'V66WPI'];

export const SERVICES = [
  { code: 'preferredNeighbour', label: 'Wunschnachbar', type: 'text', max: 100, products: NAT, placeholder: 'Name und Anschrift des Nachbarn' },
  { code: 'preferredLocation', label: 'Wunschablageort', type: 'text', max: 100, products: NAT, placeholder: 'z. B. Garage' },
  { code: 'preferredDay', label: 'Wunschtag', type: 'date', products: NAT },
  { code: 'noNeighbourDelivery', label: 'Keine Nachbarschaftszustellung', type: 'flag', products: NAT },
  { code: 'namedPersonOnly', label: 'Persönliche Übergabe', type: 'flag', products: NAT },
  { code: 'signedForByRecipient', label: 'Empfängerunterschrift', type: 'flag', products: NAT },
  { code: 'visualCheckOfAge', label: 'Alterssichtprüfung', type: 'select', options: [['A16', 'ab 16 Jahren'], ['A18', 'ab 18 Jahren']], products: NAT },
  { code: 'identCheck', label: 'Ident-Check', type: 'group', products: NAT, fields: [
    { code: 'firstName', label: 'Vorname', type: 'text', max: 35, required: true },
    { code: 'lastName', label: 'Nachname', type: 'text', max: 35, required: true },
    { code: 'dateOfBirth', label: 'Geburtsdatum', type: 'date' },
    { code: 'minimumAge', label: 'Mindestalter', type: 'select', options: [['', '–'], ['A16', '16'], ['A18', '18']] },
  ] },
  { code: 'cashOnDelivery', label: 'Nachnahme', type: 'group', products: NAT, fields: [
    { code: 'amount', label: 'Betrag (EUR)', type: 'amount', required: true },
    { code: 'transferNote1', label: 'Verwendungszweck', type: 'text', max: 35 },
    { code: 'transferNote2', label: 'Verwendungszweck 2', type: 'text', max: 35 },
  ], help: 'Bankverbindung kommt aus dem Frachtführer-Konto' },
  { code: 'additionalInsurance', label: 'Transportversicherung (Warenwert EUR)', type: 'amount', products: ['V01PAK', 'V53WPAK', 'V54EPAK'] },
  { code: 'bulkyGoods', label: 'Sperrgut', type: 'flag', products: ['V01PAK', 'V53WPAK'] },
  { code: 'dhlRetoure', label: 'Retourenbeileger (DHL Retoure)', type: 'flag', products: NAT, help: 'Retouren-Abrechnungsnummer im Konto hinterlegen' },
  { code: 'parcelOutletRouting', label: 'Filialrouting (E-Mail für Benachrichtigung)', type: 'text', max: 80, products: NAT },
  { code: 'premium', label: 'Premium', type: 'flag', products: INTL },
  { code: 'endorsement', label: 'Vorausverfügung bei Unzustellbarkeit', type: 'select', options: [['RETURN', 'Rücksendung'], ['ABANDON', 'Preisgabe']], products: ['V53WPAK', 'V66WPI'] },
  { code: 'closestDropPoint', label: 'Closest Drop Point (Zustellung an Abholort)', type: 'flag', products: ['V53WPAK'] },
  { code: 'postalDeliveryDutyPaid', label: 'Postal Delivered Duty Paid (DDP)', type: 'flag', products: ['V53WPAK'] },
  { code: 'goGreenPlus', label: 'GoGreen Plus', type: 'flag', products: ['V01PAK', 'V62KP', 'V53WPAK', 'V54EPAK', 'V66WPI'] },
];

export const PRINT_FORMATS = [
  ['A4', 'A4 Normalpapier (Laser)'],
  ['910-300-600', '910-300-600 Thermo 103×199 Faltband'],
  ['910-300-610', '910-300-610 Thermo 103×199 Rolle'],
  ['910-300-700', '910-300-700 Laser Bogen 105×208'],
  ['910-300-700-oz', '910-300-700 Laser 105×208 ohne Zusatzetiketten'],
  ['910-300-710', '910-300-710 Laser Bogen 103×208'],
  ['910-300-300', '910-300-300 Laser Bogen 105×148'],
  ['910-300-300-oz', '910-300-300 Laser 105×148 ohne Zusatzetiketten'],
  ['910-300-400', '910-300-400 Thermo 105×150 Faltband'],
  ['910-300-410', '910-300-410 Thermo 103×150 Rolle'],
  ['100x70mm', '100×70 mm (nur Kleinpaket/Warenpost)'],
];

export const ACCOUNT_FIELDS = [
  { key: 'connection', label: 'Anbindung', type: 'select', options: [['online', 'Online – Parcel DE Shipping API'], ['offline', 'Offline – eigene Etiketten + EDI (in Vorbereitung)']], default: 'online' },
  { key: 'apiKey', label: 'API-Key (developer.dhl.com, „Client ID“)', type: 'password', secret: true, required: { mode: ['sandbox', 'production'], connection: ['online'] } },
  { key: 'apiSecret', label: 'API-Secret (für OAuth)', type: 'password', secret: true, required: { mode: ['sandbox', 'production'], connection: ['online'], authMode: ['oauth'] } },
  { key: 'authMode', label: 'Anmeldung', type: 'select', options: [['oauth', 'OAuth 2.0 (empfohlen)'], ['basic', 'Basic Auth + API-Key']], default: 'oauth' },
  { key: 'gkpUser', label: 'Benutzer Geschäftskundenportal (GKP)', type: 'text', required: { mode: ['production'], connection: ['online'] }, help: 'Pflicht im Produktivbetrieb; Testumgebung: leer lassen → user-valid' },
  { key: 'gkpPassword', label: 'Passwort GKP', type: 'password', secret: true, required: { mode: ['production'], connection: ['online'] } },
  { key: 'ekp', label: 'EKP (10-stellige Kundennummer)', type: 'text', pattern: '^\\d{10}$', required: { mode: ['production'] }, help: 'Pflicht im Produktivbetrieb; Testumgebung: 3333333333' },
  { key: 'participation', label: 'Teilnahme (Standard)', type: 'text', default: '01', pattern: '^\\w{2}$' },
  ...PRODUCTS.map(p => ({ key: `billing_${p.code}`, label: `Abrechnungsnummer ${p.name} (optional)`, type: 'text', pattern: '^\\d{10}\\w{2}\\w{2}$', help: `Sonst EKP + ${p.procedure} + Teilnahme`, group: 'Abrechnungsnummern' })),
  { key: 'retoureBillingNumber', label: 'Abrechnungsnummer Retoure (Verfahren 07)', type: 'text', group: 'Abrechnungsnummern' },
  { key: 'profile', label: 'Benutzergruppe/Profil', type: 'text', default: 'STANDARD_GRUPPENPROFIL' },
  { key: 'shipperRef', label: 'Absenderreferenz aus dem GKP (optional, statt Absenderadresse)', type: 'text' },
  { key: 'printFormatZpl', label: 'Etikettenformat Thermodrucker (ZPL)', type: 'select', options: PRINT_FORMATS, default: '910-300-610', group: 'Etiketten' },
  { key: 'printFormatPdf', label: 'Etikettenformat PDF', type: 'select', options: PRINT_FORMATS, default: '910-300-700', group: 'Etiketten' },
  { key: 'retourePrintFormat', label: 'Format Retourenetikett', type: 'select', options: [['', 'wie Versandetikett'], ...PRINT_FORMATS], default: '', group: 'Etiketten' },
  { key: 'combine', label: 'Dokumente zusammenfassen (Label + Retoure + Zoll)', type: 'checkbox', default: true, group: 'Etiketten' },
  { key: 'mustEncode', label: 'Nur leitcodierbare Adressen akzeptieren', type: 'checkbox', default: false },
  { key: 'trackingApiKey', label: 'API-Key „Shipment Tracking – Unified“ (leer = wie oben)', type: 'password', secret: true, group: 'Sendungsstatus (POD)' },
  { key: 'trackingDailyLimit', label: 'Abfragen je Tag (Kontingent laut developer.dhl.com)', type: 'text', default: '250', pattern: '^\\d+$', group: 'Sendungsstatus (POD)' },
  // Offline (in Vorbereitung): Übertragung der Sendungsdaten an DHL
  ...TRANSFER_FIELDS.map(f => ({ ...f, when: { ...f.when, connection: ['offline'] } })),
  { key: 'codAccountHolder', label: 'Nachnahme: Kontoinhaber', type: 'text', group: 'Nachnahme' },
  { key: 'codIban', label: 'Nachnahme: IBAN', type: 'text', group: 'Nachnahme' },
  { key: 'codBic', label: 'Nachnahme: BIC', type: 'text', group: 'Nachnahme' },
];

function cfg(account) {
  const c = { ...(account.config || {}), ...(account.secrets || {}) };
  if (account.mode === 'sandbox') {
    for (const [k, v] of Object.entries(SANDBOX)) if (!c[k]) c[k] = v;
  }
  c.profile = c.profile || 'STANDARD_GRUPPENPROFIL';
  c.participation = c.participation || '01';
  c.authMode = c.authMode || 'oauth';
  return c;
}

function urls(account) {
  const u = { ...URLS[account.mode === 'production' ? 'production' : 'sandbox'] };
  if (config.dhlBaseUrl) u.api = config.dhlBaseUrl;
  if (config.dhlAuthUrl) u.auth = config.dhlAuthUrl;
  return u;
}

export function billingNumber(account, productCode) {
  const c = cfg(account);
  if (c[`billing_${productCode}`]) return String(c[`billing_${productCode}`]).trim();
  const p = PRODUCTS.find(x => x.code === productCode);
  if (!c.ekp || !p) return null;
  return `${String(c.ekp).trim()}${p.procedure}${c.participation}`;
}

function productAllowed(p, country) {
  if (p.zone === 'domestic') return country === 'DE';
  if (country === 'DE') return false;
  if (p.zone === 'europe') return EU.has(country) || ['CH', 'NO', 'LI', 'GB'].includes(country);
  return true;
}

// ---------------------------------------------------------------------------
// Prüfung vor dem Senden (lokal, damit Fehler früh und verständlich auffallen)
// ---------------------------------------------------------------------------
export function validate(s, account) {
  const errors = [], warnings = [];
  const p = PRODUCTS.find(x => x.code === s.product);
  const c = s.consignee || {};
  if (!p) { errors.push({ field: 'product', message: `Unbekanntes DHL-Produkt ${s.product}` }); return { errors, warnings }; }
  if (!productAllowed(p, c.country)) errors.push({ field: 'product', message: `${p.name} ist für Zielland ${c.country} nicht möglich` });
  s.parcels.forEach((pc, i) => {
    if (pc.weight > p.maxWeight) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: ${p.name} max. ${String(p.maxWeight).replace('.', ',')} kg` });
    if (p.maxDims && pc.length && pc.width && pc.height) {
      const d = [pc.length, pc.width, pc.height].sort((a, b) => b - a), m = p.maxDims;
      if (d[0] > m[0] || d[1] > m[1] || d[2] > m[2]) errors.push({ field: `parcels.${i}`, message: `Packstück ${i + 1}: ${p.name} max. ${m.join(' × ')} cm` });
    }
  });
  if (s.parcels.length > 30) errors.push({ field: 'parcels', message: 'DHL: max. 30 Packstücke je Auftrag' });
  if (c.type === 'locker') {
    if (!/^\d{3}$/.test(String(c.lockerId || '')) || +c.lockerId < 100) errors.push({ field: 'consignee.lockerId', message: 'Packstation-Nummer muss 100–999 sein' });
    if (!/^\d{6,10}$/.test(String(c.postNumber || ''))) errors.push({ field: 'consignee.postNumber', message: 'Postnummer (6–10 Ziffern) fehlt' });
    if (c.country !== 'DE') errors.push({ field: 'consignee.country', message: 'Packstation nur in Deutschland' });
  } else if (c.type === 'postoffice') {
    if (!(+c.retailId >= 401 && +c.retailId <= 999)) errors.push({ field: 'consignee.retailId', message: 'Filialnummer muss 401–999 sein' });
    if (!c.postNumber && !c.email) errors.push({ field: 'consignee.postNumber', message: 'Postnummer oder E-Mail des Empfängers nötig' });
  } else if (c.type === 'parcelshop') {
    errors.push({ field: 'consignee.type', message: 'PaketShop-Adressierung ist bei DHL nicht möglich – Postfiliale wählen' });
  } else if (c.country === 'DE' && !c.houseNo) {
    warnings.push({ field: 'consignee.houseNo', message: 'Ohne Hausnummer ist die Adresse ggf. nicht leitcodierbar' });
  }
  for (const [f, n] of [['name1', 50], ['name2', 50], ['name3', 50], ['street', 50], ['city', 40]]) {
    if (c[f] && String(c[f]).length > n) warnings.push({ field: `consignee.${f}`, message: `${f} wird auf ${n} Zeichen gekürzt` });
  }
  const sv = s.services || {};
  for (const code of Object.keys(sv)) {
    const def = SERVICES.find(x => x.code === code);
    if (!def) { errors.push({ field: `services.${code}`, message: `Unbekannter DHL-Service ${code}` }); continue; }
    if (!def.products.includes(s.product)) errors.push({ field: `services.${code}`, message: `${def.label} ist bei ${p.name} nicht buchbar` });
  }
  if (sv.preferredNeighbour && sv.noNeighbourDelivery) errors.push({ field: 'services.preferredNeighbour', message: 'Wunschnachbar und „Keine Nachbarschaftszustellung“ schließen sich aus' });
  if (sv.namedPersonOnly && (sv.preferredNeighbour || sv.preferredLocation)) errors.push({ field: 'services.namedPersonOnly', message: 'Persönliche Übergabe verträgt sich nicht mit Wunschnachbar/-ablageort' });
  if (sv.identCheck && (!sv.identCheck.firstName || !sv.identCheck.lastName)) errors.push({ field: 'services.identCheck', message: 'Ident-Check: Vor- und Nachname nötig' });
  if (sv.cashOnDelivery) {
    const k = cfg(account);
    if (!(Number(sv.cashOnDelivery.amount) > 0)) errors.push({ field: 'services.cashOnDelivery.amount', message: 'Nachnahmebetrag fehlt' });
    if (!k.codIban || !k.codAccountHolder) errors.push({ field: 'services.cashOnDelivery', message: 'Für Nachnahme Kontoinhaber und IBAN im DHL-Konto hinterlegen' });
  }
  if (sv.dhlRetoure && !cfg(account).retoureBillingNumber) errors.push({ field: 'services.dhlRetoure', message: 'Retouren-Abrechnungsnummer im DHL-Konto fehlt' });
  if (!billingNumber(account, s.product) && account.mode !== 'simulation') errors.push({ field: 'carrierAccountId', message: `Keine Abrechnungsnummer für ${p.name} (EKP im Konto hinterlegen)` });
  if (needsCustoms(s.shipper?.country || 'DE', c.country)) {
    if (!s.customs?.items?.length) errors.push({ field: 'customs', message: 'Zollangaben (Waren) erforderlich' });
    else if (!s.customs.exportType) errors.push({ field: 'customs.exportType', message: 'Art der Sendung (Zoll) fehlt' });
    if (s.customs?.exportType === 'OTHER' && !s.customs.exportDescription) errors.push({ field: 'customs.exportDescription', message: 'Beschreibung zur Sendungsart „Sonstiges“ fehlt' });
  }
  if (s.reference && (s.reference.length < 8 || s.reference.length > 35)) warnings.push({ field: 'reference', message: 'DHL akzeptiert als Referenz nur 8–35 Zeichen – die Referenz wird nicht an DHL übertragen' });
  if (s.dangerousGoods?.length) warnings.push({ field: 'dangerousGoods', message: 'DHL Paket befördert Gefahrgut nur eingeschränkt (z. B. LQ nach Vereinbarung) – bitte Vertrag prüfen' });
  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Abbildung auf das DHL-Format
// ---------------------------------------------------------------------------
function contactAddress(a) {
  return clean({
    name1: cut(a.name1, 50), name2: cut(a.name2, 50), name3: cut(a.name3, 50),
    addressStreet: cut(a.street, 50), addressHouse: cut(a.houseNo, 10),
    additionalAddressInformation1: cut(a.addressExtra, 60),
    postalCode: cut(a.postalCode, 10), city: cut(a.city, 40), state: cut(a.state, 20),
    country: toIso3(a.country) || 'DEU',
    contactName: a.contact && a.contact.length >= 3 ? cut(a.contact, 80) : undefined,
    phone: cut(a.phone, 20), email: cut(a.email, 80),
  });
}

function consignee(c) {
  if (c.type === 'locker') return clean({ name: cut(c.name1, 50), lockerID: Number(c.lockerId), postNumber: String(c.postNumber), city: cut(c.city, 40), postalCode: cut(c.postalCode, 10), country: 'DEU' });
  if (c.type === 'postoffice') return clean({ name: cut(c.name1, 50), retailID: Number(c.retailId), postNumber: c.postNumber ? String(c.postNumber) : undefined, email: cut(c.email, 80), city: cut(c.city, 40), postalCode: cut(c.postalCode, 10), country: 'DEU' });
  if (c.type === 'pobox') return clean({ name1: cut(c.name1, 50), name2: cut(c.name2, 50), name3: cut(c.name3, 50), poBoxID: Number(c.poBoxId), email: cut(c.email, 80), city: cut(c.city, 40), postalCode: cut(c.postalCode, 10), country: toIso3(c.country) });
  return contactAddress(c);
}

function clean(o) {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || o[k] === '') delete o[k];
  return o;
}

function services(s, account, first) {
  const sv = s.services || {}, out = {}, k = cfg(account);
  for (const code of ['preferredNeighbour', 'preferredLocation', 'parcelOutletRouting']) if (sv[code]) out[code] = String(sv[code]).slice(0, 100);
  if (sv.preferredDay) out.preferredDay = sv.preferredDay;
  for (const code of ['noNeighbourDelivery', 'namedPersonOnly', 'signedForByRecipient', 'bulkyGoods', 'premium', 'closestDropPoint', 'postalDeliveryDutyPaid', 'goGreenPlus']) if (sv[code]) out[code] = true;
  if (sv.visualCheckOfAge) out.visualCheckOfAge = sv.visualCheckOfAge;
  if (sv.endorsement) out.endorsement = sv.endorsement;
  if (sv.identCheck) out.identCheck = clean({ firstName: cut(sv.identCheck.firstName, 35), lastName: cut(sv.identCheck.lastName, 35), dateOfBirth: sv.identCheck.dateOfBirth || undefined, minimumAge: sv.identCheck.minimumAge || undefined });
  if (sv.additionalInsurance) out.additionalInsurance = { currency: 'EUR', value: Number(sv.additionalInsurance) };
  if (first && sv.cashOnDelivery) {
    out.cashOnDelivery = clean({
      amount: { currency: 'EUR', value: Number(sv.cashOnDelivery.amount) },
      bankAccount: clean({ accountHolder: cut(k.codAccountHolder, 80), iban: String(k.codIban || '').replace(/\s/g, ''), bic: k.codBic ? String(k.codBic).replace(/\s/g, '') : undefined }),
      transferNote1: cut(sv.cashOnDelivery.transferNote1 || s.reference || 'Nachnahme', 35),
      transferNote2: cut(sv.cashOnDelivery.transferNote2, 35),
    });
  }
  if (first && sv.dhlRetoure) {
    const ret = s.returnAddress || s.shipper;
    out.dhlRetoure = clean({ billingNumber: k.retoureBillingNumber, refNo: s.reference && s.reference.length >= 6 ? cut(s.reference, 50) : undefined, returnAddress: contactAddress(ret) });
  }
  return out;
}

function customs(s) {
  const cu = s.customs;
  if (!cu || !needsCustoms(s.shipper?.country || 'DE', s.consignee.country)) return undefined;
  const currency = cu.currency || 'EUR';
  return clean({
    invoiceNo: cut(cu.invoiceNo, 35),
    exportType: cu.exportType || 'COMMERCIAL_GOODS',
    exportDescription: cut(cu.exportDescription, 80),
    shippingConditions: cu.shippingConditions || undefined,
    permitNo: cut(cu.permitNo, 30), attestationNo: cut(cu.attestationNo, 30),
    hasElectronicExportNotification: cu.mrn ? true : undefined,
    MRN: cut(cu.mrn, 18),
    postalCharges: { currency, value: Number(cu.postalCharges || 0) },
    shipperCustomsRef: cut(cu.shipperCustomsRef, 35), consigneeCustomsRef: cut(cu.consigneeCustomsRef, 35),
    items: cu.items.slice(0, 99).map(it => clean({
      itemDescription: cut(it.description, 256),
      countryOfOrigin: it.origin ? toIso3(it.origin) : undefined,
      hsCode: it.hsCode ? String(it.hsCode).replace(/\D/g, '').slice(0, 11) : undefined,
      packagedQuantity: Math.max(1, Math.round(Number(it.quantity || 1))),
      itemValue: { currency, value: Number(it.value || 0) },
      itemWeight: { uom: 'kg', value: Number(it.weight || 0) },
    })),
  });
}

export function buildRequest(s, account) {
  const k = cfg(account);
  const shipper = k.shipperRef ? { shipperRef: k.shipperRef } : contactAddress(s.coverAddress || s.shipper);
  const shipments = s.parcels.map((pc, i) => clean({
    product: s.product,
    billingNumber: billingNumber(account, s.product),
    refNo: s.reference && s.reference.length >= 8 && s.reference.length <= 35 ? s.reference : undefined,
    costCenter: cut(s.costCenter, 50),
    shipDate: s.shipDate,
    shipper,
    consignee: consignee(s.consignee),
    details: clean({
      weight: { uom: 'kg', value: Math.round(Number(pc.weight) * 1000) / 1000 },
      dim: pc.length && pc.width && pc.height ? { uom: 'cm', length: Math.ceil(pc.length), width: Math.ceil(pc.width), height: Math.ceil(pc.height) } : undefined,
    }),
    services: services(s, account, i === 0),
    customs: customs(s),
  }));
  return { profile: k.profile, shipments };
}

// ---------------------------------------------------------------------------
// Anmeldung
// ---------------------------------------------------------------------------
const tokens = new Map();

async function authHeaders(ctx) {
  const k = cfg(ctx.account);
  if (!k.apiKey) throw new CarrierError('DHL: API-Key fehlt im Frachtführer-Konto');
  const h = { 'dhl-api-key': k.apiKey, Accept: 'application/json', 'Accept-Language': 'de-DE' };
  if (k.authMode === 'basic') {
    h.Authorization = 'Basic ' + Buffer.from(`${k.gkpUser}:${k.gkpPassword}`).toString('base64');
    return h;
  }
  const cacheKey = `${ctx.account.id}:${ctx.account.mode}:${k.gkpUser}`;
  const t = tokens.get(cacheKey);
  if (t && t.exp > Date.now() + 60_000) { h.Authorization = `Bearer ${t.token}`; return h; }
  const r = await carrierFetch(ctx, 'token', {
    method: 'POST', url: urls(ctx.account).auth, headers: { Accept: 'application/json' },
    form: { grant_type: 'password', username: k.gkpUser || '', password: k.gkpPassword || '', client_id: k.apiKey, client_secret: k.apiSecret || '' },
  });
  if (!r.ok || !r.json?.access_token) {
    throw new CarrierError(`DHL-Anmeldung fehlgeschlagen (${r.status}): ${r.json?.error_description || r.json?.detail || r.json?.error || r.text?.slice(0, 200) || 'keine Antwort'}`, { status: r.status });
  }
  tokens.set(cacheKey, { token: r.json.access_token, exp: Date.now() + (Number(r.json.expires_in) || 1700) * 1000 });
  h.Authorization = `Bearer ${r.json.access_token}`;
  return h;
}

function messagesFrom(json) {
  const out = [];
  for (const [i, it] of (json?.items || []).entries()) {
    for (const m of it.validationMessages || []) {
      out.push({ parcel: i, field: m.property, message: m.validationMessage, level: /warn/i.test(m.validationState || '') ? 'warning' : 'error' });
    }
    if (it.sstatus && it.sstatus.statusCode >= 400 && !(it.validationMessages || []).length) out.push({ parcel: i, message: it.sstatus.detail || it.sstatus.title, level: 'error' });
  }
  if (!out.length && json?.status && json.status.statusCode >= 400) out.push({ message: json.status.detail || json.status.title, level: 'error' });
  if (!out.length && json?.detail) out.push({ message: json.detail, level: 'error' });
  return out;
}

function doc(d, kind) {
  if (!d) return null;
  if (d.b64) return { kind, format: d.fileFormat === 'ZPL2' ? 'ZPL' : 'PDF', data: Buffer.from(d.b64, 'base64'), meta: { printFormat: d.printFormat } };
  if (d.zpl2) {
    const z = String(d.zpl2);
    const data = /\^XA/.test(z) ? Buffer.from(z, 'utf8') : Buffer.from(z, 'base64');
    return { kind, format: 'ZPL', data, meta: { printFormat: d.printFormat } };
  }
  return null;
}

function queryFor(ctx, labelSpec, extra = {}) {
  const k = cfg(ctx.account);
  const zpl = labelSpec?.type === 'ZPL';
  const qp = new URLSearchParams({
    docFormat: zpl ? 'ZPL2' : 'PDF',
    printFormat: zpl ? (k.printFormatZpl || '910-300-610') : (k.printFormatPdf || '910-300-700'),
    combine: String(k.combine !== false && k.combine !== 'false'),
    includeDocs: 'include',
    ...extra,
  });
  if (k.retourePrintFormat) qp.set('retourePrintFormat', k.retourePrintFormat);
  return qp;
}

// ---------------------------------------------------------------------------
// Operationen
// ---------------------------------------------------------------------------
export async function createShipment(ctx, s, { labelSpec, validateOnly = false } = {}) {
  if (isOffline(ctx.account)) throw offlineNotReady();
  const body = buildRequest(s, ctx.account);
  const k = cfg(ctx.account);
  const qp = queryFor(ctx, labelSpec, { validate: String(validateOnly), mustEncode: String(!!(k.mustEncode && k.mustEncode !== 'false')) });
  const headers = await authHeaders(ctx);
  const r = await carrierFetch(ctx, validateOnly ? 'validate' : 'createShipment', { method: 'POST', url: `${urls(ctx.account).api}/orders?${qp}`, headers, json: body });
  if (r.status === 401 || r.status === 403) { tokens.clear(); throw new CarrierError(`DHL lehnt die Anmeldung ab (${r.status}) – API-Key und GKP-Zugang prüfen`, { status: r.status }); }
  const items = r.json?.items || [];
  const messages = messagesFrom(r.json);
  const failed = items.some(it => (it.sstatus?.statusCode ?? 200) >= 400) || (!r.ok && r.status !== 207) || items.length !== body.shipments.length;
  if (validateOnly) return { ok: !failed, messages };
  if (failed) {
    // Teilweise erzeugte Sendungen wieder stornieren, damit der Auftrag konsistent bleibt
    const created = items.filter(it => it.shipmentNo && (it.sstatus?.statusCode ?? 200) < 400).map(it => it.shipmentNo);
    if (created.length) { try { await deleteOrders(ctx, created); } catch { /* protokolliert */ } }
    const errs = messages.filter(m => m.level === 'error');
    throw new CarrierError(`DHL: ${errs.map(m => (m.field ? `${m.field}: ` : '') + m.message).join('; ') || `Fehler ${r.status}`}`, { status: r.status, messages });
  }
  const parcels = [], documents = [];
  items.forEach((it, i) => {
    parcels.push({ trackingNumber: it.shipmentNo, routingCode: it.routingCode, carrierData: { returnShipmentNo: it.returnShipmentNo } });
    for (const [key, kind] of [['label', 'label'], ['returnLabel', 'return_label'], ['customsDoc', 'customs'], ['codLabel', 'cod']]) {
      const d = doc(it[key], kind);
      if (d) documents.push({ ...d, parcelIndex: i });
    }
  });
  return {
    parcels, documents,
    returnTrackingNumber: items.find(it => it.returnShipmentNo)?.returnShipmentNo,
    warnings: messages.filter(m => m.level === 'warning'),
    carrierData: { billingNumber: body.shipments[0].billingNumber },
  };
}

async function deleteOrders(ctx, numbers) {
  const k = cfg(ctx.account);
  const qp = new URLSearchParams({ profile: k.profile });
  for (const n of numbers) qp.append('shipment', n);
  const headers = await authHeaders(ctx);
  return carrierFetch(ctx, 'cancelShipment', { method: 'DELETE', url: `${urls(ctx.account).api}/orders?${qp}`, headers });
}

export async function cancelShipment(ctx, shipment) {
  const numbers = (shipment.trackingNumbers || []).filter(Boolean);
  if (!numbers.length) return { ok: true };
  const r = await deleteOrders(ctx, numbers);
  const bad = (r.json?.items || []).filter(it => (it.sstatus?.statusCode ?? 200) >= 400);
  if (!r.ok && r.status !== 207 || bad.length) {
    throw new CarrierError(`DHL-Storno fehlgeschlagen: ${bad.map(b => `${b.shipmentNo}: ${b.sstatus?.detail || b.sstatus?.title}`).join('; ') || r.json?.status?.detail || r.status}`, { status: r.status });
  }
  return { ok: true };
}

export async function reprint(ctx, shipment, { labelSpec }) {
  const qp = queryFor(ctx, labelSpec);
  for (const n of shipment.trackingNumbers) qp.append('shipment', n);
  const headers = await authHeaders(ctx);
  const r = await carrierFetch(ctx, 'getLabel', { method: 'GET', url: `${urls(ctx.account).api}/orders?${qp}`, headers });
  if (!r.ok && r.status !== 207) throw new CarrierError(`DHL: Etikett konnte nicht abgerufen werden (${r.status})`);
  const documents = [];
  (r.json?.items || []).forEach((it, i) => {
    for (const [key, kind] of [['label', 'label'], ['returnLabel', 'return_label'], ['customsDoc', 'customs'], ['codLabel', 'cod']]) {
      const d = doc(it[key], kind);
      if (d) documents.push({ ...d, parcelIndex: i });
    }
  });
  return { documents };
}

/** Tagesabschluss: Sendungen manifestieren und Einlieferungsliste abrufen */
export async function closeDay(ctx, shipments, { date }) {
  const k = cfg(ctx.account);
  const numbers = shipments.flatMap(s => s.trackingNumbers);
  const headers = await authHeaders(ctx);
  const results = [];
  for (let i = 0; i < numbers.length; i += 30) {
    const chunk = numbers.slice(i, i + 30);
    const r = await carrierFetch(ctx, 'manifest', { method: 'POST', url: `${urls(ctx.account).api}/manifests`, headers, json: { profile: k.profile, shipmentNumbers: chunk } });
    if (!r.ok && r.status !== 207) throw new CarrierError(`DHL-Tagesabschluss fehlgeschlagen (${r.status}): ${r.json?.status?.detail || r.json?.detail || r.text?.slice(0, 200)}`);
    for (const it of r.json?.items || []) results.push({ trackingNumber: it.shipmentNo, ok: (it.sstatus?.statusCode ?? 200) < 400, message: it.sstatus?.detail || it.sstatus?.title });
  }
  // Einlieferungslisten je Abrechnungsnummer abrufen
  const documents = [];
  const billing = [...new Set(shipments.map(s => s.carrierData?.billingNumber).filter(Boolean))];
  for (const b of billing) {
    try {
      const qp = new URLSearchParams({ billingNumber: b, date, includeDocs: 'include' });
      const r = await carrierFetch(ctx, 'getManifest', { method: 'GET', url: `${urls(ctx.account).api}/manifests?${qp}`, headers });
      const m = r.json?.manifest;
      if (r.ok && m) {
        const b64 = Array.isArray(m.b64) ? m.b64.join('') : m.b64;
        if (b64) documents.push({ kind: 'manifest', format: 'PDF', data: Buffer.from(b64, 'base64'), meta: { billingNumber: b } });
      }
    } catch { /* Liste optional */ }
  }
  const failed = results.filter(r => !r.ok && !/already|bereits/i.test(r.message || ''));
  return { ok: failed.length === 0, results, documents, message: failed.length ? `${failed.length} Sendung(en) nicht manifestiert: ${failed.slice(0, 3).map(f => f.message).join('; ')}` : `${results.length} Sendung(en) manifestiert` };
}

export async function testConnection(ctx) {
  if (isOffline(ctx.account)) return offlineStatus(ctx.account.id);
  const headers = await authHeaders(ctx);
  const r = await carrierFetch(ctx, 'testConnection', { method: 'GET', url: `${urls(ctx.account).api}/`, headers });
  if (!r.ok) throw new CarrierError(`DHL antwortet mit ${r.status}: ${r.text?.slice(0, 200)}`);
  return { ok: true, message: `Verbunden – API ${r.json?.amp?.version || r.json?.version || ''}`.trim() };
}

// ---------------------------------------------------------------------------
// Sendungsstatus und Zustellnachweis: DHL Shipment Tracking – Unified
// ---------------------------------------------------------------------------
const TRACK_URL = 'https://api-eu.dhl.com/track/shipments';
let lastTrackCall = 0;

export function mapDhlStatus(code, text = '') {
  const t = String(text);
  if (/zugestellt|delivered/i.test(code) || code === 'delivered') return 'delivered';
  if (/zurück|return/i.test(t)) return 'returned';
  if (code === 'failure') return 'exception';
  if (/zustellfahrzeug|in zustellung|out for delivery/i.test(t)) return 'out-for-delivery';
  if (code === 'pre-transit') return 'pre-transit';
  if (code === 'transit') return 'transit';
  return 'unknown';
}

function useQuota(account) {
  const limit = Number(cfg(account).trackingDailyLimit) || 250;
  const key = `dhl_track_quota_${account.id}`;
  const today = new Date().toISOString().slice(0, 10);
  const r = q.get('SELECT value FROM settings WHERE key = ?', key);
  const cur = r ? JSON.parse(r.value) : null;
  const used = cur?.date === today ? cur.count : 0;
  if (used >= limit) throw new CarrierError(`DHL-Sendungsverfolgung: Tageskontingent (${limit}) erschöpft – morgen geht es weiter`, { status: 429 });
  q.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify({ date: today, count: used + 1 }));
}

export async function track(ctx, parcels) {
  const c = cfg(ctx.account);
  const key = c.trackingApiKey || c.apiKey;
  if (!key) throw new CarrierError('DHL-Sendungsverfolgung: API-Key fehlt');
  const out = [];
  for (const p of parcels) {
    // DHL begrenzt die Abfragefrequenz – mindestens 5 s Abstand (im Test abschaltbar)
    const gap = Number(config.dhlTrackGapMs ?? 5000);
    const wait = lastTrackCall + gap - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastTrackCall = Date.now();
    useQuota(ctx.account);
    const url = `${config.dhlTrackUrl || TRACK_URL}?trackingNumber=${encodeURIComponent(p.trackingNumber)}&service=parcel-de&language=de&requesterCountryCode=DE`;
    const r = await carrierFetch(ctx, 'tracking', { url, headers: { 'DHL-API-Key': key, Accept: 'application/json' } });
    if (r.status === 404) { out.push({ trackingNumber: p.trackingNumber, status: 'unknown', events: [] }); continue; }
    if (r.status === 429) throw new CarrierError('DHL-Sendungsverfolgung: Kontingent erschöpft (HTTP 429)', { status: 429 });
    if (!r.ok) throw new CarrierError(`DHL-Sendungsverfolgung: ${r.json?.detail || r.json?.title || `HTTP ${r.status}`}`, { status: r.status });
    const sh = r.json?.shipments?.[0] || {};
    const loc = (l) => l?.address?.addressLocality || l?.address?.postalCode || null;
    const events = (sh.events || []).map(e => ({ time: e.timestamp, code: e.statusCode || e.status, status: mapDhlStatus(e.statusCode, e.description || e.status), text: e.description || e.status, location: loc(e.location) }));
    const status = mapDhlStatus(sh.status?.statusCode, sh.status?.description || sh.status?.status);
    const pod = sh.details?.proofOfDelivery;
    let podDoc = null;
    // API-Key nur an DHL-Adressen schicken (bzw. an die im Test eingestellte Tracking-URL)
    const trusted = (() => { try { const u = new URL(pod.documentUrl); return u.protocol === 'https:' && /(^|\.)dhl\.(com|de)$/i.test(u.hostname) || (config.dhlTrackUrl && new URL(config.dhlTrackUrl).host === u.host); } catch { return false; } })();
    if (pod?.documentUrl && trusted) {
      const d = await carrierFetch(ctx, 'pod', { url: pod.documentUrl, headers: { 'DHL-API-Key': key }, binary: true }).catch(() => null);
      if (d?.ok && d.buffer?.subarray(0, 5).toString('latin1') === '%PDF-') podDoc = { format: 'PDF', data: d.buffer };
    }
    out.push({
      trackingNumber: p.trackingNumber, status, events,
      deliveredAt: status === 'delivered' ? (pod?.timestamp || sh.status?.timestamp) : null,
      recipient: pod?.signed?.name || [pod?.signed?.givenName, pod?.signed?.familyName].filter(Boolean).join(' ') || sh.details?.receiver?.name || null,
      pod: podDoc,
    });
  }
  return out;
}

export default {
  id: 'dhl',
  name: 'DHL Paket',
  color: '#FFCC00',
  products: PRODUCTS.map(p => ({ code: p.code, name: p.name, maxWeight: p.maxWeight, zone: p.zone })),
  services: SERVICES,
  accountFields: ACCOUNT_FIELDS,
  consigneeTypes: ['address', 'locker', 'postoffice'],
  supportsMultiParcel: true,
  customsFields: {
    exportTypes: [['COMMERCIAL_GOODS', 'Handelswaren'], ['PRESENT', 'Geschenk'], ['COMMERCIAL_SAMPLE', 'Warenmuster'], ['DOCUMENT', 'Dokumente'], ['RETURN_OF_GOODS', 'Rücksendung'], ['OTHER', 'Sonstiges']],
    shippingConditions: [['', '–'], ['DAP', 'DAP – unverzollt'], ['DDP', 'DDP – verzollt']],
  },
  productAllowed: (code, country) => { const p = PRODUCTS.find(x => x.code === code); return !!p && productAllowed(p, country); },
  defaultProduct: (country) => country === 'DE' ? 'V01PAK' : 'V53WPAK',
  trackingUrl: (n) => `https://www.dhl.de/de/privatkunden/dhl-sendungsverfolgung.html?piececode=${encodeURIComponent(n)}`,
  /** Offline-Konten laufen nie über den Simulator, damit der fehlende Offline-Teil sichtbar bleibt */
  localLabels: (account) => isOffline(account),
  validate, createShipment, cancelShipment, reprint, closeDay, testConnection, buildRequest, track,
};
