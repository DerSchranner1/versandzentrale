// FCC (Freight-Cost-Calculator): Frachtkosten auswerten, Frachtführer-Rechnungen prüfen, Einsparpotenzial ermitteln
import { q, json, tx, getSetting } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { parseCsv } from '../../shared/csv.js';
import { quote } from './rates.js';
import { HttpError } from '../http.js';
import { audit, log } from '../log.js';

// Spaltennamen in Rechnungsdateien der Frachtführer (CSV/Excel-Export) – Groß-/Kleinschreibung und Sonderzeichen egal
const INVOICE_COLUMNS = {
  tracking: ['sendungsnummer', 'paketnummer', 'paketscheinnummer', 'trackid', 'trackingnumber', 'tracking', 'sendungsnr', 'parcelnumber', 'parcelno', 'shipmentnumber', 'barcode', 'identcode', 'piececode'],
  amount: ['betrag', 'nettobetrag', 'netto', 'summe', 'amount', 'preis', 'entgelt', 'gesamt', 'total', 'netamount', 'charge', 'kosten'],
  date: ['versanddatum', 'datum', 'einlieferungsdatum', 'date', 'shipdate', 'leistungsdatum'],
  weight: ['gewicht', 'weight', 'kg', 'abrechnungsgewicht'],
  description: ['leistung', 'beschreibung', 'artikel', 'produkt', 'description', 'service', 'position', 'text'],
};
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
const eur = (n) => `${Number(n).toFixed(2).replace('.', ',')} €`;

export function detectColumns(headers) {
  const out = {};
  for (const [field, aliases] of Object.entries(INVOICE_COLUMNS)) {
    const hit = headers.find(h => aliases.includes(norm(h))) || headers.find(h => aliases.some(a => norm(h).includes(a)));
    if (hit) out[field] = hit;
  }
  return out;
}

