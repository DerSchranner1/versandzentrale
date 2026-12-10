// Sendungen: anlegen, prüfen, stornieren, nachdrucken, suchen
import { markAccount } from './masterdata.js';
import { q, json, tx, getSetting } from '../db.js';
import { getCarrier, impl, localLabels } from '../carriers/index.js';
import { loadAccount, getClient, listAccounts, getStation } from './masterdata.js';
import { labelSpecForPrinter, printDocuments, getPrinter } from './printing.js';
import { quote, tableFor, calcCost } from './rates.js';
import { checkAddress, splitStreet } from '../../shared/address.js';
import { needsCustoms } from '../../shared/countries.js';
import { HttpError } from '../http.js';
import { log, audit } from '../log.js';
import { today, num, str } from '../util.js';
import { notifyShipment } from './mail.js';

const ADDRESS_FIELDS = ['type', 'name1', 'name2', 'name3', 'street', 'houseNo', 'addressExtra', 'postalCode', 'city', 'state', 'country', 'contact', 'phone', 'mobile', 'email', 'customerNo', 'lockerId', 'postNumber', 'retailId', 'parcelShopId', 'poBoxId', 'category'];

export function normAddress(a = {}) {
  const out = {};
  for (const f of ADDRESS_FIELDS) { const v = str(a[f]); if (v !== undefined) out[f] = v; }
  out.type = out.type || 'address';
  out.country = (out.country || 'DE').toUpperCase();
  if (out.type === 'address' && out.street && !out.houseNo) {
    const sp = splitStreet(out.street);
    if (sp.houseNo) { out.street = sp.street; out.houseNo = sp.houseNo; }
  }
  if (out.postalCode && out.country === 'NL') out.postalCode = out.postalCode.toUpperCase();
  return out;
}

function normServices(sv = {}, carrier) {
  const out = {};
  for (const [code, v] of Object.entries(sv || {})) {
    const def = carrier?.services.find(s => s.code === code);
    if (v === undefined || v === null || v === false || v === '') continue;
    if (def?.type === 'group') {
      const g = {};
      for (const f of def.fields) {
        let x = v[f.code];
        if (f.type === 'amount') x = num(x);
        else x = str(x);
        if (x !== undefined) g[f.code] = x;
      }
      if (Object.keys(g).length) out[code] = g;
    } else if (def?.type === 'amount') { const n = num(v); if (n) out[code] = n; }
    else if (def?.type === 'flag') { if (v === true || v === 'true' || v === 1 || v === '1' || v === 'on') out[code] = true; }
    else { const s = str(v); if (s) out[code] = s; }
  }
  return out;
}

function normParcels(list) {
  const parcels = (Array.isArray(list) && list.length ? list : [{}]).flatMap(p => {
    const n = Math.max(1, Math.min(150, Math.round(num(p.count) || 1)));
    const one = { weight: num(p.weight), length: num(p.length), width: num(p.width), height: num(p.height), reference: str(p.reference, 40), content: str(p.content, 255) };
    return Array.from({ length: n }, () => ({ ...one }));
  });
  return parcels;
}

function normCustoms(c) {
  if (!c || !Array.isArray(c.items) || !c.items.length) return c && c.exportType ? { ...c, items: [] } : undefined;
  return {
    exportType: str(c.exportType), exportDescription: str(c.exportDescription), invoiceNo: str(c.invoiceNo),
    shippingConditions: str(c.shippingConditions), mrn: str(c.mrn), permitNo: str(c.permitNo), attestationNo: str(c.attestationNo),
    postalCharges: num(c.postalCharges) || 0, currency: str(c.currency) || 'EUR',
    shipperCustomsRef: str(c.shipperCustomsRef), consigneeCustomsRef: str(c.consigneeCustomsRef),
    items: c.items.filter(i => str(i.description)).map(i => ({
      description: str(i.description, 256), quantity: num(i.quantity) || 1, value: num(i.value) || 0,
      weight: num(i.weight) || 0, hsCode: str(i.hsCode), origin: (str(i.origin) || 'DE').toUpperCase(),
    })),
  };
}

function normDangerous(list) {
  if (!Array.isArray(list)) return undefined;
  const out = list.filter(d => str(d.unNumber) || d.lq).map(d => ({
    unNumber: str(d.unNumber, 8), description: str(d.description, 120), packingGroup: str(d.packingGroup, 4),
    category: num(d.category) ?? 3, quantity: num(d.quantity) || 0, lq: !!d.lq, glsHazNo: str(d.glsHazNo, 8),
    parcelIndex: num(d.parcelIndex) ?? 0,
  }));
  return out.length ? out : undefined;
}

