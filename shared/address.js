// Adress-Hilfsfunktionen – gemeinsam für Browser und Server
import { checkPostalCode, ISO3 } from './countries.js';

/** "Musterstraße 12a" → { street: "Musterstraße", houseNo: "12a" }; "12 Rue X" → { street: "Rue X", houseNo: "12" } */
export function splitStreet(input) {
  const s = String(input || '').trim().replace(/\s+/g, ' ');
  if (!s) return { street: '', houseNo: '' };
  let m = /^(.*?[^\d\s,])[\s,]+(\d+\s*[a-zA-Z]?(?:\s*[-/]\s*\d+\s*[a-zA-Z]?)?)$/.exec(s);
  if (m) return { street: m[1].trim(), houseNo: m[2].replace(/\s+/g, '') };
  m = /^(\d+\s*[a-zA-Z]?)[\s,]+(.+)$/.exec(s);
  if (m) return { street: m[2].trim(), houseNo: m[1].replace(/\s+/g, '') };
  return { street: s, houseNo: '' };
}

/**
 * Allgemeine Prüfung einer Empfängeradresse (frachtführerunabhängig).
 * Liefert { errors: [{field, message}], warnings: [...] }
 */
export function checkAddress(a = {}, { requireHouseNo = false } = {}) {
  const errors = [], warnings = [];
  const req = (f, label) => { if (!String(a[f] ?? '').trim()) errors.push({ field: f, message: `${label} fehlt` }); };
  if (a.type === 'locker' || a.type === 'postoffice' || a.type === 'parcelshop') {
    req('name1', 'Name');
  } else {
    req('name1', 'Name/Firma');
    req('street', 'Straße');
  }
  req('postalCode', 'PLZ');
  req('city', 'Ort');
  req('country', 'Land');
  if (a.country && !ISO3[String(a.country).toUpperCase()]) errors.push({ field: 'country', message: 'Unbekanntes Land' });
  if (a.postalCode && a.country && !checkPostalCode(a.country, a.postalCode)) {
    errors.push({ field: 'postalCode', message: `PLZ "${a.postalCode}" passt nicht zum Format von ${a.country}` });
  }
  if (!a.type || a.type === 'address') {
    if (requireHouseNo && !String(a.houseNo ?? '').trim()) errors.push({ field: 'houseNo', message: 'Hausnummer fehlt' });
    else if (!String(a.houseNo ?? '').trim() && a.street && !/\d/.test(a.street)) warnings.push({ field: 'houseNo', message: 'Keine Hausnummer angegeben' });
  }
  if (a.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a.email)) errors.push({ field: 'email', message: 'E-Mail-Adresse ungültig' });
  if (a.phone && !/^[+\d][\d\s/()-]{3,}$/.test(a.phone)) warnings.push({ field: 'phone', message: 'Telefonnummer sieht ungewöhnlich aus' });
  return { errors, warnings };
}

/** Text auf maximale Länge kürzen (für Frachtführerfelder) */
export function cut(s, n) {
  if (s === undefined || s === null) return undefined;
  const t = String(s).trim();
  return t ? t.slice(0, n) : undefined;
}

