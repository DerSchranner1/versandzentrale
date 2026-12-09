// Warnungen für die Oberfläche (Glocke im Kopf) und per E-Mail: fehlgeschlagene Übertragungen, Nummernkreise, Routendatenbank …
import { q, getSetting } from '../db.js';
import { sendMail } from './mail.js';
import { log } from '../log.js';

const LEVEL = { info: 0, warn: 1, error: 2 };
export const ALERT_DEFAULTS = { mailTo: '', mailLevel: 'warn', remindHours: 24 };

export function alertSettings() { return { ...ALERT_DEFAULTS, ...getSetting('alerts', {}) }; }

const row = (r) => ({ id: r.id, key: r.key, level: r.level, title: r.title, message: r.message, link: r.link, count: r.count, createdAt: r.created_at, updatedAt: r.updated_at, resolvedAt: r.resolved_at, mailedAt: r.mailed_at });

export function listAlerts({ all = false } = {}) {
  return q.all(`SELECT * FROM alerts ${all ? '' : 'WHERE resolved_at IS NULL'} ORDER BY CASE level WHEN 'error' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, updated_at DESC LIMIT 100`).map(row);
}

/**
 * Warnung setzen oder aktualisieren (gleicher key = gleiche Ursache). Mail an die hinterlegten Empfänger,
 * wenn die Warnung neu ist, schärfer wird oder seit remindHours offen ist.
 */
export function raiseAlert(key, { level = 'warn', title, message = '', link = null }) {
  const cur = q.get('SELECT * FROM alerts WHERE key = ?', key);
  let mail = false;
  if (!cur) {
    q.insert('alerts', { key, level, title, message, link });
    mail = true;
  } else {
    const reopened = !!cur.resolved_at;
    const sharper = LEVEL[level] > LEVEL[cur.level];
    q.run("UPDATE alerts SET level = ?, title = ?, message = ?, link = ?, count = CASE WHEN resolved_at IS NULL THEN count + 1 ELSE 1 END, updated_at = datetime('now'), resolved_at = NULL WHERE id = ?",
      level, title, message, link, cur.id);
    const s = alertSettings();
    const stale = !cur.mailed_at || Date.parse(`${cur.mailed_at.replace(' ', 'T')}Z`) < Date.now() - Number(s.remindHours || 24) * 3600_000;
    mail = reopened || sharper || stale;
  }
  if (mail) notify(key).catch(e => log.warn('warnung', `E-Mail zu „${title}“ nicht gesendet: ${e.message}`));
}

export function resolveAlert(key) {
  return q.run("UPDATE alerts SET resolved_at = datetime('now'), updated_at = datetime('now') WHERE key = ? AND resolved_at IS NULL", key).changes > 0;
}

export function resolveAlertById(id) {
  return q.run("UPDATE alerts SET resolved_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND resolved_at IS NULL", id).changes > 0;
}

async function notify(key) {
  const s = alertSettings();
  const a = q.get('SELECT * FROM alerts WHERE key = ?', key);
  const to = String(s.mailTo || '').split(/[\s,;]+/).filter(x => x.includes('@'));
  if (!a || !to.length || LEVEL[a.level] < LEVEL[s.mailLevel || 'warn']) return false;
  const text = `${a.title}\n\n${a.message || ''}\n\nZeitpunkt: ${new Date().toLocaleString('de-DE', { timeZone: process.env.TZ || 'Europe/Berlin' })}\n${a.link ? `In versandzentrale: ${a.link}\n` : ''}\nDiese Nachricht kommt automatisch von versandzentrale. Solange das Problem besteht, wird höchstens alle ${s.remindHours || 24} Stunden erinnert.`;
  await sendMail({ to, noBcc: true, subject: `[versandzentrale] ${a.level === 'error' ? 'Fehler' : 'Warnung'}: ${a.title}`, text });
  q.run("UPDATE alerts SET mailed_at = datetime('now') WHERE id = ?", a.id);
  return true;
}

/** Testmail an die Warnungs-Empfänger */
export async function testAlertMail(to) {
  await sendMail({ to, noBcc: true, subject: '[versandzentrale] Test der Warnungs-E-Mail', text: 'So sehen Warnungen aus, z. B. wenn die Datenübertragung an einen Frachtführer fehlschlägt oder ein Nummernkreis fast verbraucht ist.' });
}