/** Ermittelt Mandant, Konto, Produkt und baut die normalisierte Sendung */
export function prepare(input, user) {
  const station = getStation(input.stationId ?? user?.stationId);
  const clientId = Number(input.clientId || user?.clientId || station?.clientId || q.get('SELECT id FROM clients WHERE active = 1 ORDER BY id LIMIT 1')?.id);
  const client = getClient(clientId);
  if (!client) throw new HttpError(400, 'Kein Mandant gewählt/angelegt');
  if (user?.clientId && user.clientId !== clientId) throw new HttpError(403, 'Kein Zugriff auf diesen Mandanten');

  const consignee = normAddress(input.consignee);
  const parcels = normParcels(input.parcels);
  let account, carrier;
  const wantAuto = !input.carrierAccountId || input.carrierAccountId === 'auto';
  if (!wantAuto) {
    account = loadAccount(Number(input.carrierAccountId));
    if (account.clientId !== clientId) throw new HttpError(400, 'Das Frachtführer-Konto gehört zu einem anderen Mandanten');
  } else if (input.carrier) {
    const a = listAccounts({ clientId, activeOnly: true }).find(x => x.carrier === input.carrier);
    if (!a) throw new HttpError(400, `Kein aktives ${input.carrier.toUpperCase()}-Konto für diesen Mandanten`);
    account = loadAccount(a.id);
  } else {
    const prelim = normServices(input.services, null);
    const offers = quote({ clientId, consignee, parcels: parcels.map(p => ({ ...p, weight: p.weight || 0 })), services: prelim });
    if (!offers.length) throw new HttpError(422, 'Kein Frachtführer/Produkt passt zu Ziel, Gewicht und Services');
    account = loadAccount(offers[0].accountId);
    input.product = offers[0].product;
  }
  if (!account.active) throw new HttpError(400, `Konto "${account.name}" ist deaktiviert`);
  carrier = getCarrier(account.carrier);
  const product = input.product || carrier.defaultProduct(consignee.country);

  let coverAddress;
  if (input.coverAddressId) {
    const r = q.get("SELECT * FROM addresses WHERE id = ? AND type = 'cover'", input.coverAddressId);
    if (r) coverAddress = normAddress({ name1: r.name1, name2: r.name2, name3: r.name3, street: r.street, houseNo: r.house_no, postalCode: r.postal_code, city: r.city, country: r.country, phone: r.phone, email: r.email });
  } else if (input.coverAddress?.name1) coverAddress = normAddress(input.coverAddress);

  let shipDate = str(input.shipDate) || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(shipDate)) throw new HttpError(400, 'Versanddatum als JJJJ-MM-TT angeben');
  if (shipDate < today()) shipDate = today();

  const s = {
    clientId, client, account, carrier, station,
    product, shipDate,
    reference: str(input.reference, 50), reference2: str(input.reference2, 50), costCenter: str(input.costCenter, 50),
    note1: str(input.note1, 50), note2: str(input.note2, 50),
    consignee,
    shipper: normAddress(client.sender),
    returnAddress: client.returnAddress?.name1 ? normAddress(client.returnAddress) : normAddress(client.sender),
    coverAddress,
    parcels,
    services: normServices(input.services, carrier),
    customs: normCustoms(input.customs),
    dangerousGoods: normDangerous(input.dangerousGoods),
    orderId: input.orderId ? Number(input.orderId) : undefined,
    identifier: user?.username,
  };
  return s;
}

