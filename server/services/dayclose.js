// Tagesabschluss je Frachtführer-Konto
import { q, json, tx } from '../db.js';
import { getCarrier, impl } from '../carriers/index.js';
import { loadAccount, getClient, getStation } from './masterdata.js';
import { ctxFor } from './shipments.js';
import { printDocuments } from './printing.js';
import { dayCloseListPdf, dangerousGoodsListPdf } from '../docs/lists.js';
import { HttpError } from '../http.js';
import { log, audit } from '../log.js';
import { today } from '../util.js';
import { createTransfer, sendTransfer, listTransfers } from './transfers.js';

export function openShipments(accountId, date = today()) {
  return q.all(`SELECT * FROM shipments WHERE carrier_account_id = ? AND status = 'created' AND day_close_id IS NULL AND ship_date <= ? ORDER BY id`, accountId, date);
}

/** Übersicht: je Konto offene Sendungen und letzter Abschluss */
export function overview(user) {
  const accounts = q.all(`SELECT a.*, c.name AS client_name FROM carrier_accounts a JOIN clients c ON c.id = a.client_id
                          WHERE a.active = 1 AND (:uc IS NULL OR a.client_id = :uc) ORDER BY c.name, a.carrier, a.name`, { uc: user?.clientId ?? null });
  return accounts.map(a => {
    const open = q.get(`SELECT COUNT(*) AS n, COALESCE(SUM(parcel_count),0) AS parcels, COALESCE(SUM(total_weight),0) AS weight, MIN(ship_date) AS oldest
                        FROM shipments WHERE carrier_account_id = ? AND status = 'created' AND day_close_id IS NULL AND ship_date <= ?`, a.id, today());
    const future = q.get(`SELECT COUNT(*) AS n FROM shipments WHERE carrier_account_id = ? AND status = 'created' AND ship_date > ?`, a.id, today()).n;
    const last = q.get('SELECT * FROM day_closes WHERE carrier_account_id = ? ORDER BY id DESC LIMIT 1', a.id);
    return { accountId: a.id, accountName: a.name, clientName: a.client_name, carrier: a.carrier, carrierName: getCarrier(a.carrier).name, mode: a.mode, autoCloseTime: a.auto_close_time, open, futureCount: future, last };
  });
}

function shipmentForCarrier(r) {
  const parcels = q.all('SELECT * FROM parcels WHERE shipment_id = ? ORDER BY seq', r.id).map(p => ({ id: p.id, trackingNumber: p.tracking_number, weight: p.weight, length: p.length, width: p.width, height: p.height, reference: p.reference, content: p.content, carrierData: json(p.carrier_data, {}) }));
  return {
    id: r.id, shipDate: r.ship_date, product: r.product, reference: r.reference, reference2: r.reference2,
    consignee: json(r.consignee, {}), shipper: json(r.shipper, {}), coverAddress: json(r.cover_address), services: json(r.services, {}),
    trackingNumbers: (r.tracking_numbers || '').split(',').filter(Boolean), parcels, carrierData: json(r.carrier_data, {}),
  };
}

