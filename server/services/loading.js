// Verladekontrolle: Packstücke per Scan einer Ladung (LKW/Tour) zuordnen
import { q, tx } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { HttpError } from '../http.js';
import { audit } from '../log.js';
import { loadListPdf } from '../docs/lists.js';
import { today } from '../util.js';

export function listLoads({ status } = {}) {
  return q.all(`SELECT l.*, (SELECT COUNT(*) FROM parcels p WHERE p.load_id = l.id) AS loaded FROM loads l
                WHERE (:s IS NULL OR l.status = :s) ORDER BY l.id DESC LIMIT 100`, { s: status || null })
    .map(l => ({ ...l, carrierName: getCarrier(l.carrier).name }));
}

export function createLoad(data, user) {
  getCarrier(data.carrier);
  const id = q.insert('loads', { name: String(data.name || '').trim() || `Tour ${new Date().toLocaleString('de-DE')}`, carrier: data.carrier, client_id: data.clientId || null, load_date: data.loadDate || today(), plate: data.plate || null, notes: data.notes || null, created_by: user?.username });
  audit(user, 'verladung.anlegen', 'load', id, data);
  return loadDetail(id);
}

function expectedRows(load) {
  return q.all(`SELECT p.id, p.tracking_number, p.weight, p.load_id, p.loaded_at, s.id AS shipment_id, s.reference, s.name1, s.postal_code, s.city, s.parcel_count
                FROM parcels p JOIN shipments s ON s.id = p.shipment_id
                WHERE s.carrier = :carrier AND s.status IN ('created','closed') AND s.ship_date = :d
                  AND (:client IS NULL OR s.client_id = :client) AND (p.load_id IS NULL OR p.load_id = :id)
                ORDER BY s.id, p.seq`, { carrier: load.carrier, d: load.load_date, client: load.client_id, id: load.id })
    .map(r => ({ ...r, loaded_at: r.load_id === load.id ? r.loaded_at : null }));
}

export function loadDetail(id) {
  const load = q.get('SELECT * FROM loads WHERE id = ?', id);
  if (!load) throw new HttpError(404, 'Ladung nicht gefunden');
  const rows = expectedRows(load);
  const byShip = new Map();
  for (const r of rows) {
    const s = byShip.get(r.shipment_id) || { shipmentId: r.shipment_id, reference: r.reference, name1: r.name1, city: r.city, total: 0, loaded: 0 };
    s.total++; if (r.loaded_at) s.loaded++;
    byShip.set(r.shipment_id, s);
  }
  return {
    ...load, carrierName: getCarrier(load.carrier).name,
    parcels: rows, shipments: [...byShip.values()],
    counts: { expected: rows.length, loaded: rows.filter(r => r.loaded_at).length },
  };
}

export function scan(loadId, code, user) {
  const load = q.get('SELECT * FROM loads WHERE id = ?', loadId);
  if (!load) throw new HttpError(404, 'Ladung nicht gefunden');
  if (load.status !== 'open') throw new HttpError(409, 'Ladung ist abgeschlossen');
  const raw = String(code || '').trim();
  const candidates = [raw, raw.replace(/\s/g, ''), raw.replace(/^0+/, '')];
  let p;
  for (const c of candidates) {
    p = q.get(`SELECT p.*, s.carrier, s.status, s.ship_date, s.client_id, s.name1, s.parcel_count FROM parcels p JOIN shipments s ON s.id = p.shipment_id
               WHERE p.tracking_number = ? OR ? LIKE '%' || p.tracking_number || '%' ORDER BY length(p.tracking_number) DESC LIMIT 1`, c, c.length >= 10 ? c : '§');
    if (p) break;
  }
  if (!p) return { ok: false, level: 'error', message: `Unbekanntes Packstück: ${raw}` };
  if (p.status === 'cancelled') return { ok: false, level: 'error', message: `STORNIERT – Packstück ${p.tracking_number} nicht verladen!` };
  if (p.carrier !== load.carrier) return { ok: false, level: 'error', message: `Falscher Frachtführer: ${p.tracking_number} gehört zu ${getCarrier(p.carrier).name}` };
  if (load.client_id && p.client_id !== load.client_id) return { ok: false, level: 'error', message: 'Packstück gehört zu einem anderen Mandanten' };
  if (p.load_id === load.id) return { ok: true, level: 'info', message: `Bereits verladen: ${p.tracking_number}`, parcelId: p.id };
  if (p.load_id) return { ok: false, level: 'error', message: `Packstück ist bereits in Ladung ${p.load_id}` };
  const warn = p.ship_date !== load.load_date ? ` (Versanddatum ${p.ship_date})` : '';
  q.run("UPDATE parcels SET load_id = ?, loaded_at = datetime('now') WHERE id = ?", load.id, p.id);
  const done = q.get('SELECT COUNT(*) AS n FROM parcels WHERE shipment_id = ? AND load_id = ?', p.shipment_id, load.id).n;
  audit(user, 'verladung.scan', 'parcel', p.id, { load: load.id });
  return { ok: true, level: warn ? 'warning' : 'success', message: `${p.tracking_number} → ${p.name1} (${done}/${p.parcel_count})${done === p.parcel_count ? ' – Sendung vollständig' : ''}${warn}`, parcelId: p.id };
}

export function unload(loadId, parcelId, user) {
  q.run('UPDATE parcels SET load_id = NULL, loaded_at = NULL WHERE id = ? AND load_id = ?', parcelId, loadId);
  audit(user, 'verladung.entfernen', 'parcel', parcelId, { load: loadId });
  return loadDetail(loadId);
}

export function closeLoad(loadId, user) {
  tx(() => q.run("UPDATE loads SET status = 'closed', closed_at = datetime('now') WHERE id = ?", loadId));
  audit(user, 'verladung.abschliessen', 'load', loadId);
  return loadDetail(loadId);
}

export function loadPdf(loadId) {
  const d = loadDetail(loadId);
  return loadListPdf({ load: d, rows: d.parcels });
}
