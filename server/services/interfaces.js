// Schnittstellen zum Labeldruck aus Fremdsystemen (ERP, WMS, Shop):
//   database  – Auftragstabelle in einer Datenbank: neue Zeilen werden versendet/gedruckt, Ergebnis wird zurückgeschrieben
//   hotfolder – CSV-/JSON-Dateien in einem Verzeichnis, Ergebnisdatei (und auf Wunsch Etikettdateien) zurück
//   lookup    – Auftragsabruf beim Scannen: findet die Versandmaske keinen Auftrag zur Referenz, wird das ERP live gefragt
//               (HTTP-Abruf mit {reference} in der URL oder SQL-Abfrage mit :reference) und der Auftrag übernommen
// Die REST-API (POST /api/v1/labels, /api/v1/labels/csv) liegt in api/core.js.
import fs from 'node:fs';
import path from 'node:path';
import { q, json, getSetting, setSetting } from '../db.js';
import { encrypt, decrypt } from '../crypto.js';
import { HttpError } from '../http.js';
import { log, audit } from '../log.js';
import { config } from '../config.js';
import { createShipment } from './shipments.js';
import { rowToInput, importOrders, batchShip, parseCsv } from './importer.js';
import { connect, quoteIdent, placeholder, limitSelect, DRIVERS, tableTemplate } from './db-drivers.js';

export { DRIVERS, tableTemplate };

export const DB_DEFAULTS = {
  driver: 'sqlite', table: 'vz_versandauftraege', keyColumn: 'id', statusColumn: 'status',
  statusNew: 'NEU', statusProcessing: 'IN_ARBEIT', statusDone: 'ERLEDIGT', statusError: 'FEHLER',
  writeBack: { trackingNumbers: 'sendungsnummer', shipmentId: 'vz_sendung_id', cost: 'frachtkosten', error: 'fehlertext', processedAt: 'verarbeitet_am', label: '' },
  mode: 'ship', print: true, intervalSec: 30, batchSize: 20, labelFormat: '',
};
export const HOTFOLDER_DEFAULTS = { directory: '', mode: 'ship', print: true, encoding: 'utf8', writeLabels: false, intervalSec: 10, mapping: {} };
export const LOOKUP_DEFAULTS = {
  source: 'http', url: '', authHeader: 'Authorization', authPrefix: 'Bearer ', timeoutMs: 5000, dataPath: '',
  driver: 'sqlite', query: '', mapping: {},
};
const DEFAULTS = { database: DB_DEFAULTS, hotfolder: HOTFOLDER_DEFAULTS, lookup: LOOKUP_DEFAULTS };

export function interfaceRow(r, withSecrets = false) {
  if (!r) return null;
  const secrets = r.secrets ? decrypt(r.secrets) : {};
  const defaults = DEFAULTS[r.kind] || {};
  const cfg = { ...defaults, ...json(r.config, {}) };
  if (r.kind === 'database') cfg.writeBack = { ...DB_DEFAULTS.writeBack, ...(json(r.config, {}).writeBack || {}) };
  return {
    id: r.id, kind: r.kind, name: r.name, config: cfg, active: !!r.active,
    passwordSet: !!secrets.password, ...(withSecrets ? { secrets } : {}),
    lastRun: r.last_run, lastStatus: r.last_status, lastMessage: r.last_message, processedCount: r.processed_count, errorCount: r.error_count,
  };
}

export const listInterfaces = () => q.all('SELECT * FROM interfaces ORDER BY kind, name').map(r => interfaceRow(r));
export function getInterface(id, withSecrets = false) {
  const r = interfaceRow(q.get('SELECT * FROM interfaces WHERE id = ?', id), withSecrets);
  if (!r) throw new HttpError(404, 'Schnittstelle nicht gefunden');
  return r;
}

