// Import: CSV/JSON → Aufträge oder Sendungen (Stapeldruck, Hotfolder, ERP)
import { q, json } from '../db.js';
import { createShipment } from './shipments.js';
import { HttpError } from '../http.js';
import { audit } from '../log.js';
import { num, str } from '../util.js';
import { parseCsv } from '../../shared/csv.js';

export { parseCsv };

const ALIASES = {
  reference: ['referenz', 'reference', 'ref', 'auftrag', 'auftragsnummer', 'lieferschein', 'belegnummer', 'order'],
  reference2: ['referenz2', 'reference2', 'kundenreferenz'],
  'consignee.name1': ['name1', 'name', 'firma', 'empfaenger', 'empfänger', 'company'],
  'consignee.name2': ['name2', 'zusatz1', 'ansprechpartner_name'],
  'consignee.name3': ['name3', 'zusatz2', 'abteilung'],
  'consignee.street': ['strasse', 'straße', 'street', 'adresse'],
  'consignee.houseNo': ['hausnummer', 'hausnr', 'nr', 'houseno', 'house_no'],
  'consignee.addressExtra': ['adresszusatz', 'zusatz', 'address2'],
  'consignee.postalCode': ['plz', 'postleitzahl', 'zip', 'postalcode', 'postal_code'],
  'consignee.city': ['ort', 'stadt', 'city'],
  'consignee.country': ['land', 'country', 'laendercode', 'ländercode', 'iso'],
  'consignee.state': ['bundesland', 'state', 'provinz', 'province'],
  'consignee.email': ['email', 'e-mail', 'mail'],
  'consignee.phone': ['telefon', 'phone', 'tel'],
  'consignee.contact': ['ansprechpartner', 'kontakt', 'contact'],
  'consignee.customerNo': ['kundennummer', 'kdnr', 'customerno', 'customer_no'],
  'consignee.type': ['adresstyp', 'type'],
  'consignee.lockerId': ['packstation', 'lockerid'],
  'consignee.postNumber': ['postnummer', 'postnumber'],
  'consignee.retailId': ['filiale', 'postfiliale', 'retailid'],
  'consignee.parcelShopId': ['paketshop', 'parcelshopid', 'parcelshop'],
  weight: ['gewicht', 'weight', 'kg'],
  count: ['anzahl', 'packstuecke', 'packstücke', 'pakete', 'count', 'parcels'],
  length: ['laenge', 'länge', 'length'], width: ['breite', 'width'], height: ['hoehe', 'höhe', 'height'],
  content: ['inhalt', 'content', 'warenbeschreibung'],
  carrier: ['frachtfuehrer', 'frachtführer', 'carrier', 'versender'],
  carrierAccountId: ['konto', 'accountid', 'carrieraccountid'],
  product: ['produkt', 'product', 'versandart'],
  shipDate: ['versanddatum', 'shipdate', 'datum'],
  cod: ['nachnahme', 'cod', 'nachnahmebetrag'],
  insurance: ['versicherung', 'hoeherversicherung', 'insurance', 'warenwert'],
  expectedWeight: ['sollgewicht', 'expectedweight'],
  services: ['services', 'zusatzleistungen'],
};

const LOOKUP = new Map();
for (const [k, list] of Object.entries(ALIASES)) for (const a of [k, ...list]) LOOKUP.set(a.toLowerCase().replace(/[\s_.-]/g, ''), k);

// Nachnahme/Versicherung je Frachtführer
const COD = { dhl: 'cashOnDelivery', gls: 'cash', dpd: 'cod' };
const INSURANCE = { dhl: 'additionalInsurance', gls: 'addonliability', dpd: 'higherInsurance' };

