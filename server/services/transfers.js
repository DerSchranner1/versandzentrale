// Datenübertragung an Frachtführer per Datei (EDI, z. B. DPD MPSEXPDATA): SFTP, Verzeichnis oder Befehl
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import { exec } from 'node:child_process';
import { q } from '../db.js';
import { loadAccount } from './masterdata.js';
import { withSftp } from './ssh.js';
import { raiseAlert, resolveAlert } from './alerts.js';
import { log } from '../log.js';
import { HttpError } from '../http.js';

const MAX_ATTEMPTS = 10;

export function createTransfer({ accountId, dayCloseId, carrier, filename, content, semaphore = false }) {
  return q.insert('transfers', { carrier_account_id: accountId, day_close_id: dayCloseId ?? null, carrier, filename, content, semaphore: semaphore ? 1 : 0, status: 'pending' });
}

export function getTransfer(id) {
  const t = q.get('SELECT * FROM transfers WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Übertragung nicht gefunden');
  return t;
}

function run(cmd) {
  return new Promise((resolve, reject) => exec(cmd, { timeout: 120_000, windowsHide: true }, (e, out, err) => e ? reject(new Error((err || e.message).trim().slice(0, 400))) : resolve(out)));
}

const posixJoin = (dir, name) => (dir ? `${dir.replace(/\/+$/, '')}/${name}` : name);

/** SFTP-Verbindungsdaten eines Kontos (gespeicherte Werte, optional überschrieben durch ungespeicherte Formularwerte) */
export function sftpConfig(c) {
  const host = String(c.sftpHost || '').trim();
  if (!host) throw new Error('SFTP-Server fehlt');
  if (!c.sftpUser) throw new Error('SFTP-Benutzer fehlt');
  if (!c.sftpPassword && !c.sftpPrivateKey) throw new Error('Passwort oder privaten Schlüssel eintragen');
  return { host, port: Number(c.sftpPort) || 22, username: String(c.sftpUser).trim(), password: c.sftpPassword || undefined, privateKey: c.sftpPrivateKey || undefined, directory: String(c.sftpDirectory || '').trim(), hostKey: String(c.sftpHostKey || '').trim(), tempName: c.sftpTempName === true || c.sftpTempName === 'true' };
}

/** Datei per SFTP hochladen (mit Prüfung des Host-Schlüssels) */
export async function sftpUpload(cfg, files, { timeout = 60_000 } = {}) {
  if (!cfg.hostKey) throw Object.assign(new Error('Fingerabdruck des SFTP-Servers noch nicht bestätigt – am Konto „SFTP testen“ und übernehmen'), { code: 'HOSTKEY' });
  return withSftp({ ...cfg, timeout, hostVerifier: (k) => k.fingerprint === cfg.hostKey }, async (s) => {
    const dir = cfg.directory || await s.realpath('.');
    const out = [];
    for (const f of files) {
      const target = posixJoin(dir, f.name);
      if (cfg.tempName) { await s.writeFile(`${target}.part`, f.content); await s.rename(`${target}.part`, target); }
      else await s.writeFile(target, f.content);
      out.push(target);
    }
    return out;
  }).catch((e) => {
    if (e.code === 'HOSTKEY') throw Object.assign(new Error('Fingerabdruck des SFTP-Servers hat sich geändert – nicht hochgeladen. Mit dem Frachtführer klären und am Konto neu bestätigen.'), { code: 'HOSTKEY' });
    throw e;
  });
}

