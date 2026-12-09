import { detectPickupPoint, applyPickupPoint } from './address.js';

// Spalten für CSV-Import (Stapeldruck, Aufträge, Hotfolder, Label-API) – eine Quelle für Server und Oberfläche
// Spaltennamen sind egal in Groß-/Kleinschreibung, Leerzeichen, _ . und -; jeder Name in `aliases` wird erkannt.

export const CSV_FIELDS = [
  { key: 'reference', label: 'Referenz', group: 'Sendung', example: 'LS-1001', desc: 'Lieferschein- oder Auftragsnummer; steht auf dem Etikett und dient zum Wiederfinden', aliases: ['referenz', 'reference', 'ref', 'auftrag', 'auftragsnummer', 'lieferschein', 'belegnummer', 'order'] },
  { key: 'reference2', label: 'Referenz 2', group: 'Sendung', example: 'Kd 4711', desc: 'zweite Referenz, z. B. Kundenbestellnummer', aliases: ['referenz2', 'reference2', 'kundenreferenz'] },
  { key: 'shipDate', label: 'Versanddatum', group: 'Sendung', example: '2026-12-10', desc: 'leer = heute; JJJJ-MM-TT oder TT.MM.JJJJ', aliases: ['versanddatum', 'shipdate', 'datum'] },
  { key: 'consignee.name1', col: 'Name', label: 'Name / Firma', group: 'Empfänger', required: true, example: 'Musterfirma GmbH', aliases: ['name1', 'name', 'firma', 'empfaenger', 'empfänger', 'company'] },
  { key: 'consignee.name2', label: 'Name 2', group: 'Empfänger', example: 'z. Hd. Frau Huber', aliases: ['name2', 'zusatz1', 'ansprechpartner_name'] },
  { key: 'consignee.name3', label: 'Name 3 / Abteilung', group: 'Empfänger', example: 'Wareneingang', aliases: ['name3', 'zusatz2', 'abteilung'] },
  { key: 'consignee.street', label: 'Straße', group: 'Empfänger', required: 'bei Hausadresse', example: 'Lindenweg', desc: 'Hausnummer darf auch mit in der Straße stehen („Lindenweg 4“)', aliases: ['strasse', 'straße', 'street', 'adresse'] },
  { key: 'consignee.houseNo', label: 'Hausnummer', group: 'Empfänger', example: '4a', aliases: ['hausnummer', 'hausnr', 'nr', 'houseno', 'house_no'] },
  { key: 'consignee.addressExtra', label: 'Adresszusatz', group: 'Empfänger', example: 'Hinterhaus', aliases: ['adresszusatz', 'zusatz', 'address2'] },
  { key: 'consignee.postalCode', col: 'PLZ', label: 'PLZ', group: 'Empfänger', required: true, example: '10115', desc: 'als Text speichern, damit führende Nullen bleiben (01067)', aliases: ['plz', 'postleitzahl', 'zip', 'postalcode', 'postal_code'] },
  { key: 'consignee.city', label: 'Ort', group: 'Empfänger', required: true, example: 'Berlin', aliases: ['ort', 'stadt', 'city'] },
  { key: 'consignee.country', label: 'Land', group: 'Empfänger', example: 'DE', desc: 'ISO-Code (DE, AT, CH …); leer = DE', aliases: ['land', 'country', 'laendercode', 'ländercode', 'iso'] },
  { key: 'consignee.state', label: 'Bundesland/Provinz', group: 'Empfänger', example: '', desc: 'nur für Länder, die es verlangen (z. B. US, CA)', aliases: ['bundesland', 'state', 'provinz', 'province'] },
  { key: 'consignee.email', label: 'E-Mail', group: 'Empfänger', example: 'kunde@example.org', desc: 'für Zustellbenachrichtigung (Predict, FlexDelivery) und Versandavis', aliases: ['email', 'e-mail', 'mail'] },
  { key: 'consignee.phone', label: 'Telefon', group: 'Empfänger', example: '+49 30 123456', aliases: ['telefon', 'phone', 'tel'] },
  { key: 'consignee.contact', label: 'Ansprechpartner', group: 'Empfänger', example: 'Anna Huber', aliases: ['ansprechpartner', 'kontakt', 'contact'] },
  { key: 'consignee.customerNo', label: 'Kundennummer', group: 'Empfänger', example: '10023', aliases: ['kundennummer', 'kdnr', 'customerno', 'customer_no'] },
  { key: 'consignee.type', label: 'Adresstyp', group: 'Empfänger', example: 'Packstation', desc: 'Adresse, Packstation, Postfiliale oder PaketShop; leer = Adresse (bzw. automatisch, wenn Packstation/Filiale/PaketShop gefüllt ist)', aliases: ['adresstyp', 'type'] },
  { key: 'consignee.lockerId', label: 'Packstation', group: 'Empfänger', example: '123', desc: 'Nummer der DHL-Packstation', aliases: ['packstation', 'lockerid'] },
  { key: 'consignee.postNumber', label: 'Postnummer', group: 'Empfänger', example: '12345678', desc: 'DHL-Postnummer für Packstation/Filiale', aliases: ['postnummer', 'postnumber'] },
  { key: 'consignee.retailId', label: 'Postfiliale', group: 'Empfänger', example: '502', desc: 'Nummer der DHL-Filiale', aliases: ['filiale', 'postfiliale', 'retailid'] },
  { key: 'consignee.parcelShopId', label: 'PaketShop', group: 'Empfänger', example: '2760123456', desc: 'PaketShop-ID von GLS bzw. DPD', aliases: ['paketshop', 'parcelshopid', 'parcelshop'] },
  { key: 'weight', label: 'Gewicht (kg)', group: 'Packstück', required: true, example: '1,5', desc: 'je Packstück; Komma oder Punkt', aliases: ['gewicht', 'weight', 'kg'] },
  { key: 'count', label: 'Anzahl Packstücke', group: 'Packstück', example: '1', desc: 'gleiche Packstücke einer Sendung; leer = 1', aliases: ['anzahl', 'packstuecke', 'packstücke', 'pakete', 'count', 'parcels'] },
  { key: 'length', label: 'Länge (cm)', group: 'Packstück', example: '40', aliases: ['laenge', 'länge', 'length'] },
  { key: 'width', label: 'Breite (cm)', group: 'Packstück', example: '30', aliases: ['breite', 'width'] },
  { key: 'height', label: 'Höhe (cm)', group: 'Packstück', example: '20', aliases: ['hoehe', 'höhe', 'height'] },
  { key: 'content', label: 'Inhalt', group: 'Packstück', example: 'Ersatzteile', aliases: ['inhalt', 'content', 'warenbeschreibung'] },
  { key: 'expectedWeight', label: 'Sollgewicht (kg)', group: 'Packstück', example: '', desc: 'für die Gewichtsprüfung beim Verwiegen', aliases: ['sollgewicht', 'expectedweight'] },
  { key: 'carrier', label: 'Frachtführer', group: 'Frachtführer & Services', example: 'dhl', desc: 'dhl, gls oder dpd; leer = günstigster nach Preisliste', aliases: ['frachtfuehrer', 'frachtführer', 'carrier', 'versender'] },
  { key: 'carrierAccountId', label: 'Konto', group: 'Frachtführer & Services', example: '', desc: 'ID des Frachtführer-Kontos, falls es mehrere gibt', aliases: ['konto', 'accountid', 'carrieraccountid'] },
  { key: 'product', label: 'Produkt', group: 'Frachtführer & Services', example: 'V01PAK', desc: 'Produktcode (siehe unten); leer = Standardprodukt', aliases: ['produkt', 'product', 'versandart'] },
  { key: 'cod', label: 'Nachnahme (EUR)', group: 'Frachtführer & Services', example: '49,90', desc: 'Betrag; setzt den Nachnahme-Service des Frachtführers', aliases: ['nachnahme', 'cod', 'nachnahmebetrag'] },
  { key: 'insurance', label: 'Versicherung (EUR)', group: 'Frachtführer & Services', example: '1500', desc: 'Warenwert für Höherversicherung', aliases: ['versicherung', 'hoeherversicherung', 'insurance', 'warenwert'] },
  { key: 'services', label: 'Services (JSON)', group: 'Frachtführer & Services', example: '{"preferredNeighbour":"Nr. 3"}', desc: 'mehrere Services als JSON – einfacher: eigene Spalten „service:Code“', aliases: ['services', 'zusatzleistungen'] },
];

