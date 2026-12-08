// POD (Proof of Delivery): Sendungsstatus bei den Frachtführern abfragen, Ereignisse speichern, Zustellnachweis ablegen
import { q, json, tx, getSetting } from '../db.js';
import { getCarrier } from '../carriers/index.js';
import { loadAccount } from './masterdata.js';
import { ctxFor, shipmentDetail } from './shipments.js';
import { HttpError } from '../http.js';
import { log } from '../log.js';
import { PdfDoc } from '../docs/pdf.js';

export const DELIVERY = {
  'pre-transit': 'Daten übermittelt',
  transit: 'unterwegs',
  'out-for-delivery': 'in Zustellung',
  delivered: 'zugestellt',
  exception: 'Problem',
  returned: 'Rücksendung',
  unknown: 'unbekannt',
};
const RANK = { unknown: 0, 'pre-transit': 1, transit: 2, 'out-for-delivery': 3, exception: 4, returned: 5, delivered: 6 };

/** Status der ganzen Sendung aus den Packstücken: zugestellt erst, wenn alle zugestellt sind */
export function aggregate(states) {
  const s = states.filter(Boolean);
  if (!s.length) return 'unknown';
  if (s.every(x => x === 'delivered')) return 'delivered';
  if (s.includes('returned')) return 'returned';
  if (s.includes('exception')) return 'exception';
  return s.filter(x => x !== 'delivered').reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
}

/** Simulierte Sendungsverfolgung (Simulationsmodus): Fortschritt nach Alter der Sendung */
function simulate(created, parcels) {
  const ageH = (Date.now() - Date.parse(`${created.replace(' ', 'T')}Z`)) / 3600_000;
  const at = (h) => new Date(Date.parse(`${created.replace(' ', 'T')}Z`) + h * 3600_000).toISOString();
  const steps = [[0, 'pre-transit', 'Sendungsdaten elektronisch übermittelt', 'Absender'], [3, 'transit', 'Sendung im Start-Paketzentrum bearbeitet', 'Start-Paketzentrum'],
    [14, 'transit', 'Sendung im Ziel-Paketzentrum bearbeitet', 'Ziel-Paketzentrum'], [20, 'out-for-delivery', 'Sendung wird zugestellt', 'Zustellbasis'], [24, 'delivered', 'Sendung zugestellt', 'Empfänger']];
  return parcels.map(p => {
    const events = steps.filter(([h]) => ageH >= h).map(([h, status, text, location]) => ({ time: at(h), code: status.toUpperCase(), status, text, location }));
    const last = events.at(-1);
    return { trackingNumber: p.trackingNumber, status: last?.status || 'unknown', events, deliveredAt: last?.status === 'delivered' ? last.time : null, recipient: last?.status === 'delivered' ? 'Simulation (Empfänger)' : null };
  });
}

function nextCheck(status, createdAt) {
  if (status === 'delivered' || status === 'returned') return null;
  const ageDays = (Date.now() - Date.parse(`${createdAt.replace(' ', 'T')}Z`)) / 86400_000;
  if (ageDays > Number(getSetting('podMaxDays', 30))) return null; // nach 30 Tagen nicht mehr abfragen
  const hours = Number(getSetting('podIntervalHours', 3));
  return new Date(Date.now() + Math.max(0.25, hours) * 3600_000).toISOString();
}