const amountOf = (v) => {
  let s = String(v ?? '').replace(/[€\s]|EUR/gi, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const dateOf = (v) => {
  const s = String(v || '').trim();
  let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[0] : null;
};

/** Toleranz: absolute Abweichung in EUR und/oder Prozent */
function withinTolerance(invoiced, calculated) {
  const t = getSetting('fccTolerance', { abs: 0.05, percent: 1 });
  const diff = Math.abs(invoiced - calculated);
  return diff <= Number(t.abs ?? 0.05) || (calculated > 0 && diff / calculated * 100 <= Number(t.percent ?? 0));
}

function findShipment(trackingNumber, carrier) {
  const tn = String(trackingNumber || '').trim();
  if (!tn) return null;
  const p = q.get(`SELECT s.id, s.status, s.cost, s.ship_date, s.total_weight, s.parcel_count FROM parcels p JOIN shipments s ON s.id = p.shipment_id
                   WHERE (p.tracking_number = ? OR json_extract(p.carrier_data, '$.parcelNumber') = ? OR json_extract(p.carrier_data, '$.trackId') = ?) AND s.carrier = ?`, tn, tn, tn, carrier);
  if (p) return p;
  return q.get('SELECT id, status, cost, ship_date, total_weight, parcel_count FROM shipments WHERE carrier = ? AND (return_tracking_number = ? OR tracking_numbers = ?)', carrier, tn, tn);
}

/**
 * Rechnung importieren und prüfen.
 * Mehrere Zeilen je Sendung (Grundpreis + Zuschläge) werden je Sendung summiert und mit den berechneten Kosten verglichen.
 */
export function importInvoice({ carrier, accountId, invoiceNo, invoiceDate, filename, csv, mapping }, user) {
  getCarrier(carrier);
  const rows = parseCsv(String(csv || ''));
  if (!rows.length) throw new HttpError(400, 'Die Rechnungsdatei enthält keine Zeilen');
  const cols = { ...detectColumns(Object.keys(rows[0])), ...(mapping || {}) };
  if (!cols.tracking || !cols.amount) throw new HttpError(400, `Spalten für Sendungsnummer und Betrag nicht gefunden – vorhanden: ${Object.keys(rows[0]).join(', ')}`, { columns: Object.keys(rows[0]) });
  if (invoiceNo && q.get('SELECT id FROM freight_invoices WHERE carrier = ? AND invoice_no = ?', carrier, invoiceNo)) throw new HttpError(409, `Rechnung ${invoiceNo} wurde schon importiert`);

  const lines = rows.map((r, i) => ({ lineNo: i + 1, tracking: String(r[cols.tracking] || '').trim(), amount: amountOf(r[cols.amount]), date: cols.date ? dateOf(r[cols.date]) : null, weight: cols.weight ? amountOf(r[cols.weight]) : null, description: cols.description ? String(r[cols.description] || '').slice(0, 200) : null }))
    .filter(l => l.amount !== null && (l.tracking || l.description));
  // Summe je Sendung
  const byShipment = new Map();
  for (const l of lines) {
    l.shipment = l.tracking ? findShipment(l.tracking, carrier) : null;
    if (l.shipment) {
      if (!byShipment.has(l.shipment.id)) byShipment.set(l.shipment.id, { shipment: l.shipment, sum: 0, lines: [] });
      const g = byShipment.get(l.shipment.id);
      g.sum += l.amount; g.lines.push(l);
    }
  }
  const result = tx(() => {
    const dates = lines.map(l => l.date).filter(Boolean).sort();
    const id = q.insert('freight_invoices', {
      carrier, carrier_account_id: accountId || null, invoice_no: invoiceNo || null, invoice_date: invoiceDate || null, filename: filename || null,
      period_from: dates[0] || null, period_to: dates.at(-1) || null, line_count: lines.length, total: Math.round(lines.reduce((a, l) => a + l.amount, 0) * 100) / 100, created_by: user?.username || null,
    });
    let deviations = 0, unknown = 0, calculated = 0;
    for (const l of lines) {
      let res = 'info', calc = null, diff = null, note = null;
      if (l.tracking && !l.shipment) { res = 'unknown'; unknown++; note = 'Sendungsnummer nicht in versandzentrale'; }
      else if (l.shipment) {
        const g = byShipment.get(l.shipment.id);
        const first = g.lines[0] === l;
        const earlier = q.get(`SELECT i.invoice_no FROM freight_invoice_lines x JOIN freight_invoices i ON i.id = x.invoice_id WHERE x.shipment_id = ? AND x.invoice_id != ? LIMIT 1`, l.shipment.id, id);
        if (earlier) { res = 'duplicate'; note = `bereits berechnet in Rechnung ${earlier.invoice_no || '?'}`; deviations += first ? 1 : 0; }
        else if (l.shipment.status === 'cancelled') { res = 'cancelled'; note = 'Sendung ist storniert'; deviations += first ? 1 : 0; }
        else if (first) {
          calc = l.shipment.cost;
          if (calc == null) { res = 'info'; note = 'keine Preistabelle für diese Sendung'; }
          else {
            calculated += calc;
            diff = Math.round((g.sum - calc) * 100) / 100;
            res = withinTolerance(g.sum, calc) ? 'ok' : 'deviation';
            if (res === 'deviation') { deviations++; note = `${g.lines.length > 1 ? `${g.lines.length} Positionen, ` : ''}berechnet ${eur(calc)}, Rechnung ${eur(g.sum)}`; }
            else if (g.lines.length > 1) note = `${g.lines.length} Positionen zusammen geprüft`;
          }
        } else { res = 'ok'; note = 'Zuschlag/Position – mit Sendung geprüft'; }
      }
      q.insert('freight_invoice_lines', { invoice_id: id, line_no: l.lineNo, tracking_number: l.tracking || null, shipment_id: l.shipment?.id ?? null, ship_date: l.date, weight: l.weight, description: l.description, amount: l.amount, calculated: calc, difference: diff, result: res, note });
    }
    for (const [sid, g] of byShipment) q.run('UPDATE shipments SET invoiced_cost = ? WHERE id = ?', Math.round(g.sum * 100) / 100, sid);
    q.run("UPDATE freight_invoices SET calculated = ?, deviation_count = ?, unknown_count = ?, status = 'checked' WHERE id = ?", Math.round(calculated * 100) / 100, deviations, unknown, id);
    return id;
  });
  audit(user, 'frachtrechnung.import', 'freight_invoice', result, { carrier, invoiceNo, lines: lines.length });
  log.info('fcc', `Rechnung ${invoiceNo || filename || ''} (${carrier}) geprüft: ${lines.length} Positionen`);
  return invoiceDetail(result);
}

export function listInvoices() {
  return q.all('SELECT * FROM freight_invoices ORDER BY id DESC LIMIT 200').map(i => ({ ...i, carrierName: getCarrier(i.carrier).name, difference: Math.round((i.total - i.calculated) * 100) / 100 }));
}

export function invoiceDetail(id) {
  const inv = q.get('SELECT * FROM freight_invoices WHERE id = ?', id);
  if (!inv) throw new HttpError(404, 'Rechnung nicht gefunden');
  const lines = q.all(`SELECT l.*, s.reference, s.name1, s.postal_code, s.city, s.country, s.product, s.total_weight FROM freight_invoice_lines l LEFT JOIN shipments s ON s.id = l.shipment_id WHERE l.invoice_id = ? ORDER BY l.line_no`, id);
  // nicht berechnete Sendungen im Zeitraum (nur Hinweis: können noch auf der nächsten Rechnung kommen)
  const notBilled = inv.period_from ? q.all(`SELECT id, reference, ship_date, name1, tracking_numbers, cost FROM shipments s WHERE carrier = ? AND status IN ('created','closed') AND mode = 'production'
      AND ship_date BETWEEN ? AND ? AND (? IS NULL OR carrier_account_id = ?) AND NOT EXISTS (SELECT 1 FROM freight_invoice_lines x WHERE x.shipment_id = s.id) ORDER BY ship_date LIMIT 500`,
  inv.carrier, inv.period_from, inv.period_to, inv.carrier_account_id, inv.carrier_account_id) : [];
  const counts = {};
  for (const l of lines) counts[l.result] = (counts[l.result] || 0) + 1;
  return { ...inv, carrierName: getCarrier(inv.carrier).name, difference: Math.round((inv.total - inv.calculated) * 100) / 100, counts, lines, notBilled };
}

export function setInvoiceStatus(id, status, note, user) {
  if (!['open', 'checked', 'approved', 'disputed'].includes(status)) throw new HttpError(400, 'Ungültiger Status');
  q.run('UPDATE freight_invoices SET status = ?, note = COALESCE(?, note) WHERE id = ?', status, note ?? null, id);
  audit(user, 'frachtrechnung.status', 'freight_invoice', id, { status });
  return invoiceDetail(id);
}

export function deleteInvoice(id, user) {
  tx(() => {
    const sids = q.all('SELECT DISTINCT shipment_id FROM freight_invoice_lines WHERE invoice_id = ? AND shipment_id IS NOT NULL', id).map(r => r.shipment_id);
    q.run('DELETE FROM freight_invoices WHERE id = ?', id);
    for (const sid of sids) q.run('UPDATE shipments SET invoiced_cost = (SELECT ROUND(SUM(amount), 2) FROM freight_invoice_lines WHERE shipment_id = ?) WHERE id = ?', sid, sid);
  });
  audit(user, 'frachtrechnung.loeschen', 'freight_invoice', id);
  return { ok: true };
}

/** Kostenauswertung je Frachtführer/Produkt und Monat */
export function costSummary({ from, to, clientId }) {
  const p = { from, to, c: clientId ?? null };
  const w = `FROM shipments WHERE status != 'cancelled' AND ship_date BETWEEN :from AND :to AND (:c IS NULL OR client_id = :c)`;
  const name = (c) => { try { return getCarrier(c).name; } catch { return c; } };
  const byCarrier = q.all(`SELECT carrier, product, COUNT(*) AS shipments, SUM(parcel_count) AS parcels, ROUND(SUM(total_weight), 1) AS weight,
                                  ROUND(SUM(cost), 2) AS cost, ROUND(SUM(invoiced_cost), 2) AS invoiced, SUM(CASE WHEN cost IS NULL THEN 1 ELSE 0 END) AS withoutRate,
                                  SUM(CASE WHEN invoiced_cost IS NOT NULL THEN 1 ELSE 0 END) AS invoicedCount, ROUND(SUM(CASE WHEN invoiced_cost IS NOT NULL THEN cost END), 2) AS costInvoiced
                           ${w} GROUP BY carrier, product ORDER BY cost DESC`, p)
    .map(r => ({ ...r, carrierName: name(r.carrier), productName: (() => { try { return getCarrier(r.carrier).products.find(x => x.code === r.product)?.name || r.product; } catch { return r.product; } })(), perParcel: r.parcels && r.cost != null ? Math.round(r.cost / r.parcels * 100) / 100 : null }));
  const byMonth = q.all(`SELECT substr(ship_date, 1, 7) AS month, carrier, ROUND(SUM(cost), 2) AS cost, ROUND(SUM(invoiced_cost), 2) AS invoiced, SUM(parcel_count) AS parcels ${w} GROUP BY month, carrier ORDER BY month`, p);
  const totals = q.get(`SELECT COUNT(*) AS shipments, SUM(parcel_count) AS parcels, ROUND(SUM(cost), 2) AS cost, ROUND(SUM(invoiced_cost), 2) AS invoiced,
                               ROUND(SUM(CASE WHEN invoiced_cost IS NOT NULL THEN cost END), 2) AS costInvoiced, SUM(CASE WHEN invoiced_cost IS NOT NULL THEN 1 ELSE 0 END) AS invoicedCount ${w}`, p);
  return { from, to, totals, byCarrier, byMonth };
}

/** Einsparpotenzial: jede Sendung mit allen Preistabellen des Mandanten neu rechnen (ohne Services) */
export function optimize({ from, to, clientId, limit = 5000 }) {
  const rows = q.all(`SELECT s.id, s.client_id, s.carrier, s.product, s.cost, s.consignee, s.ship_date FROM shipments s WHERE s.status != 'cancelled' AND s.cost IS NOT NULL
                      AND s.ship_date BETWEEN :from AND :to AND (:c IS NULL OR s.client_id = :c) ORDER BY s.id DESC LIMIT :l`, { from, to, c: clientId ?? null, l: limit });
  let actual = 0, best = 0;
  const switches = new Map();
  const examples = [];
  for (const r of rows) {
    const parcels = q.all('SELECT weight, length, width, height FROM parcels WHERE shipment_id = ?', r.id);
    const offers = quote({ clientId: r.client_id, consignee: json(r.consignee, {}), parcels, services: {}, shipDate: r.ship_date }).filter(o => o.price != null);
    actual += r.cost;
    const b = offers[0];
    if (!b || b.price >= r.cost - 0.005) { best += r.cost; continue; }
    best += b.price;
    const k = `${r.carrier}/${r.product} → ${b.carrier}/${b.product}`;
    const sw = switches.get(k) || { from: `${getCarrier(r.carrier).name} ${r.product}`, to: `${b.carrierName} ${b.productName}`, count: 0, saving: 0 };
    sw.count++; sw.saving += r.cost - b.price;
    switches.set(k, sw);
    if (examples.length < 20) examples.push({ id: r.id, actual: r.cost, best: b.price, bestCarrier: `${b.carrierName} ${b.productName}` });
  }
  const round = (n) => Math.round(n * 100) / 100;
  return { from, to, shipments: rows.length, actual: round(actual), best: round(best), saving: round(actual - best),
    switches: [...switches.values()].map(s => ({ ...s, saving: round(s.saving) })).sort((a, b) => b.saving - a.saving), examples,
    note: 'Vergleich ohne Zusatzleistungen auf Basis der hinterlegten Preistabellen; Laufzeit und Servicequalität sind nicht berücksichtigt.' };
}