/** Allgemeine + frachtführerspezifische Prüfung */
export function check(s) {
  const errors = [], warnings = [];
  const a = checkAddress(s.consignee);
  errors.push(...a.errors.map(e => ({ ...e, field: `consignee.${e.field}` })));
  warnings.push(...a.warnings.map(e => ({ ...e, field: `consignee.${e.field}` })));
  if (!s.shipper?.name1 || !s.shipper?.postalCode) errors.push({ field: 'shipper', message: 'Absenderadresse des Mandanten ist unvollständig (Admin → Mandanten)' });
  s.parcels.forEach((p, i) => { if (!(p.weight > 0)) errors.push({ field: `parcels.${i}.weight`, message: `Packstück ${i + 1}: Gewicht fehlt` }); });
  if (!s.carrier.products.some(p => p.code === s.product)) errors.push({ field: 'product', message: `Produkt ${s.product} gibt es bei ${s.carrier.name} nicht` });
  if (needsCustoms(s.shipper?.country, s.consignee.country) && s.customs?.items?.length) {
    const sumW = s.customs.items.reduce((x, i) => x + i.weight * 1, 0);
    const total = s.parcels.reduce((x, p) => x + (p.weight || 0), 0);
    if (sumW > total + 0.001) warnings.push({ field: 'customs', message: 'Warengewicht laut Zollangaben ist größer als das Paketgewicht' });
  }
  if (s.consignee.type === 'address' && s.consignee.country === 'DE' && s.consignee.street && /packstation|postfiliale/i.test(s.consignee.street)) {
    warnings.push({ field: 'consignee.street', message: 'Sieht nach Packstation/Postfiliale aus – bitte Adresstyp umstellen' });
  }
  const cv = s.carrier.validate(s, s.account);
  errors.push(...cv.errors);
  // frachtführerspezifische Warnung ersetzt die allgemeine zum selben Feld
  for (const w of cv.warnings) { const i = warnings.findIndex(x => x.field === w.field); if (i >= 0) warnings.splice(i, 1); warnings.push(w); }
  // Soll-Gewicht aus dem Auftrag
  if (s.orderId) {
    const o = q.get('SELECT data FROM orders WHERE id = ?', s.orderId);
    const expected = num(json(o?.data, {})?.expectedWeight);
    const tol = Number(getSetting('weightTolerancePercent', 10));
    const total = s.parcels.reduce((x, p) => x + (p.weight || 0), 0);
    if (expected && Math.abs(total - expected) / expected * 100 > tol) warnings.push({ field: 'parcels', message: `Gewicht ${total.toLocaleString('de-DE')} kg weicht mehr als ${tol} % vom Soll (${expected.toLocaleString('de-DE')} kg) ab` });
  }
  return { errors, warnings };
}

function labelPrinterFor(s, input) {
  if (input.printerId) return getPrinter(Number(input.printerId));
  if (s.station?.labelPrinterId) return getPrinter(s.station.labelPrinterId);
  return null;
}

function costOf(s) {
  const t = tableFor(s.account.carrier, s.product, { accountId: s.account.id, clientId: s.clientId, date: s.shipDate });
  return t ? calcCost(t, { country: s.consignee.country, postalCode: s.consignee.postalCode, parcels: s.parcels, services: s.services, shipDate: s.shipDate, consigneeType: s.consignee.type }) : null;
}
const priceOf = (s) => costOf(s)?.total ?? null;

export function ctxFor(account, shipmentId) {
  return { carrier: account.carrier, carrierName: getCarrier(account.carrier).name, account, shipmentId };
}

/** Nur prüfen (optional zusätzlich beim Frachtführer) */
export async function validateShipment(input, user) {
  const s = prepare(input, user);
  const res = check(s);
  let remote;
  if (input.remote && !res.errors.length && s.account.mode !== 'simulation') {
    try { remote = await getCarrier(s.account.carrier).createShipment(ctxFor(s.account), s, { validateOnly: true, labelSpec: { type: 'PDF' } }); }
    catch (e) { remote = { ok: false, messages: [{ message: e.message, level: 'error' }] }; }
  }
  return { ok: !res.errors.length && (remote ? remote.ok : true), errors: res.errors, warnings: res.warnings, remote, resolved: summary(s) };
}

function summary(s) {
  return { clientId: s.clientId, carrierAccountId: s.account.id, carrier: s.account.carrier, product: s.product, mode: s.account.mode, price: priceOf(s), shipDate: s.shipDate };
}

/** Netzwerk-/Serverfehler des Frachtführers, bei denen ein späterer Versuch sinnvoll ist */
export function isRetryable(e) {
  if (!e?.carrierError) return false;
  if (e.retryable) return true;
  return [408, 429, 490].includes(Number(e.status)) || Number(e.status) >= 500;
}

const queueEnabled = (account) => account.config?.queueOnFailure === true || account.config?.queueOnFailure === 'true';

