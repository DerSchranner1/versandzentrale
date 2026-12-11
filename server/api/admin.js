// REST-API v1 – Administration
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { q, json, getSetting, setSetting, backup } from '../db.js';
import { HttpError, badRequest, sendBuffer } from '../http.js';
import { hashPassword } from '../crypto.js';
import { validatePassword, createApiKey, createAgent } from '../auth.js';
import { config, ROOT } from '../config.js';
import { getCarrier, impl } from '../carriers/index.js';
import { listClients, clientRow, listAccounts, saveAccount, loadAccount, stationRow } from '../services/masterdata.js';
import { ctxFor } from '../services/shipments.js';
import { testPrinter } from '../services/printing.js';
import { listRates, saveRate } from '../services/rates.js';
import { getMailSettings, saveMailSettings, sendMail } from '../services/mail.js';
import { hasPdftoppm } from '../docs/zpl.js';
import { audit } from '../log.js';
import { setupStatus } from '../services/setup.js';
import * as mcp from '../mcp.js';
import { str } from '../util.js';
import { listRanges, saveRange } from '../services/numbers.js';
import { importRouting, routingInfo } from '../carriers/dpd/routing.js';
import { geoDiagnose } from '../carriers/dpd/georouting.js';
import { checkRoutingUpdate, autoSettings, autoState, saveAutoSettings, dpdOfflineInUse, DEFAULT_URL } from '../carriers/dpd/routing-update.js';
import { markAccountCheck } from '../services/masterdata.js';
import { listTransfers, getTransfer, sendTransfer, testSftp, sendPendingTransfers } from '../services/transfers.js';
import { alertSettings, testAlertMail, checkRangeAlerts, checkRoutingAlert } from '../services/alerts-checks.js';
import { resolveAlert } from '../services/alerts.js';
import * as ifc from '../services/interfaces.js';

const A = { role: 'admin' };
const DRIVERS = ['raw-tcp', 'command', 'browser', 'zebra-browser-print', 'agent', 'file'];

function addressOf(a = {}) {
  const out = {};
  for (const k of ['name1', 'name2', 'name3', 'street', 'houseNo', 'addressExtra', 'postalCode', 'city', 'state', 'country', 'contact', 'phone', 'email']) {
    const v = str(a[k]); if (v) out[k] = v;
  }
  if (out.country) out.country = out.country.toUpperCase();
  return out;
}

