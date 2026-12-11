// KI-Zugang über MCP (Model Context Protocol, Transport „Streamable HTTP“, JSON-Antworten ohne SSE).
// Endpunkt: POST /mcp mit „Authorization: Bearer mcp_…“ oder POST /mcp/<Token> (für Clients ohne eigene Kopfzeilen, z. B. claude.ai).
// Jeder Zugang hat eigene Zugangsdaten und Rechte (Einstellungen → Schnittstellen → KI-Zugang (MCP)); jeder Werkzeugaufruf landet im Protokoll.
import fs from 'node:fs';
import path from 'node:path';
import { q, json, getSetting } from './db.js';
import { sha256, randomToken } from './crypto.js';
import { HttpError, readBody, sendJson } from './http.js';
import { ROOT } from './config.js';
import { audit, log } from './log.js';
import { searchShipments, shipmentDetail, createShipment, cancelShipment, validateShipment } from './services/shipments.js';
import { trackingInfo, trackShipment } from './services/tracking.js';
import { stats } from './services/stats.js';
import { quote } from './services/rates.js';
import { findOrder, importOrders } from './services/importer.js';
import { listAlerts } from './services/alerts.js';
import { routingInfo } from './carriers/dpd/routing.js';

export const MCP_PERMISSIONS = [
  ['lesen', 'Lesen: Sendungen, Status/Zustellnachweis, Aufträge, Statistik, Preisvergleich'],
  ['versenden', 'Sendungen anlegen (beim Frachtführer, ggf. Etikett drucken)'],
  ['stornieren', 'Sendungen stornieren'],
  ['auftraege', 'Aufträge für die Versandmaske anlegen'],
  ['diagnose', 'Systemstatus: Warnungen, Routendatenbank, Datenübertragungen'],
];
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0'; } })();

export const mcpSettings = () => ({ enabled: false, publicUrl: '', rateLimit: 120, ...getSetting('mcp', {}) });

// --- Zugänge ------------------------------------------------------------------------------
const clientRow = (r) => ({
  id: r.id, name: r.name, prefix: r.prefix, permissions: json(r.permissions, ['lesen']), clientId: r.client_id, allowIps: r.allow_ips || '',
  expiresAt: r.expires_at, active: !!r.active, lastUsed: r.last_used, lastIp: r.last_ip, lastTool: r.last_tool, calls: r.calls, createdAt: r.created_at, createdBy: r.created_by,
});
export const listMcpClients = () => q.all('SELECT * FROM mcp_clients ORDER BY id').map(clientRow);

function cleanPerms(p) {
  const ok = new Set(MCP_PERMISSIONS.map(x => x[0]));
  const list = [...new Set(['lesen', ...(Array.isArray(p) ? p : [])])].filter(x => ok.has(x));
  return list;
}
function cleanIps(s) {
  const list = String(s || '').split(/[\s,;]+/).filter(Boolean);
  for (const ip of list) if (!/^[0-9a-f.:]+(\/\d{1,3})?$/i.test(ip)) throw new HttpError(400, `Ungültige IP-Adresse: ${ip}`);
  return list.join(', ');
}
function cleanDate(d) {
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Ablaufdatum als JJJJ-MM-TT');
  return d;
}

export function createMcpClient(d, user) {
  if (!String(d.name || '').trim()) throw new HttpError(400, 'Bezeichnung fehlt');
  const token = randomToken('mcp_', 30);
  const id = q.insert('mcp_clients', {
    name: String(d.name).trim().slice(0, 60), prefix: token.slice(0, 12), token_hash: sha256(token), permissions: JSON.stringify(cleanPerms(d.permissions)),
    client_id: Number(d.clientId) || null, allow_ips: cleanIps(d.allowIps) || null, expires_at: cleanDate(d.expiresAt), created_by: user?.username,
  });
  audit(user, 'mcp.zugang.anlegen', 'mcp', id, { name: d.name, permissions: cleanPerms(d.permissions) });
  return { ...clientRow(q.get('SELECT * FROM mcp_clients WHERE id = ?', id)), token };
}