function shipmentRow(s, user, source, labelSpec) {
  return {
    client_id: s.clientId, carrier_account_id: s.account.id, carrier: s.account.carrier, product: s.product, mode: s.account.mode,
    reference: s.reference, reference2: s.reference2, ship_date: s.shipDate,
    consignee: s.consignee, shipper: s.shipper, cover_address: s.coverAddress || null, services: s.services,
    customs: s.customs || null, dangerous_goods: s.dangerousGoods || null,
    parcel_count: s.parcels.length, total_weight: Math.round(s.parcels.reduce((a, p) => a + (p.weight || 0), 0) * 1000) / 1000,
    name1: s.consignee.name1, postal_code: s.consignee.postalCode, city: s.consignee.city, country: s.consignee.country,
    ...(() => { const c = costOf(s); return { cost: c?.total ?? null, cost_detail: c ? JSON.stringify(c) : null }; })(), currency: 'EUR', label_format: labelSpec.type, order_id: s.orderId || null, station_id: s.station?.id || null,
    created_by: user?.username || null, source, connection: s.account.config?.connection || 'online',
  };
}

/** Ergebnis des Frachtführers in eine (neue oder gepufferte) Sendung schreiben */
function applyResult(sid, parcelIds, s, result, logMark) {
  q.run(`UPDATE shipments SET status = 'created', tracking_numbers = ?, return_tracking_number = ?, carrier_data = ?, error = NULL, pending = NULL, next_attempt = NULL, ship_date = ? WHERE id = ?`,
    result.parcels.map(p => p.trackingNumber).join(','), result.returnTrackingNumber || null, JSON.stringify(result.carrierData || {}), s.shipDate, sid);
  parcelIds.forEach((pid, i) => q.run('UPDATE parcels SET tracking_number = ?, routing_code = ?, carrier_data = ? WHERE id = ?',
    result.parcels[i]?.trackingNumber ?? null, result.parcels[i]?.routingCode ?? null, JSON.stringify(result.parcels[i]?.carrierData || {}), pid));
  for (const d of result.documents) {
    q.insert('documents', { shipment_id: sid, parcel_id: d.parcelIndex != null ? parcelIds[d.parcelIndex] : null, kind: d.kind, format: d.format, data: d.data, size: d.data.length, meta: d.meta || null });
  }
  if (s.orderId) q.run("UPDATE orders SET status = 'shipped', shipment_id = ?, shipped_at = datetime('now') WHERE id = ?", sid, s.orderId);
  // Protokolleinträge des Aufrufs der Sendung zuordnen
  if (logMark != null) q.run("UPDATE comm_log SET shipment_id = ? WHERE id > ? AND shipment_id IS NULL AND account_id = ? AND operation IN ('createShipment','token','login')", sid, logMark, s.account.id);
}

function insertShipment(s, user, source, labelSpec, extra) {
  const sid = q.insert('shipments', { ...shipmentRow(s, user, source, labelSpec), ...extra });
  const parcelIds = s.parcels.map((p, i) => q.insert('parcels', {
    shipment_id: sid, seq: i + 1, weight: p.weight, length: p.length, width: p.width, height: p.height, reference: p.reference, content: p.content,
  }));
  return { sid, parcelIds };
}