export function registerAdmin(r) {
  // --- Mandanten ----------------------------------------------------------------
  r.get('/api/v1/admin/clients', A, () => listClients());
  const clientData = (b) => {
    if (!str(b.code) || !str(b.name)) throw badRequest('Kürzel und Name sind Pflicht');
    return { code: str(b.code, 20), name: str(b.name, 100), sender: addressOf(b.sender), return_address: addressOf(b.returnAddress), settings: b.settings || {}, active: b.active !== false };
  };
  r.post('/api/v1/admin/clients', A, ({ user, body }) => { const id = q.insert('clients', clientData(body)); audit(user, 'mandant.anlegen', 'client', id, body); return clientRow(q.get('SELECT * FROM clients WHERE id = ?', id)); });
  r.put('/api/v1/admin/clients/:id', A, ({ user, params, body }) => { q.update('clients', +params.id, clientData(body)); audit(user, 'mandant.aendern', 'client', params.id, body); return clientRow(q.get('SELECT * FROM clients WHERE id = ?', +params.id)); });
  r.delete('/api/v1/admin/clients/:id', A, ({ user, params }) => {
    if (q.get('SELECT 1 FROM shipments WHERE client_id = ? LIMIT 1', +params.id)) { q.run('UPDATE clients SET active = 0 WHERE id = ?', +params.id); audit(user, 'mandant.deaktivieren', 'client', params.id); return { deactivated: true }; }
    q.run('DELETE FROM clients WHERE id = ?', +params.id); audit(user, 'mandant.loeschen', 'client', params.id); return { deleted: true };
  });

  // --- Frachtführer-Konten ------------------------------------------------------
  r.get('/api/v1/admin/accounts', A, () => listAccounts());
  r.post('/api/v1/admin/accounts', A, ({ user, body }) => { const id = saveAccount(body); audit(user, 'konto.anlegen', 'account', id, { carrier: body.carrier, mode: body.mode, name: body.name }); return listAccounts().find(a => a.id === id); });
  r.put('/api/v1/admin/accounts/:id', A, ({ user, params, body }) => {
    saveAccount(body, +params.id);
    audit(user, 'konto.aendern', 'account', params.id, { mode: body.mode, name: body.name });
    // Zugangsdaten geändert → fehlgeschlagene Übertragungen gleich neu versuchen
    if (q.run("UPDATE transfers SET status = 'pending', attempts = 0, message = NULL, next_attempt_at = NULL WHERE carrier_account_id = ? AND status = 'error'", +params.id).changes) sendPendingTransfers().catch(() => {});
    return listAccounts().find(a => a.id === +params.id);
  });
  // SFTP-Verbindungstest mit gespeicherten und/oder noch nicht gespeicherten Formularwerten
  const sftpTest = async (user, id, body) => {
    const acc = id ? loadAccount(id) : null;
    const given = Object.fromEntries(Object.entries(body.config || {}).filter(([, v]) => v !== '' && v !== undefined && v !== null));
    const cfg = { ...(acc?.config || {}), ...(acc?.secrets || {}), ...given };
    if (body.ignoreHostKey) delete cfg.sftpHostKey;
    const r = await testSftp(cfg, { writeTest: !!body.writeTest });
    if (id) markAccountCheck(id, 'transfer', r.ok, r.ok ? `${r.steps.length} Schritte in Ordnung` : r.steps.at(-1)?.text);
    audit(user, 'sftp.test', 'account', id || null, { host: cfg.sftpHost, ok: r.ok });
    return r;
  };
  r.post('/api/v1/admin/accounts/:id/transfer-test', A, ({ user, params, body }) => sftpTest(user, +params.id, body || {}));
  r.post('/api/v1/admin/transfer-test', A, ({ user, body }) => sftpTest(user, null, body || {}));
  r.delete('/api/v1/admin/accounts/:id', A, ({ user, params }) => {
    if (q.get("SELECT 1 FROM shipments WHERE carrier_account_id = ? AND status = 'created' LIMIT 1", +params.id)) throw badRequest('Es gibt noch offene Sendungen – erst Tagesabschluss machen oder Konto deaktivieren');
    q.run('UPDATE carrier_accounts SET active = 0 WHERE id = ?', +params.id);
    audit(user, 'konto.deaktivieren', 'account', params.id);
    return { ok: true };
  });
  r.post('/api/v1/admin/accounts/:id/test', A, async ({ params }) => {
    const acc = loadAccount(+params.id);
    let r;
    try { r = await impl(acc).testConnection(ctxFor(acc)); }
    catch (e) { r = { ok: false, message: e.message }; }
    markAccountCheck(acc.id, 'connection', r.ok, r.message);
    return r;
  });

  // --- Drucker ------------------------------------------------------------------
  // Datei-Drucker: zuletzt geschriebene Dateien ansehen/herunterladen (z. B. im ZPL-Viewer öffnen)
  const outDir = (id) => { const p = q.get('SELECT driver, config FROM printers WHERE id = ?', id); const d = p && p.driver === 'file' ? json(p.config, {}).directory : null; if (!d) throw new HttpError(404, 'Kein Datei-Drucker'); return d; };
  r.get('/api/v1/admin/printers/:id/output', A, ({ params }) => {
    const d = outDir(+params.id);
    if (!fs.existsSync(d)) return { directory: d, files: [] };
    const files = fs.readdirSync(d).filter(n => !n.startsWith('.')).map(n => { const st = fs.statSync(path.join(d, n)); return { name: n, size: st.size, time: st.mtime.toISOString() }; })
      .sort((a, b) => b.time.localeCompare(a.time)).slice(0, 30);
    return { directory: d, files };
  });
  r.get('/api/v1/admin/printers/:id/output/:name', A, ({ params, res }) => {
    const d = outDir(+params.id);
    const name = path.basename(String(params.name));
    const f = path.join(d, name);
    if (!fs.existsSync(f)) throw new HttpError(404, 'Datei nicht gefunden');
    sendBuffer(res, fs.readFileSync(f), name.endsWith('.pdf') ? 'application/pdf' : 'text/plain; charset=utf-8', name, false);
  });

  r.get('/api/v1/admin/printers', A, () => q.all('SELECT p.*, a.name AS agent_name FROM printers p LEFT JOIN print_agents a ON a.id = p.agent_id ORDER BY p.name').map(p => ({ ...p, config: json(p.config, {}) })));
  const printerData = (b) => {
    if (!str(b.name)) throw badRequest('Name fehlt');
    if (!DRIVERS.includes(b.driver)) throw badRequest('Unbekannter Treiber');
    if (!['ZPL', 'PDF'].includes(b.language)) throw badRequest('Sprache muss ZPL oder PDF sein');
    if (b.driver === 'agent' && !b.agentId) throw badRequest('Für den Treiber „Druckagent“ einen Agenten wählen');
    if (b.driver === 'raw-tcp' && !str(b.config?.host)) throw badRequest('IP-Adresse/Hostname fehlt');
    if (b.driver === 'command' && !str(b.config?.command)) throw badRequest('Druckbefehl fehlt');
    if (b.driver === 'file' && !str(b.config?.directory)) throw badRequest('Verzeichnis fehlt');
    return { name: str(b.name, 80), driver: b.driver, language: b.language, dpi: [203, 300, 600].includes(+b.dpi) ? +b.dpi : 203, config: b.config || {}, agent_id: b.driver === 'agent' ? +b.agentId : null, active: b.active !== false };
  };
  r.post('/api/v1/admin/printers', A, ({ user, body }) => { const id = q.insert('printers', printerData(body)); audit(user, 'drucker.anlegen', 'printer', id, body); return { id }; });
  r.put('/api/v1/admin/printers/:id', A, ({ user, params, body }) => { q.update('printers', +params.id, printerData(body)); audit(user, 'drucker.aendern', 'printer', params.id, body); return { ok: true }; });
  r.delete('/api/v1/admin/printers/:id', A, ({ user, params }) => { q.run('DELETE FROM printers WHERE id = ?', +params.id); audit(user, 'drucker.loeschen', 'printer', params.id); return { ok: true }; });
  r.post('/api/v1/admin/printers/:id/test', A, async ({ user, params }) => ({ print: [await testPrinter(+params.id, user)] }));

  // --- Packplätze ---------------------------------------------------------------
  r.get('/api/v1/admin/stations', A, () => q.all('SELECT * FROM stations ORDER BY name').map(stationRow));
  const stationData = (b) => {
    if (!str(b.name)) throw badRequest('Name fehlt');
    return { name: str(b.name, 60), client_id: b.clientId || null, label_printer_id: b.labelPrinterId || null, document_printer_id: b.documentPrinterId || null, settings: b.settings || {}, active: b.active !== false };
  };
  r.post('/api/v1/admin/stations', A, ({ user, body }) => { const id = q.insert('stations', stationData(body)); audit(user, 'packplatz.anlegen', 'station', id, body); return { id }; });
  r.put('/api/v1/admin/stations/:id', A, ({ user, params, body }) => { q.update('stations', +params.id, stationData(body)); audit(user, 'packplatz.aendern', 'station', params.id, body); return { ok: true }; });
  r.delete('/api/v1/admin/stations/:id', A, ({ user, params }) => { q.run('DELETE FROM stations WHERE id = ?', +params.id); q.run('UPDATE users SET station_id = NULL WHERE station_id = ?', +params.id); audit(user, 'packplatz.loeschen', 'station', params.id); return { ok: true }; });

  // --- Benutzer -----------------------------------------------------------------
  r.get('/api/v1/admin/users', A, () => q.all('SELECT id, username, name, role, client_id, station_id, active, must_change_password, created_at, last_login FROM users ORDER BY username'));
  r.post('/api/v1/admin/users', A, ({ user, body }) => {
    if (!/^[\w.@-]{2,40}$/.test(body.username || '')) throw badRequest('Benutzername: 2–40 Zeichen (Buchstaben, Ziffern, . _ - @)');
    validatePassword(body.password);
    if (!['admin', 'versand', 'leser'].includes(body.role)) throw badRequest('Ungültige Rolle');
    if (q.get('SELECT 1 FROM users WHERE username = ?', body.username)) throw badRequest('Benutzername ist schon vergeben');
    const id = q.insert('users', { username: body.username, name: str(body.name) || '', password_hash: hashPassword(body.password), role: body.role, client_id: body.clientId || null, station_id: body.stationId || null, must_change_password: body.mustChangePassword !== false });
    audit(user, 'benutzer.anlegen', 'user', id, { username: body.username, role: body.role });
    return { id };
  });
  r.put('/api/v1/admin/users/:id', A, ({ user, params, body }) => {
    const id = +params.id;
    if (body.role && !['admin', 'versand', 'leser'].includes(body.role)) throw badRequest('Ungültige Rolle');
    if (id === user.id && (body.role !== 'admin' || body.active === false)) throw badRequest('Eigene Admin-Rechte können nicht entzogen werden');
    const row = { name: str(body.name) || '', role: body.role, client_id: body.clientId || null, station_id: body.stationId || null, active: body.active !== false };
    if (body.password) { validatePassword(body.password); row.password_hash = hashPassword(body.password); row.must_change_password = body.mustChangePassword !== false; q.run('DELETE FROM sessions WHERE user_id = ?', id); }
    if (body.active === false) q.run('DELETE FROM sessions WHERE user_id = ?', id);
    q.update('users', id, row);
    audit(user, 'benutzer.aendern', 'user', id, { role: body.role, active: body.active, passwortNeu: !!body.password });
    return { ok: true };
  });
  r.delete('/api/v1/admin/users/:id', A, ({ user, params }) => {
    if (+params.id === user.id) throw badRequest('Eigenes Konto kann nicht gelöscht werden');
    q.run('DELETE FROM users WHERE id = ?', +params.id); audit(user, 'benutzer.loeschen', 'user', params.id); return { ok: true };
  });

  // --- API-Schlüssel & Druckagenten ---------------------------------------------
  r.get('/api/v1/admin/apikeys', A, () => q.all('SELECT id, name, prefix, role, client_id, station_id, active, created_at, last_used FROM api_keys ORDER BY id DESC'));
  r.post('/api/v1/admin/apikeys', A, ({ user, body }) => {
    if (!str(body.name)) throw badRequest('Name fehlt');
    const k = createApiKey({ name: str(body.name, 60), role: ['admin', 'versand', 'leser'].includes(body.role) ? body.role : 'versand', clientId: body.clientId || null, stationId: body.stationId || null });
    audit(user, 'apikey.anlegen', 'api_key', k.id, { name: body.name });
    return k;
  });
  r.delete('/api/v1/admin/apikeys/:id', A, ({ user, params }) => { q.run('UPDATE api_keys SET active = 0 WHERE id = ?', +params.id); audit(user, 'apikey.sperren', 'api_key', params.id); return { ok: true }; });
  r.get('/api/v1/admin/agents', A, () => q.all('SELECT id, name, prefix, hostname, version, last_seen, active, created_at FROM print_agents ORDER BY name'));
  r.post('/api/v1/admin/agents', A, ({ user, body }) => {
    if (!str(body.name)) throw badRequest('Name fehlt');
    const a = createAgent(str(body.name, 60));
    audit(user, 'agent.anlegen', 'agent', a.id, { name: body.name });
    return a;
  });
  r.delete('/api/v1/admin/agents/:id', A, ({ user, params }) => { q.run('UPDATE print_agents SET active = 0 WHERE id = ?', +params.id); audit(user, 'agent.sperren', 'agent', params.id); return { ok: true }; });

  // --- Frachtkosten -------------------------------------------------------------
  // (ältere Pfade – die Pflege liegt unter /api/v1/fcc/rates)
  r.get('/api/v1/admin/rates', A, () => listRates());
  r.post('/api/v1/admin/rates', A, ({ user, body }) => { const t = saveRate(body, user); audit(user, 'frachtkosten.anlegen', 'rate', t.id); return t; });
  r.put('/api/v1/admin/rates/:id', A, ({ user, params, body }) => { const t = saveRate(body, user, +params.id); audit(user, 'frachtkosten.aendern', 'rate', params.id); return t; });
  r.delete('/api/v1/admin/rates/:id', A, ({ user, params }) => { q.run('DELETE FROM rate_tables WHERE id = ?', +params.id); audit(user, 'frachtkosten.loeschen', 'rate', params.id); return { ok: true }; });

  // --- Einstellungen ------------------------------------------------------------
  r.get('/api/v1/admin/settings', A, () => {
    const { passwordSet, ...mail } = getMailSettings();
    return {
      general: { weightTolerancePercent: getSetting('weightTolerancePercent', 10), logRetentionDays: getSetting('logRetentionDays', 90), documentRetentionDays: getSetting('documentRetentionDays', 180) },
      scale: getSetting('scale', { enabled: false, baudRate: 9600, command: '', pattern: '([0-9]+[.,][0-9]+)\\s*kg' }),
      hotfolder: { enabled: false, mode: 'orders', directory: config.hotfolder, print: true, ...getSetting('hotfolder', {}) },
      mail: { ...mail, passwordSet },
      pod: { enabled: getSetting('podEnabled', true), intervalHours: getSetting('podIntervalHours', 3), firstCheckHours: getSetting('podFirstCheckHours', 2), maxDays: getSetting('podMaxDays', 30), batch: getSetting('podBatch', 50) },
      fcc: { tolerance: getSetting('fccTolerance', { abs: 0.05, percent: 1 }), fuelSurcharges: getSetting('fuelSurcharges', {}) },
      alerts: alertSettings(),
      shipMask: { addressTypeButtons: false, ...getSetting('shipMask', {}) },
    };
  });
  r.put('/api/v1/admin/settings', A, ({ user, body }) => {
    if (body.general) {
      setSetting('weightTolerancePercent', Math.max(0, Number(body.general.weightTolerancePercent) || 0));
      setSetting('logRetentionDays', Math.max(7, Number(body.general.logRetentionDays) || 90));
      setSetting('documentRetentionDays', Math.max(7, Number(body.general.documentRetentionDays) || 180));
    }
    if (body.scale) setSetting('scale', body.scale);
    if (body.shipMask) setSetting('shipMask', { addressTypeButtons: body.shipMask.addressTypeButtons === true });
    if (body.hotfolder) {
      const hf = { ...body.hotfolder };
      if (hf.directory) hf.directory = path.resolve(hf.directory);
      setSetting('hotfolder', hf);
    }
    if (body.mail) saveMailSettings(body.mail);
    if (body.alerts) {
      const to = String(body.alerts.mailTo || '').split(/[\s,;]+/).filter(Boolean);
      const bad = to.find(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad) throw badRequest(`E-Mail-Adresse „${bad}“ prüfen`);
      setSetting('alerts', { mailTo: to.join(', '), mailLevel: ['warn', 'error'].includes(body.alerts.mailLevel) ? body.alerts.mailLevel : 'warn', remindHours: Math.min(168, Math.max(1, Number(body.alerts.remindHours) || 24)) });
    }
    if (body.pod) {
      setSetting('podEnabled', body.pod.enabled !== false);
      setSetting('podIntervalHours', Math.min(48, Math.max(0.25, Number(body.pod.intervalHours) || 3)));
      setSetting('podFirstCheckHours', Math.min(48, Math.max(0, Number(body.pod.firstCheckHours) || 0)));
      setSetting('podMaxDays', Math.min(120, Math.max(3, Number(body.pod.maxDays) || 30)));
      setSetting('podBatch', Math.min(500, Math.max(1, Number(body.pod.batch) || 50)));
    }
    if (body.fcc) {
      if (body.fcc.tolerance) setSetting('fccTolerance', { abs: Math.max(0, Number(body.fcc.tolerance.abs) || 0), percent: Math.max(0, Number(body.fcc.tolerance.percent) || 0) });
      if (body.fcc.fuelSurcharges) {
        const fs = {};
        for (const [carrier, list] of Object.entries(body.fcc.fuelSurcharges)) {
          getCarrier(carrier);
          fs[carrier] = (Array.isArray(list) ? list : []).filter(x => /^\d{4}-\d{2}$/.test(x.from) && Number.isFinite(Number(x.percent))).map(x => ({ from: x.from, percent: Number(x.percent) })).sort((a, b) => a.from.localeCompare(b.from));
        }
        setSetting('fuelSurcharges', fs);
      }
    }
    audit(user, 'einstellungen.aendern', 'settings', null, Object.keys(body));
    return { ok: true };
  });
  r.post('/api/v1/admin/alerts/test-mail', A, async ({ body }) => {
    const to = str(body.to) || alertSettings().mailTo;
    if (!to) return { ok: false, message: 'Empfänger fehlt' };
    try { await testAlertMail(to); return { ok: true, message: `Testmail an ${to} versendet` }; }
    catch (e) { return { ok: false, message: e.message }; }
  });
  r.post('/api/v1/admin/mail/test', A, async ({ body }) => {
    if (!str(body.to)) throw badRequest('Empfänger fehlt');
    try { await sendMail({ to: body.to, subject: 'Testnachricht versandzentrale', text: 'Der E-Mail-Versand funktioniert.' }); return { ok: true, message: 'Testmail versendet' }; }
    catch (e) { return { ok: false, message: e.message }; }
  });

  // --- Offline-Betrieb: Nummernkreise, DPD-Routendatenbank, Datenübertragungen ------
  r.get('/api/v1/admin/number-ranges', A, ({ query }) => listRanges(query.accountId ? +query.accountId : null));
  r.post('/api/v1/admin/number-ranges', A, ({ user, body }) => { const id = saveRange(body); audit(user, 'nummernkreis.anlegen', 'number_range', id, body); checkRangeAlerts(); return { id }; });
  r.put('/api/v1/admin/number-ranges/:id', A, ({ user, params, body }) => { saveRange(body, +params.id); audit(user, 'nummernkreis.aendern', 'number_range', params.id, body); checkRangeAlerts(); return { ok: true }; });
  r.delete('/api/v1/admin/number-ranges/:id', A, ({ user, params }) => { q.run('UPDATE number_ranges SET active = 0 WHERE id = ?', +params.id); audit(user, 'nummernkreis.deaktivieren', 'number_range', params.id); return { ok: true }; });
  r.get('/api/v1/admin/dpd/routing', A, () => ({ ...(routingInfo() || { missing: true }), auto: { ...autoSettings(), defaultUrl: DEFAULT_URL, state: autoState(), inUse: dpdOfflineInUse() } }));
  r.put('/api/v1/admin/dpd/routing/auto', A, ({ user, body }) => { try { const s = saveAutoSettings(body || {}); audit(user, 'dpd.routendatenbank.auto', 'settings', null, s); return s; } catch (e) { throw badRequest(e.message); } });
  r.post('/api/v1/admin/dpd/routing/update', A, async ({ user, body }) => {
    try { const out = await checkRoutingUpdate({ force: !!body?.force, reason: `manuell (${user.username})` }); audit(user, 'dpd.routendatenbank.pruefen', 'settings', null, { status: out.status, version: out.latest }); return { ok: true, ...out }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  r.get('/api/v1/admin/dpd/routing/diagnose', A, ({ query }) => {
    if (routingInfo()?.format !== 'georouting') throw badRequest('Diagnose gibt es für die GeoRouting-Datenbank – erst importieren');
    return geoDiagnose({ country: str(query.country, 3) || 'DE', postalCode: str(query.postalCode, 12), serviceCode: str(query.serviceCode, 3) || '101', sendingDepot: str(query.sendingDepot, 7) });
  });
  r.post('/api/v1/admin/dpd/routing', A, ({ user, body }) => {
    // entweder eine ZIP-Datei (GeoRouteDB_R….zip) oder einzelne Dateien { ROUTES: base64, … }
    let input;
    if (body.zip) input = Buffer.from(String(body.zip), 'base64');
    else if (body.files && typeof body.files === 'object') input = Object.fromEntries(Object.entries(body.files).map(([k, v]) => [k, Buffer.from(String(v), 'base64')]));
    else throw badRequest('Datei fehlt');
    const info = importRouting(input);
    audit(user, 'dpd.routendatenbank', 'settings', null, info);
    resolveAlert('dpd-routing-update');
    checkRoutingAlert();
    return info;
  });
  r.get('/api/v1/admin/transfers', A, ({ query }) => listTransfers({ dayCloseId: query.dayCloseId ? +query.dayCloseId : null, accountId: query.accountId ? +query.accountId : null, limit: Math.min(500, +query.limit || 100) }));
  r.get('/api/v1/admin/transfers/:id/content', A, ({ params, res }) => { const t = getTransfer(+params.id); sendBuffer(res, Buffer.from(t.content), 'text/plain; charset=ISO-8859-1', t.filename, false); });
  r.post('/api/v1/admin/transfers/:id/send', A, async ({ user, params }) => { audit(user, 'edi.senden', 'transfer', params.id); return sendTransfer(+params.id); });

  // --- Schnittstellen zum Labeldruck (Datenbank, Hotfolder) -----------------------
  r.get('/api/v1/admin/interfaces', A, () => ({ list: ifc.listInterfaces(), drivers: ifc.DRIVERS, defaults: { database: ifc.DB_DEFAULTS, hotfolder: { ...ifc.HOTFOLDER_DEFAULTS, directory: config.hotfolder }, lookup: ifc.LOOKUP_DEFAULTS } }));
  r.get('/api/v1/admin/interfaces/template', A, ({ query }) => ({ sql: ifc.tableTemplate(query.driver || 'mssql', query.table || 'vz_versandauftraege') }));
  r.post('/api/v1/admin/interfaces', A, ({ user, body }) => ifc.saveInterface(body, null, user));
  r.put('/api/v1/admin/interfaces/:id', A, ({ user, params, body }) => ifc.saveInterface(body, +params.id, user));
  r.delete('/api/v1/admin/interfaces/:id', A, ({ user, params }) => ifc.deleteInterface(+params.id, user));
  r.post('/api/v1/admin/interfaces/:id/test', A, ({ params, body }) => ifc.testInterface(+params.id, { reference: body?.reference }));
  r.post('/api/v1/admin/interfaces/:id/run', A, ({ params }) => ifc.runInterface(+params.id, { force: true }));
  r.get('/api/v1/admin/interfaces/:id/log', A, ({ params, query }) => ifc.interfaceLog(+params.id, +query.limit || 200));

  // --- System -------------------------------------------------------------------
  r.get('/api/v1/admin/setup', A, () => setupStatus());
  // KI-Zugang (MCP)
  r.get('/api/v1/admin/mcp', A, () => ({ settings: mcp.mcpSettings(), clients: mcp.listMcpClients(), permissions: mcp.MCP_PERMISSIONS, tools: mcp.ALL_TOOLS, trustProxy: !!config.trustProxy, port: config.port }));
  r.put('/api/v1/admin/mcp/settings', A, ({ user, body }) => {
    const cur = mcp.mcpSettings();
    let publicUrl = String(body.publicUrl ?? cur.publicUrl ?? '').trim().replace(/\/+$/, '');
    if (publicUrl && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(publicUrl)) throw badRequest('Öffentliche Adresse als https://… angeben');
    const next = { enabled: body.enabled !== undefined ? !!body.enabled : cur.enabled, publicUrl, rateLimit: Math.min(1000, Math.max(10, Number(body.rateLimit) || cur.rateLimit || 120)) };
    setSetting('mcp', next);
    audit(user, 'mcp.einstellungen', 'settings', null, next);
    return next;
  });
  r.post('/api/v1/admin/mcp/clients', A, ({ user, body }) => mcp.createMcpClient(body, user));
  r.put('/api/v1/admin/mcp/clients/:id', A, ({ user, params, body }) => mcp.updateMcpClient(+params.id, body, user));
  r.post('/api/v1/admin/mcp/clients/:id/token', A, ({ user, params }) => mcp.renewMcpToken(+params.id, user));
  r.delete('/api/v1/admin/mcp/clients/:id', A, ({ user, params }) => { mcp.deleteMcpClient(+params.id, user); return { ok: true }; });
  r.get('/api/v1/admin/system', A, async () => {
    const dbSize = (() => { try { return fs.statSync(config.dbFile).size; } catch { return 0; } })();
    const counts = Object.fromEntries(['shipments', 'parcels', 'documents', 'app_log', 'comm_log', 'audit_log', 'orders', 'addresses'].map(t => [t, q.get(`SELECT COUNT(*) AS n FROM ${t}`).n]));
    return {
      node: process.version, platform: `${os.type()} ${os.release()}`, hostname: os.hostname(), uptimeSec: Math.round(process.uptime()),
      dataDir: config.dataDir, dbSize, counts, pdftoppm: await hasPdftoppm(), memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      version: readVersion(), schema: q.get('PRAGMA user_version').user_version, programDir: ROOT, commit: gitCommit(),
    };
  });
  r.get('/api/v1/admin/backup', A, ({ user, res }) => {
    const file = path.join(os.tmpdir(), `vz-backup-${Date.now()}.db`);
    backup(file);
    const buf = fs.readFileSync(file);
    fs.rmSync(file, { force: true });
    audit(user, 'backup', 'system');
    sendBuffer(res, buf, 'application/vnd.sqlite3', `versandzentrale-${new Date().toISOString().slice(0, 10)}.db`, false);
  });
}

function readVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return null; }
}
/** Aktueller Git-Stand des Programmordners (ohne git aufzurufen) – für die Upgrade-Hilfe */
function gitCommit() {
  try {
    const head = fs.readFileSync(path.join(ROOT, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return { hash: head.slice(0, 7) };
    const ref = head.slice(4).trim();
    let hash = null;
    try { hash = fs.readFileSync(path.join(ROOT, '.git', ref), 'utf8').trim(); } catch {
      const packed = fs.readFileSync(path.join(ROOT, '.git', 'packed-refs'), 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
      hash = packed?.split(' ')[0] || null;
    }
    return { branch: ref.replace('refs/heads/', ''), hash: hash?.slice(0, 7) || null };
  } catch { return null; }
}