export function updateMcpClient(id, d, user) {
  const r = q.get('SELECT * FROM mcp_clients WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Zugang nicht gefunden');
  q.run('UPDATE mcp_clients SET name = ?, permissions = ?, client_id = ?, allow_ips = ?, expires_at = ?, active = ? WHERE id = ?',
    String(d.name ?? r.name).trim().slice(0, 60) || r.name, JSON.stringify(cleanPerms(d.permissions ?? json(r.permissions))), d.clientId !== undefined ? (Number(d.clientId) || null) : r.client_id,
    d.allowIps !== undefined ? (cleanIps(d.allowIps) || null) : r.allow_ips, d.expiresAt !== undefined ? cleanDate(d.expiresAt) : r.expires_at, d.active !== undefined ? (d.active ? 1 : 0) : r.active, id);
  audit(user, 'mcp.zugang.aendern', 'mcp', id, { permissions: d.permissions, active: d.active });
  return clientRow(q.get('SELECT * FROM mcp_clients WHERE id = ?', id));
}

export function renewMcpToken(id, user) {
  const r = q.get('SELECT * FROM mcp_clients WHERE id = ?', id);
  if (!r) throw new HttpError(404, 'Zugang nicht gefunden');
  const token = randomToken('mcp_', 30);
  q.run('UPDATE mcp_clients SET token_hash = ?, prefix = ? WHERE id = ?', sha256(token), token.slice(0, 12), id);
  audit(user, 'mcp.zugang.neues-token', 'mcp', id);
  return { ...clientRow(q.get('SELECT * FROM mcp_clients WHERE id = ?', id)), token };
}

export function deleteMcpClient(id, user) {
  q.run('DELETE FROM mcp_clients WHERE id = ?', id);
  audit(user, 'mcp.zugang.loeschen', 'mcp', id);
}

// --- Anmeldung ---------------------------------------------------------------------------
const norm = (ip) => String(ip || '').replace(/^::ffff:/, '');
function ipAllowed(list, ip) {
  if (!list) return true;
  const a = norm(ip);
  return list.split(/[\s,;]+/).filter(Boolean).some(e => {
    const [net, bits] = e.split('/');
    if (!bits) return net === a;
    const toInt = (x) => x.split('.').reduce((n, o) => (n << 8) + (Number(o) & 255), 0) >>> 0;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(net) || !/^\d+\.\d+\.\d+\.\d+$/.test(a)) return false;
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (toInt(net) & mask) === (toInt(a) & mask);
  });
}

const buckets = new Map();
function rateLimit(id, limit) {
  const now = Date.now();
  const b = buckets.get(id) || { start: now, n: 0 };
  if (now - b.start > 60_000) { b.start = now; b.n = 0; }
  b.n++;
  buckets.set(id, b);
  if (b.n > limit) throw new HttpError(429, `Zu viele Anfragen (max. ${limit} pro Minute)`);
}

function authMcp(req, pathToken, ip) {
  const authz = String(req.headers.authorization || '');
  const token = authz.startsWith('Bearer mcp_') ? authz.slice(7).trim() : pathToken;
  if (!token || !token.startsWith('mcp_')) throw new HttpError(401, 'KI-Zugang: Token fehlt (Authorization: Bearer mcp_… oder /mcp/<Token>)');
  const r = q.get('SELECT * FROM mcp_clients WHERE token_hash = ?', sha256(token));
  if (!r || !r.active) throw new HttpError(401, 'KI-Zugang: Token ungültig oder gesperrt');
  if (r.expires_at && r.expires_at < new Date().toISOString().slice(0, 10)) throw new HttpError(401, 'KI-Zugang: abgelaufen');
  if (!ipAllowed(r.allow_ips, ip)) {
    log.warn('mcp', `Zugang „${r.name}“ von nicht freigegebener Adresse ${norm(ip)}`);
    throw new HttpError(403, `KI-Zugang: Adresse ${norm(ip)} nicht freigegeben`);
  }
  rateLimit(r.id, mcpSettings().rateLimit || 120);
  const perms = json(r.permissions, ['lesen']);
  return { kind: 'mcp', id: r.id, name: r.name, username: `ki:${r.name}`, role: perms.some(p => ['versenden', 'stornieren', 'auftraege'].includes(p)) ? 'versand' : 'leser', clientId: r.client_id, perms };
}