export async function createShipment(input, user, { source = 'dialog' } = {}) {
  const s = prepare(input, user);
  const { errors, warnings } = check(s);
  if (errors.length) throw new HttpError(422, errors.map(e => e.message).join(' · '), { errors, warnings });

  const printer = labelPrinterFor(s, input);
  let labelSpec = labelSpecForPrinter(printer);
  if (input.labelFormat === 'PDF' || input.labelFormat === 'ZPL') labelSpec = { ...labelSpec, type: input.labelFormat };
  if ([203, 300, 600].includes(Number(input.dpi))) labelSpec = { ...labelSpec, dpi: Number(input.dpi) };

  let result;
  const logMark = q.get('SELECT COALESCE(MAX(id), 0) AS m FROM comm_log').m;
  try {
    result = await impl(s.account).createShipment(ctxFor(s.account), s, { labelSpec });
    markAccount(s.account.id, true);
  } catch (e) {
    // fachliche Ablehnung (z. B. PLZ falsch) sagt nichts über die Verbindung – nur technische Fehler merken
    if (!e.carrierError || isRetryable(e)) markAccount(s.account.id, false, e.message);
    if (isRetryable(e) && queueEnabled(s.account) && input.allowQueue !== false) {
      // Notbetrieb: Sendung puffern und automatisch nachsenden, sobald der Frachtführer wieder erreichbar ist
      const pending = { input: { ...input, clientId: s.clientId, stationId: s.station?.id ?? input.stationId, print: input.print }, username: user?.username, userClientId: user?.clientId ?? null, labelSpec, printerId: printer?.id ?? null };
      const { sid } = tx(() => insertShipment(s, user, source, labelSpec, { status: 'queued', pending: JSON.stringify(pending), error: e.message, attempts: 1, next_attempt: new Date(Date.now() + 60_000).toISOString() }));
      if (s.orderId) q.run("UPDATE orders SET status = 'shipped', shipment_id = ? WHERE id = ?", sid, s.orderId);
      audit(user, 'sendung.gepuffert', 'shipment', sid, { carrier: s.account.carrier, error: e.message });
      log.warn('versand', `${s.account.carrierName} nicht erreichbar – Sendung ${sid} gepuffert (${e.message})`, null, user?.username);
      return {
        shipment: shipmentDetail(sid), print: [], queued: true,
        warnings: [...warnings, { message: `${s.account.carrierName} ist gerade nicht erreichbar. Die Sendung ist gespeichert und wird automatisch übertragen; das Etikett druckt dann am Etikettendrucker des Packplatzes.`, level: 'warning' }],
      };
    }
    log.warn('versand', `Sendung abgelehnt (${s.account.carrierName}): ${e.message}`, { reference: s.reference }, user?.username);
    if (e.carrierError) throw new HttpError(422, e.message, { errors: e.messages?.filter(m => m.level !== 'warning') || [{ message: e.message }], warnings, carrier: true });
    throw e;
  }

  const id = tx(() => {
    const { sid, parcelIds } = insertShipment(s, user, source, labelSpec, { status: 'created' });
    applyResult(sid, parcelIds, s, result, logMark);
    return sid;
  });
  const trackingNumbers = result.parcels.map(p => p.trackingNumber);
  audit(user, 'sendung.anlegen', 'shipment', id, { carrier: s.account.carrier, product: s.product, reference: s.reference, trackingNumbers });
  log.info('versand', `Sendung ${id} angelegt: ${s.account.carrierName} ${trackingNumbers.join(', ')}`, null, user?.username);

  let print = [];
  if (input.print !== false) print = await printShipmentDocs(id, { printer, station: s.station, user });

  if (input.notify !== false) notifyShipment(id).catch(e => log.warn('mail', `E-Mail-Avis fehlgeschlagen: ${e.message}`, { shipmentId: id }));

  return { shipment: shipmentDetail(id), print, warnings: [...warnings, ...(result.warnings || [])] };
}

/** Gepufferte Sendungen (Notbetrieb) erneut an den Frachtführer senden – vom Zeitplaner aufgerufen */
export async function processQueue({ force = false, limit = 20, id = null } = {}) {
  const rows = q.all(`SELECT id, pending, attempts, carrier_account_id FROM shipments WHERE status = 'queued' AND (:id IS NULL OR id = :id)
                      AND (:force = 1 OR next_attempt IS NULL OR next_attempt <= :now) ORDER BY id LIMIT :lim`, { now: new Date().toISOString(), lim: limit, id, force: force ? 1 : 0 });
  const out = [];
  for (const r of rows) {
    const p = json(r.pending, {});
    const user = { username: p.username || 'notbetrieb', role: 'versand', clientId: p.userClientId ?? null };
    let s;
    try { s = prepare(p.input, user); }
    catch (e) { q.run("UPDATE shipments SET status = 'error', error = ? WHERE id = ?", `Nachsenden nicht möglich: ${e.message}`, r.id); out.push({ id: r.id, ok: false, error: e.message }); continue; }
    s.parcels = q.all('SELECT * FROM parcels WHERE shipment_id = ? ORDER BY seq', r.id).map(x => ({ weight: x.weight, length: x.length, width: x.width, height: x.height, reference: x.reference, content: x.content }));
    const logMark = q.get('SELECT COALESCE(MAX(id), 0) AS m FROM comm_log').m;
    try {
      const result = await impl(s.account).createShipment(ctxFor(s.account, r.id), s, { labelSpec: p.labelSpec || { type: 'PDF', dpi: 203 } });
      const parcelIds = q.all('SELECT id FROM parcels WHERE shipment_id = ? ORDER BY seq', r.id).map(x => x.id);
      tx(() => applyResult(r.id, parcelIds, s, result, logMark));
      log.info('versand', `Gepufferte Sendung ${r.id} übertragen: ${result.parcels.map(x => x.trackingNumber).join(', ')}`);
      audit('notbetrieb', 'sendung.nachgesendet', 'shipment', r.id, { attempts: r.attempts + 1 });
      if (p.input?.print !== false) {
        const printer = p.printerId ? getPrinter(p.printerId) : (s.station?.labelPrinterId ? getPrinter(s.station.labelPrinterId) : null);
        await printShipmentDocs(r.id, { printer, station: s.station, user }).catch(e => log.warn('druck', `Druck nach Nachsenden fehlgeschlagen: ${e.message}`, { shipmentId: r.id }));
      }
      notifyShipment(r.id).catch(() => {});
      out.push({ id: r.id, ok: true });
    } catch (e) {
      const attempts = r.attempts + 1;
      if (isRetryable(e)) {
        const waitMin = Math.min(30, [1, 2, 5, 10, 15][attempts - 1] || 30);
        q.run('UPDATE shipments SET attempts = ?, next_attempt = ?, error = ? WHERE id = ?', attempts, new Date(Date.now() + waitMin * 60_000).toISOString(), e.message, r.id);
      } else {
        q.run("UPDATE shipments SET status = 'error', attempts = ?, error = ? WHERE id = ?", attempts, e.message, r.id);
        log.error('versand', `Gepufferte Sendung ${r.id} vom Frachtführer abgelehnt: ${e.message}`);
      }
      out.push({ id: r.id, ok: false, error: e.message });
    }
  }
  return out;
}

