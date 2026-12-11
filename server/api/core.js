// REST-API v1 – Versand, Recherche, Tagesabschluss, Verladung, Statistik, Protokolle, Druckagent
import { q, json, getSetting, setSetting } from '../db.js';
import { HttpError, badRequest, sendBuffer } from '../http.js';
import { login, logout, changePassword, COOKIE } from '../auth.js';
import { config } from '../config.js';
import { carrierInfo, getCarrier } from '../carriers/index.js';
import { listClients, listAccounts, getStation } from '../services/masterdata.js';
import * as ship from '../services/shipments.js';
import { quote } from '../services/rates.js';
import * as rates from '../services/rates.js';
import { checkTable } from '../../shared/freight.js';
import { completeClientJob, retryJob, agentJobsResolved, agentResult } from '../services/printing.js';
import { readScale, agentScaleRequests, agentScaleResult, onAgentWork } from '../services/scale.js';
import { trackShipment, trackingInfo, podDocument, transitStats } from '../services/tracking.js';
import * as fcc from '../services/fcc.js';
import * as imp from '../services/importer.js';
import * as dc from '../services/dayclose.js';
import * as loads from '../services/loading.js';
import { stats } from '../services/stats.js';
import { notifyShipment } from '../services/mail.js';
import { audit } from '../log.js';
import { listAlerts, resolveAlertById } from '../services/alerts.js';
import { str } from '../util.js';
import { lookupOrder } from '../services/interfaces.js';
import { helpIndex, helpPage } from '../services/help.js';
import { VERSION } from '../version.js';

const MIME = { PDF: 'application/pdf', ZPL: 'text/plain; charset=utf-8', PNG: 'image/png' };
const EXT = { PDF: 'pdf', ZPL: 'zpl', PNG: 'png' };