export async function closeDay(accountId, { date = today(), user, automatic = false, print = true, stationId } = {}) {
  const account = loadAccount(accountId);
  const rows = openShipments(accountId, date);
  if (!rows.length) throw new HttpError(400, `Keine offenen Sendungen für ${account.name}`);
  const carrier = getCarrier(account.carrier);
  let result;
  try {
    result = await impl(account).closeDay(ctxFor(account), rows.map(shipmentForCarrier), { date });
  } catch (e) {
    const id = q.insert('day_closes', { carrier_account_id: accountId, carrier: account.carrier, close_date: date, status: 'error', shipment_count: 0, message: e.message, automatic, created_by: user?.username || (automatic ? 'automatisch' : null) });
    log.error('tagesabschluss', `Tagesabschluss ${account.name} fehlgeschlagen: ${e.message}`, { closeId: id });
    throw new HttpError(422, `Tagesabschluss fehlgeschlagen: ${e.message}`);
  }
  const okNumbers = new Set(result.results.filter(r => r.ok).map(r => r.trackingNumber));
  const closedRows = rows.filter(r => {
    const nums = (r.tracking_numbers || '').split(',');
    return nums.some(n => okNumbers.has(n)) || result.results.length === 0 || result.ok;
  });
  const status = closedRows.length === rows.length ? 'ok' : closedRows.length ? 'partial' : 'error';
  const closeId = tx(() => {
    const id = q.insert('day_closes', {
      carrier_account_id: accountId, carrier: account.carrier, close_date: date, status,
      shipment_count: closedRows.length, parcel_count: closedRows.reduce((a, r) => a + r.parcel_count, 0),
      total_weight: Math.round(closedRows.reduce((a, r) => a + r.total_weight, 0) * 1000) / 1000,
      carrier_ref: result.reference || null, message: result.message, automatic, created_by: user?.username || (automatic ? 'automatisch' : null),
    });
    for (const r of closedRows) q.run("UPDATE shipments SET status = 'closed', day_close_id = ?, closed_at = datetime('now') WHERE id = ?", id, r.id);
    for (const d of result.documents || []) q.insert('documents', { day_close_id: id, kind: d.kind, format: d.format, data: d.data, size: d.data.length, meta: d.meta || null });
    for (const t of result.transfers || []) createTransfer({ accountId, dayCloseId: id, carrier: account.carrier, filename: t.filename, content: t.content, semaphore: t.semaphore });
    return id;
  });
  // Datenübertragung (EDI) sofort versuchen; Fehler werden vom Zeitplaner wiederholt
  for (const t of q.all("SELECT id FROM transfers WHERE day_close_id = ? AND status = 'pending'", closeId)) await sendTransfer(t.id);
  // eigene Liste (Bruttosummenliste) und ggf. Gefahrgutliste
  const close = q.get('SELECT * FROM day_closes WHERE id = ?', closeId);
  const shipments = closedRows.map(r => ({ ...r, productName: carrier.products.find(p => p.code === r.product)?.name }));
  const list = dayCloseListPdf({ close, account, client: getClient(account.clientId), shipments });
  q.insert('documents', { day_close_id: closeId, kind: 'list', format: 'PDF', data: list, size: list.length });
  const dg = closedRows.flatMap(r => (json(r.dangerous_goods, []) || []).map(d => ({ ...d, trackingNumber: (r.tracking_numbers || '').split(',')[d.parcelIndex || 0] })));
  if (dg.length) {
    const pdf = dangerousGoodsListPdf({ title: `${account.carrierName} – ${account.name}`, date, items: dg });
    q.insert('documents', { day_close_id: closeId, kind: 'dg_list', format: 'PDF', data: pdf, size: pdf.length });
  }
  audit(user || 'system', 'tagesabschluss', 'day_close', closeId, { account: account.name, shipments: closedRows.length, status, automatic });
  log.info('tagesabschluss', `Tagesabschluss ${account.name}: ${closedRows.length} Sendung(en), Status ${status}${result.message ? ` – ${result.message}` : ''}`);

  let printResults = [];
  if (print) {
    const station = getStation(stationId ?? user?.stationId);
    const docIds = q.all("SELECT id FROM documents WHERE day_close_id = ? AND format = 'PDF' ORDER BY id", closeId).map(d => d.id);
    printResults = await printDocuments(docIds, { printerId: station?.documentPrinterId || null, user, stationId: station?.id });
  }
  return { close: closeDetail(closeId), print: printResults };
}

export function closeDetail(id) {
  const c = q.get('SELECT d.*, a.name AS account_name FROM day_closes d LEFT JOIN carrier_accounts a ON a.id = d.carrier_account_id WHERE d.id = ?', id);
  if (!c) throw new HttpError(404, 'Tagesabschluss nicht gefunden');
  return {
    ...c, carrierName: getCarrier(c.carrier).name,
    documents: q.all('SELECT id, kind, format, size, meta, created_at FROM documents WHERE day_close_id = ? ORDER BY id', id),
    shipments: q.all('SELECT id, reference, name1, postal_code, city, country, parcel_count, total_weight, tracking_numbers FROM shipments WHERE day_close_id = ? ORDER BY id', id),
    transfers: listTransfers({ dayCloseId: id }),
  };
}

export function listCloses({ limit = 50, accountId } = {}, user) {
  return q.all(`SELECT d.*, a.name AS account_name FROM day_closes d LEFT JOIN carrier_accounts a ON a.id = d.carrier_account_id
                WHERE (:acc IS NULL OR d.carrier_account_id = :acc) AND (:uc IS NULL OR a.client_id = :uc)
                ORDER BY d.id DESC LIMIT :lim`, { acc: accountId ? Number(accountId) : null, uc: user?.clientId ?? null, lim: Math.min(500, Number(limit) || 50) })
    .map(c => ({ ...c, carrierName: getCarrier(c.carrier).name }));
}