export function saveInterface(d, id = null, user) {
  if (!['database', 'hotfolder', 'lookup'].includes(d.kind)) throw new HttpError(400, 'Art muss „database“, „hotfolder“ oder „lookup“ sein');
  const name = String(d.name || '').trim().slice(0, 80);
  if (!name) throw new HttpError(400, 'Name fehlt');
  const c = { ...(d.config || {}) };
  if (d.kind === 'database') {
    if (!DRIVERS[c.driver]) throw new HttpError(400, 'Datenbanktreiber wählen');
    for (const k of ['table', 'keyColumn', 'statusColumn']) quoteIdentSafe(c.driver, c[k] || DB_DEFAULTS[k]);
    for (const v of Object.values(c.writeBack || {})) if (v) quoteIdentSafe(c.driver, v);
    for (const v of Object.values(c.mapping || {})) if (v && !/^[\w .-]+$/.test(v)) throw new HttpError(400, `Ungültiger Spaltenname in der Zuordnung: ${v}`);
    if (c.selectSql && !/^\s*select\b/i.test(c.selectSql)) throw new HttpError(400, 'Eigene Abfrage muss mit SELECT beginnen');
    if (c.driver === 'sqlite' && !c.file) throw new HttpError(400, 'Pfad der SQLite-Datei fehlt');
    if (c.driver !== 'sqlite' && !c.host) throw new HttpError(400, 'Server (Host) fehlt');
  } else if (d.kind === 'lookup') {
    for (const v of Object.values(c.mapping || {})) if (v && !/^[\w .-]+$/.test(v)) throw new HttpError(400, `Ungültiger Feldname in der Zuordnung: ${v}`);
    if (c.source === 'sql') {
      if (!DRIVERS[c.driver]) throw new HttpError(400, 'Datenbanktreiber wählen');
      if (!/^\s*select\b/i.test(c.query || '')) throw new HttpError(400, 'Abfrage muss mit SELECT beginnen');
      if (!/:reference\b/.test(c.query)) throw new HttpError(400, 'Abfrage braucht den Platzhalter :reference');
      if (/;\s*\S/.test(c.query)) throw new HttpError(400, 'Nur eine einzelne SELECT-Abfrage erlaubt');
      if (c.driver === 'sqlite' && !c.file) throw new HttpError(400, 'Pfad der SQLite-Datei fehlt');
      if (c.driver !== 'sqlite' && !c.host) throw new HttpError(400, 'Server (Host) fehlt');
    } else {
      c.source = 'http';
      let u;
      try { u = new URL(String(c.url || '').replace('{reference}', 'TEST')); } catch { throw new HttpError(400, 'URL ungültig'); }
      if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'URL muss mit http:// oder https:// beginnen');
      if (!String(c.url).includes('{reference}')) throw new HttpError(400, 'URL braucht den Platzhalter {reference}');
    }
    c.timeoutMs = Math.min(30000, Math.max(500, Number(c.timeoutMs) || 5000));
  } else {
    if (!c.directory) throw new HttpError(400, 'Verzeichnis fehlt');
    c.directory = path.resolve(c.directory);
  }
  const existing = id ? q.get('SELECT secrets FROM interfaces WHERE id = ?', id) : null;
  const secrets = existing?.secrets ? decrypt(existing.secrets) : {};
  if (d.password === null) delete secrets.password; else if (d.password) secrets.password = String(d.password);
  const row = { kind: d.kind, name, config: c, secrets: encrypt(secrets), active: d.active !== false, updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) };
  const newId = id ? (q.update('interfaces', id, row), id) : q.insert('interfaces', row);
  audit(user, id ? 'schnittstelle.aendern' : 'schnittstelle.anlegen', 'interface', newId, { kind: d.kind, name });
  return getInterface(newId);
}

function quoteIdentSafe(driver, name) {
  try { return quoteIdent(driver, name); } catch (e) { throw new HttpError(400, e.message); }
}

export function deleteInterface(id, user) {
  q.run('DELETE FROM interfaces WHERE id = ?', id);
  audit(user, 'schnittstelle.loeschen', 'interface', id);
  return { ok: true };
}

function ilog(id, level, message, ref = null, shipmentId = null) {
  q.insert('interface_log', { interface_id: id, level, message: String(message).slice(0, 1000), ref: ref ? String(ref).slice(0, 80) : null, shipment_id: shipmentId });
}
export const interfaceLog = (id, limit = 200) => q.all('SELECT * FROM interface_log WHERE interface_id = ? ORDER BY id DESC LIMIT ?', id, Math.min(1000, limit));

function finishRun(id, status, message, processed = 0, errors = 0) {
  q.run(`UPDATE interfaces SET last_run = datetime('now'), last_status = ?, last_message = ?, processed_count = processed_count + ?, error_count = error_count + ? WHERE id = ?`,
    status, message ? String(message).slice(0, 500) : null, processed, errors, id);
}