function cookie(sid, maxAgeSec) {
  return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${config.trustProxy ? '; Secure' : ''}`;
}

function scopeClient(user, clientId) {
  if (user.clientId && clientId && Number(clientId) !== user.clientId) throw new HttpError(403, 'Kein Zugriff auf diesen Mandanten');
  return user.clientId || (clientId ? Number(clientId) : null);
}

function assertShipmentAccess(user, id) {
  if (!user.clientId) return;
  const r = q.get('SELECT client_id FROM shipments WHERE id = ?', id);
  if (r && r.client_id !== user.clientId) throw new HttpError(403, 'Kein Zugriff auf diese Sendung');
}

export function registerCore(r) {
  // --- Anmeldung -------------------------------------------------------------
  r.post('/api/v1/auth/login', { public: true }, ({ body, res, ip, req }) => {
    const { sid, user } = login(body.username, body.password, ip, req.headers['user-agent']);
    res.setHeader('Set-Cookie', cookie(sid, config.sessionHours * 3600));
    audit(user, 'anmeldung', 'user', user.id, null, ip);
    return { user };
  });
  r.post('/api/v1/auth/logout', { public: true, allowPwChange: true }, ({ res, user }) => {
    if (user?.sid) logout(user.sid);
    res.setHeader('Set-Cookie', cookie('', 0));
    return { ok: true };
  });
  r.get('/api/v1/me', { role: 'leser', allowPwChange: true }, ({ user }) => ({ user }));
  r.post('/api/v1/me/password', { role: 'leser', allowPwChange: true }, ({ user, body }) => {
    if (user.kind !== 'session') throw badRequest('Nur für angemeldete Benutzer');
    changePassword(user.id, body.oldPassword, body.newPassword);
    audit(user, 'passwort.aendern', 'user', user.id);
    return { ok: true };
  });
  r.put('/api/v1/me/station', { role: 'leser' }, ({ user, body }) => {
    if (user.kind !== 'session') throw badRequest('Nur für angemeldete Benutzer');
    const st = body.stationId ? getStation(Number(body.stationId)) : null;
    if (body.stationId && !st) throw badRequest('Packplatz nicht gefunden');
    q.run('UPDATE users SET station_id = ? WHERE id = ?', st?.id ?? null, user.id);
    return { stationId: st?.id ?? null };
  });

  // --- Stammdaten für die Oberfläche ------------------------------------------
  r.get('/api/v1/help', { role: 'leser' }, ({ user }) => helpIndex(user));
  r.get('/api/v1/help/:name', { role: 'leser' }, ({ user, params }) => helpPage(params.name, user));
  r.get('/api/v1/meta', { role: 'leser' }, ({ user }) => {
    const clients = listClients().filter(c => c.active && (!user.clientId || c.id === user.clientId));
    return {
      version: VERSION,
      carriers: carrierInfo(),
      clients,
      accounts: listAccounts({ activeOnly: true }).filter(a => !user.clientId || a.clientId === user.clientId).map(a => ({ id: a.id, clientId: a.clientId, carrier: a.carrier, carrierName: a.carrierName, name: a.name, mode: a.mode })),
      stations: q.all('SELECT * FROM stations WHERE active = 1 ORDER BY name').map(s => ({ id: s.id, name: s.name, clientId: s.client_id, labelPrinterId: s.label_printer_id, documentPrinterId: s.document_printer_id, settings: json(s.settings, {}) })),
      printers: q.all('SELECT id, name, driver, language, dpi, config, last_status FROM printers WHERE active = 1 ORDER BY name').map(p => ({ ...p, config: (({ host, port, labelWidth, labelHeight }) => ({ host, port, labelWidth, labelHeight }))(json(p.config, {})) })),
      coverAddresses: q.all("SELECT id, client_id, name1, city FROM addresses WHERE type = 'cover' ORDER BY name1"),
      settings: { weightTolerancePercent: getSetting('weightTolerancePercent', 10), scale: getSetting('scale', {}), shipMask: { addressTypeButtons: false, ...getSetting('shipMask', {}) } },
    };
  });

  // --- Labeldruck-API (ERP/WMS): Sendung anlegen und Etikett direkt zurückbekommen ----
  // POST /api/v1/labels?format=zpl|pdf|json  – JSON wie /shipments; Antwort: Etikett(en) roh (ZPL/PDF) oder JSON mit Base64
  r.post('/api/v1/labels', { role: 'versand' }, async ({ user, body, query, res }) => {
    const fmt = String(query.format || body.format || 'json').toLowerCase();
    const input = { ...body, print: body.print === true || query.print === 'true' };
    if (fmt === 'zpl' || fmt === 'pdf') input.labelFormat = fmt.toUpperCase();
    if (query.dpi) input.dpi = Number(query.dpi);
    const result = await ship.createShipment(input, user, { source: 'api' });
    const sh = result.shipment;
    const docs = q.all("SELECT id, kind, format, data FROM documents WHERE shipment_id = ? AND kind IN ('label','return_label','customs') ORDER BY parcel_id, id", sh.id);
    const head = { 'X-Shipment-Id': String(sh.id), 'X-Tracking-Numbers': sh.trackingNumbers.join(','), 'X-Carrier': sh.carrier, ...(result.queued ? { 'X-Queued': 'true' } : {}) };
    if (fmt === 'zpl') {
      const zpl = docs.filter(d => d.format === 'ZPL');
      if (!zpl.length) throw new HttpError(result.queued ? 202 : 422, result.queued ? 'Frachtführer nicht erreichbar – Sendung gepuffert, Etikett folgt (GET /api/v1/shipments/{id})' : 'Kein ZPL-Etikett erhalten');
      return sendBuffer(res, Buffer.concat(zpl.map(d => Buffer.from(d.data))), 'text/plain; charset=utf-8', null, true, head);
    }
    if (fmt === 'pdf') {
      const pdf = docs.filter(d => d.format === 'PDF');
      if (pdf.length === 1) return sendBuffer(res, Buffer.from(pdf[0].data), 'application/pdf', `etikett-${sh.id}.pdf`, true, head);
      if (!pdf.length) throw new HttpError(result.queued ? 202 : 422, result.queued ? 'Frachtführer nicht erreichbar – Sendung gepuffert, Etikett folgt' : 'Kein PDF-Etikett erhalten');
      // mehrere PDF-Dokumente → JSON
    }
    return { shipmentId: sh.id, trackingNumbers: sh.trackingNumbers, carrier: sh.carrier, product: sh.product, cost: sh.cost, queued: !!result.queued, warnings: result.warnings,
      labels: docs.map(d => ({ id: d.id, kind: d.kind, format: d.format, data: Buffer.from(d.data).toString('base64') })) };
  });
  // POST /api/v1/labels/csv  – CSV (Semikolon/Komma, Kopfzeile) im Rumpf, je Zeile eine Sendung; Antwort: Ergebnis-CSV
  r.post('/api/v1/labels/csv', { role: 'versand', raw: true }, async ({ user, body, query, res }) => {
    const text = body.subarray(0, 3).toString('latin1') === '\xEF\xBB\xBF' ? body.toString('utf8') : (query.encoding === 'latin1' ? body.toString('latin1') : body.toString('utf8'));
    const items = imp.parseCsv(text);
    imp.assertItems(items);
    const results = await imp.batchShip(items, { clientId: scopeClient(user, query.clientId ? +query.clientId : null), stationId: query.stationId ? +query.stationId : user.stationId, print: query.print !== 'false', source: 'api' }, user);
    audit(user, 'labels.csv', 'batch', null, { count: items.length, ok: results.filter(x => x.ok).length });
    const lines = ['Zeile;Referenz;Status;Sendungsnummern;Sendung;Fehler', ...results.map(x => [x.row, x.reference ?? '', x.ok ? 'OK' : 'FEHLER', (x.trackingNumbers || []).join(' '), x.shipmentId || '', (x.error || '').replace(/[;\r\n]/g, ' ')].join(';'))];
    sendBuffer(res, Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8'), 'text/csv; charset=utf-8', 'ergebnis.csv', true);
  });

  // --- Sendungen ---------------------------------------------------------------
  r.post('/api/v1/shipments/validate', { role: 'versand' }, ({ user, body }) => ship.validateShipment(body, user));
  r.post('/api/v1/shipments', { role: 'versand' }, async ({ user, body }) => {
    const result = await ship.createShipment(body, user, { source: user.kind === 'apikey' ? 'api' : 'dialog' });
    if (body.returnLabels) {
      result.labels = q.all('SELECT id, kind, format, data FROM documents WHERE shipment_id = ?', result.shipment.id)
        .map(d => ({ id: d.id, kind: d.kind, format: d.format, data: Buffer.from(d.data).toString('base64') }));
    }
    return result;
  });
  r.get('/api/v1/shipments', { role: 'leser' }, ({ user, query }) => ship.searchShipments(query, user));
  r.get('/api/v1/shipments/:id', { role: 'leser' }, ({ user, params }) => { assertShipmentAccess(user, +params.id); return ship.shipmentDetail(+params.id); });
  r.post('/api/v1/shipments/:id/cancel', { role: 'versand' }, ({ user, params }) => { assertShipmentAccess(user, +params.id); return ship.cancelShipment(+params.id, user); });
  // POD: Sendungsstatus und Zustellnachweis
  r.get('/api/v1/shipments/:id/tracking', { role: 'leser' }, ({ user, params }) => { assertShipmentAccess(user, +params.id); return trackingInfo(+params.id); });
  r.post('/api/v1/shipments/:id/tracking', { role: 'versand' }, ({ user, params }) => { assertShipmentAccess(user, +params.id); return trackShipment(+params.id, { force: true }); });
  r.get('/api/v1/shipments/:id/pod', { role: 'leser' }, ({ user, params, res }) => {
    assertShipmentAccess(user, +params.id);
    const d = podDocument(+params.id);
    sendBuffer(res, d.data, d.format === 'PDF' ? 'application/pdf' : 'image/png', d.filename, true);
  });
  r.get('/api/v1/tracking/transit-times', { role: 'leser' }, ({ user, query }) => transitStats({ from: query.from || '2000-01-01', to: query.to || '2999-12-31', clientId: user.clientId || (query.clientId ? +query.clientId : null) }));
  // Notbetrieb: gepufferte Sendung sofort erneut übertragen
  r.post('/api/v1/shipments/:id/retry', { role: 'versand' }, async ({ user, params }) => {
    assertShipmentAccess(user, +params.id);
    const [res] = await ship.processQueue({ force: true, id: +params.id });
    if (!res) throw new HttpError(409, 'Sendung wartet nicht (mehr) auf Übertragung');
    return { ...res, shipment: ship.shipmentDetail(+params.id) };
  });
  r.post('/api/v1/shipments/:id/reprint', { role: 'versand' }, async ({ user, params, body }) => {
    assertShipmentAccess(user, +params.id);
    return { print: await ship.reprintShipment(+params.id, body, user) };
  });
  r.post('/api/v1/shipments/:id/notify', { role: 'versand' }, async ({ user, params }) => {
    assertShipmentAccess(user, +params.id);
    const sent = await notifyShipment(+params.id, { force: true });
    if (!sent) throw badRequest('Keine E-Mail-Adresse beim Empfänger oder Sendung storniert');
    audit(user, 'sendung.avis', 'shipment', params.id);
    return { ok: true };
  });
  r.post('/api/v1/rates/quote', { role: 'leser' }, ({ user, body }) => quote({ clientId: scopeClient(user, body.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id, consignee: body.consignee, parcels: (body.parcels || [{}]).map(p => ({ ...p, weight: Number(String(p.weight || 0).replace(',', '.')) })), services: body.services || {}, onlyCarrier: body.carrier }));

  // --- Dokumente & Druck --------------------------------------------------------
  r.get('/api/v1/documents/:id/content', { role: 'leser' }, ({ user, params, query, res }) => {
    const d = q.get('SELECT * FROM documents WHERE id = ?', +params.id);
    if (!d) throw new HttpError(404, 'Dokument nicht gefunden');
    if (d.shipment_id) assertShipmentAccess(user, d.shipment_id);
    const name = `${d.kind}-${d.shipment_id || d.day_close_id || d.id}-${d.id}.${EXT[d.format] || 'bin'}`;
    sendBuffer(res, Buffer.from(d.data), MIME[d.format] || 'application/octet-stream', name, !query.download);
  });
  r.post('/api/v1/print-jobs/:id/done', { role: 'leser' }, ({ params, body }) => { completeClientJob(+params.id, body.ok !== false, body.error); return { ok: true }; });
  r.post('/api/v1/print-jobs/:id/retry', { role: 'versand' }, async ({ params, user }) => ({ print: [await retryJob(+params.id, user)] }));
  r.get('/api/v1/print-jobs', { role: 'leser' }, ({ query }) => q.all(`SELECT j.*, p.name AS printer, d.kind, d.format, d.shipment_id FROM print_jobs j LEFT JOIN printers p ON p.id = j.printer_id
      JOIN documents d ON d.id = j.document_id WHERE (:s IS NULL OR j.status = :s) ORDER BY j.id DESC LIMIT 100`, { s: query.status || null }));

  // --- Aufträge & Adressbuch ----------------------------------------------------
  r.get('/api/v1/orders/lookup', { role: 'leser' }, async ({ user, query }) => {
    const ref = str(query.reference);
    if (!ref) throw badRequest('Referenz fehlt');
    let order = imp.findOrder(ref, user.clientId);
    if (!order && await lookupOrder(ref, user.clientId, user)) order = imp.findOrder(ref, user.clientId);
    const shipments = q.all("SELECT id, status, tracking_numbers, carrier, created_at FROM shipments WHERE reference = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 5", ref);
    if (!order && !shipments.length) throw new HttpError(404, `Kein Auftrag zur Referenz „${ref}“`);
    return { order, shipments };
  });
  r.get('/api/v1/orders', { role: 'leser' }, ({ user, query }) => {
    const rows = q.all(`SELECT * FROM orders WHERE (:s IS NULL OR status = :s) AND (:c IS NULL OR client_id = :c) AND (:q IS NULL OR reference LIKE :q OR data LIKE :q) ORDER BY id DESC LIMIT :lim`,
      { s: query.status || null, c: user.clientId ?? (query.clientId ? +query.clientId : null), q: query.q ? `%${query.q}%` : null, lim: Math.min(1000, +query.limit || 200) });
    return rows.map(o => ({ id: o.id, clientId: o.client_id, reference: o.reference, status: o.status, source: o.source, shipmentId: o.shipment_id, createdAt: o.created_at, shippedAt: o.shipped_at, data: json(o.data, {}) }));
  });
  r.post('/api/v1/orders', { role: 'versand' }, ({ user, body }) => {
    const clientId = scopeClient(user, body.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id;
    const items = Array.isArray(body.items) ? body.items : body.csv ? imp.parseCsv(body.csv) : [body.order || body];
    imp.assertItems(items);
    return imp.importOrders(items, { clientId, source: user.kind === 'apikey' ? 'api' : 'import' }, user);
  });
  r.delete('/api/v1/orders/:id', { role: 'versand' }, ({ user, params }) => {
    q.run("DELETE FROM orders WHERE id = :id AND status != 'shipped' AND (:c IS NULL OR client_id = :c)", { id: +params.id, c: user.clientId ?? null });
    audit(user, 'auftrag.loeschen', 'order', params.id);
    return { ok: true };
  });

  r.get('/api/v1/addresses', { role: 'leser' }, ({ user, query }) => {
    const like = query.q ? `%${query.q}%` : null;
    return q.all(`SELECT * FROM addresses WHERE type = :t AND (:c IS NULL OR client_id = :c OR client_id IS NULL)
                  AND (:q IS NULL OR name1 LIKE :q OR name2 LIKE :q OR customer_no LIKE :q OR city LIKE :q OR postal_code LIKE :q OR email LIKE :q)
                  ORDER BY name1 LIMIT :lim`, { t: query.type || 'customer', c: user.clientId ?? null, q: like, lim: Math.min(500, +query.limit || 20) });
  });
  const addrRow = (b, user) => ({
    client_id: user.clientId || b.client_id || null, type: b.type === 'cover' ? 'cover' : 'customer', customer_no: str(b.customer_no),
    name1: str(b.name1) || (() => { throw badRequest('Name fehlt'); })(), name2: str(b.name2), name3: str(b.name3), street: str(b.street), house_no: str(b.house_no),
    address_extra: str(b.address_extra), postal_code: str(b.postal_code), city: str(b.city), state: str(b.state), country: (str(b.country) || 'DE').toUpperCase(),
    contact: str(b.contact), phone: str(b.phone), email: str(b.email), notes: str(b.notes),
  });
  r.post('/api/v1/addresses', { role: 'versand' }, ({ user, body }) => {
    const items = Array.isArray(body.items) ? body.items : [body];
    const ids = items.map(b => q.insert('addresses', addrRow(b, user)));
    audit(user, 'adresse.anlegen', 'address', ids.join(','));
    return { ids };
  });
  r.put('/api/v1/addresses/:id', { role: 'versand' }, ({ user, params, body }) => {
    q.update('addresses', +params.id, { ...addrRow(body, user), updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
    return { ok: true };
  });
  r.delete('/api/v1/addresses/:id', { role: 'versand' }, ({ user, params }) => { q.run('DELETE FROM addresses WHERE id = ?', +params.id); audit(user, 'adresse.loeschen', 'address', params.id); return { ok: true }; });

  // --- Stapeldruck --------------------------------------------------------------
  r.post('/api/v1/batch/preview', { role: 'versand' }, ({ body }) => {
    const rows = body.items || imp.parseCsv(body.csv || '');
    imp.assertItems(rows);
    return { columns: Object.keys(rows[0] || {}), rows: rows.slice(0, 2000).map(x => ({ raw: x, input: imp.rowToInput(x) })) };
  });
  r.post('/api/v1/batch/ship', { role: 'versand' }, async ({ user, body }) => {
    const items = body.items || imp.parseCsv(body.csv || '');
    imp.assertItems(items);
    if (items.length > 500) throw badRequest('Stapeldruck: max. 500 Sendungen je Lauf');
    const results = await imp.batchShip(items, { clientId: scopeClient(user, body.clientId), stationId: body.stationId ?? user.stationId, print: body.print !== false }, user);
    audit(user, 'stapeldruck', 'batch', null, { count: items.length, ok: results.filter(r => r.ok).length });
    return { results };
  });

  // --- Tagesabschluss -----------------------------------------------------------
  r.get('/api/v1/dayclose', { role: 'leser' }, ({ user }) => dc.overview(user));
  r.get('/api/v1/dayclose/history', { role: 'leser' }, ({ user, query }) => dc.listCloses(query, user));
  r.get('/api/v1/dayclose/open/:accountId', { role: 'leser' }, ({ params, query }) => dc.openShipments(+params.accountId, query.date || undefined).map(s => ({ id: s.id, reference: s.reference, name1: s.name1, postal_code: s.postal_code, city: s.city, country: s.country, product: s.product, parcel_count: s.parcel_count, total_weight: s.total_weight, tracking_numbers: s.tracking_numbers, ship_date: s.ship_date })));
  r.get('/api/v1/dayclose/:id', { role: 'leser' }, ({ params }) => dc.closeDetail(+params.id));
  r.post('/api/v1/dayclose', { role: 'versand' }, async ({ user, body }) => {
    const ids = body.accountIds || [body.accountId];
    const results = [];
    for (const id of ids) {
      try { results.push({ accountId: id, ok: true, ...(await dc.closeDay(+id, { date: body.date, user, print: body.print !== false, stationId: body.stationId })) }); }
      catch (e) { results.push({ accountId: id, ok: false, error: e.message }); }
    }
    return { results };
  });

  // --- Verladekontrolle ---------------------------------------------------------
  r.get('/api/v1/loads', { role: 'leser' }, ({ query }) => loads.listLoads(query));
  r.post('/api/v1/loads', { role: 'versand' }, ({ user, body }) => loads.createLoad(body, user));
  r.get('/api/v1/loads/:id', { role: 'leser' }, ({ params }) => loads.loadDetail(+params.id));
  r.post('/api/v1/loads/:id/scan', { role: 'versand' }, ({ user, params, body }) => ({ result: loads.scan(+params.id, body.code, user), load: loads.loadDetail(+params.id) }));
  r.post('/api/v1/loads/:id/unload', { role: 'versand' }, ({ user, params, body }) => loads.unload(+params.id, +body.parcelId, user));
  r.post('/api/v1/loads/:id/close', { role: 'versand' }, ({ user, params }) => loads.closeLoad(+params.id, user));
  r.get('/api/v1/loads/:id/pdf', { role: 'leser' }, ({ params, res }) => sendBuffer(res, loads.loadPdf(+params.id), 'application/pdf', `ladeliste-${params.id}.pdf`));

  // --- Statistik ----------------------------------------------------------------
  r.get('/api/v1/stats', { role: 'leser' }, ({ user, query }) => stats(query, user));
  r.get('/api/v1/stats/export', { role: 'leser' }, ({ user, query, res }) => {
    const { rows } = ship.searchShipments({ ...query, limit: 500000 }, user);
    const head = ['ID', 'Datum', 'Status', 'Frachtführer', 'Produkt', 'Konto', 'Referenz', 'Empfänger', 'PLZ', 'Ort', 'Land', 'Packstücke', 'Gewicht', 'Kosten', 'Sendungsnummern', 'Benutzer'];
    const esc = (v) => { const s = String(v ?? ''); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = rows.map(r => [r.id, r.ship_date, r.status, r.carrierName, r.product, r.account_name, r.reference, r.name1, r.postal_code, r.city, r.country, r.parcel_count, String(r.total_weight).replace('.', ','), r.cost != null ? String(r.cost).replace('.', ',') : '', r.trackingNumbers.join(' '), r.created_by].map(esc).join(';'));
    sendBuffer(res, Buffer.from('\uFEFF' + [head.join(';'), ...lines].join('\r\n'), 'utf8'), 'text/csv; charset=utf-8', `sendungen-${query.from || ''}-${query.to || ''}.csv`, false);
  });

  // --- Protokolle ---------------------------------------------------------------
  r.get('/api/v1/logs/app', { role: 'admin' }, ({ query }) => q.all(`SELECT * FROM app_log WHERE (:lvl IS NULL OR level = :lvl) AND (:cat IS NULL OR category = :cat)
      AND (:q IS NULL OR message LIKE :q OR context LIKE :q) AND (:before IS NULL OR id < :before) ORDER BY id DESC LIMIT :lim`,
    { lvl: query.level || null, cat: query.category || null, q: query.q ? `%${query.q}%` : null, before: query.before ? +query.before : null, lim: Math.min(1000, +query.limit || 200) }));
  r.get('/api/v1/logs/comm', { role: 'admin' }, ({ query }) => q.all(`SELECT id, ts, carrier, account_id, shipment_id, operation, method, url, status, duration_ms, error FROM comm_log
      WHERE (:c IS NULL OR carrier = :c) AND (:err = 0 OR status >= 400 OR error IS NOT NULL) AND (:s IS NULL OR shipment_id = :s)
      AND (:q IS NULL OR request LIKE :q OR response LIKE :q OR url LIKE :q) AND (:before IS NULL OR id < :before) ORDER BY id DESC LIMIT :lim`,
    { c: query.carrier || null, err: query.errors === '1' ? 1 : 0, s: query.shipmentId ? +query.shipmentId : null, q: query.q ? `%${query.q}%` : null, before: query.before ? +query.before : null, lim: Math.min(1000, +query.limit || 200) }));
  r.get('/api/v1/logs/comm/:id', { role: 'admin' }, ({ params }) => {
    const row = q.get('SELECT * FROM comm_log WHERE id = ?', +params.id);
    if (!row) throw new HttpError(404, 'Eintrag nicht gefunden');
    return row;
  });
  r.get('/api/v1/logs/audit', { role: 'admin' }, ({ query }) => q.all(`SELECT * FROM audit_log WHERE (:q IS NULL OR action LIKE :q OR username LIKE :q OR details LIKE :q OR entity_id = :qe)
      AND (:before IS NULL OR id < :before) ORDER BY id DESC LIMIT :lim`, { q: query.q ? `%${query.q}%` : null, qe: query.q || null, before: query.before ? +query.before : null, lim: Math.min(1000, +query.limit || 200) }));

  // --- Druckagent ---------------------------------------------------------------
  r.post('/api/v1/agent/hello', { role: 'agent' }, ({ user, body }) => {
    q.run("UPDATE print_agents SET hostname = ?, version = ?, last_seen = datetime('now') WHERE id = ?", str(body.hostname, 100), str(body.version, 20), user.id);
    return { ok: true, printers: q.all('SELECT id, name, language, dpi, config FROM printers WHERE agent_id = ? AND active = 1', user.id).map(p => ({ ...p, config: json(p.config, {}) })) };
  });
  r.get('/api/v1/agent/jobs', { role: 'agent' }, async ({ user, query }) => {
    const wait = Math.min(30, Number(query.wait) || 0) * 1000;
    const until = Date.now() + wait;
    q.run("UPDATE print_agents SET last_seen = datetime('now') WHERE id = ?", user.id);
    for (;;) {
      const scaleRequests = agentScaleRequests(user.id);
      const jobs = await agentJobsResolved(user.id, 10);
      if (jobs.length || scaleRequests.length || Date.now() >= until) return { jobs, scaleRequests };
      // Waagen-Anfragen wecken den Long-Poll sofort, Druckaufträge spätestens nach 0,5 s
      await new Promise(res => { const off = onAgentWork(user.id, () => { off(); res(); }); setTimeout(() => { off(); res(); }, 500); });
    }
  });
  r.post('/api/v1/agent/scale/:id', { role: 'agent' }, ({ user, params, body }) => ({ ok: agentScaleResult(user.id, params.id, body || {}) }));

  // --- Waage (Netzwerkwaage oder über den Druckagenten) --------------------------
  r.post('/api/v1/scale/read', { role: 'versand' }, async ({ user, body }) => readScale(Number(body.stationId) || user.stationId));
  r.post('/api/v1/agent/jobs/:id/result', { role: 'agent' }, ({ user, params, body }) => { agentResult(user.id, +params.id, body.ok !== false, body.error); return { ok: true }; });

  // --- FCC: Frachtkosten, Rechnungsprüfung, Einsparpotenzial ---------------------
  const period = (query) => ({ from: query.from || new Date(Date.now() - 30 * 86400_000).toLocaleDateString('sv-SE'), to: query.to || new Date().toLocaleDateString('sv-SE') });
  r.get('/api/v1/fcc/summary', { role: 'leser' }, ({ user, query }) => fcc.costSummary({ ...period(query), clientId: user.clientId || (query.clientId ? +query.clientId : null) }));
  r.get('/api/v1/fcc/optimize', { role: 'leser' }, ({ user, query }) => fcc.optimize({ ...period(query), clientId: user.clientId || (query.clientId ? +query.clientId : null) }));
  r.get('/api/v1/fcc/invoices', { role: 'admin' }, () => fcc.listInvoices());
  r.get('/api/v1/fcc/invoices/:id', { role: 'admin' }, ({ params }) => fcc.invoiceDetail(+params.id));
  r.post('/api/v1/fcc/invoices', { role: 'admin' }, ({ user, body }) => fcc.importInvoice(body, user));
  r.post('/api/v1/fcc/invoices/columns', { role: 'admin' }, ({ body }) => { const rows = imp.parseCsv(String(body.csv || '')); const headers = rows.length ? Object.keys(rows[0]) : []; return { headers, detected: fcc.detectColumns(headers), sample: rows.slice(0, 5) }; });
  r.put('/api/v1/fcc/invoices/:id', { role: 'admin' }, ({ user, params, body }) => fcc.setInvoiceStatus(+params.id, body.status, body.note, user));
  r.delete('/api/v1/fcc/invoices/:id', { role: 'admin' }, ({ user, params }) => fcc.deleteInvoice(+params.id, user));

  // Preislisten (verhandelte Vertragspreise je Frachtführer/Produkt, optional je Konto/Mandant und Zeitraum)
  r.get('/api/v1/fcc/rates', { role: 'admin' }, () => rates.listRates());
  r.get('/api/v1/fcc/rates/export', { role: 'admin' }, ({ query, res }) => {
    const ids = String(query.ids || '').split(',').map(Number).filter(Boolean);
    sendBuffer(res, Buffer.from(JSON.stringify(rates.exportRates(ids), null, 2)), 'application/json; charset=utf-8', `preislisten-${new Date().toLocaleDateString('sv-SE')}.json`, false);
  });
  r.get('/api/v1/fcc/rates/:id', { role: 'admin' }, ({ params }) => rates.getRate(+params.id));
  r.post('/api/v1/fcc/rates', { role: 'admin' }, ({ user, body }) => { const t = rates.saveRate(body, user); audit(user, 'preisliste.anlegen', 'rate', t.id, { name: t.name }); return t; });
  r.put('/api/v1/fcc/rates/:id', { role: 'admin' }, ({ user, params, body }) => { const t = rates.saveRate(body, user, +params.id); audit(user, 'preisliste.aendern', 'rate', t.id, { name: t.name }); return t; });
  r.delete('/api/v1/fcc/rates/:id', { role: 'admin' }, ({ user, params }) => { const t = rates.getRate(+params.id); q.run('DELETE FROM rate_tables WHERE id = ?', t.id); audit(user, 'preisliste.loeschen', 'rate', t.id, { name: t.name }); return { ok: true }; });
  r.post('/api/v1/fcc/rates/:id/copy', { role: 'admin' }, ({ user, params, body }) => { const t = rates.copyRate(+params.id, body || {}, user); audit(user, 'preisliste.kopieren', 'rate', t.id, { from: +params.id, percent: body?.percent || 0 }); return t; });
  r.post('/api/v1/fcc/rates/import', { role: 'admin' }, ({ user, body }) => { const out = rates.importRates(body, user); audit(user, 'preisliste.import', 'rate', null, { count: out.imported }); return out; });
  // Probe rechnen mit einer (auch ungespeicherten) Liste
  r.post('/api/v1/fcc/rates/test', { role: 'admin' }, ({ body }) => {
    const t = body.table || {};
    const check = checkTable(t);
    const input = body.input || {};
    const parcels = (input.parcels || [{}]).map(p => ({ ...p, weight: Number(String(p.weight ?? 0).replace(',', '.')) || 0 }));
    let result = null;
    try { result = rates.calcCost({ ...t, carrier: t.carrier }, { ...input, parcels }); } catch (e) { check.errors.push(e.message); }
    return { result, ...check };
  });
  r.get('/api/v1/fcc/fuel', { role: 'admin' }, () => getSetting('fuelSurcharges', {}));
  r.put('/api/v1/fcc/fuel', { role: 'admin' }, ({ user, body }) => {
    const out = {};
    for (const [car, list] of Object.entries(body || {})) {
      getCarrier(car);
      out[car] = (Array.isArray(list) ? list : []).filter(x => /^\d{4}-\d{2}$/.test(x.from)).map(x => ({ from: x.from, percent: Number(String(x.percent).replace(',', '.')) || 0 })).sort((a, b) => a.from.localeCompare(b.from));
    }
    setSetting('fuelSurcharges', out);
    audit(user, 'kraftstoffzuschlag.aendern', 'settings', null);
    return out;
  });
  r.post('/api/v1/fcc/recalculate', { role: 'admin' }, ({ user, body }) => {
    const out = rates.recalcCosts({ from: body.from, to: body.to, carrier: body.carrier || null, dryRun: !!body.dryRun });
    if (!out.dryRun) audit(user, 'frachtkosten.neuberechnung', 'shipments', null, { from: body.from, to: body.to, carrier: body.carrier || null, changed: out.changed });
    return out;
  });

  // --- Warnungen (Glocke in der Oberfläche) -------------------------------------
  r.get('/api/v1/alerts', { role: 'leser' }, ({ query }) => listAlerts({ all: query.all === 'true' }));
  r.post('/api/v1/alerts/:id/resolve', { role: 'admin' }, ({ user, params }) => { const ok = resolveAlertById(+params.id); audit(user, 'warnung.erledigt', 'alert', params.id); return { ok }; });

  // --- Frachtführer-Infos (z. B. für ERP) ---------------------------------------
  r.get('/api/v1/carriers', { role: 'leser' }, () => carrierInfo().map(({ accountFields, ...c }) => c));
  r.get('/api/v1/carriers/:id/tracking-url', { role: 'leser' }, ({ params, query }) => ({ url: getCarrier(params.id).trackingUrl(query.number || '') }));
}