/** Etiketten auf den Etikettendrucker, Begleitpapiere (Zoll) auf den Dokumentendrucker */
export async function printShipmentDocs(id, { printer, station, user, kinds, printerId } = {}) {
  const docs = q.all('SELECT id, kind, format FROM documents WHERE shipment_id = ? ORDER BY parcel_id, id', id)
    .filter(d => !kinds || kinds.includes(d.kind));
  if (printerId) return printDocuments(docs.map(d => d.id), { printerId, user, stationId: station?.id });
  const docPrinter = station?.documentPrinterId ? getPrinter(station.documentPrinterId) : null;
  const toLabel = [], toDoc = [];
  for (const d of docs) {
    if (d.kind === 'customs' && docPrinter && d.format !== 'ZPL') toDoc.push(d.id);
    else toLabel.push(d.id);
  }
  const res = await printDocuments(toLabel, { printerId: printer?.id, user, stationId: station?.id });
  if (toDoc.length) res.push(...await printDocuments(toDoc, { printerId: docPrinter.id, user, stationId: station?.id }));
  return res;
}

export function shipmentDetail(id) {
  const r = q.get('SELECT s.*, a.name AS account_name, c.name AS client_name FROM shipments s LEFT JOIN carrier_accounts a ON a.id = s.carrier_account_id LEFT JOIN clients c ON c.id = s.client_id WHERE s.id = ?', id);
  if (!r) throw new HttpError(404, 'Sendung nicht gefunden');
  const carrier = getCarrier(r.carrier);
  const parcels = q.all('SELECT p.*, l.name AS load_name FROM parcels p LEFT JOIN loads l ON l.id = p.load_id WHERE p.shipment_id = ? ORDER BY seq', id).map(p => ({
    id: p.id, seq: p.seq, trackingNumber: p.tracking_number, weight: p.weight, length: p.length, width: p.width, height: p.height,
    reference: p.reference, content: p.content, routingCode: p.routing_code, carrierData: json(p.carrier_data, {}),
    loadId: p.load_id, loadName: p.load_name, loadedAt: p.loaded_at,
    trackingUrl: p.tracking_number && r.mode !== 'simulation' ? carrier.trackingUrl(p.tracking_number) : null,
  }));
  const documents = q.all('SELECT id, parcel_id, kind, format, size, created_at FROM documents WHERE shipment_id = ? ORDER BY id', id);
  const jobs = q.all(`SELECT j.id, j.status, j.error, j.created_at, j.document_id, p.name AS printer FROM print_jobs j
                      LEFT JOIN printers p ON p.id = j.printer_id JOIN documents d ON d.id = j.document_id WHERE d.shipment_id = ? ORDER BY j.id DESC LIMIT 20`, id);
  const product = carrier.products.find(p => p.code === r.product);
  return {
    id: r.id, clientId: r.client_id, clientName: r.client_name, carrierAccountId: r.carrier_account_id, accountName: r.account_name,
    carrier: r.carrier, carrierName: carrier.name, product: r.product, productName: product?.name || r.product, mode: r.mode,
    status: r.status, reference: r.reference, reference2: r.reference2, shipDate: r.ship_date,
    consignee: json(r.consignee, {}), shipper: json(r.shipper, {}), coverAddress: json(r.cover_address),
    services: json(r.services, {}), customs: json(r.customs), dangerousGoods: json(r.dangerous_goods),
    parcelCount: r.parcel_count, totalWeight: r.total_weight, cost: r.cost, currency: r.currency,
    connection: r.connection, attempts: r.attempts, nextAttempt: r.next_attempt,
    trackingNumbers: (r.tracking_numbers || '').split(',').filter(Boolean), returnTrackingNumber: r.return_tracking_number,
    carrierData: json(r.carrier_data, {}), labelFormat: r.label_format, error: r.error,
    orderId: r.order_id, dayCloseId: r.day_close_id, stationId: r.station_id, createdBy: r.created_by, source: r.source,
    createdAt: r.created_at, cancelledAt: r.cancelled_at, closedAt: r.closed_at, notifiedAt: r.notified_at,
    deliveryStatus: r.delivery_status, deliveredAt: r.delivered_at, deliveredTo: r.delivered_to, lastEvent: r.last_event, trackingCheckedAt: r.tracking_checked_at,
    costDetail: json(r.cost_detail), invoicedCost: r.invoiced_cost,
    parcels, documents, printJobs: jobs,
  };
}