/** Status einer Sendung abfragen und speichern */
export async function trackShipment(id, { force = false } = {}) {
  const sh = shipmentDetail(id);
  if (!['created', 'closed'].includes(sh.status)) throw new HttpError(409, 'Nur erstellte Sendungen haben einen Status beim Frachtführer');
  if (!sh.trackingNumbers.length) throw new HttpError(409, 'Sendung hat keine Sendungsnummer');
  const account = loadAccount(sh.carrierAccountId);
  const carrier = getCarrier(account.carrier);
  const row = q.get('SELECT created_at, delivery_status FROM shipments WHERE id = ?', id);
  if (!force && row.delivery_status === 'delivered') return trackingInfo(id);
  let results;
  if (account.mode === 'simulation') results = simulate(row.created_at, sh.parcels);
  else {
    if (!carrier.track) throw new HttpError(501, `${carrier.name}: Sendungsstatus-Abfrage ist noch nicht angebunden`);
    results = await carrier.track(ctxFor(account, id), sh.parcels.map(p => ({ trackingNumber: p.trackingNumber, carrierData: p.carrierData })), { shipment: sh });
  }
  const status = aggregate(sh.parcels.map(p => results.find(r => r.trackingNumber === p.trackingNumber)?.status || 'unknown'));
  const delivered = results.filter(r => r.deliveredAt).map(r => r.deliveredAt).sort();
  const lastEv = results.flatMap(r => r.events || []).sort((a, b) => String(a.time).localeCompare(String(b.time))).at(-1);
  const before = row.delivery_status;
  tx(() => {
    for (const r of results) {
      for (const e of r.events || []) {
        if (!e.time) continue;
        q.run(`INSERT OR IGNORE INTO tracking_events (shipment_id, tracking_number, ts, code, status, text, location) VALUES (?,?,?,?,?,?,?)`,
          id, r.trackingNumber, e.time, e.code || null, e.status || null, e.text || null, e.location || null);
      }
      if (r.pod?.data) {
        const pid = sh.parcels.find(p => p.trackingNumber === r.trackingNumber)?.id ?? null;
        if (!q.get("SELECT 1 FROM documents WHERE shipment_id = ? AND kind = 'pod' AND parcel_id IS ?", id, pid)) {
          q.insert('documents', { shipment_id: id, parcel_id: pid, kind: 'pod', format: r.pod.format || 'PDF', data: r.pod.data, size: r.pod.data.length, meta: { source: 'carrier' } });
        }
      }
    }
    q.run(`UPDATE shipments SET delivery_status = ?, delivered_at = ?, delivered_to = COALESCE(?, delivered_to), last_event = ?, tracking_checked_at = datetime('now'), tracking_next_at = ? WHERE id = ?`,
      status, status === 'delivered' ? delivered.at(-1) || null : null, results.map(r => r.recipient).filter(Boolean).join(', ') || null,
      lastEv ? `${lastEv.text || lastEv.code}${lastEv.location ? ` (${lastEv.location})` : ''}` : null, nextCheck(status, row.created_at), id);
  });
  if (before !== status && status === 'delivered') log.info('pod', `Sendung ${id} zugestellt${delivered.length ? ` am ${delivered.at(-1)}` : ''}`, { shipmentId: id });
  if (before !== status && status === 'exception') log.warn('pod', `Sendung ${id}: Zustellproblem – ${lastEv?.text || ''}`, { shipmentId: id });
  return trackingInfo(id);
}

export function trackingInfo(id) {
  const r = q.get('SELECT id, delivery_status, delivered_at, delivered_to, last_event, tracking_checked_at, tracking_next_at FROM shipments WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Sendung nicht gefunden');
  return {
    status: r.delivery_status, statusText: DELIVERY[r.delivery_status] || null, deliveredAt: r.delivered_at, deliveredTo: r.delivered_to, lastEvent: r.last_event,
    checkedAt: r.tracking_checked_at, nextCheckAt: r.tracking_next_at,
    events: q.all('SELECT tracking_number AS trackingNumber, ts AS time, code, status, text, location FROM tracking_events WHERE shipment_id = ? ORDER BY ts DESC, id DESC', id),
    pod: q.all("SELECT id, parcel_id, format, created_at FROM documents WHERE shipment_id = ? AND kind = 'pod' ORDER BY id", id),
  };
}

/** Zustellnachweis als PDF: Dokument des Frachtführers, sonst eigener Nachweis aus den Statusdaten */
export function podDocument(id) {
  const carrierDoc = q.get("SELECT id, format, data FROM documents WHERE shipment_id = ? AND kind = 'pod' ORDER BY id LIMIT 1", id);
  if (carrierDoc) return { format: carrierDoc.format, data: Buffer.from(carrierDoc.data), filename: `Zustellnachweis-${id}.${carrierDoc.format.toLowerCase()}` };
  const sh = shipmentDetail(id);
  const t = trackingInfo(id);
  if (t.status !== 'delivered') throw new HttpError(409, 'Sendung ist noch nicht zugestellt');
  const doc = new PdfDoc({ title: `Zustellnachweis ${sh.trackingNumbers[0]}` });
  const pg = doc.addPage(210, 297);
  let y = 22;
  pg.text(20, y, 'Zustellnachweis', { size: 18, bold: true }); y += 8;
  pg.text(20, y, `${sh.carrierName} · ${sh.productName}${sh.mode === 'simulation' ? ' · SIMULATION' : ''}`, { size: 10 }); y += 10;
  const rows = [['Sendungsnummer(n)', sh.trackingNumbers.join(', ')], ['Referenz', sh.reference || '–'], ['Versanddatum', sh.shipDate], ['Empfänger', [sh.consignee.name1, sh.consignee.name2].filter(Boolean).join(', ')],
    ['Anschrift', `${sh.consignee.street || ''} ${sh.consignee.houseNo || ''}, ${sh.consignee.postalCode} ${sh.consignee.city} (${sh.consignee.country})`], ['Zugestellt am', t.deliveredAt ? new Date(t.deliveredAt).toLocaleString('de-DE') : '–'],
    ['Übernommen von', t.deliveredTo || '–'], ['Packstücke', `${sh.parcelCount} · ${String(sh.totalWeight).replace('.', ',')} kg`]];
  for (const [k, v] of rows) { pg.text(20, y, k, { size: 10, color: [0.4, 0.4, 0.4] }); pg.text(70, y, v, { size: 10, maxWidth: 120 }); y += 6; }
  y += 6;
  pg.text(20, y, 'Sendungsverlauf', { size: 12, bold: true }); y += 7;
  for (const e of t.events.slice(0, 30)) {
    pg.text(20, y, new Date(e.time).toLocaleString('de-DE'), { size: 9 });
    pg.text(62, y, e.trackingNumber, { size: 9, mono: true });
    pg.text(100, y, `${e.text || e.code || ''}${e.location ? ` – ${e.location}` : ''}`, { size: 9, maxWidth: 92 });
    y += 5;
    if (y > 270) break;
  }
  pg.text(20, 285, `Erstellt ${new Date().toLocaleString('de-DE')} aus den Statusdaten des Frachtführers (versandzentrale). Rechtsverbindlich ist der Nachweis des Frachtführers.`, { size: 7, color: [0.4, 0.4, 0.4] });
  return { format: 'PDF', data: doc.toBuffer(), filename: `Zustellnachweis-${id}.pdf` };
}

