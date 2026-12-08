// Import: CSV/JSON → Aufträge oder Sendungen (Stapeldruck, Hotfolder, ERP)
import fs from 'node:fs';
import path from 'node:path';
import { q, json, getSetting } from '../db.js';
import { createShipment } from './shipments.js';
import { HttpError } from '../http.js';
import { log, audit } from '../log.js';
import { config } from '../config.js';
import { num, str } from '../util.js';

/** CSV mit automatischer Trennzeichen-Erkennung (; , Tab), Anführungszeichen, BOM */
export function parseCsv(text) {
  text = String(text).replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const delim = [';', '\t', ','].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') inQ = false;
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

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
for (const [k, list] of Object.entries(ALIASES)) for (const a of list) LOOKUP.set(a.toLowerCase().replace(/[\s_.-]/g, ''), k);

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
    if (k.startsWith('consignee.')) out.consignee[k.slice(10)] = value;
    else if (k === 'weight') weight = num(value);
    else if (k === 'count') count = num(value);
    else if (['length', 'width', 'height'].includes(k)) dims[k] = num(value);
    else if (k === 'content') content = value;
    else if (k === 'cod') cod = num(value);
    else if (k === 'insurance') insurance = num(value);
    else if (k === 'services') { try { Object.assign(out.services, JSON.parse(value)); } catch { /* ignorieren */ } }
    else if (k === 'carrier') out.carrier = value.toLowerCase();
    else out[k] = value;
  }
  out.parcels = [{ weight, count: count || 1, content, ...dims }];
  if (cod) out.services[out.carrier === 'gls' ? 'cash' : 'cashOnDelivery'] = { amount: cod };
  if (insurance) out.services[out.carrier === 'gls' ? 'addonliability' : 'additionalInsurance'] = insurance;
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
  return { id: r.id, clientId: r.client_id, reference: r.reference, status: r.status, shipmentId: r.shipment_id, data: json(r.data, {}), createdAt: r.created_at };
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

// ---------------------------------------------------------------------------
// Hotfolder: Dateien in <hotfolder>/in werden verarbeitet, Ergebnis nach out/, Original nach done/ oder error/
// ---------------------------------------------------------------------------
let busy = false;
export async function pollHotfolder() {
  const hf = getSetting('hotfolder', { enabled: false });
  if (!hf.enabled || busy) return;
  busy = true;
  try {
    const dir = hf.directory || config.hotfolder;
    for (const sub of ['in', 'out', 'done', 'error']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    const files = fs.readdirSync(path.join(dir, 'in')).filter(f => /\.(csv|json|txt)$/i.test(f)).sort();
    for (const f of files) {
      const src = path.join(dir, 'in', f);
      // Datei noch im Schreiben? → beim nächsten Durchlauf
      const st = fs.statSync(src);
      if (Date.now() - st.mtimeMs < 2000) continue;
      const user = { username: 'hotfolder', role: 'versand' };
      try {
        const text = fs.readFileSync(src, 'utf8');
        const items = /\.json$/i.test(f) ? [].concat(JSON.parse(text)) : parseCsv(text);
        const clientId = Number(hf.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id;
        let result;
        if (hf.mode === 'ship') result = await batchShip(items, { clientId, stationId: Number(hf.stationId) || null, print: hf.print !== false, source: 'hotfolder' }, user);
        else result = importOrders(items, { clientId, source: 'hotfolder' }, user);
        const base = f.replace(/\.[^.]+$/, '');
        fs.writeFileSync(path.join(dir, 'out', `${base}.result.json`), JSON.stringify(result, null, 2));
        if (hf.mode === 'ship' && Array.isArray(result)) {
          const csv = ['Zeile;Referenz;Status;Sendungsnummern;Fehler', ...result.map(r => [r.row, r.reference ?? '', r.ok ? 'OK' : 'FEHLER', (r.trackingNumbers || []).join(' '), (r.error || '').replace(/[;\n]/g, ' ')].join(';'))].join('\r\n');
          fs.writeFileSync(path.join(dir, 'out', `${base}.result.csv`), '﻿' + csv);
        }
        fs.renameSync(src, path.join(dir, 'done', `${Date.now()}_${f}`));
        log.info('hotfolder', `${f} verarbeitet`);
      } catch (e) {
        fs.renameSync(src, path.join(dir, 'error', `${Date.now()}_${f}`));
        fs.writeFileSync(path.join(dir, 'error', `${Date.now()}_${f}.fehler.txt`), e.stack || e.message);
        log.error('hotfolder', `${f}: ${e.message}`);
      }
    }
  } catch (e) {
    log.error('hotfolder', e.message);
  } finally { busy = false; }
}

export function assertItems(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Keine Datensätze übergeben');
  if (items.length > 5000) throw new HttpError(400, 'Max. 5000 Datensätze je Import');
}