export const normKey = (k) => String(k || '').toLowerCase().replace(/[\s_.-]/g, '');

const LOOKUP = new Map();
for (const f of CSV_FIELDS) for (const a of [f.key, ...f.aliases]) LOOKUP.set(normKey(a), f.key);

/** Spaltenname → Feld-Schlüssel (oder null); „service:Code“ → { service: 'Code' } */
export function fieldFor(header) {
  const raw = String(header || '').trim();
  if (/^service\s*:/i.test(raw)) return { service: raw.split(':')[1].trim() };
  const k = LOOKUP.get(normKey(raw));
  return k ? { key: k } : null;
}

/** Adresstyp in Klartext oder Code → address | locker | postoffice | parcelshop */
export function addressType(v) {
  const s = normKey(v);
  if (!s) return undefined;
  if (['packstation', 'locker', 'paketstation', 'packstationdhl'].includes(s)) return 'locker';
  if (['postfiliale', 'filiale', 'postoffice', 'retail', 'postshop'].includes(s)) return 'postoffice';
  if (['paketshop', 'parcelshop', 'shop', 'pickuppoint', 'pickup'].includes(s)) return 'parcelshop';
  if (['adresse', 'address', 'haus', 'hausadresse', 'strasse'].includes(s)) return 'address';
  return String(v).trim();
}