// --- Werkzeuge ---------------------------------------------------------------------------
const S = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const ADDRESS = S({
  name1: str('Name oder Firma'), name2: str('Zusatz, z. B. Ansprechpartner'), street: str('Straße (Hausnummer darf mit drin stehen)'), houseNo: str('Hausnummer'),
  postalCode: str('PLZ'), city: str('Ort'), country: str('Land als ISO-Code, z. B. DE'), email: str('E-Mail für Avis'), phone: str('Telefon'),
  packstation: str('Packstation-Nummer (DHL)'), postNumber: str('DHL-Postnummer'),
}, ['name1', 'postalCode', 'city']);

const compact = (s) => ({
  id: s.id, status: s.status, deliveryStatus: s.deliveryStatus, deliveredAt: s.deliveredAt, deliveredTo: s.deliveredTo, lastEvent: s.lastEvent,
  carrier: s.carrierName, product: s.productName, account: s.accountName, mode: s.mode, reference: s.reference, reference2: s.reference2,
  shipDate: s.shipDate, createdAt: s.createdAt, createdBy: s.createdBy, consignee: s.consignee, services: s.services,
  parcels: s.parcels?.map(p => ({ trackingNumber: p.trackingNumber, weight: p.weight, trackingUrl: p.trackingUrl })), cost: s.cost, currency: s.currency,
  error: s.error, dayCloseId: s.dayCloseId, link: `#/sendungen/${s.id}`,
});

function findShipmentId(a, user) {
  if (a.id) return Number(a.id);
  const term = a.sendungsnummer || a.referenz;
  if (!term) throw new HttpError(400, 'id, sendungsnummer oder referenz angeben');
  const r = searchShipments({ q: term, limit: 2 }, user).rows;
  if (!r.length) throw new HttpError(404, `Keine Sendung zu „${term}“`);
  return r[0].id;
}
function ownShipment(id, user) {
  const s = shipmentDetail(id);
  if (user.clientId && s.clientId !== user.clientId) throw new HttpError(404, 'Sendung nicht gefunden');
  return s;
}