/** Entfernt Zeichen, die GLS in Textfeldern nicht erlaubt: \"{},;()| und Zeilenumbrüche */
export function glsClean(s, n) {
  if (s === undefined || s === null) return undefined;
  const t = String(s).replace(/[\\"{},;()|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? (n ? t.slice(0, n) : t) : undefined;
}

// --- Packstation, Postfiliale, PaketShop im Freitext erkennen (wie auf dhl.de) -----------------
const NR = String.raw`(?:\s*(?:nr\.?|nummer|no\.?|#|:))*\s*`;
const END = String.raw`(?![a-zäöüß])`;   // „Packstationstraße“ ist keine Packstation
const RE_LOCKER = new RegExp(String.raw`(?:^|[^a-zäöü])(?:dhl[\s-]*)?(?:pack|paket)[\s-]*station${END}|(?:^|[^a-z])packst\.`, 'i');
const RE_LOCKER_NR = new RegExp(String.raw`(?:pack|paket)[\s-]*station${END}${NR}(\d{3})\b|packst\.${NR}(\d{3})\b`, 'i');
// Postfiliale: eindeutige Wörter auch ohne Nummer, „Filiale“ allein nur mit Nummer
const RE_OFFICE = new RegExp(String.raw`(?:^|[^a-zäöü])(?:dhl[\s-]*)?(?:post[\s-]*filiale|post[\s-]*shop|dhl[\s-]*paket[\s-]*shop)${END}|(?:^|[^a-zäöü])filiale${NR}\d{3,4}\b`, 'i');
const RE_OFFICE_NR = new RegExp(String.raw`(?:post[\s-]*filiale|filiale|post[\s-]*shop|paket[\s-]*shop)${END}${NR}(\d{3,4})\b`, 'i');
const RE_SHOP = new RegExp(String.raw`(?:^|[^a-zäöü])(?:gls[\s-]*|dpd[\s-]*|pickup[\s-]*)?(?:paket[\s-]*shop|parcel[\s-]*shop|pickup[\s-]*(?:shop|point)?)${END}`, 'i');
const RE_SHOP_ID = new RegExp(String.raw`(?:paket[\s-]*shop|parcel[\s-]*shop|pickup(?:[\s-]*(?:shop|point))?)${END}${NR}(?:id\s*:?\s*)?([A-Z]{0,3}\d{3,12})\b`, 'i');
const RE_POSTNR = /(?:post[\s-]*(?:nummer|nr\.?)|kunden[\s-]*nr\.?|postnr\.?)?\s*:?\s*\b(\d{6,10})\b/i;

/**
 * Erkennt eine Abholstation in den Adressfeldern, z. B. Straße „Packstation 123“, „Postfiliale 502“,
 * „PaketShop 2760123456“, Postnummer in Name 2 / Adresszusatz.
 * @returns {null | { type: 'locker'|'postoffice'|'parcelshop', lockerId?, retailId?, parcelShopId?, postNumber?, source: string, text: string }}
 */
export function detectPickupPoint(c = {}) {
  if (c.type && c.type !== 'address') return null;
  const street = [c.street, c.houseNo].filter(Boolean).join(' ').trim();
  const fields = [['street', street], ['addressExtra', c.addressExtra], ['name2', c.name2], ['name3', c.name3]];
  let hit = null;
  for (const [src, v] of fields) {
    const t = String(v || '');
    if (!t) continue;
    if (RE_LOCKER.test(t)) { const m = RE_LOCKER_NR.exec(t); hit = { type: 'locker', lockerId: m ? (m[1] || m[2]) : '', source: src, text: t }; break; }
    if (RE_OFFICE.test(t)) { const m = RE_OFFICE_NR.exec(t); hit = { type: 'postoffice', retailId: m ? m[1] : '', source: src, text: t }; break; }
    if (RE_SHOP.test(t)) {
      const m = RE_SHOP_ID.exec(t);
      // kurze Nummer bei „PaketShop“ = DHL-Paketshop (Filialnummer), lange = GLS/DPD-PaketShop-ID
      if (m && /^\d{3,4}$/.test(m[1])) { hit = { type: 'postoffice', retailId: m[1], source: src, text: t }; break; }
      hit = { type: 'parcelshop', parcelShopId: m ? m[1].toUpperCase() : '', source: src, text: t }; break;
    }
  }
  if (!hit) return null;
  if (hit.type !== 'parcelshop') {
    // Postnummer: im selben Feld nach der Stationsnummer oder in Name 2/3/Adresszusatz
    const rest = hit.text.replace(hit.lockerId || hit.retailId || '', ' ');
    const cand = [rest, ...fields.filter(([s]) => s !== hit.source).map(([, v]) => v)].map(v => String(v || ''));
    for (const t of cand) { const m = RE_POSTNR.exec(t); if (m) { hit.postNumber = m[1]; hit.postNumberFrom = t === rest ? hit.source : fields.find(([, v]) => String(v || '') === t)?.[0]; break; } }
  }
  return hit;
}

/** Erkannte Abholstation in die Adresse übernehmen: Typ, Nummern; Straße/Felder, die nur die Station enthielten, leeren */
export function applyPickupPoint(c, hit) {
  const out = { ...c, type: hit.type };
  if (hit.lockerId) out.lockerId = hit.lockerId;
  if (hit.retailId) out.retailId = hit.retailId;
  if (hit.parcelShopId) out.parcelShopId = hit.parcelShopId;
  if (hit.postNumber && !out.postNumber) out.postNumber = hit.postNumber;
  if (hit.source === 'street') { out.street = ''; out.houseNo = ''; }
  else out[hit.source] = '';
  // Feld, das nur die Postnummer enthielt (z. B. Name 2 „Postnummer 12345678“), leeren
  if (hit.postNumberFrom && hit.postNumberFrom !== hit.source && /^\s*(?:post[\s-]*(?:nummer|nr\.?)|postnr\.?)?\s*:?\s*\d{6,10}\s*$/i.test(String(c[hit.postNumberFrom] || ''))) out[hit.postNumberFrom] = '';
  return out;
}