export function searchShipments(f = {}, user) {
  const where = [], p = {};
  if (user?.clientId) { where.push('s.client_id = :uc'); p.uc = user.clientId; }
  if (f.clientId) { where.push('s.client_id = :client'); p.client = Number(f.clientId); }
  if (f.carrier) { where.push('s.carrier = :carrier'); p.carrier = f.carrier; }
  if (f.accountId) { where.push('s.carrier_account_id = :acc'); p.acc = Number(f.accountId); }
  if (f.status) { where.push('s.status = :status'); p.status = f.status; }
  if (f.delivery) {
    if (f.delivery === 'open') where.push("s.status IN ('created','closed') AND (s.delivery_status IS NULL OR s.delivery_status NOT IN ('delivered','returned'))");
    else { where.push('s.delivery_status = :dlv'); p.dlv = f.delivery; }
  }
  if (f.from) { where.push('s.ship_date >= :from'); p.from = f.from; }
  if (f.to) { where.push('s.ship_date <= :to'); p.to = f.to; }
  if (f.reference) { where.push('s.reference = :ref'); p.ref = f.reference; }
  if (f.q) {
    where.push(`(s.reference LIKE :q OR s.reference2 LIKE :q OR s.name1 LIKE :q OR s.city LIKE :q OR s.postal_code LIKE :q OR s.tracking_numbers LIKE :q OR s.return_tracking_number LIKE :q OR CAST(s.id AS TEXT) = :qe)`);
    p.q = `%${String(f.q).trim()}%`; p.qe = String(f.q).trim();
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(500, Number(f.limit) || 50), offset = Number(f.offset) || 0;
  const total = q.get(`SELECT COUNT(*) AS n FROM shipments s ${w}`, p).n;
  const rows = q.all(`SELECT s.id, s.client_id, s.carrier, s.product, s.mode, s.status, s.reference, s.ship_date, s.name1, s.postal_code, s.city, s.country,
                             s.parcel_count, s.total_weight, s.cost, s.invoiced_cost, s.tracking_numbers, s.created_at, s.created_by, s.day_close_id, s.delivery_status, s.delivered_at, a.name AS account_name
                      FROM shipments s LEFT JOIN carrier_accounts a ON a.id = s.carrier_account_id ${w}
                      ORDER BY s.id DESC LIMIT ${limit} OFFSET ${offset}`, p);
  return { total, rows: rows.map(r => ({ ...r, trackingNumbers: (r.tracking_numbers || '').split(',').filter(Boolean), carrierName: getCarrier(r.carrier).name })) };
}

export async function cancelShipment(id, user) {
  const sh = shipmentDetail(id);
  if (sh.status === 'cancelled') return sh;
  if (sh.status === 'closed') throw new HttpError(409, 'Sendung ist bereits im Tagesabschluss – Storno nur noch direkt beim Frachtführer möglich');
  const account = loadAccount(sh.carrierAccountId);
  try {
    if (sh.status === 'created') await impl(account).cancelShipment(ctxFor(account, id), sh);
  } catch (e) {
    log.warn('versand', `Storno ${id} fehlgeschlagen: ${e.message}`, null, user?.username);
    throw new HttpError(422, e.message);
  }
  tx(() => {
    q.run("UPDATE shipments SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?", id);
    q.run('UPDATE parcels SET load_id = NULL, loaded_at = NULL WHERE shipment_id = ?', id);
    if (sh.orderId) q.run("UPDATE orders SET status = 'open', shipment_id = NULL, shipped_at = NULL WHERE id = ?", sh.orderId);
  });
  audit(user, 'sendung.storno', 'shipment', id, { trackingNumbers: sh.trackingNumbers });
  log.info('versand', `Sendung ${id} storniert`, null, user?.username);
  return shipmentDetail(id);
}

/** Nachdruck: gespeicherte Dokumente; passt das Format nicht zum Drucker, wird beim Frachtführer neu abgerufen */
export async function reprintShipment(id, { printerId, stationId, kinds } = {}, user) {
  const sh = shipmentDetail(id);
  if (sh.status === 'cancelled') throw new HttpError(409, 'Stornierte Sendungen werden nicht gedruckt');
  if (sh.status === 'queued') throw new HttpError(409, 'Die Sendung wartet noch auf den Frachtführer (Notbetrieb) – das Etikett druckt automatisch nach der Übertragung');
  const station = getStation(stationId ?? user?.stationId);
  const printer = printerId ? getPrinter(Number(printerId)) : (station?.labelPrinterId ? getPrinter(station.labelPrinterId) : null);
  const spec = labelSpecForPrinter(printer);
  const labelDocs = sh.documents.filter(d => d.kind === 'label');
  if (printer && labelDocs.length && labelDocs.every(d => d.format !== spec.type) && !(spec.type === 'ZPL' && labelDocs[0].format === 'PDF')) {
    const account = loadAccount(sh.carrierAccountId);
    const r = account.mode === 'simulation' && !localLabels(account)
      // Simulierte Etiketten mit den bestehenden Sendungsnummern neu erzeugen
      ? await impl(account).createShipment(ctxFor(account, id), { ...sh, services: {}, parcels: sh.parcels.map(p => ({ weight: p.weight })) }, { labelSpec: spec, trackingNumbers: sh.trackingNumbers })
      : await getCarrier(account.carrier).reprint(ctxFor(account, id), sh, { labelSpec: spec });
    const parcelIds = sh.parcels.map(p => p.id);
    tx(() => { for (const d of r.documents) q.insert('documents', { shipment_id: id, parcel_id: d.parcelIndex != null ? parcelIds[d.parcelIndex] : null, kind: d.kind, format: d.format, data: d.data, size: d.data.length, meta: { reprint: true } }); });
    const ids = q.all('SELECT id FROM documents WHERE shipment_id = ? AND format = ? AND kind = \'label\' ORDER BY id DESC LIMIT ?', id, spec.type, r.documents.length).map(x => x.id).reverse();
    audit(user, 'sendung.nachdruck', 'shipment', id, { neuAbgerufen: true });
    return printDocuments(ids, { printerId: printer.id, user, stationId: station?.id });
  }
  // je Art nur die neueste Fassung pro Packstück drucken
  const latest = new Map();
  for (const d of sh.documents) {
    if (kinds && !kinds.includes(d.kind)) continue;
    if (d.kind === 'test') continue;
    const k = `${d.kind}:${d.parcel_id}:${printer && d.format !== spec.type ? 'x' : 'ok'}`;
    latest.set(k, d);
  }
  let chosen = [...latest.values()];
  if (printer) {
    const ok = chosen.filter(d => d.format === spec.type || (spec.type === 'ZPL' && d.format === 'PDF'));
    const exact = new Set(ok.filter(d => d.format === spec.type).map(d => `${d.kind}:${d.parcel_id}`));
    chosen = ok.filter(d => d.format === spec.type || !exact.has(`${d.kind}:${d.parcel_id}`));
  }
  audit(user, 'sendung.nachdruck', 'shipment', id, { documents: chosen.map(d => d.id) });
  return printDocuments(chosen.map(d => d.id), { printerId: printer?.id, user, stationId: station?.id });
}