const TOOLS = [
  {
    name: 'sendungen_suchen', perm: 'lesen', title: 'Sendungen suchen', readOnly: true,
    description: 'Sucht Sendungen nach Freitext (Referenz, Empfänger, Ort, PLZ, Sendungsnummer), Status, Frachtführer und Versanddatum. Liefert kompakte Zeilen, neueste zuerst.',
    inputSchema: S({
      suche: str('Freitext'), frachtfuehrer: str('dhl, dpd, gls …'), status: str('created (angelegt), closed (Tagesabschluss), cancelled, queued (gepuffert)'),
      zustellung: str('open = noch nicht zugestellt, delivered, exception (Problem), returned'), von: str('Versanddatum ab JJJJ-MM-TT'), bis: str('Versanddatum bis JJJJ-MM-TT'),
      limit: num('max. Treffer (Standard 25, max. 200)'),
    }),
    run: (a, user) => {
      const r = searchShipments({ q: a.suche, carrier: a.frachtfuehrer, status: a.status, delivery: a.zustellung, from: a.von, to: a.bis, limit: Math.min(200, Number(a.limit) || 25) }, user);
      return { total: r.total, rows: r.rows.map(x => ({ id: x.id, shipDate: x.ship_date, carrier: x.carrierName, product: x.product, status: x.status, delivery: x.delivery_status, deliveredAt: x.delivered_at,
        reference: x.reference, name: x.name1, postalCode: x.postal_code, city: x.city, country: x.country, parcels: x.parcel_count, weight: x.total_weight, cost: x.cost, trackingNumbers: x.trackingNumbers })) };
    },
  },
  {
    name: 'sendung_details', perm: 'lesen', title: 'Sendung mit Status und Zustellnachweis', readOnly: true,
    description: 'Eine Sendung mit Empfänger, Paketen, Kosten, Sendungsverlauf (Tracking) und Zustellnachweis (POD). Über id, Sendungsnummer oder Referenz.',
    inputSchema: S({ id: num('interne Sendungs-ID'), sendungsnummer: str('Sendungs-/Paketnummer des Frachtführers'), referenz: str('Referenz/Auftragsnummer') }),
    run: (a, user) => {
      const s = ownShipment(findShipmentId(a, user), user);
      const t = trackingInfo(s.id);
      return { ...compact(s), tracking: { status: t.statusText, deliveredAt: t.deliveredAt, deliveredTo: t.deliveredTo, checkedAt: t.checkedAt, events: t.events.slice(0, 30) },
        pod: t.status === 'delivered' ? { available: true, document: t.pod.length ? 'vom Frachtführer' : 'eigener Nachweis aus den Statusdaten', url: `/api/v1/shipments/${s.id}/pod` } : { available: false } };
    },
  },
  {
    name: 'sendungsstatus_abrufen', perm: 'lesen', title: 'Sendungsstatus jetzt beim Frachtführer abfragen', readOnly: true,
    description: 'Fragt den aktuellen Zustellstatus sofort beim Frachtführer ab (sonst automatisch alle paar Stunden).',
    inputSchema: S({ id: num('interne Sendungs-ID'), sendungsnummer: str('Sendungsnummer'), referenz: str('Referenz') }),
    run: async (a, user) => {
      const s = ownShipment(findShipmentId(a, user), user);
      const t = await trackShipment(s.id, { force: true });
      return { id: s.id, status: t.statusText, deliveredAt: t.deliveredAt, deliveredTo: t.deliveredTo, events: t.events.slice(0, 15) };
    },
  },
  {
    name: 'auftrag_suchen', perm: 'lesen', title: 'Auftrag zur Referenz', readOnly: true,
    description: 'Findet einen übernommenen Auftrag (für die Versandmaske) zur Referenz/Auftragsnummer und zeigt, ob er schon versendet ist.',
    inputSchema: S({ referenz: str('Referenz/Auftragsnummer') }, ['referenz']),
    run: (a, user) => findOrder(a.referenz, user.clientId) || { found: false },
  },
  {
    name: 'statistik', perm: 'lesen', title: 'Versandstatistik', readOnly: true,
    description: 'Sendungen, Pakete, Gewicht und Frachtkosten im Zeitraum, aufgeteilt nach Frachtführer/Produkt, Land, Tag und Quelle.',
    inputSchema: S({ von: str('JJJJ-MM-TT (Standard: vor 30 Tagen)'), bis: str('JJJJ-MM-TT (Standard: heute)') }),
    run: (a, user) => {
      const s = stats({ from: a.von, to: a.bis }, user);
      return { from: s.from, to: s.to, totals: s.totals, byProduct: s.byProduct, byCountry: s.byCountry, bySource: s.bySource, weightBands: s.weightBands, byDay: s.byDay?.slice(-62) };
    },
  },
  {
    name: 'preise_vergleichen', perm: 'lesen', title: 'Frachtkosten vergleichen', readOnly: true,
    description: 'Vergleicht Frachtführer und Produkte nach den hinterlegten Preislisten für Ziel und Gewicht.',
    inputSchema: S({ land: str('Zielland ISO, z. B. DE'), plz: str('Ziel-PLZ'), gewicht: num('Gewicht je Paket in kg'), pakete: num('Anzahl Pakete (Standard 1)') }, ['gewicht']),
    run: (a, user) => {
      const n = Math.max(1, Math.min(99, Number(a.pakete) || 1));
      const clientId = user.clientId || q.get('SELECT id FROM clients WHERE active = 1 ORDER BY id LIMIT 1')?.id;
      return quote({ clientId, consignee: { country: (a.land || 'DE').toUpperCase(), postalCode: a.plz || '' }, parcels: Array.from({ length: n }, () => ({ weight: Number(a.gewicht) })) })
        .map(o => ({ carrier: o.carrierName, product: o.productName, productCode: o.product, account: o.accountName, price: o.price, currency: o.currency, mode: o.mode, rateTable: o.rateTable }));
    },
  },
  {
    name: 'sendung_anlegen', perm: 'versenden', title: 'Sendung anlegen', destructive: false,
    description: 'Legt eine Sendung beim Frachtführer an (im Simulations-/Testmodus des Kontos entsprechend ohne echte Sendung). Mit nurPruefen=true wird nur geprüft. Ohne Frachtführer wählt versandzentrale den günstigsten laut Preisliste. Erst prüfen, dann anlegen.',
    inputSchema: S({
      empfaenger: ADDRESS, pakete: { type: 'array', items: S({ weight: num('kg'), length: num('cm'), width: num('cm'), height: num('cm') }, ['weight']), description: 'Pakete mit Gewicht' },
      frachtfuehrer: str('dhl, dpd, gls … (leer = günstigster)'), produkt: str('Produktcode, z. B. V01PAK, CL, PARCEL'), referenz: str('Referenz/Auftragsnummer'),
      services: { type: 'object', description: 'Services nach Code des Frachtführers, z. B. {"Predict": true}', additionalProperties: true },
      drucken: { type: 'boolean', description: 'Etikett am Packplatz-Drucker drucken (Standard: nein)' }, packplatz: str('Name des Packplatzes zum Drucken'),
      nurPruefen: { type: 'boolean', description: 'nur prüfen, nichts anlegen' },
    }, ['empfaenger', 'pakete']),
    run: async (a, user) => {
      let stationId;
      if (a.packplatz) stationId = q.get('SELECT id FROM stations WHERE name = ? AND active = 1', a.packplatz)?.id;
      if (a.packplatz && !stationId) throw new HttpError(400, `Packplatz „${a.packplatz}“ unbekannt`);
      const input = { consignee: a.empfaenger, parcels: a.pakete, carrier: a.frachtfuehrer || undefined, product: a.produkt || undefined, reference: a.referenz, services: a.services || {}, print: !!a.drucken, stationId, allowQueue: false };
      if (a.nurPruefen) return await validateShipment(input, user);
      const r = await createShipment(input, user, { source: 'ki' });
      return { created: true, shipment: compact(r.shipment), printed: r.print?.length || 0, warnings: r.warnings?.map(w => w.message) };
    },
  },
  {
    name: 'sendung_stornieren', perm: 'stornieren', title: 'Sendung stornieren', destructive: true,
    description: 'Storniert eine angelegte Sendung beim Frachtführer (nur vor dem Tagesabschluss möglich).',
    inputSchema: S({ id: num('interne Sendungs-ID'), sendungsnummer: str('Sendungsnummer'), referenz: str('Referenz') }),
    run: async (a, user) => {
      const s = ownShipment(findShipmentId(a, user), user);
      return compact(await cancelShipment(s.id, user));
    },
  },
  {
    name: 'auftrag_anlegen', perm: 'auftraege', title: 'Auftrag für die Versandmaske anlegen',
    description: 'Legt einen Auftrag an, der in der Versandmaske beim Scannen der Referenz erscheint (gleiche Referenz = Aktualisierung, solange nicht versendet).',
    inputSchema: S({ referenz: str('Referenz/Auftragsnummer'), empfaenger: ADDRESS, pakete: { type: 'array', items: S({ weight: num('kg') }, ['weight']) }, frachtfuehrer: str('dhl, dpd …'), produkt: str('Produktcode') }, ['referenz', 'empfaenger']),
    run: (a, user) => {
      const clientId = user.clientId || q.get('SELECT id FROM clients WHERE active = 1 ORDER BY id LIMIT 1')?.id;
      return importOrders([{ reference: a.referenz, consignee: a.empfaenger, parcels: a.pakete || [], carrier: a.frachtfuehrer, product: a.produkt }], { clientId, source: 'ki' }, user);
    },
  },
  {
    name: 'systemstatus', perm: 'diagnose', title: 'Systemstatus', readOnly: true,
    description: 'Offene Warnungen (z. B. fehlgeschlagene Datenübertragung, Nummernkreis knapp), Stand der DPD-Routendatenbank, letzte Datenübertragungen, gepufferte Sendungen.',
    inputSchema: S({}),
    run: () => {
      const r = routingInfo();
      return {
        alerts: listAlerts().map(x => ({ level: x.level, title: x.title, message: x.message, since: x.createdAt ?? x.created_at, count: x.count })),
        dpdRouting: r ? { version: r.version, expiration: r.expiration, expired: r.expired, format: r.format, routes: r.routes } : null,
        transfers: q.all('SELECT t.id, t.carrier, t.filename, t.status, t.message, t.attempts, t.created_at AS createdAt, a.name AS account FROM transfers t LEFT JOIN carrier_accounts a ON a.id = t.carrier_account_id ORDER BY t.id DESC LIMIT 10'),
        queuedShipments: q.get("SELECT COUNT(*) AS n FROM shipments WHERE status = 'queued'").n,
      };
    },
  },
];

