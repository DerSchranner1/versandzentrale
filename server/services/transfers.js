// Datenübertragung an Frachtführer per Datei (EDI, z. B. DPD MPSEXPDATA): Verzeichnis oder Befehl (sftp/scp/…)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exec } from 'node:child_process';
import { q } from '../db.js';
import { loadAccount } from './masterdata.js';
import { log } from '../log.js';
import { HttpError } from '../http.js';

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
    if (mode === 'directory') {
      if (!c.transferDirectory) throw new Error('Kein Übertragungsverzeichnis eingestellt');
      fs.mkdirSync(c.transferDirectory, { recursive: true });
      const tmp = path.join(c.transferDirectory, `${t.filename}.tmp`);
      fs.writeFileSync(tmp, t.content);
      fs.renameSync(tmp, path.join(c.transferDirectory, t.filename));
      // Semaphor-Datei: Empfänger verarbeitet die Daten erst, wenn <name>.sem existiert
      if (t.semaphore) fs.writeFileSync(path.join(c.transferDirectory, `${t.filename}.sem`), '');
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
    q.run("UPDATE transfers SET status = 'sent', message = NULL, attempts = attempts + 1, sent_at = datetime('now') WHERE id = ?", id);
    log.info('edi', `${t.filename} an ${acc.carrierName} übertragen`);
    return { ok: true };
  } catch (e) {
    q.run("UPDATE transfers SET status = 'error', message = ?, attempts = attempts + 1 WHERE id = ?", e.message, id);
    log.error('edi', `Übertragung ${t.filename} fehlgeschlagen: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

export async function sendPendingTransfers() {
  for (const t of q.all("SELECT id FROM transfers WHERE status IN ('pending','error') AND attempts < 10 ORDER BY id LIMIT 20")) await sendTransfer(t.id);
}

export function listTransfers({ dayCloseId, accountId, limit = 100 } = {}) {
  return q.all(`SELECT id, carrier_account_id, day_close_id, carrier, filename, length(content) AS size, semaphore, status, message, attempts, created_at, sent_at FROM transfers
                WHERE (:d IS NULL OR day_close_id = :d) AND (:a IS NULL OR carrier_account_id = :a) ORDER BY id DESC LIMIT :l`, { d: dayCloseId ?? null, a: accountId ?? null, l: limit });
}