/** Zeile der Fremdtabelle → Sendungseingabe (feste Zuordnung + automatische Erkennung der Spaltennamen) */
export function mapRow(row, mapping = {}) {
  const flat = { ...row };
  for (const [field, column] of Object.entries(mapping || {})) {
    if (!column) continue;
    const key = Object.keys(row).find(k => k.toLowerCase() === String(column).toLowerCase());
    if (key !== undefined) flat[field] = row[key];
  }
  for (const [k, v] of Object.entries(flat)) flat[k] = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return rowToInput(flat);
}

const colOf = (row, name) => Object.keys(row).find(k => k.toLowerCase() === String(name).toLowerCase());

// ---------------------------------------------------------------------------------
// Datenbank-Schnittstelle
// ---------------------------------------------------------------------------------
export async function runDatabase(iface, { limit } = {}) {
  const c = iface.config;
  const D = c.driver;
  const T = quoteIdent(D, c.table), K = quoteIdent(D, c.keyColumn), S = quoteIdent(D, c.statusColumn);
  const P = (i) => placeholder(D, i);
  const user = { username: `db:${iface.name}`.slice(0, 40), role: 'versand' };
  const db = await connect(c, iface.secrets?.password);
  let processed = 0, errors = 0;
  try {
    const n = Math.min(500, limit || Number(c.batchSize) || 20);
    const rows = c.selectSql ? (await db.query(c.selectSql, [])).slice(0, n) : await db.query(limitSelect(D, '*', T, `${S} = ${P(1)}`, K, n), [c.statusNew]);
    for (const row of rows) {
      const keyCol = colOf(row, c.keyColumn);
      if (keyCol === undefined) throw new Error(`Schlüsselspalte ${c.keyColumn} fehlt im Ergebnis`);
      const key = row[keyCol];
      // Zeile für uns reservieren (mehrere Server/Prozesse greifen sonst doppelt zu)
      const claimed = await db.exec(`UPDATE ${T} SET ${S} = ${P(1)} WHERE ${K} = ${P(2)} AND ${S} = ${P(3)}`, [c.statusProcessing, key, c.statusNew]);
      if (claimed !== 1) continue;
      const input = mapRow(row, c.mapping);
      const ref = input.reference || `#${key}`;
      const wb = c.writeBack || {};
      try {
        const sets = [], vals = [];
        const put = (col, v) => { if (col) { sets.push(`${quoteIdent(D, col)} = ${P(sets.length + 1)}`); vals.push(v); } };
        if (c.mode === 'orders') {
          const r = importOrders([input], { clientId: Number(c.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id, source: 'datenbank' }, user);
          if (r.errors.length) throw new Error(r.errors[0].message);
          put(c.statusColumn, c.statusDone); put(wb.processedAt, new Date());
          put(wb.error, null);
          ilog(iface.id, 'info', 'Auftrag übernommen', ref);
        } else {
          input.clientId = input.clientId || Number(c.clientId) || undefined;
          input.stationId = Number(c.stationId) || undefined;
          input.print = c.print !== false;
          if (c.labelFormat) input.labelFormat = c.labelFormat;
          const res = await createShipment(input, user, { source: 'datenbank' });
          const sh = res.shipment;
          put(c.statusColumn, c.statusDone);
          put(wb.trackingNumbers, sh.trackingNumbers.join(',') || null);
          put(wb.shipmentId, sh.id);
          put(wb.carrier, sh.carrier);
          put(wb.product, sh.product);
          put(wb.cost, sh.cost);
          put(wb.error, res.queued ? 'Notbetrieb: wird automatisch übertragen' : null);
          put(wb.processedAt, new Date());
          if (wb.label) {
            const doc = q.get("SELECT data FROM documents WHERE shipment_id = ? AND kind = 'label' ORDER BY id LIMIT 1", sh.id);
            put(wb.label, doc ? Buffer.from(doc.data).toString('base64') : null);
          }
          ilog(iface.id, 'info', `Sendung ${sh.id} ${res.queued ? 'gepuffert' : `erstellt: ${sh.trackingNumbers.join(', ')}`}`, ref, sh.id);
        }
        await db.exec(`UPDATE ${T} SET ${sets.join(', ')} WHERE ${K} = ${P(sets.length + 1)}`, [...vals.map(v => (v instanceof Date && D === 'sqlite' ? v.toISOString() : v)), key]);
        processed++;
      } catch (e) {
        errors++;
        const msg = e.details?.errors?.map(x => x.message).join(' · ') || e.message;
        const sets = [`${S} = ${P(1)}`], vals = [c.statusError];
        if (wb.error) { sets.push(`${quoteIdent(D, wb.error)} = ${P(2)}`); vals.push(msg.slice(0, 1000)); }
        if (wb.processedAt) { sets.push(`${quoteIdent(D, wb.processedAt)} = ${P(sets.length + 1)}`); vals.push(D === 'sqlite' ? new Date().toISOString() : new Date()); }
        await db.exec(`UPDATE ${T} SET ${sets.join(', ')} WHERE ${K} = ${P(sets.length + 1)}`, [...vals, key]).catch(() => {});
        ilog(iface.id, 'error', msg, ref);
      }
    }
    finishRun(iface.id, errors ? 'warn' : 'ok', rows.length ? `${processed} verarbeitet, ${errors} Fehler` : 'keine neuen Aufträge', processed, errors);
    return { found: rows.length, processed, errors };
  } finally { await db.close().catch(() => {}); }
}

// ---------------------------------------------------------------------------------
// Hotfolder (CSV/JSON)
// ---------------------------------------------------------------------------------
const safeName = (s) => String(s || '').replace(/[^\w.-]+/g, '_').slice(0, 60);

export async function runHotfolder(iface) {
  const c = iface.config;
  const dir = c.directory;
  for (const sub of ['in', 'out', 'done', 'error']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const files = fs.readdirSync(path.join(dir, 'in')).filter(f => /\.(csv|json|txt)$/i.test(f)).sort();
  let processed = 0, errors = 0;
  const user = { username: `hotfolder:${iface.name}`.slice(0, 40), role: 'versand' };
  for (const f of files) {
    const src = path.join(dir, 'in', f);
    if (Date.now() - fs.statSync(src).mtimeMs < 2000) continue; // Datei wird evtl. noch geschrieben
    const base = f.replace(/\.[^.]+$/, '');
    try {
      const raw = fs.readFileSync(src);
      const text = c.encoding === 'latin1' ? raw.toString('latin1') : raw.toString('utf8');
      const rows = /\.json$/i.test(f) ? [].concat(JSON.parse(text)) : parseCsv(text);
      const items = rows.map(r => (r.consignee ? r : mapRow(r, c.mapping)));
      const clientId = Number(c.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id;
      let result;
      if (c.mode === 'orders') result = importOrders(items, { clientId, source: 'hotfolder' }, user);
      else {
        items.forEach(it => { if (c.labelFormat) it.labelFormat = c.labelFormat; });
        result = await batchShip(items, { clientId, stationId: Number(c.stationId) || null, print: c.print !== false, source: 'hotfolder' }, user);
      }
      fs.writeFileSync(path.join(dir, 'out', `${base}.result.json`), JSON.stringify(result, null, 2));
      if (Array.isArray(result)) {
        const lines = ['Zeile;Referenz;Status;Sendungsnummern;Frachtfuehrer;Sendung;Frachtkosten;Fehler'];
        for (const r of result) {
          const sh = r.ok ? q.get('SELECT carrier, cost FROM shipments WHERE id = ?', r.shipmentId) : null;
          lines.push([r.row, r.reference ?? '', r.ok ? 'OK' : 'FEHLER', (r.trackingNumbers || []).join(' '), sh?.carrier || '', r.shipmentId || '', sh?.cost != null ? String(sh.cost).replace('.', ',') : '', (r.error || '').replace(/[;\r\n]/g, ' ')].join(';'));
          if (r.ok && c.writeLabels) {
            q.all("SELECT format, data FROM documents WHERE shipment_id = ? AND kind IN ('label','return_label','customs') ORDER BY id", r.shipmentId)
              .forEach((d, i) => fs.writeFileSync(path.join(dir, 'out', `${base}_${safeName(r.reference || r.shipmentId)}_${i + 1}.${d.format.toLowerCase()}`), Buffer.from(d.data)));
          }
          if (r.ok) processed++; else errors++;
          ilog(iface.id, r.ok ? 'info' : 'error', r.ok ? `${f} Zeile ${r.row}: ${(r.trackingNumbers || []).join(', ')}` : `${f} Zeile ${r.row}: ${r.error}`, r.reference, r.shipmentId || null);
        }
        fs.writeFileSync(path.join(dir, 'out', `${base}.result.csv`), '﻿' + lines.join('\r\n') + '\r\n');
      } else {
        processed += result.created + result.updated; errors += result.errors.length;
        ilog(iface.id, result.errors.length ? 'warn' : 'info', `${f}: ${result.created} neu, ${result.updated} aktualisiert, ${result.errors.length} Fehler`);
      }
      fs.renameSync(src, path.join(dir, 'done', `${Date.now()}_${f}`));
    } catch (e) {
      errors++;
      fs.renameSync(src, path.join(dir, 'error', `${Date.now()}_${f}`));
      fs.writeFileSync(path.join(dir, 'error', `${Date.now()}_${base}.fehler.txt`), e.stack || e.message);
      ilog(iface.id, 'error', `${f}: ${e.message}`);
    }
  }
  if (files.length) finishRun(iface.id, errors ? 'warn' : 'ok', `${files.length} Datei(en), ${processed} OK, ${errors} Fehler`, processed, errors);
  else q.run("UPDATE interfaces SET last_run = datetime('now') WHERE id = ?", iface.id);
  return { files: files.length, processed, errors };
}

// ---------------------------------------------------------------------------------
const lastRun = new Map();
const running = new Set();

export async function runInterface(id, { force = false } = {}) {
  const iface = getInterface(id, true);
  if (running.has(id)) return { busy: true };
  if (!force && !iface.active) return { inactive: true };
  running.add(id);
  lastRun.set(id, Date.now());
  try {
    if (iface.kind === 'lookup') return { message: 'Auftragsabruf läuft beim Scannen, nicht zeitgesteuert – „Verbindung testen“ mit einer Referenz nutzen' };
    return iface.kind === 'database' ? await runDatabase(iface) : await runHotfolder(iface);
  } catch (e) {
    finishRun(id, 'error', e.message, 0, 0);
    ilog(id, 'error', e.message);
    log.error('schnittstelle', `${iface.name}: ${e.message}`);
    return { error: e.message };
  } finally { running.delete(id); }
}

/** Zeitplaner: fällige Schnittstellen nacheinander ausführen */
export async function runInterfaces() {
  for (const r of q.all("SELECT id, config FROM interfaces WHERE active = 1 AND kind != 'lookup'")) {
    const every = Math.max(5, Number(json(r.config, {}).intervalSec) || 30) * 1000;
    if (Date.now() - (lastRun.get(r.id) || 0) < every) continue;
    await runInterface(r.id);
  }
}

/** Verbindung/Verzeichnis prüfen, ohne etwas zu verarbeiten */
export async function testInterface(id, { reference } = {}) {
  const iface = getInterface(id, true);
  try {
    if (iface.kind === 'lookup') {
      if (!reference) return { ok: false, message: 'Bitte eine Referenz (Auftragsnummer) zum Testen angeben' };
      const raw = await fetchLookup(iface, String(reference).trim());
      if (!raw) return { ok: false, message: `ERP antwortet, aber kein Auftrag zu „${reference}“ gefunden` };
      const input = mapRow(raw, iface.config.mapping);
      const missing = ['name1', 'postalCode', 'city'].filter(k => !input.consignee?.[k]);
      return { ok: !missing.length, message: missing.length ? `Auftrag gefunden, aber es fehlen Empfängerfelder: ${missing.join(', ')} – Zuordnung prüfen` : `Auftrag gefunden: ${input.consignee.name1}, ${input.consignee.postalCode} ${input.consignee.city}`, raw, input };
    }
    if (iface.kind === 'hotfolder') {
      for (const sub of ['in', 'out', 'done', 'error']) fs.mkdirSync(path.join(iface.config.directory, sub), { recursive: true });
      fs.accessSync(iface.config.directory, fs.constants.W_OK);
      const waiting = fs.readdirSync(path.join(iface.config.directory, 'in')).length;
      return { ok: true, message: `Verzeichnis beschreibbar, ${waiting} Datei(en) in „in“` };
    }
    const c = iface.config;
    const db = await connect(c, iface.secrets?.password);
    try {
      const [row] = await db.query(`SELECT COUNT(*) AS n FROM ${quoteIdent(c.driver, c.table)} WHERE ${quoteIdent(c.driver, c.statusColumn)} = ${placeholder(c.driver, 1)}`, [c.statusNew]);
      const n = Object.values(row || {})[0];
      return { ok: true, message: `Verbindung OK – ${n} neue(r) Auftrag/Aufträge in ${c.table}` };
    } finally { await db.close().catch(() => {}); }
  } catch (e) { return { ok: false, message: e.message }; }
}

/** Alte Einzel-Hotfolder-Einstellung einmalig als Schnittstelle übernehmen */
export function migrateLegacyHotfolder() {
  const hf = getSetting('hotfolder', null);
  if (!hf || hf.migrated || q.get("SELECT 1 FROM interfaces WHERE kind = 'hotfolder'")) return;
  if (hf.enabled) {
    q.insert('interfaces', { kind: 'hotfolder', name: 'Hotfolder', config: { ...HOTFOLDER_DEFAULTS, directory: hf.directory || config.hotfolder, mode: hf.mode || 'orders', clientId: hf.clientId || null, stationId: hf.stationId || null, print: hf.print !== false }, secrets: encrypt({}), active: true });
  }
  setSetting('hotfolder', { ...hf, migrated: true, enabled: false });
}

// ---------------------------------------------------------------------------------
// Auftragsabruf beim Scannen (lookup)
// ---------------------------------------------------------------------------------
const pick = (obj, dotted) => String(dotted || '').split('.').filter(Boolean).reduce((o, k) => (o == null ? o : o[k]), obj);

/** Rohdaten zum Auftrag vom ERP holen (flaches Objekt mit Spalten/Feldern) oder null */
export async function fetchLookup(iface, reference) {
  const c = iface.config;
  if (c.source === 'sql') {
    const db = await connect(c, iface.secrets?.password);
    try {
      const sql = c.query.replace(/:reference\b/g, () => placeholder(c.driver, 1));
      const n = (c.query.match(/:reference\b/g) || []).length;
      const params = Array.from({ length: c.driver === 'postgres' || c.driver === 'mssql' ? 1 : n }, () => reference);
      const rows = await db.query(sql, params);
      return rows[0] || null;
    } finally { await db.close().catch(() => {}); }
  }
  const url = c.url.replace(/\{reference\}/g, encodeURIComponent(reference));
  const headers = { Accept: 'application/json' };
  const token = iface.secrets?.password;
  if (token && c.authHeader) headers[c.authHeader] = `${c.authPrefix || ''}${token}`;
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(c.timeoutMs || 5000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`ERP antwortet mit HTTP ${res.status}`);
  let body = await res.json().catch(() => { throw new Error('ERP-Antwort ist kein JSON'); });
  if (c.dataPath) body = pick(body, c.dataPath);
  if (Array.isArray(body)) body = body[0];
  if (!body || typeof body !== 'object') return null;
  return body;
}

/** Wird von /orders/lookup aufgerufen, wenn lokal kein Auftrag existiert. Liefert den übernommenen Auftrag oder null. */
export async function lookupOrder(reference, clientId, user) {
  const list = q.all("SELECT id FROM interfaces WHERE kind = 'lookup' AND active = 1 ORDER BY id").map(r => getInterface(r.id, true))
    .filter(i => !clientId || !i.config.clientId || Number(i.config.clientId) === Number(clientId));
  for (const iface of list) {
    try {
      const raw = await fetchLookup(iface, reference);
      if (!raw) { ilog(iface.id, 'info', 'nicht gefunden', reference); continue; }
      // vorgefertigtes Format (consignee-Objekt) unverändert übernehmen, sonst flache Felder zuordnen
      const input = raw.consignee ? { ...raw, reference: raw.reference || reference } : mapRow(raw, iface.config.mapping);
      if (!input.reference) input.reference = reference;
      const target = clientId || Number(iface.config.clientId) || q.get('SELECT id FROM clients ORDER BY id LIMIT 1')?.id;
      const r = importOrders([input], { clientId: target, source: 'abruf' }, user);
      if (r.errors.length) { ilog(iface.id, 'error', r.errors[0].message, reference); finishRun(iface.id, 'error', r.errors[0].message, 0, 1); continue; }
      ilog(iface.id, 'info', 'Auftrag übernommen', reference);
      finishRun(iface.id, 'ok', `Auftrag ${reference} abgerufen`, 1, 0);
      return target;
    } catch (e) {
      ilog(iface.id, 'error', e.message, reference);
      finishRun(iface.id, 'error', e.message, 0, 1);
      log.warn('schnittstelle', `${iface.name}: ${e.message}`);
    }
  }
  return null;
}