/** Beispiele für Stapeldruck und Auftragsimport (Semikolon-getrennt, wie Excel „CSV (Trennzeichen-getrennt)“) */
export const CSV_EXAMPLES = [
  { id: 'einfach', label: 'Einfach (ein Frachtführer)', note: 'Mindestangaben: Name, Straße, PLZ, Ort, Gewicht. Land leer = DE.',
    csv: 'Referenz;Name;Strasse;Hausnummer;PLZ;Ort;Land;Gewicht;Frachtfuehrer\nLS-1001;Musterfirma GmbH;Lindenweg;4;10115;Berlin;DE;1,5;dhl\nLS-1002;Anna Huber;Hauptstraße 12;;80331;München;DE;3,2;dhl\nLS-1003;Bäckerei Schmid;Marktplatz;7;93047;Regensburg;;0,8;dhl' },
  { id: 'gemischt', label: 'Gemischt mit Produkt', note: 'Frachtführer und Produkt je Zeile – Produktcodes stehen unten.',
    csv: 'Referenz;Name;Strasse;PLZ;Ort;Land;Gewicht;Frachtfuehrer;Produkt;Email\nLS-2001;Werkzeug Kraus e.K.;Industriestraße 7;90765;Fürth;DE;12,5;gls;PARCEL;\nLS-2002;Hotel Seeblick;Seestraße 23;82319;Starnberg;DE;4;dpd;HOME;rezeption@example.org\nLS-2003;Kanzlei Vogel;Maximilianstraße 35;80539;München;DE;0,9;dhl;V62KP;\nLS-2004;Alpin Sport GmbH;Innrain 15;6020;Innsbruck;AT;6;dhl;V53WPAK;' },
  { id: 'auto', label: 'Automatisch günstigster', note: 'Ohne Spalte Frachtführer wählt versandzentrale je Sendung das günstigste passende Produkt aus den Preislisten.',
    csv: 'Referenz;Name;Strasse;PLZ;Ort;Gewicht;Laenge;Breite;Hoehe\nLS-3001;Getränke Lindner;Am Hafen 9;94032;Passau;18;60;40;30\nLS-3002;Felix Wagner;Oranienstraße 185;10999;Berlin;1,1;30;20;10' },
  { id: 'nachnahme', label: 'Nachnahme & Versicherung', note: 'Nachnahme/Versicherung setzen automatisch den passenden Service des Frachtführers.',
    csv: 'Referenz;Name;Strasse;PLZ;Ort;Gewicht;Frachtfuehrer;Nachnahme;Versicherung\nLS-4001;Marie Hoffmann;Königstraße 21;70173;Stuttgart;2,4;dhl;49,90;\nLS-4002;Juwelier Brandl;Ludwigstraße 2;84028;Landshut;0,6;dhl;;2500\nLS-4003;Sophie Zimmermann;Hauptstraße 56;69117;Heidelberg;3;gls;89,00;' },
  { id: 'packstation', label: 'Packstation / PaketShop', note: 'Adresstyp im Klartext; bei Packstation und Filiale braucht DHL die Postnummer.',
    csv: 'Referenz;Name;Adresstyp;Packstation;Postfiliale;Postnummer;PaketShop;PLZ;Ort;Gewicht;Frachtfuehrer\nLS-5001;Jonas Weber;Packstation;123;;12345678;;60311;Frankfurt am Main;1,3;dhl\nLS-5002;Laura Fischer;Postfiliale;;502;12345678;;20357;Hamburg;0,9;dhl\nLS-5003;Thomas Becker;PaketShop;;;;2760123456;50823;Köln;2;gls' },
  { id: 'services', label: 'Services als Spalten', note: 'Jede Spalte „service:Code“ schaltet einen Service; „ja“/„x“/„1“ = an, sonst der Wert (z. B. Wunschnachbar).',
    csv: 'Referenz;Name;Strasse;PLZ;Ort;Gewicht;Frachtfuehrer;service:preferredNeighbour;service:namedPersonOnly;service:visualCheckOfAge\nLS-6001;Lukas Braun;Prinzregentenstraße 3;81675;München;2;dhl;Fr. Maier, EG links;;\nLS-6002;Weinhandel Roth;Weinstraße 8;67433;Neustadt;9;dhl;;x;A18' },
  { id: 'mehrere', label: 'Mehrere Packstücke', note: 'Anzahl = gleiche Packstücke in einer Sendung (eine Sendung, mehrere Etiketten).',
    csv: 'Referenz;Name;Strasse;PLZ;Ort;Gewicht;Anzahl;Laenge;Breite;Hoehe;Inhalt;Frachtfuehrer\nLS-7001;Elektro Maier GmbH;Gewerbering 12;85375;Neufahrn;14;3;60;40;40;Schaltschränke;dpd' },
];