export async function sendTransfer(id) {
  const t = q.get('SELECT * FROM transfers WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Übertragung nicht gefunden');
  const acc = loadAccount(t.carrier_account_id);
  const c = { ...acc.config, ...acc.secrets };
  const mode = c.transferMode || 'none';
  try {
    if (acc.mode === 'simulation' || mode === 'none') {
      q.run("UPDATE transfers SET status = 'sent', message = ?, sent_at = datetime('now') WHERE id = ?", acc.mode === 'simulation' ? 'Simulation – nicht übertragen' : 'Keine automatische Übertragung eingestellt – Datei bitte herunterladen', id);
      return { ok: true };
    }
    let target = null;
    if (mode === 'sftp') {
      const cfg = sftpConfig(c);
      const files = [{ name: t.filename, content: t.content }];
      // Semaphor-Datei: Empfänger verarbeitet die Daten erst, wenn <name>.sem existiert
      if (t.semaphore) files.push({ name: `${t.filename}.sem`, content: Buffer.alloc(0) });
      target = `sftp://${cfg.username}@${cfg.host}:${cfg.port}${(await sftpUpload(cfg, files))[0].replace(/^(?!\/)/, '/')}`;
    } else if (mode === 'directory') {
      if (!c.transferDirectory) throw new Error('Kein Übertragungsverzeichnis eingestellt');
      fs.mkdirSync(c.transferDirectory, { recursive: true });
      const tmp = path.join(c.transferDirectory, `${t.filename}.tmp`);
      fs.writeFileSync(tmp, t.content);
      fs.renameSync(tmp, path.join(c.transferDirectory, t.filename));
      if (t.semaphore) fs.writeFileSync(path.join(c.transferDirectory, `${t.filename}.sem`), '');
      target = path.join(c.transferDirectory, t.filename);
    } else if (mode === 'command') {
      if (!c.transferCommand) throw new Error('Kein Übertragungsbefehl eingestellt');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vz-edi-'));
      const file = path.join(dir, t.filename);
      fs.writeFileSync(file, t.content);
      if (t.semaphore) fs.writeFileSync(`${file}.sem`, '');
      const cmd = c.transferCommand.replaceAll('{file}', JSON.stringify(file)).replaceAll('{name}', t.filename).replaceAll('{sem}', JSON.stringify(`${file}.sem`));
      try { await run(cmd); }
      finally { fs.rmSync(dir, { recursive: true, force: true }); }
    } else throw new Error(`Unbekannte Übertragungsart ${mode}`);
    q.run("UPDATE transfers SET status = 'sent', message = NULL, attempts = attempts + 1, sent_at = datetime('now'), next_attempt_at = NULL, target = ? WHERE id = ?", target, id);
    log.info('edi', `${t.filename} an ${acc.carrierName} übertragen${target ? ` (${target})` : ''}`);
    // alles raus? dann Warnung zurücknehmen
    if (!q.get("SELECT 1 FROM transfers WHERE carrier_account_id = ? AND status = 'error'", acc.id)) resolveAlert(`transfer:${acc.id}`);
    return { ok: true, target };
  } catch (e) {
    const attempts = (t.attempts || 0) + 1;
    // Wiederholung mit wachsendem Abstand: 2, 4, 8 … höchstens 60 Minuten
    const waitMin = Math.min(60, 2 ** attempts);
    q.run("UPDATE transfers SET status = 'error', message = ?, attempts = ?, next_attempt_at = datetime('now', ?) WHERE id = ?", e.message, attempts, `+${waitMin} minutes`, id);
    log.error('edi', `Übertragung ${t.filename} an ${acc.carrierName} fehlgeschlagen: ${e.message}`);
    const last = attempts >= MAX_ATTEMPTS || e.code === 'HOSTKEY';
    raiseAlert(`transfer:${acc.id}`, {
      level: 'error',
      title: `Datenübertragung an ${acc.carrierName} fehlgeschlagen (${acc.name})`,
      message: `${t.filename}: ${e.message}. ${last ? 'Keine weiteren automatischen Versuche – bitte prüfen und unter Einstellungen → Offline & EDI erneut senden.' : `Neuer Versuch in ${waitMin} Minuten (Versuch ${attempts} von ${MAX_ATTEMPTS}).`} Ohne Übertragung fehlen dem Frachtführer die Sendungsdaten.`,
      link: '#/admin/offline',
    });
    return { ok: false, error: e.message };
  }
}

export async function sendPendingTransfers() {
  const due = q.all(`SELECT id FROM transfers WHERE (status = 'pending' OR (status = 'error' AND attempts < ? AND (next_attempt_at IS NULL OR next_attempt_at <= datetime('now'))))
                     AND (message IS NULL OR message NOT LIKE 'Fingerabdruck%') ORDER BY id LIMIT 20`, MAX_ATTEMPTS);
  for (const t of due) await sendTransfer(t.id);
}

export function listTransfers({ dayCloseId, accountId, limit = 100 } = {}) {
  return q.all(`SELECT id, carrier_account_id, day_close_id, carrier, filename, length(content) AS size, semaphore, status, message, attempts, created_at, sent_at, next_attempt_at, target FROM transfers
                WHERE (:d IS NULL OR day_close_id = :d) AND (:a IS NULL OR carrier_account_id = :a) ORDER BY id DESC LIMIT :l`, { d: dayCloseId ?? null, a: accountId ?? null, l: limit });
}