const toolDef = (t) => ({
  name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
  annotations: { title: t.title, readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, openWorldHint: ['sendung_anlegen', 'sendung_stornieren', 'sendungsstatus_abrufen'].includes(t.name) },
});
export const toolsFor = (perms) => TOOLS.filter(t => perms.includes(t.perm));
export const ALL_TOOLS = TOOLS.map(t => ({ name: t.name, perm: t.perm, title: t.title }));

// --- JSON-RPC ---------------------------------------------------------------------------
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handleMessage(msg, user, ip) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Ungültige Anfrage');
  const { id, method, params = {} } = msg;
  const isNote = id === undefined || id === null;
  const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': {
      const pv = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      return ok({
        protocolVersion: pv, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'versandzentrale', title: 'versandzentrale', version: VERSION },
        instructions: `Versandsoftware (DHL, DPD, GLS …). Zugang „${user.name}“ mit Rechten: ${user.perms.join(', ')}${user.clientId ? ' (ein Mandant)' : ''}. Vor sendung_anlegen mit nurPruefen=true prüfen und den Nutzer bestätigen lassen; vor sendung_stornieren nachfragen. Datumsangaben JJJJ-MM-TT, Gewichte in kg.`,
      });
    }
    case 'notifications/initialized': case 'notifications/cancelled': return null;
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: toolsFor(user.perms).map(toolDef) });
    case 'tools/call': {
      const t = TOOLS.find(x => x.name === params.name);
      if (!t) return rpcError(id, -32602, `Unbekanntes Werkzeug: ${params.name}`);
      if (!user.perms.includes(t.perm)) return ok({ isError: true, content: [{ type: 'text', text: `Keine Berechtigung: Der KI-Zugang „${user.name}“ hat das Recht „${t.perm}“ nicht.` }] });
      q.run("UPDATE mcp_clients SET calls = calls + 1, last_used = datetime('now'), last_ip = ?, last_tool = ? WHERE id = ?", norm(ip), t.name, user.id);
      if (!t.readOnly) audit(user, `ki.${t.name}`, 'mcp', user.id, { args: params.arguments }, ip);
      try {
        const data = await t.run(params.arguments || {}, user);
        const structured = Array.isArray(data) ? { items: data } : (data && typeof data === 'object' ? data : { result: data });
        return ok({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: structured });
      } catch (e) {
        if (!e.status || e.status >= 500) log.warn('mcp', `${user.name}: ${t.name} – ${e.message}`);
        const details = e.details?.errors?.length ? `\n${e.details.errors.map(x => `- ${x.message}`).join('\n')}` : '';
        return ok({ isError: true, content: [{ type: 'text', text: `${e.message}${details}` }] });
      }
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return isNote ? null : rpcError(id, -32601, `Methode nicht unterstützt: ${method}`);
  }
}