/** Spaltenname für Vorlage und Hilfe, z. B. „PLZ“, „Strasse“ */
export const colName = (f) => f.col || f.aliases[0][0].toUpperCase() + f.aliases[0].slice(1);

/** Vorlage mit allen Spalten (Kopfzeile + eine Beispielzeile) */
export function csvTemplate() {
  const fields = CSV_FIELDS.filter(f => f.key !== 'services' && f.key !== 'carrierAccountId');
  const head = fields.map(colName);
  // Beispielzeile = normale Hausadresse; Packstation/Filiale/PaketShop und Wertangaben bleiben leer
  const blank = new Set(['shipDate', 'consignee.state', 'consignee.type', 'consignee.lockerId', 'consignee.postNumber', 'consignee.retailId', 'consignee.parcelShopId', 'cod', 'insurance', 'expectedWeight']);
  const ex = fields.map(f => blank.has(f.key) ? '' : f.example || '');
  return `${head.join(';')}\n${ex.map(v => /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v).join(';')}\n`;
}

const num = (v) => { if (v === undefined || v === null || v === '') return undefined; const n = typeof v === 'number' ? v : Number(String(v).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : undefined; };

// Nachnahme/Versicherung je Frachtführer
const COD = { dhl: 'cashOnDelivery', gls: 'cash', dpd: 'cod' };
const INSURANCE = { dhl: 'additionalInsurance', gls: 'addonliability', dpd: 'higherInsurance' };

const isoDate = (v) => {
  const m = String(v).trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  return m ? `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : String(v).trim();
};

/** Flache Zeile (CSV) → Sendungs-Eingabe */
export function rowToInput(row) {
  const out = { consignee: {}, services: {} };
  let weight, count, dims = {}, content, cod, insurance;
  for (const [rawKey, value] of Object.entries(row)) {
    if (value === '' || value === undefined || value === null) continue;
    const f = fieldFor(rawKey);
    if (!f) continue;
    if (f.service) { out.services[f.service] = /^(ja|x|1|true|yes)$/i.test(String(value).trim()) ? true : value; continue; }
    const k = f.key;
    if (k.startsWith('consignee.')) out.consignee[k.slice(10)] = String(value);
    else if (k === 'weight') weight = num(value);
    else if (k === 'count') count = num(value);
    else if (['length', 'width', 'height'].includes(k)) dims[k] = num(value);
    else if (k === 'content') content = value;
    else if (k === 'cod') cod = num(value);
    else if (k === 'insurance') insurance = num(value);
    else if (k === 'services') { try { Object.assign(out.services, JSON.parse(value)); } catch { /* ignorieren */ } }
    else if (k === 'carrier') out.carrier = String(value).trim().toLowerCase();
    else if (k === 'shipDate') out.shipDate = isoDate(value);
    else out[k] = typeof value === 'string' ? value.trim() : String(value);
  }
  // Adresstyp im Klartext („Packstation“) oder aus den gefüllten Feldern ableiten
  const c = out.consignee;
  if (c.type) c.type = addressType(c.type);
  else if (c.lockerId) c.type = 'locker';
  else if (c.retailId) c.type = 'postoffice';
  else if (c.parcelShopId) c.type = 'parcelshop';
  else { const hit = detectPickupPoint(c); if (hit) Object.assign(c, applyPickupPoint(c, hit)); }   // „Packstation 123“ in der Straße
  out.parcels = [{ weight, count: count || 1, content, ...dims }];
  if (cod) out.services[COD[out.carrier] || 'cashOnDelivery'] = { amount: cod };
  if (insurance) out.services[INSURANCE[out.carrier] || 'additionalInsurance'] = insurance;
  if (!out.product) delete out.product;
  return out;
}