/**
 * Verbindungstest Schritt für Schritt: DNS → Port/Firewall → SSH → Fingerabdruck → Anmeldung → Verzeichnis → (Schreibtest)
 * config: gespeicherte Werte + ungespeicherte aus dem Formular; liefert { ok, steps[], hostKey, files }
 */
export async function testSftp(config, { writeTest = false, timeout = 20_000 } = {}) {
  const steps = [];
  const t0 = Date.now();
  let last = t0;
  const add = (id, ok, text) => { const now = Date.now(); steps.push({ id, ok, text, ms: now - last }); last = now; };
  let cfg;
  try { cfg = sftpConfig(config); } catch (e) { add('config', false, e.message); return { ok: false, steps }; }
  // 1. Name auflösen
  try {
    const addrs = await dns.lookup(cfg.host, { all: true });
    add('dns', true, `${cfg.host} → ${addrs.map(a => a.address).slice(0, 3).join(', ')}`);
  } catch (e) {
    add('dns', false, e.code === 'ENOTFOUND' ? `Servername „${cfg.host}“ nicht gefunden – Schreibweise prüfen, sonst DNS/Proxy der Firma` : `DNS-Fehler: ${e.message}`);
    return { ok: false, steps };
  }
  let hostKey = null, files = null, home = null;
  const stepText = { tcp: (d) => `Port ${cfg.port} erreichbar (${d.address}) – Firewall lässt die Verbindung durch`, banner: (d) => `SSH-Server meldet sich: ${d.server}`,
    kex: (d) => `Verschlüsselung ausgehandelt: ${d.cipher}, Schlüsseltausch ${d.kex}`, auth: (d) => `Anmeldung als ${cfg.username} erfolgreich (${d.method})`, sftp: () => 'SFTP verfügbar' };
  try {
    await withSftp({ ...cfg, timeout, onStep: (n, d) => add(n, true, stepText[n]?.(d) || n),
      hostVerifier: (k) => { hostKey = { ...k, known: !!cfg.hostKey, matches: cfg.hostKey ? cfg.hostKey === k.fingerprint : null }; return !cfg.hostKey || cfg.hostKey === k.fingerprint; } },
    async (s) => {
      home = await s.realpath('.');
      const dir = cfg.directory || home;
      try { files = await s.list(dir); }
      catch (e) { add('dir', false, `Zielverzeichnis „${dir}“: ${e.message}`); throw Object.assign(new Error('stop'), { handled: true }); }
      add('dir', true, `Zielverzeichnis ${dir}: ${files.length} Einträge${files.length ? ` (${files.slice(0, 5).map(f => f.name).join(', ')}${files.length > 5 ? ' …' : ''})` : ''}`);
      if (writeTest) {
        const name = `versandzentrale-test-${Date.now()}.txt`;
        const p = posixJoin(dir, name);
        try { await s.writeFile(p, `Verbindungstest versandzentrale ${new Date().toISOString()}\n`); }
        catch (e) { add('write', false, `Schreiben nicht erlaubt: ${e.message}`); throw Object.assign(new Error('stop'), { handled: true }); }
        try { await s.remove(p); add('write', true, `Testdatei geschrieben und wieder gelöscht (${name})`); }
        catch { add('write', true, `Testdatei geschrieben (${name}) – Löschen nicht erlaubt, bitte den Frachtführer informieren`); }
      }
    });
  } catch (e) {
    if (!e.handled) {
      const map = { HOSTKEY: 'hostkey', AUTH: 'auth', ALGO: 'kex' };
      const at = map[e.code] || (steps.some(s => s.id === 'auth') ? 'sftp' : steps.some(s => s.id === 'kex') ? 'auth' : steps.some(s => s.id === 'banner') ? 'kex' : steps.some(s => s.id === 'tcp') ? 'banner' : 'tcp');
      add(at, false, e.code === 'HOSTKEY' ? `Fingerabdruck stimmt NICHT mit dem gespeicherten überein (${hostKey?.fingerprint}) – nicht übertragen. Beim Frachtführer nachfragen, ob der Server gewechselt hat.` : e.message);
    }
    return { ok: false, steps, hostKey, home, ms: Date.now() - t0 };
  }
  if (hostKey) add('hostkey', hostKey.matches !== false, hostKey.matches ? `Fingerabdruck stimmt mit dem gespeicherten überein (${hostKey.type})` : `Neuer Server-Fingerabdruck ${hostKey.fingerprint} (${hostKey.type}) – mit den Angaben des Frachtführers vergleichen und übernehmen`);
  return { ok: true, steps, hostKey, home, files: (files || []).slice(0, 50), ms: Date.now() - t0 };
}