/** Flache Zeile (CSV) → Sendungs-Eingabe */
export function rowToInput(row) {
  const out = { consignee: {}, services: {} };
  let weight, count, dims = {}, content, cod, insurance;
  for (const [rawKey, value] of Object.entries(row)) {
    if (value === '' || value === undefined) continue;
    const keyNorm = rawKey.toLowerCase().replace(/[\s_.-]/g, '');
    if (keyNorm.startsWith('service:') || rawKey.toLowerCase().startsWith('service:')) {
      out.services[rawKey.split(':')[1].trim()] = /^(ja|x|1|true|yes)$/i.test(value) ? true : value;
      continue;
    }
    const k = LOOKUP.get(keyNorm);
    if (!k) continue;
    if (k.startsWith('consignee.')) out.consignee[k.slice(10)] = String(value);
    else if (k === 'weight') weight = num(value);
    else if (k === 'count') count = num(value);
    else if (['length', 'width', 'height'].includes(k)) dims[k] = num(value);
    else if (k === 'content') content = value;
    else if (k === 'cod') cod = num(value);
    else if (k === 'insurance') insurance = num(value);
    else if (k === 'services') { try { Object.assign(out.services, JSON.parse(value)); } catch { /* ignorieren */ } }
    else if (k === 'carrier') out.carrier = String(value).toLowerCase();
    else out[k] = typeof value === 'string' ? value : String(value);
  }
  out.parcels = [{ weight, count: count || 1, content, ...dims }];
  if (cod) out.services[COD[out.carrier] || 'cashOnDelivery'] = { amount: cod };
  if (insurance) out.services[INSURANCE[out.carrier] || 'additionalInsurance'] = insurance;
  if (!out.product) delete out.product;
  return out;
}

/** Aufträge für die Versandmaske importieren (Scan der Referenz lädt die Daten) */
export function importOrders(items, { clientId, source = 'import' }, user) {
  let created = 0, updated = 0;
  const errors = [];
  items.forEach((it, i) => {
    const input = it.consignee ? it : rowToInput(it);
    const ref = str(input.reference);
    if (!ref) { errors.push({ row: i + 1, message: 'Referenz fehlt' }); return; }
    if (!input.consignee?.name1) { errors.push({ row: i + 1, message: 'Empfängername fehlt' }); return; }
    const ex = q.get('SELECT id, status FROM orders WHERE client_id = ? AND reference = ?', clientId, ref);
    if (ex) {
      if (ex.status === 'shipped') { errors.push({ row: i + 1, message: `${ref}: bereits versendet – nicht überschrieben` }); return; }
      q.run('UPDATE orders SET data = ?, source = ? WHERE id = ?', JSON.stringify(input), source, ex.id); updated++;
    } else { q.insert('orders', { client_id: clientId, reference: ref, data: input, source }); created++; }
  });
  audit(user, 'auftraege.import', 'orders', null, { created, updated, errors: errors.length, source });
  return { created, updated, errors };
}

export function findOrder(reference, clientId) {
  const r = q.get('SELECT * FROM orders WHERE reference = :ref AND (:c IS NULL OR client_id = :c) ORDER BY id DESC LIMIT 1', { ref: String(reference).trim(), c: clientId ?? null });
  if (!r) return null;
  return { id: r.id, clientId: r.client_id, reference: r.reference, status: r.status, source: r.source, shipmentId: r.shipment_id, data: json(r.data, {}), createdAt: r.created_at };
}

/** Stapelverarbeitung: jede Zeile wird eine Sendung (und gedruckt) */
export async function batchShip(items, { clientId, stationId, print = true, source = 'stapel' }, user) {
  const results = [];
  for (const [i, it] of items.entries()) {
    const input = it.consignee ? { ...it } : rowToInput(it);
    input.clientId = input.clientId || clientId;
    input.stationId = stationId;
    input.print = print;
    try {
      const r = await createShipment(input, user, { source });
      results.push({ row: i + 1, ok: true, shipmentId: r.shipment.id, reference: input.reference, trackingNumbers: r.shipment.trackingNumbers, print: r.print, warnings: r.warnings.map(w => w.message) });
    } catch (e) {
      results.push({ row: i + 1, ok: false, reference: input.reference, error: e.message, details: e.details?.errors });
    }
  }
  return results;
}

export function assertItems(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Keine Datensätze übergeben');
  if (items.length > 5000) throw new HttpError(400, 'Max. 5000 Datensätze je Import');
}
