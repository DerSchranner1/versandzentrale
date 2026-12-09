// Import: CSV/JSON → Aufträge oder Sendungen (Stapeldruck, Hotfolder, ERP)
import { q, json } from '../db.js';
import { createShipment } from './shipments.js';
import { HttpError } from '../http.js';
import { audit } from '../log.js';
import { num, str } from '../util.js';
import { parseCsv } from '../../shared/csv.js';
import { rowToInput } from '../../shared/csv-columns.js';

export { parseCsv };

// Zeile → Sendungs-Eingabe liegt in shared/csv-columns.js (auch für die Demo im Browser)
export { rowToInput };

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