/** Zeitgesteuert: fällige Sendungen abfragen (je Lauf begrenzt, damit Kontingente der Frachtführer reichen) */
let busy = false;
export async function pollTracking({ limit } = {}) {
  if (busy || getSetting('podEnabled', true) === false) return [];
  busy = true;
  const out = [];
  try {
    const firstAfterH = Number(getSetting('podFirstCheckHours', 2));
    const rows = q.all(`SELECT s.id FROM shipments s JOIN carrier_accounts a ON a.id = s.carrier_account_id
                        WHERE s.status IN ('created','closed') AND s.tracking_numbers IS NOT NULL AND a.active = 1
                          AND (s.delivery_status IS NULL OR s.delivery_status NOT IN ('delivered','returned'))
                          AND s.created_at <= datetime('now', ?)
                          AND (s.tracking_next_at IS NULL OR s.tracking_next_at <= ?)
                          AND s.created_at >= datetime('now', ?)
                        ORDER BY COALESCE(s.tracking_checked_at, '') LIMIT ?`,
    `-${firstAfterH * 60} minutes`, new Date().toISOString(), `-${Number(getSetting('podMaxDays', 30))} days`, limit || Number(getSetting('podBatch', 50)));
    for (const r of rows) {
      try { const t = await trackShipment(r.id); out.push({ id: r.id, status: t.status }); }
      catch (e) {
        // bei Fehler später erneut (z. B. Kontingent erschöpft)
        q.run("UPDATE shipments SET tracking_checked_at = datetime('now'), tracking_next_at = ? WHERE id = ?", new Date(Date.now() + 3 * 3600_000).toISOString(), r.id);
        out.push({ id: r.id, error: e.message });
        if (/429|Kontingent|rate/i.test(e.message)) break;
      }
    }
  } finally { busy = false; }
  return out;
}

/** Laufzeiten-Auswertung: Werktage zwischen Versand und Zustellung je Frachtführer/Produkt */
export function transitStats({ from, to, clientId } = {}) {
  const rows = q.all(`SELECT carrier, product, ship_date, delivered_at FROM shipments WHERE delivery_status = 'delivered' AND delivered_at IS NOT NULL
                      AND ship_date BETWEEN :from AND :to AND (:c IS NULL OR client_id = :c)`, { from, to, c: clientId ?? null });
  const groups = new Map();
  for (const r of rows) {
    const d = workdays(r.ship_date, r.delivered_at.slice(0, 10));
    const k = `${r.carrier}|${r.product}`;
    if (!groups.has(k)) groups.set(k, { carrier: r.carrier, product: r.product, n: 0, sum: 0, dist: {} });
    const g = groups.get(k);
    g.n++; g.sum += d; g.dist[Math.min(d, 5)] = (g.dist[Math.min(d, 5)] || 0) + 1;
  }
  return [...groups.values()].map(g => ({ ...g, avgDays: Math.round((g.sum / g.n) * 10) / 10, nextDayRate: Math.round(((g.dist[1] || 0) + (g.dist[0] || 0)) / g.n * 1000) / 10 }));
}

export function workdays(fromDate, toDate) {
  let d = new Date(`${fromDate}T12:00:00Z`), n = 0;
  const end = new Date(`${toDate}T12:00:00Z`);
  while (d < end) { d = new Date(d.getTime() + 86400_000); const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) n++; }
  return n;
}

export const trackingRow = (r) => ({ deliveryStatus: r.delivery_status, deliveredAt: r.delivered_at, deliveredTo: r.delivered_to, lastEvent: r.last_event, cost: r.cost, invoicedCost: r.invoiced_cost, costDetail: json(r.cost_detail) });