/** HTTP-Einstieg für /mcp und /mcp/<Token> */
export async function handleMcp(req, res, url, ip) {
  const settings = mcpSettings();
  if (!settings.enabled) throw new HttpError(404, 'KI-Zugang (MCP) ist ausgeschaltet – Einstellungen → Schnittstellen → KI-Zugang (MCP)');
  res.setHeader('Cache-Control', 'no-store');
  const pathToken = url.pathname.startsWith('/mcp/') ? decodeURIComponent(url.pathname.slice(5)) : null;
  if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
  if (req.method !== 'POST') throw new HttpError(405, 'Nur POST');
  const user = authMcp(req, pathToken, ip);
  const buf = await readBody(req, 2 * 1024 * 1024);
  let body;
  try { body = JSON.parse(buf.toString('utf8')); } catch { return sendJson(res, 400, rpcError(null, -32700, 'Ungültiges JSON')); }
  const batch = Array.isArray(body);
  const out = [];
  for (const m of batch ? body : [body]) {
    const r = await handleMessage(m, user, ip);
    if (r) out.push(r);
  }
  if (!batch && body?.method === 'initialize') res.setHeader('Mcp-Session-Id', randomToken('', 16));
  if (!out.length) { res.writeHead(202); return res.end(); }
  return sendJson(res, 200, batch ? out : out[0]);
}
