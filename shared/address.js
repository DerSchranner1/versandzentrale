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
